import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  sql,
  type Expression,
  type OperationNode,
  type RawBuilder,
  type SqlBool,
} from 'kysely';
import { AppError } from '../errors/app-error.js';
import type { ColumnSchema, TableSchema } from '../schema/schema-types.js';

class SafeSqlExpression<T> implements Expression<T> {
  readonly #node: OperationNode;

  constructor(source: Expression<T>) {
    this.#node = source.toOperationNode();
  }

  get expressionType(): T | undefined {
    return undefined;
  }

  toOperationNode(): OperationNode {
    return this.#node;
  }
}

export type SortDirection = 'asc' | 'desc';

export interface SortSpec {
  field: string;
  direction: SortDirection;
}

export interface CursorPayload {
  v: 1;
  t: string;
  s: Array<[string, SortDirection]>;
  vals: unknown[];
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const INVALID_CURSOR_MESSAGE = 'Invalid, tampered, or mismatched pagination cursor';

const NON_CURSOR_SORTABLE_UDTS = new Set([
  'json',
  'jsonb',
  'bytea',
  'interval',
  'xml',
  'point',
  'polygon',
  'circle',
  'box',
  'path',
  'line',
  'lseg',
  'tsvector',
  'tsquery',
  'geometry',
  'geography',
]);

/**
 * Returns true if `column` has a scalar B-tree ordering and round-trips cleanly
 * through JSON cursor bookmarks without failing Page 2 scalar validation.
 */
export function isCursorSortableColumn(column: ColumnSchema): boolean {
  const udt = column.udtName.toLowerCase();
  if (udt.startsWith('_') || column.dataType.toUpperCase() === 'ARRAY') {
    return false;
  }
  if (NON_CURSOR_SORTABLE_UDTS.has(udt)) {
    return false;
  }
  return true;
}

/**
 * Parses a comma-separated sort string (e.g. `"-created_at,id"`) or `SortSpec[]`
 * into a deduplicated array of `SortSpec` items.
 */
export function parseSortInput(
  rawSort: string | readonly unknown[] | null | undefined,
): SortSpec[] {
  if (!rawSort) {
    return [];
  }

  if (typeof rawSort !== 'string') {
    const seen = new Set<string>();
    const normalized: SortSpec[] = [];
    for (const item of rawSort) {
      if (!isPlainObject(item)) {
        throw new AppError('BAD_REQUEST', 'Invalid sort specification');
      }
      const rawField = item.field;
      const rawDirection = item.direction;
      if (
        typeof rawField !== 'string' ||
        rawField.trim() === '' ||
        (rawDirection !== 'asc' && rawDirection !== 'desc')
      ) {
        throw new AppError('BAD_REQUEST', 'Invalid sort specification');
      }
      const field = rawField.trim();
      if (!seen.has(field)) {
        seen.add(field);
        normalized.push({ field, direction: rawDirection });
      }
    }
    return normalized;
  }

  const trimmed = rawSort.trim();
  if (trimmed === '') {
    return [];
  }

  const parts = trimmed.split(',');
  const seen = new Set<string>();
  const result: SortSpec[] = [];

  for (const rawPart of parts) {
    const token = rawPart.trim();
    if (token === '') {
      throw new AppError('BAD_REQUEST', 'Invalid empty field in sort parameter');
    }

    let direction: SortDirection = 'asc';
    let field = token;

    if (token.startsWith('-')) {
      direction = 'desc';
      field = token.slice(1).trim();
    } else if (token.startsWith('+')) {
      direction = 'asc';
      field = token.slice(1).trim();
    }

    if (field === '') {
      throw new AppError('BAD_REQUEST', 'Invalid sort field name');
    }

    if (!seen.has(field)) {
      seen.add(field);
      result.push({ field, direction });
    }
  }

  return result;
}

/**
 * Ensures deterministic ordering by appending every column from `primaryKey`
 * not already present in `sort` with `direction: 'asc'`.
 */
export function normalizeSortWithTiebreaker(
  sort: readonly SortSpec[],
  primaryKey: readonly string[],
): SortSpec[] {
  const seen = new Set<string>();
  const normalized: SortSpec[] = [];

  for (const spec of sort) {
    if (!seen.has(spec.field)) {
      seen.add(spec.field);
      normalized.push({ field: spec.field, direction: spec.direction });
    }
  }

  for (const pkColumn of primaryKey) {
    if (!seen.has(pkColumn)) {
      seen.add(pkColumn);
      normalized.push({ field: pkColumn, direction: 'asc' });
    }
  }

  return normalized;
}

/**
 * Builds Kysely `ORDER BY` items matching Postgres's native B-tree index null ordering:
 * - `ASC` -> `ASC NULLS LAST`
 * - `DESC` -> `DESC NULLS FIRST`
 */
export function buildOrderByItems(
  alias: string,
  sort: readonly SortSpec[],
  columnExpressions?: ReadonlyMap<string, Expression<unknown>>,
): RawBuilder<unknown>[] {
  return sort.map((spec) => {
    const colExpr = columnExpressions?.get(spec.field) ?? sql.id(alias, spec.field);
    return spec.direction === 'asc'
      ? sql`${colExpr} ASC NULLS LAST`
      : sql`${colExpr} DESC NULLS FIRST`;
  });
}

/**
 * Builds a comma-joined `ORDER BY` SQL expression for `alias` and `sort`.
 */
export function buildOrderByClause(
  alias: string,
  sort: readonly SortSpec[],
  columnExpressions?: ReadonlyMap<string, Expression<unknown>>,
): RawBuilder<unknown> {
  return sql.join(buildOrderByItems(alias, sort, columnExpressions), sql`, `);
}

/**
 * Encodes and HMAC-SHA256 signs a pagination cursor (`<payloadB64>.<sigB64>`).
 */
export function encodeCursor(payload: CursorPayload, secret: string): string {
  if (!secret) {
    throw new AppError('INTERNAL_ERROR', 'Cursor secret is not configured');
  }

  const json = JSON.stringify(payload);
  const payloadB64 = Buffer.from(json, 'utf8').toString('base64url');
  const sigB64 = createHmac('sha256', secret).update(payloadB64).digest('base64url');

  return `${payloadB64}.${sigB64}`;
}

/**
 * Verifies the HMAC-SHA256 signature (constant-time) and validates cursor version,
 * target table, sort specification, and value arity.
 */
export function decodeCursor(
  token: string,
  expectedTable: string,
  expectedSort: readonly SortSpec[],
  secret: string,
): CursorPayload {
  if (!secret) {
    throw new AppError('INTERNAL_ERROR', 'Cursor secret is not configured');
  }

  if (typeof token !== 'string' || token.length === 0) {
    throw invalidCursorError();
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    throw invalidCursorError();
  }

  const [payloadB64, sigB64] = parts;
  if (
    !payloadB64 ||
    !sigB64 ||
    !BASE64URL_RE.test(payloadB64) ||
    !BASE64URL_RE.test(sigB64)
  ) {
    throw invalidCursorError();
  }

  const expectedSig = createHmac('sha256', secret).update(payloadB64).digest();
  const providedSig = Buffer.from(sigB64, 'base64url');

  if (
    providedSig.length !== expectedSig.length ||
    !timingSafeEqual(providedSig, expectedSig) ||
    providedSig.toString('base64url') !== sigB64
  ) {
    throw invalidCursorError();
  }

  let decoded: unknown;
  try {
    const rawJson = Buffer.from(payloadB64, 'base64url').toString('utf8');
    const parsedJson: unknown = JSON.parse(rawJson);
    decoded = parsedJson;
  } catch {
    throw invalidCursorError();
  }

  if (!isPlainObject(decoded)) {
    throw invalidCursorError();
  }

  const { v, t, s, vals } = decoded;
  if (v !== 1 || t !== expectedTable) {
    throw invalidCursorError();
  }

  if (
    expectedSort.length === 0 ||
    !isUnknownArray(s) ||
    s.length !== expectedSort.length ||
    !isUnknownArray(vals) ||
    vals.length !== expectedSort.length
  ) {
    throw invalidCursorError();
  }

  const validatedSort: Array<[string, SortDirection]> = [];
  for (let i = 0; i < expectedSort.length; i += 1) {
    const expected = expectedSort[i];
    const entry = s[i];
    if (
      !expected ||
      !isUnknownArray(entry) ||
      entry.length !== 2 ||
      entry[0] !== expected.field ||
      entry[1] !== expected.direction
    ) {
      throw invalidCursorError();
    }
    validatedSort.push([expected.field, expected.direction]);
  }

  return {
    v: 1,
    t: expectedTable,
    s: validatedSort,
    vals: vals.map((val) => (val === undefined ? null : val)),
  };
}

/**
 * Builds a keyset pagination `WHERE` predicate compatible with mixed `ASC NULLS LAST`
 * and `DESC NULLS FIRST` sort specifications, including a leading-column B-tree index
 * range hint for fast deep-page seeks.
 */
export function buildCursorWhereExpression(
  alias: string,
  table: TableSchema,
  sort: readonly SortSpec[],
  cursorValues: readonly unknown[],
  columnExpressions?: ReadonlyMap<string, Expression<unknown>>,
): Expression<SqlBool> {
  if (sort.length === 0 || cursorValues.length !== sort.length) {
    throw invalidCursorError();
  }

  const columns: ColumnSchema[] = sort.map((spec) => {
    const col = table.columns.get(spec.field);
    if (!col) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown sort column "${spec.field}" on table "${table.name}"`,
        { table: table.name, column: spec.field },
      );
    }
    return col;
  });

  const normalizedValues = cursorValues.map((val) => (val === undefined ? null : val));

  const disjuncts: RawBuilder<SqlBool>[] = [];

  for (let i = 0; i < sort.length; i += 1) {
    const spec = sort[i];
    const colSchema = columns[i];
    if (!spec || !colSchema) {
      throw invalidCursorError();
    }
    const val = normalizedValues[i];
    const customColExpr = columnExpressions?.get(colSchema.name);
    const strictPredicate = buildStrictAfterPredicate(
      alias,
      colSchema,
      spec.direction,
      val,
      customColExpr,
    );

    if (!strictPredicate) {
      continue;
    }

    const prefixEqualities: RawBuilder<SqlBool>[] = [];
    for (let j = 0; j < i; j += 1) {
      const prevCol = columns[j];
      if (!prevCol) {
        throw invalidCursorError();
      }
      const prevVal = normalizedValues[j];
      prefixEqualities.push(
        buildEqualityPredicate(
          alias,
          prevCol,
          prevVal,
          columnExpressions?.get(prevCol.name),
        ),
      );
    }

    if (prefixEqualities.length === 0) {
      disjuncts.push(strictPredicate);
    } else {
      const conjuncts = [...prefixEqualities, strictPredicate];
      disjuncts.push(sql<SqlBool>`(${sql.join(conjuncts, sql` AND `)})`);
    }
  }

  const firstDisjunct = disjuncts[0];
  if (!firstDisjunct) {
    return new SafeSqlExpression(sql<SqlBool>`false`);
  }

  const tupleOrExpr =
    disjuncts.length === 1
      ? firstDisjunct
      : sql<SqlBool>`(${sql.join(disjuncts, sql` OR `)})`;

  if (sort.length === 1) {
    return new SafeSqlExpression(tupleOrExpr);
  }

  const firstCol = columns[0];
  const firstSort = sort[0];
  if (!firstCol || !firstSort) {
    return new SafeSqlExpression(tupleOrExpr);
  }

  const leadingHint = buildLeadingColumnHint(
    alias,
    firstCol,
    firstSort.direction,
    normalizedValues[0],
    columnExpressions?.get(firstCol.name),
  );

  if (!leadingHint) {
    return new SafeSqlExpression(tupleOrExpr);
  }

  return new SafeSqlExpression(sql<SqlBool>`(${leadingHint} AND ${tupleOrExpr})`);
}

function buildStrictAfterPredicate(
  alias: string,
  column: ColumnSchema,
  direction: SortDirection,
  cursorVal: unknown,
  colRefOverride?: Expression<unknown>,
): RawBuilder<SqlBool> | null {
  const colRef = colRefOverride ?? sql.id(alias, column.name);
  const effectiveNullable = column.isNullable || colRefOverride !== undefined;

  if (direction === 'asc') {
    // ASC NULLS LAST: small .. large, NULL
    if (cursorVal === null) {
      // Nothing comes strictly after NULL in NULLS LAST; ties advance on subsequent columns
      return null;
    }
    assertValidCursorScalar(cursorVal);
    if (effectiveNullable) {
      return sql<SqlBool>`(${colRef} > ${cursorVal} OR ${colRef} IS NULL)`;
    }
    return sql<SqlBool>`${colRef} > ${cursorVal}`;
  }

  // DESC NULLS FIRST: NULL, large .. small
  if (cursorVal === null) {
    return sql<SqlBool>`${colRef} IS NOT NULL`;
  }
  assertValidCursorScalar(cursorVal);
  // In SQL, NULL < val evaluates to UNKNOWN (excluded), matching DESC NULLS FIRST!
  return sql<SqlBool>`${colRef} < ${cursorVal}`;
}

function buildEqualityPredicate(
  alias: string,
  column: ColumnSchema,
  cursorVal: unknown,
  colRefOverride?: Expression<unknown>,
): RawBuilder<SqlBool> {
  const colRef = colRefOverride ?? sql.id(alias, column.name);
  if (cursorVal === null) {
    return sql<SqlBool>`${colRef} IS NULL`;
  }
  assertValidCursorScalar(cursorVal);
  return sql<SqlBool>`${colRef} = ${cursorVal}`;
}

function buildLeadingColumnHint(
  alias: string,
  col0: ColumnSchema,
  direction0: SortDirection,
  val0: unknown,
  col0RefOverride?: Expression<unknown>,
): RawBuilder<SqlBool> | null {
  const col0Ref = col0RefOverride ?? sql.id(alias, col0.name);
  const effectiveNullable = col0.isNullable || col0RefOverride !== undefined;

  if (direction0 === 'asc') {
    // ASC NULLS LAST
    if (val0 === null) {
      return sql<SqlBool>`${col0Ref} IS NULL`;
    }
    assertValidCursorScalar(val0);
    if (!effectiveNullable) {
      return sql<SqlBool>`${col0Ref} >= ${val0}`;
    }
    return sql<SqlBool>`(${col0Ref} >= ${val0} OR ${col0Ref} IS NULL)`;
  }

  // DESC NULLS FIRST
  if (val0 !== null) {
    assertValidCursorScalar(val0);
    // Exact even when nullable because NULLs precede non-nulls in DESC NULLS FIRST
    return sql<SqlBool>`${col0Ref} <= ${val0}`;
  }

  return null;
}

function assertValidCursorScalar(value: unknown): void {
  const t = typeof value;
  if (t !== 'string' && t !== 'number' && t !== 'boolean') {
    throw invalidCursorError();
  }
}

function invalidCursorError(): AppError {
  return new AppError('INVALID_CURSOR', INVALID_CURSOR_MESSAGE);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
