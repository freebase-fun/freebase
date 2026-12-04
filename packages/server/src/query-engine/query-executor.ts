import {
  FilterParseError,
  combineFiltersWithOr,
  parseFilterInput,
  type FilterNode,
} from '@freebase-fun/filters';
import {
  sql,
  type Expression,
  type OperationNode,
  type RawBuilder,
  type SqlBool,
} from 'kysely';
import {
  isWriteOnlyColumn,
  type AccessDecision,
  type AccessGate,
  type NormalizedPolicyRule,
} from '../access/access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import type { ServerConfig } from '../config/server-config.js';
import type { KyselyExecutor } from '../db/database-types.js';
import { AppError, mapDatabaseError } from '../errors/app-error.js';
import type {
  ColumnSchema,
  PolymorphicRelation,
  RelationSchema,
  SchemaRegistry,
  TableSchema,
} from '../schema/schema-types.js';
import {
  buildCursorWhereExpression,
  buildOrderByClause,
  decodeCursor,
  encodeCursor,
  isCursorSortableColumn,
  normalizeSortWithTiebreaker,
  parseSortInput,
  type SortSpec,
} from './cursor.js';
import {
  buildRuleMaskedColumnSql,
  buildSafePolymorphicJoinCondition,
  columnRequiresRuleMasking,
  compileFilterToSql,
} from './filter-compiler.js';

export type QueryEngineConfig = Pick<
  ServerConfig,
  | 'cursorSecret'
  | 'defaultPageLimit'
  | 'maxPageLimit'
  | 'maxNestingDepth'
  | 'maxColumnsPerRequest'
>;

export interface IncludeQueryOptions {
  sort?: string | readonly SortSpec[];
  limit?: number;
  filter?: FilterNode | Record<string, unknown> | null;
  [nestedRelation: string]: unknown;
}

export interface BaseQueryExecutionParams {
  db: KyselyExecutor;
  schemaRegistry: SchemaRegistry;
  accessGate: AccessGate;
  config: QueryEngineConfig;
  actor: RequestActor;
  table: TableSchema;
  accessDecision?: AccessDecision;
  now?: Date;
}

export interface ListQueryParams extends BaseQueryExecutionParams {
  select?: string | readonly string[];
  filter?: FilterNode | Record<string, unknown> | string | null;
  sort?: string | readonly SortSpec[] | null;
  limit?: number;
  offset?: number;
  after?: string;
  include?: Record<string, unknown> | string | null;
  count?: boolean;
}

export interface ListQueryMeta {
  total_count?: number | string;
  next_cursor?: string | null;
}

export interface ListQueryResult {
  data: Record<string, unknown>[];
  meta?: ListQueryMeta;
}

export interface GetByIdQueryParams extends BaseQueryExecutionParams {
  id: string | number;
  select?: string | readonly string[];
  include?: Record<string, unknown> | string | null;
}

export interface AggregateSpec {
  count?: readonly string[] | string;
  sum?: readonly string[] | string;
  avg?: readonly string[] | string;
  min?: readonly string[] | string;
  max?: readonly string[] | string;
}

export interface AggregateQueryParams extends BaseQueryExecutionParams {
  aggregate: AggregateSpec | Record<string, unknown> | string;
  groupBy?: readonly string[] | string;
  filter?: FilterNode | Record<string, unknown> | string | null;
  limit?: number;
  offset?: number;
}

export interface AggregateQueryResult {
  data: Record<string, unknown>[];
}

interface RawFieldTree {
  includeWildcard: boolean;
  explicitEntries: Map<string, RawFieldTree | null>;
}

interface ParsedDeepNode {
  sort?: SortSpec[];
  limit?: number;
  filter?: FilterNode | null;
  children: Map<string, ParsedDeepNode>;
}

type ResolvedRelationSelection =
  | {
      kind: 'standard';
      name: string;
      relation: Exclude<RelationSchema, PolymorphicRelation>;
      targetNode: ResolvedSelectionNode;
      deepNode?: ParsedDeepNode;
      junctionTable?: TableSchema;
      junctionDecision?: AccessDecision;
    }
  | {
      kind: 'polymorphic';
      name: string;
      relation: PolymorphicRelation;
      targets: ResolvedSelectionNode[];
      deepNode?: ParsedDeepNode;
    };

interface ResolvedSelectionNode {
  table: TableSchema;
  decision: AccessDecision;
  scalarColumns: ColumnSchema[];
  relations: ResolvedRelationSelection[];
}

interface SelectionBuildContext {
  schemaRegistry: SchemaRegistry;
  accessGate: AccessGate;
  actor: RequestActor;
  executor: KyselyExecutor;
  config: QueryEngineConfig;
  totalLeafFields: number;
  readDecisionCache: Map<string, Promise<AccessDecision>>;
}

interface SqlGenState {
  nextAliasId: number;
  schemaRegistry: SchemaRegistry;
  accessGate: AccessGate;
  actor: RequestActor;
  executor: KyselyExecutor;
  config: QueryEngineConfig;
  now: Date;
}

const JSONB_OBJECT_CHUNK_PAIRS = 40; // 80 args per jsonb_build_object (< Postgres 100-arg limit)

const NON_JSON_NATIVE_UDTS = new Set([
  'point',
  'line',
  'lseg',
  'box',
  'path',
  'polygon',
  'circle',
  'cidr',
  'inet',
  'macaddr',
  'macaddr8',
  'interval',
  'bytea',
  'tsvector',
  'tsquery',
  'xml',
  'bit',
  'varbit',
  'money',
  'timetz',
  'time',
  'pg_lsn',
  'txid_snapshot',
]);

const AGGREGATE_FUNCTIONS = ['count', 'sum', 'avg', 'min', 'max'] as const;
type AggregateFunctionName = (typeof AGGREGATE_FUNCTIONS)[number];

const NON_MIN_MAX_UDTS = new Set([
  'bytea',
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
  'json',
  'jsonb',
  'bool',
  'uuid',
]);
const MAX_LOGICAL_AST_DEPTH = 32;
const MAX_IN_ARRAY_LENGTH = 5000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INTEGER_STR_RE = /^-?\d+$/;
const NUMERIC_STR_RE = /^-?\d+(?:\.\d+)?$/;
const INT2_MIN = -32768n;
const INT2_MAX = 32767n;
const INT4_MIN = -2147483648n;
const INT4_MAX = 2147483647n;
const INT8_MIN = -9223372036854775808n;
const INT8_MAX = 9223372036854775807n;

/**
 * Validates that a raw `:id` value has valid syntax and range for `pkColumn.udtName`
 * before binding it in SQL, preventing Postgres `22P02` cast errors on malformed IDs.
 */
export function isValidPrimaryKeyValue(
  rawId: string | number,
  pkColumn: ColumnSchema,
): boolean {
  if (typeof rawId === 'number' && !Number.isFinite(rawId)) {
    return false;
  }
  const str = String(rawId);
  if (str.includes('\0')) {
    return false;
  }

  if (pkColumn.enumValues && pkColumn.enumValues.length > 0) {
    return pkColumn.enumValues.includes(str);
  }

  const udt = pkColumn.udtName.toLowerCase();
  const dataType = pkColumn.dataType.toLowerCase();

  if (udt === 'uuid' || dataType === 'uuid') {
    return UUID_RE.test(str);
  }

  if (udt === 'int2' || dataType === 'smallint') {
    if (!INTEGER_STR_RE.test(str)) {
      return false;
    }
    const val = BigInt(str);
    return val >= INT2_MIN && val <= INT2_MAX;
  }

  if (udt === 'int4' || dataType === 'integer') {
    if (!INTEGER_STR_RE.test(str)) {
      return false;
    }
    const val = BigInt(str);
    return val >= INT4_MIN && val <= INT4_MAX;
  }

  if (udt === 'int8' || dataType === 'bigint') {
    if (!INTEGER_STR_RE.test(str)) {
      return false;
    }
    const val = BigInt(str);
    return val >= INT8_MIN && val <= INT8_MAX;
  }

  if (
    udt === 'numeric' ||
    udt === 'decimal' ||
    dataType === 'numeric' ||
    dataType === 'decimal'
  ) {
    return NUMERIC_STR_RE.test(str);
  }

  return true;
}

/**
 * Builds a Postgres `jsonb` object expression from arbitrarily many `[key, valueExpr]` pairs,
 * automatically chunking into slices of <= 40 pairs concatenated with `||` to bypass
 * Postgres's 100-argument function limit on wide (60+ column) tables.
 */
export function buildJsonObjectSql(
  entries: ReadonlyArray<readonly [string, Expression<unknown>]>,
): RawBuilder<Record<string, unknown>> {
  if (entries.length === 0) {
    return sql<Record<string, unknown>>`'{}'::jsonb`;
  }

  const chunks: RawBuilder<Record<string, unknown>>[] = [];

  for (let i = 0; i < entries.length; i += JSONB_OBJECT_CHUNK_PAIRS) {
    const slice = entries.slice(i, i + JSONB_OBJECT_CHUNK_PAIRS);
    const args: Expression<unknown>[] = [];
    for (const [key, valExpr] of slice) {
      args.push(sql`${key}::text`);
      args.push(valExpr);
    }
    chunks.push(
      sql<Record<string, unknown>>`jsonb_build_object(${sql.join(args, sql`, `)})`,
    );
  }

  if (chunks.length === 1 && chunks[0]) {
    return chunks[0];
  }

  return sql<Record<string, unknown>>`(${sql.join(chunks, sql` || `)})`;
}

/**
 * Formats a scalar column reference for lossless serialization inside `jsonb_build_object`:
 * - `int8` / `isLargeInteger` -> text string (`"9007199254740993"` without IEEE-754 rounding)
 * - `timestamptz` / `timestamp` -> ISO 8601 UTC string (`YYYY-MM-DDTHH:mm:ss.sssZ`)
 * - `geometry` / `geography` -> GeoJSON via `ST_AsGeoJSON(...)`
 * - `enum` / non-native types -> text fallback
 */
export function formatColumnForJsonb(
  alias: string,
  column: ColumnSchema,
  colRefOverride?: Expression<unknown>,
): RawBuilder<unknown> {
  const colRef = colRefOverride ?? sql.id(alias, column.name);

  if (
    column.isLargeInteger ||
    column.udtName === 'int8' ||
    column.dataType === 'bigint'
  ) {
    return sql`(${colRef})::text`;
  }

  if (column.udtName === '_int8') {
    return sql`(${colRef})::text[]`;
  }

  if (
    column.udtName === 'timestamptz' ||
    column.dataType === 'timestamp with time zone'
  ) {
    return sql`to_char(${colRef} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  }

  if (
    column.udtName === 'timestamp' ||
    column.dataType === 'timestamp without time zone'
  ) {
    return sql`to_char(${colRef}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  }

  if (column.udtName === 'geometry' || column.udtName === 'geography') {
    return sql`ST_AsGeoJSON(${colRef})::jsonb`;
  }

  if (
    column.isEnum ||
    NON_JSON_NATIVE_UDTS.has(column.udtName) ||
    (column.dataType === 'USER-DEFINED' && column.jsonType === 'string')
  ) {
    return sql`(${colRef})::text`;
  }

  return sql`${colRef}`;
}

/**
 * Executes a single-SQL-query list read with filters, nested M2O/O2M/M2M relations,
 * field-level & row-level permissions at every level, deterministic sorting, signed cursors,
 * and optional `total_count`.
 */
export async function executeListQuery(
  params: ListQueryParams,
): Promise<ListQueryResult> {
  const now = params.now ?? new Date();
  const rootDecision =
    params.accessDecision ??
    (await params.accessGate.authorizeTableAction(
      params.actor,
      params.table.name,
      'read',
      params.db,
    ));

  if (!rootDecision.allowed) {
    throw new AppError('NOT_FOUND');
  }

  const limit = params.limit ?? params.config.defaultPageLimit;
  if (
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < 0 ||
    limit > params.config.maxPageLimit
  ) {
    throw new AppError(
      'LIMIT_EXCEEDED',
      `Page limit must be an integer between 0 and ${params.config.maxPageLimit}`,
      { maxPageLimit: params.config.maxPageLimit, requestedLimit: limit },
    );
  }

  const hasAfterCursor = params.after !== undefined && params.after !== '';
  const hasOffset = params.offset !== undefined;

  if (hasOffset) {
    if (
      typeof params.offset !== 'number' ||
      !Number.isInteger(params.offset) ||
      params.offset < 0
    ) {
      throw new AppError('BAD_REQUEST', 'Offset must be a non-negative integer');
    }
    if (hasAfterCursor) {
      throw new AppError(
        'BAD_REQUEST',
        'Cannot combine cursor pagination ("after") with "offset"',
      );
    }
  }

  const includeTotalCount = params.count === true;

  const rawTree = parseFieldsTree(params.select, params.config.maxNestingDepth);
  const deepRoot = parseIncludeOptions(params.include, params.config, 0);

  const selectionBuildCtx: SelectionBuildContext = {
    schemaRegistry: params.schemaRegistry,
    accessGate: params.accessGate,
    actor: params.actor,
    executor: params.db,
    config: params.config,
    totalLeafFields: 0,
    readDecisionCache: new Map([[params.table.name, Promise.resolve(rootDecision)]]),
  };

  const rootSelection = await resolveSelectionNode(
    params.table,
    rootDecision,
    rawTree,
    deepRoot,
    0,
    selectionBuildCtx,
  );

  const userSort = parseSortInput(params.sort);
  validateSortFields(userSort, params.table, rootDecision, true);
  const effectiveSort = normalizeSortWithTiebreaker(userSort, params.table.primaryKey);

  let includeCursor = false;
  if (hasAfterCursor) {
    if (params.table.primaryKey.length === 0) {
      throw new AppError(
        'BAD_REQUEST',
        `Cursor pagination requires table "${params.table.name}" to have a primary key`,
        { table: params.table.name },
      );
    }

    validateSortFields(effectiveSort, params.table, rootDecision);

    for (const spec of effectiveSort) {
      const col = params.table.columns.get(spec.field);
      if (col && !isCursorSortableColumn(col)) {
        throw new AppError(
          'BAD_REQUEST',
          `Column "${col.name}" of type "${col.udtName}" cannot be used for cursor pagination`,
          { table: params.table.name, column: col.name, type: col.udtName },
        );
      }
    }
    includeCursor = true;
  } else if (!hasOffset) {
    includeCursor = canAutoGenerateCursor(
      params.table,
      effectiveSort,
      rootDecision,
      params.actor.isAdmin,
    );
  }

  const rootAlias = '__root';
  const sortColumnExpressions = new Map<string, Expression<unknown>>();
  for (const spec of effectiveSort) {
    if (columnRequiresRuleMasking(spec.field, rootDecision, params.actor.isAdmin)) {
      const maskedExpr = await buildRuleMaskedColumnSql(
        sql.id(rootAlias, spec.field),
        spec.field,
        params.table,
        rootDecision,
        {
          schemaRegistry: params.schemaRegistry,
          accessGate: params.accessGate,
          actor: params.actor,
          executor: params.db,
          alias: rootAlias,
          depth: 0,
          maxDepth: params.config.maxNestingDepth,
          enforceFieldVisibility: false,
          now,
        },
      );
      sortColumnExpressions.set(spec.field, maskedExpr);
    }
  }

  let cursorWhereExpr: Expression<SqlBool> | null = null;
  if (hasAfterCursor && params.after) {
    const decodedCursor = decodeCursor(
      params.after,
      params.table.name,
      effectiveSort,
      params.config.cursorSecret,
    );
    cursorWhereExpr = buildCursorWhereExpression(
      rootAlias,
      params.table,
      effectiveSort,
      decodedCursor.vals,
      sortColumnExpressions,
    );
  }

  const baseWherePredicates: Expression<SqlBool>[] = [];

  if (rootDecision.rowFilter) {
    const policySql = await compileFilterToSql(rootDecision.rowFilter, params.table, {
      schemaRegistry: params.schemaRegistry,
      accessGate: params.accessGate,
      actor: params.actor,
      executor: params.db,
      alias: rootAlias,
      depth: 0,
      maxDepth: params.config.maxNestingDepth,
      enforceFieldVisibility: false,
      now,
    });
    baseWherePredicates.push(policySql);
  }

  const parsedUserFilter = normalizeFilterInput(
    params.filter,
    params.config.maxNestingDepth,
  );
  if (parsedUserFilter) {
    const userFilterSql = await compileFilterToSql(parsedUserFilter, params.table, {
      schemaRegistry: params.schemaRegistry,
      accessGate: params.accessGate,
      actor: params.actor,
      executor: params.db,
      alias: rootAlias,
      depth: 0,
      maxDepth: params.config.maxNestingDepth,
      enforceFieldVisibility: true,
      now,
    });
    baseWherePredicates.push(userFilterSql);
  }

  const pageWherePredicates: Expression<SqlBool>[] = [...baseWherePredicates];
  if (cursorWhereExpr) {
    pageWherePredicates.push(cursorWhereExpr);
  }

  const sqlGenState: SqlGenState = {
    nextAliasId: 0,
    schemaRegistry: params.schemaRegistry,
    accessGate: params.accessGate,
    actor: params.actor,
    executor: params.db,
    config: params.config,
    now,
  };

  const rootRowJsonSql = await buildSelectionJsonSql(
    rootSelection,
    rootAlias,
    0,
    sqlGenState,
  );

  const rootTableIdent = sql.id(params.table.schemaName, params.table.name);

  try {
    let data: Record<string, unknown>[] = [];
    let nextCursor: string | null = null;

    if (limit > 0) {
      const selectColumns: RawBuilder<unknown>[] = [
        sql`${rootRowJsonSql} AS ${sql.id('__row')}`,
      ];

      if (includeCursor) {
        for (let i = 0; i < effectiveSort.length; i += 1) {
          const spec = effectiveSort[i];
          const colSchema = spec ? params.table.columns.get(spec.field) : undefined;
          if (!spec || !colSchema) {
            throw new AppError(
              'UNKNOWN_COLUMN',
              `Unknown column "${spec?.field ?? ''}" on table "${params.table.name}"`,
              { table: params.table.name, column: spec?.field ?? '' },
            );
          }
          selectColumns.push(
            sql`${formatCursorBookmarkColumn(
              rootAlias,
              colSchema,
              sortColumnExpressions.get(spec.field),
            )} AS ${sql.id(`__ord_${i}`)}`,
          );
        }
      }

      const fetchLimit = includeCursor ? limit + 1 : limit;
      const whereClauseSql =
        pageWherePredicates.length > 0
          ? sql` WHERE ${sql.join(pageWherePredicates, sql` AND `)}`
          : sql``;
      const orderBySql =
        effectiveSort.length > 0
          ? sql` ORDER BY ${buildOrderByClause(rootAlias, effectiveSort, sortColumnExpressions)}`
          : sql``;
      const offsetSql =
        !hasAfterCursor && params.offset && params.offset > 0
          ? sql` OFFSET ${params.offset}`
          : sql``;

      const mainQuery = sql<Record<string, unknown>>`SELECT ${sql.join(
        selectColumns,
        sql`, `,
      )} FROM ${rootTableIdent} AS ${sql.id(rootAlias)}${whereClauseSql}${orderBySql} LIMIT ${fetchLimit}${offsetSql}`;

      const queryResult = await mainQuery.execute(params.db);
      const rawRows = queryResult.rows;

      if (includeCursor) {
        const hasMore = rawRows.length > limit;
        const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
        data = pageRows.map((row) => extractJsonRow(row.__row));

        const lastRaw = pageRows[pageRows.length - 1];
        if (hasMore && lastRaw) {
          const vals = effectiveSort.map((_, idx) => lastRaw[`__ord_${idx}`] ?? null);
          nextCursor = encodeCursor(
            {
              v: 1,
              t: params.table.name,
              s: effectiveSort.map((s) => [s.field, s.direction]),
              vals,
            },
            params.config.cursorSecret,
          );
        } else {
          nextCursor = null;
        }
      } else {
        data = rawRows.map((row) => extractJsonRow(row.__row));
      }
    }

    let totalCount: number | string | undefined;
    if (includeTotalCount) {
      const baseWhereSql =
        baseWherePredicates.length > 0
          ? sql` WHERE ${sql.join(baseWherePredicates, sql` AND `)}`
          : sql``;
      const countQuery = sql<{
        total: string | number;
      }>`SELECT (count(*))::bigint AS ${sql.id('total')} FROM ${rootTableIdent} AS ${sql.id(rootAlias)}${baseWhereSql}`;
      const countRes = await countQuery.execute(params.db);
      const rawTotal = countRes.rows[0]?.total ?? 0;
      const asBigInt = BigInt(rawTotal);
      totalCount =
        asBigInt <= BigInt(Number.MAX_SAFE_INTEGER)
          ? Number(asBigInt)
          : asBigInt.toString();
    }

    if (!includeTotalCount && !includeCursor) {
      return { data };
    }

    const meta: ListQueryMeta = {};
    if (includeTotalCount && totalCount !== undefined) {
      meta.total_count = totalCount;
    }
    if (includeCursor) {
      meta.next_cursor = nextCursor;
    }

    return { data, meta };
  } catch (err) {
    throw mapDatabaseError(err, { table: params.table.name });
  }
}

/**
 * Executes a single-record read by primary key, enforcing read `AccessDecision`,
 * field visibility, and correlated nested relation subqueries.
 * Throws `404 NOT_FOUND` identically when the record is missing or hidden by row policy.
 */
export async function executeGetByIdQuery(
  params: GetByIdQueryParams,
): Promise<Record<string, unknown>> {
  const now = params.now ?? new Date();
  const rootDecision =
    params.accessDecision ??
    (await params.accessGate.authorizeTableAction(
      params.actor,
      params.table.name,
      'read',
      params.db,
    ));

  if (!rootDecision.allowed) {
    throw new AppError('NOT_FOUND');
  }

  if (params.table.primaryKey.length > 1) {
    throw new AppError(
      'BAD_REQUEST',
      `Table "${params.table.name}" has a composite primary key; use list filters instead`,
      { table: params.table.name },
    );
  }

  const pkColumnName = params.table.primaryKey[0];
  if (!pkColumnName) {
    throw new AppError('BAD_REQUEST', 'Table has no primary key', {
      table: params.table.name,
    });
  }
  const pkColSchema = params.table.columns.get(pkColumnName);
  if (!pkColSchema || !isValidPrimaryKeyValue(params.id, pkColSchema)) {
    throw new AppError('NOT_FOUND');
  }

  const rawTree = parseFieldsTree(params.select, params.config.maxNestingDepth);
  const deepRoot = parseIncludeOptions(params.include, params.config, 0);

  const selectionBuildCtx: SelectionBuildContext = {
    schemaRegistry: params.schemaRegistry,
    accessGate: params.accessGate,
    actor: params.actor,
    executor: params.db,
    config: params.config,
    totalLeafFields: 0,
    readDecisionCache: new Map([[params.table.name, Promise.resolve(rootDecision)]]),
  };

  const rootSelection = await resolveSelectionNode(
    params.table,
    rootDecision,
    rawTree,
    deepRoot,
    0,
    selectionBuildCtx,
  );

  const rootAlias = '__root';
  const wherePredicates: Expression<SqlBool>[] = [
    sql<SqlBool>`${sql.id(rootAlias, pkColumnName)} = ${params.id}`,
  ];

  if (rootDecision.rowFilter) {
    const policySql = await compileFilterToSql(rootDecision.rowFilter, params.table, {
      schemaRegistry: params.schemaRegistry,
      accessGate: params.accessGate,
      actor: params.actor,
      executor: params.db,
      alias: rootAlias,
      depth: 0,
      maxDepth: params.config.maxNestingDepth,
      enforceFieldVisibility: false,
      now,
    });
    wherePredicates.push(policySql);
  }

  const sqlGenState: SqlGenState = {
    nextAliasId: 0,
    schemaRegistry: params.schemaRegistry,
    accessGate: params.accessGate,
    actor: params.actor,
    executor: params.db,
    config: params.config,
    now,
  };

  const rootRowJsonSql = await buildSelectionJsonSql(
    rootSelection,
    rootAlias,
    0,
    sqlGenState,
  );

  const rootTableIdent = sql.id(params.table.schemaName, params.table.name);
  const query = sql<{
    __row: Record<string, unknown>;
  }>`SELECT ${rootRowJsonSql} AS ${sql.id('__row')} FROM ${rootTableIdent} AS ${sql.id(rootAlias)} WHERE ${sql.join(
    wherePredicates,
    sql` AND `,
  )} LIMIT 1`;

  let rows: Array<{ __row: Record<string, unknown> }>;
  try {
    const res = await query.execute(params.db);
    rows = res.rows;
  } catch (err) {
    throw mapDatabaseError(err, { table: params.table.name });
  }

  const first = rows[0];
  if (!first) {
    throw new AppError('NOT_FOUND');
  }

  return extractJsonRow(first.__row);
}

/**
 * Executes an aggregate query (`count`, `sum`, `avg`, `min`, `max`) with optional `groupBy`
 * across own scalar columns and `many-to-one` relation paths (e.g. `author.country`),
 * enforcing read permissions and row filters at every level.
 */
export async function executeAggregateQuery(
  params: AggregateQueryParams,
): Promise<AggregateQueryResult> {
  const now = params.now ?? new Date();
  const rootDecision =
    params.accessDecision ??
    (await params.accessGate.authorizeTableAction(
      params.actor,
      params.table.name,
      'read',
      params.db,
    ));

  if (!rootDecision.allowed) {
    throw new AppError('NOT_FOUND');
  }

  if (rootDecision.allowedFields !== '*' && rootDecision.allowedFields.size === 0) {
    throw new AppError('NOT_FOUND');
  }

  if (params.limit !== undefined) {
    if (
      typeof params.limit !== 'number' ||
      !Number.isInteger(params.limit) ||
      params.limit < 0 ||
      params.limit > params.config.maxPageLimit
    ) {
      throw new AppError(
        'LIMIT_EXCEEDED',
        `Aggregate limit must be an integer between 0 and ${params.config.maxPageLimit}`,
        { maxPageLimit: params.config.maxPageLimit },
      );
    }
  }

  if (params.offset !== undefined) {
    if (
      typeof params.offset !== 'number' ||
      !Number.isInteger(params.offset) ||
      params.offset < 0
    ) {
      throw new AppError('BAD_REQUEST', 'Offset must be a non-negative integer');
    }
  }

  const normalizedAgg = parseAggregateSpec(params.aggregate);
  const groupByItems = parseGroupByInput(params.groupBy);
  const effectiveLimit =
    groupByItems.length > 0
      ? (params.limit ??
        Math.min(params.config.defaultPageLimit, params.config.maxPageLimit))
      : params.limit;

  let requestedOutputCount = groupByItems.length;
  for (const fnName of AGGREGATE_FUNCTIONS) {
    requestedOutputCount += normalizedAgg[fnName].length;
  }

  if (requestedOutputCount > params.config.maxColumnsPerRequest) {
    throw new AppError(
      'LIMIT_EXCEEDED',
      `Requested aggregate and groupBy fields (${requestedOutputCount}) exceed maximum of ${params.config.maxColumnsPerRequest}`,
      { maxColumnsPerRequest: params.config.maxColumnsPerRequest },
    );
  }

  const rootAlias = '__root';
  const rootMaskedColCache = new Map<string, Expression<unknown>>();

  const getRootColumnExpr = async (colName: string): Promise<Expression<unknown>> => {
    const cached = rootMaskedColCache.get(colName);
    if (cached) {
      return cached;
    }
    const rawRef = sql.id(rootAlias, colName);
    const expr = columnRequiresRuleMasking(colName, rootDecision, params.actor.isAdmin)
      ? await buildRuleMaskedColumnSql(rawRef, colName, params.table, rootDecision, {
          schemaRegistry: params.schemaRegistry,
          accessGate: params.accessGate,
          actor: params.actor,
          executor: params.db,
          alias: rootAlias,
          depth: 0,
          maxDepth: params.config.maxNestingDepth,
          enforceFieldVisibility: false,
          now,
        })
      : toSafeExpression(rawRef);
    rootMaskedColCache.set(colName, expr);
    return expr;
  };

  // Validate and build aggregate metric expressions
  const aggregateJsonEntries: Array<[string, RawBuilder<unknown>]> = [];
  for (const fnName of AGGREGATE_FUNCTIONS) {
    const fields = normalizedAgg[fnName];
    if (fields.length === 0) {
      continue;
    }

    const fnEntries: Array<[string, RawBuilder<unknown>]> = [];
    for (const fieldName of fields) {
      if (fieldName === '*') {
        if (fnName !== 'count') {
          throw new AppError(
            'BAD_REQUEST',
            `Wildcard "*" is only supported for "count" aggregates`,
          );
        }
        fnEntries.push(['*', sql`count(*)`]);
        continue;
      }

      const col = params.table.columns.get(fieldName);
      if (
        !col ||
        isWriteOnlyColumn(params.table.name, col.name) ||
        (rootDecision.allowedFields !== '*' && !rootDecision.allowedFields.has(col.name))
      ) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown column "${fieldName}" on table "${params.table.name}"`,
          { table: params.table.name, column: fieldName },
        );
      }

      if (fnName === 'sum' || fnName === 'avg') {
        assertNumericColumn(col, fnName, params.table.name);
      } else if (fnName === 'min' || fnName === 'max') {
        assertMinMaxColumn(col, fnName, params.table.name);
      }

      const colExpr = await getRootColumnExpr(col.name);
      fnEntries.push([
        col.name,
        buildAggregateMetricSql(fnName, rootAlias, col, colExpr),
      ]);
    }

    aggregateJsonEntries.push([fnName, buildJsonObjectSql(fnEntries)]);
  }

  // Validate and resolve groupBy expressions (own scalar columns or M2O paths)
  interface JoinClauseSpec {
    alias: string;
    tableIdent: RawBuilder<unknown>;
    onPredicates: Expression<SqlBool>[];
  }

  const m2oJoinsByPath = new Map<string, JoinClauseSpec>();
  const readDecisionCache = new Map<string, Promise<AccessDecision>>([
    [params.table.name, Promise.resolve(rootDecision)],
  ]);
  let nextJoinId = 0;

  const groupByLateralAlias = '__gmask';
  const lateralMaskedProjections: RawBuilder<unknown>[] = [];
  let nextLateralMaskId = 0;

  const groupBySqlRefs: RawBuilder<unknown>[] = [];
  const groupByJsonEntries: Array<[string, RawBuilder<unknown>]> = [];

  for (const groupItem of groupByItems) {
    if (!groupItem.includes('.')) {
      const col = params.table.columns.get(groupItem);
      if (
        !col ||
        isWriteOnlyColumn(params.table.name, col.name) ||
        (rootDecision.allowedFields !== '*' && !rootDecision.allowedFields.has(col.name))
      ) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown column "${groupItem}" on table "${params.table.name}"`,
          { table: params.table.name, column: groupItem },
        );
      }

      if (columnRequiresRuleMasking(col.name, rootDecision, params.actor.isAdmin)) {
        const maskedExpr = await getRootColumnExpr(col.name);
        nextLateralMaskId += 1;
        const maskColName = `__gm_${nextLateralMaskId}`;
        lateralMaskedProjections.push(sql`${maskedExpr} AS ${sql.id(maskColName)}`);
        const maskedColRef = sql.id(groupByLateralAlias, maskColName);
        groupBySqlRefs.push(sql`${maskedColRef}`);
        groupByJsonEntries.push([
          groupItem,
          formatColumnForJsonb(groupByLateralAlias, col, maskedColRef),
        ]);
      } else {
        groupBySqlRefs.push(sql`${sql.id(rootAlias, col.name)}`);
        groupByJsonEntries.push([groupItem, formatColumnForJsonb(rootAlias, col)]);
      }
      continue;
    }

    const segments = groupItem.split('.').map((s) => s.trim());
    if (segments.some((s) => s === '')) {
      throw new AppError('BAD_REQUEST', `Invalid groupBy field path "${groupItem}"`);
    }

    const relationDepth = segments.length - 1;
    if (relationDepth > params.config.maxNestingDepth) {
      throw new AppError(
        'LIMIT_EXCEEDED',
        `groupBy relation depth (${relationDepth}) exceeds maximum of ${params.config.maxNestingDepth}`,
        { maxNestingDepth: params.config.maxNestingDepth },
      );
    }

    let currentTable = params.table;
    let currentAlias = rootAlias;
    let pathPrefix = '';

    for (let hop = 0; hop < relationDepth; hop += 1) {
      const relName = segments[hop];
      if (!relName) {
        throw new AppError('BAD_REQUEST', `Invalid groupBy field path "${groupItem}"`);
      }
      const rel = currentTable.relations.get(relName);
      if (!rel) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown relation "${relName}" on table "${currentTable.name}"`,
          { table: currentTable.name, column: relName },
        );
      }

      if (rel.kind === 'polymorphic') {
        const currentTableDecision = await getOrLoadReadDecision(
          params.accessGate,
          params.actor,
          currentTable.name,
          readDecisionCache,
          params.db,
        );
        if (!canReadPolymorphicColumnsOnSource(currentTable, currentTableDecision, rel)) {
          throw new AppError(
            'UNKNOWN_COLUMN',
            `Unknown relation "${relName}" on table "${currentTable.name}"`,
            { table: currentTable.name, column: relName },
          );
        }

        let anyTargetAllowed = false;
        for (const allowedName of rel.allowedTables) {
          const allowedTbl = params.schemaRegistry.tables.get(allowedName);
          if (!allowedTbl || allowedTbl.primaryKey.length !== 1) {
            continue;
          }
          const allowedDecision = await getOrLoadReadDecision(
            params.accessGate,
            params.actor,
            allowedTbl.name,
            readDecisionCache,
            params.db,
          );
          if (allowedDecision.allowed) {
            anyTargetAllowed = true;
            break;
          }
        }
        if (!anyTargetAllowed) {
          throw new AppError(
            'UNKNOWN_COLUMN',
            `Unknown relation "${relName}" on table "${currentTable.name}"`,
            { table: currentTable.name, column: relName },
          );
        }
        throw new AppError(
          'BAD_REQUEST',
          `groupBy relation "${relName}" on table "${currentTable.name}" must be a many-to-one relation`,
          { table: currentTable.name, relation: relName },
        );
      }

      const targetTable = params.schemaRegistry.tables.get(rel.targetTable);
      if (!targetTable) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown relation "${relName}" on table "${currentTable.name}"`,
          { table: currentTable.name, column: relName },
        );
      }

      const targetDecision = await getOrLoadReadDecision(
        params.accessGate,
        params.actor,
        targetTable.name,
        readDecisionCache,
        params.db,
      );
      if (!targetDecision.allowed) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown relation "${relName}" on table "${currentTable.name}"`,
          { table: currentTable.name, column: relName },
        );
      }

      if (rel.kind === 'many-to-many') {
        const junctionTable = params.schemaRegistry.tables.get(rel.junctionTable);
        if (!junctionTable) {
          throw new AppError(
            'UNKNOWN_COLUMN',
            `Unknown relation "${relName}" on table "${currentTable.name}"`,
            { table: currentTable.name, column: relName },
          );
        }
        const junctionDecision = await getOrLoadReadDecision(
          params.accessGate,
          params.actor,
          junctionTable.name,
          readDecisionCache,
          params.db,
        );
        if (!junctionDecision.allowed) {
          throw new AppError(
            'UNKNOWN_COLUMN',
            `Unknown relation "${relName}" on table "${currentTable.name}"`,
            { table: currentTable.name, column: relName },
          );
        }
      }

      if (rel.kind !== 'many-to-one') {
        throw new AppError(
          'BAD_REQUEST',
          `groupBy relation "${relName}" on table "${currentTable.name}" must be a many-to-one relation`,
          { table: currentTable.name, relation: relName },
        );
      }

      pathPrefix = pathPrefix ? `${pathPrefix}.${relName}` : relName;
      let joinSpec = m2oJoinsByPath.get(pathPrefix);

      if (!joinSpec) {
        nextJoinId += 1;
        const joinAlias = `__grp_${nextJoinId}`;
        const onPredicates: Expression<SqlBool>[] = [
          sql<SqlBool>`${sql.id(joinAlias, rel.targetColumn)} = ${sql.id(currentAlias, rel.sourceColumn)}`,
        ];

        if (targetDecision.rowFilter) {
          const targetPolicySql = await compileFilterToSql(
            targetDecision.rowFilter,
            targetTable,
            {
              schemaRegistry: params.schemaRegistry,
              accessGate: params.accessGate,
              actor: params.actor,
              executor: params.db,
              alias: joinAlias,
              depth: hop + 1,
              maxDepth: params.config.maxNestingDepth,
              enforceFieldVisibility: false,
              now,
            },
          );
          onPredicates.push(targetPolicySql);
        }

        joinSpec = {
          alias: joinAlias,
          tableIdent: sql.id(targetTable.schemaName, targetTable.name),
          onPredicates,
        };
        m2oJoinsByPath.set(pathPrefix, joinSpec);
      }

      currentTable = targetTable;
      currentAlias = joinSpec.alias;
    }

    const leafFieldName = segments[segments.length - 1];
    if (!leafFieldName) {
      throw new AppError('BAD_REQUEST', `Invalid groupBy field path "${groupItem}"`);
    }
    const leafDecision = await getOrLoadReadDecision(
      params.accessGate,
      params.actor,
      currentTable.name,
      readDecisionCache,
      params.db,
    );
    const leafCol = currentTable.columns.get(leafFieldName);

    if (
      !leafCol ||
      isWriteOnlyColumn(currentTable.name, leafCol.name) ||
      (leafDecision.allowedFields !== '*' &&
        !leafDecision.allowedFields.has(leafCol.name))
    ) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${leafFieldName}" on table "${currentTable.name}"`,
        { table: currentTable.name, column: leafFieldName },
      );
    }

    if (columnRequiresRuleMasking(leafCol.name, leafDecision, params.actor.isAdmin)) {
      const maskedLeafExpr = await buildRuleMaskedColumnSql(
        sql.id(currentAlias, leafCol.name),
        leafCol.name,
        currentTable,
        leafDecision,
        {
          schemaRegistry: params.schemaRegistry,
          accessGate: params.accessGate,
          actor: params.actor,
          executor: params.db,
          alias: currentAlias,
          depth: relationDepth,
          maxDepth: params.config.maxNestingDepth,
          enforceFieldVisibility: false,
          now,
        },
      );
      nextLateralMaskId += 1;
      const maskColName = `__gm_${nextLateralMaskId}`;
      lateralMaskedProjections.push(sql`${maskedLeafExpr} AS ${sql.id(maskColName)}`);
      const maskedColRef = sql.id(groupByLateralAlias, maskColName);
      groupBySqlRefs.push(sql`${maskedColRef}`);
      groupByJsonEntries.push([
        groupItem,
        formatColumnForJsonb(groupByLateralAlias, leafCol, maskedColRef),
      ]);
    } else {
      groupBySqlRefs.push(sql`${sql.id(currentAlias, leafCol.name)}`);
      groupByJsonEntries.push([groupItem, formatColumnForJsonb(currentAlias, leafCol)]);
    }
  }

  // Root WHERE filters
  const wherePredicates: Expression<SqlBool>[] = [];
  if (rootDecision.rowFilter) {
    const policySql = await compileFilterToSql(rootDecision.rowFilter, params.table, {
      schemaRegistry: params.schemaRegistry,
      accessGate: params.accessGate,
      actor: params.actor,
      executor: params.db,
      alias: rootAlias,
      depth: 0,
      maxDepth: params.config.maxNestingDepth,
      enforceFieldVisibility: false,
      now,
    });
    wherePredicates.push(policySql);
  }

  const parsedUserFilter = normalizeFilterInput(
    params.filter,
    params.config.maxNestingDepth,
  );
  if (parsedUserFilter) {
    const userFilterSql = await compileFilterToSql(parsedUserFilter, params.table, {
      schemaRegistry: params.schemaRegistry,
      accessGate: params.accessGate,
      actor: params.actor,
      executor: params.db,
      alias: rootAlias,
      depth: 0,
      maxDepth: params.config.maxNestingDepth,
      enforceFieldVisibility: true,
      now,
    });
    wherePredicates.push(userFilterSql);
  }

  if (effectiveLimit === 0) {
    return { data: [] };
  }

  const allJsonEntries: Array<[string, RawBuilder<unknown>]> = [
    ...groupByJsonEntries,
    ...aggregateJsonEntries,
  ];
  const rowJsonSql = buildJsonObjectSql(allJsonEntries);

  const rootTableIdent = sql.id(params.table.schemaName, params.table.name);
  const joinClauses: RawBuilder<unknown>[] = [];
  for (const joinSpec of m2oJoinsByPath.values()) {
    joinClauses.push(
      sql` LEFT JOIN ${joinSpec.tableIdent} AS ${sql.id(joinSpec.alias)} ON ${sql.join(
        joinSpec.onPredicates,
        sql` AND `,
      )}`,
    );
  }

  const joinsSql = joinClauses.length > 0 ? sql.join(joinClauses, sql``) : sql``;
  const lateralSql =
    lateralMaskedProjections.length > 0
      ? sql` CROSS JOIN LATERAL (SELECT ${sql.join(
          lateralMaskedProjections,
          sql`, `,
        )}) AS ${sql.id(groupByLateralAlias)}`
      : sql``;
  const whereSql =
    wherePredicates.length > 0
      ? sql` WHERE ${sql.join(wherePredicates, sql` AND `)}`
      : sql``;
  const groupBySql =
    groupBySqlRefs.length > 0
      ? sql` GROUP BY ${sql.join(groupBySqlRefs, sql`, `)}`
      : sql``;
  const orderBySql =
    groupBySqlRefs.length > 0
      ? sql` ORDER BY ${sql.join(
          groupBySqlRefs.map((ref) => sql`${ref} ASC NULLS LAST`),
          sql`, `,
        )}`
      : sql``;
  const limitSql =
    effectiveLimit !== undefined ? sql` LIMIT ${sql.val(effectiveLimit)}` : sql``;
  const offsetSql =
    params.offset !== undefined && params.offset > 0
      ? sql` OFFSET ${params.offset}`
      : sql``;

  const query = sql<{
    __row: Record<string, unknown>;
  }>`SELECT ${rowJsonSql} AS ${sql.id('__row')} FROM ${rootTableIdent} AS ${sql.id(rootAlias)}${joinsSql}${lateralSql}${whereSql}${groupBySql}${orderBySql}${limitSql}${offsetSql}`;

  try {
    const res = await query.execute(params.db);
    return {
      data: res.rows.map((r) => extractJsonRow(r.__row)),
    };
  } catch (err) {
    throw mapDatabaseError(err, { table: params.table.name });
  }
}

async function resolveSelectionNode(
  table: TableSchema,
  decision: AccessDecision,
  rawTree: RawFieldTree,
  deepNode: ParsedDeepNode | undefined,
  depth: number,
  ctx: SelectionBuildContext,
  allowEmptyForPolymorphicTarget = false,
): Promise<ResolvedSelectionNode> {
  if (depth > ctx.config.maxNestingDepth) {
    throw new AppError(
      'LIMIT_EXCEEDED',
      `Relation nesting depth exceeds maximum of ${ctx.config.maxNestingDepth}`,
      { maxNestingDepth: ctx.config.maxNestingDepth },
    );
  }

  const selectedScalarNames = new Set<string>();
  const scalarColumns: ColumnSchema[] = [];
  const relationRequests = new Map<string, RawFieldTree>();

  const getOrInitRelationRequest = (relName: string): RawFieldTree => {
    let existing = relationRequests.get(relName);
    if (!existing) {
      existing = {
        includeWildcard: false,
        explicitEntries: new Map(),
      };
      relationRequests.set(relName, existing);
    }
    return existing;
  };

  // Expand wildcard first if requested, preserving schema column order
  if (rawTree.includeWildcard) {
    for (const col of table.columns.values()) {
      if (
        isWriteOnlyColumn(table.name, col.name) ||
        (table.name === 'system_settings' && col.name === 'id')
      ) {
        continue;
      }
      if (decision.allowedFields === '*' || decision.allowedFields.has(col.name)) {
        if (!selectedScalarNames.has(col.name)) {
          selectedScalarNames.add(col.name);
          scalarColumns.push(col);
        }
      }
    }
  }

  for (const [entryName, subTree] of rawTree.explicitEntries.entries()) {
    // Support target-qualified polymorphic paths e.g. `subject:posts.title` or `subject:posts`
    if (!table.columns.has(entryName) && !table.relations.has(entryName)) {
      const colonIdx = entryName.indexOf(':');
      if (colonIdx > 0 && colonIdx < entryName.length - 1) {
        const baseRelName = entryName.slice(0, colonIdx);
        const targetQualifier = entryName.slice(colonIdx + 1);
        const polyRel = table.relations.get(baseRelName);
        if (polyRel && polyRel.kind === 'polymorphic') {
          const reqTree = getOrInitRelationRequest(baseRelName);
          if (subTree === null) {
            reqTree.explicitEntries.set(`${targetQualifier}:*`, null);
          } else {
            if (subTree.includeWildcard) {
              reqTree.explicitEntries.set(`${targetQualifier}:*`, null);
            }
            for (const [subKey, subVal] of subTree.explicitEntries.entries()) {
              reqTree.explicitEntries.set(`${targetQualifier}:${subKey}`, subVal);
            }
          }
          continue;
        }
      }
    }

    if (subTree !== null) {
      // Explicit nested path e.g. `author.name` or `comments.*`
      const rel = table.relations.get(entryName);
      if (!rel) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown column "${entryName}" on table "${table.name}"`,
          { table: table.name, column: entryName },
        );
      }
      const existing = relationRequests.get(entryName);
      if (existing) {
        if (subTree.includeWildcard) {
          existing.includeWildcard = true;
        }
        for (const [subKey, subVal] of subTree.explicitEntries.entries()) {
          existing.explicitEntries.set(subKey, subVal);
        }
      } else {
        relationRequests.set(entryName, subTree);
      }
      continue;
    }

    // Leaf name e.g. `title` or shorthand relation `author`
    const col = table.columns.get(entryName);
    if (col) {
      if (
        isWriteOnlyColumn(table.name, col.name) ||
        (table.name === 'system_settings' && col.name === 'id') ||
        (decision.allowedFields !== '*' && !decision.allowedFields.has(col.name))
      ) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown column "${entryName}" on table "${table.name}"`,
          { table: table.name, column: entryName },
        );
      }
      if (!selectedScalarNames.has(col.name)) {
        selectedScalarNames.add(col.name);
        scalarColumns.push(col);
      }
      continue;
    }

    const rel = table.relations.get(entryName);
    if (rel) {
      const existing = relationRequests.get(entryName);
      if (existing) {
        existing.includeWildcard = true;
      } else {
        relationRequests.set(entryName, {
          includeWildcard: true,
          explicitEntries: new Map(),
        });
      }
      continue;
    }

    throw new AppError(
      'UNKNOWN_COLUMN',
      `Unknown column "${entryName}" on table "${table.name}"`,
      { table: table.name, column: entryName },
    );
  }

  ctx.totalLeafFields += scalarColumns.length;
  if (ctx.totalLeafFields > ctx.config.maxColumnsPerRequest) {
    throw new AppError(
      'LIMIT_EXCEEDED',
      `Requested column count (${ctx.totalLeafFields}) exceeds maximum of ${ctx.config.maxColumnsPerRequest}`,
      { maxColumnsPerRequest: ctx.config.maxColumnsPerRequest },
    );
  }

  const relations: ResolvedRelationSelection[] = [];

  for (const [relName, relSubTree] of relationRequests.entries()) {
    const nextDepth = depth + 1;
    if (nextDepth > ctx.config.maxNestingDepth) {
      throw new AppError(
        'LIMIT_EXCEEDED',
        `Relation nesting depth exceeds maximum of ${ctx.config.maxNestingDepth}`,
        { maxNestingDepth: ctx.config.maxNestingDepth },
      );
    }

    const relSchema = table.relations.get(relName);
    if (!relSchema) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${relName}" on table "${table.name}"`,
        { table: table.name, column: relName },
      );
    }

    const childDeep = deepNode?.children.get(relName);

    if (relSchema.kind === 'polymorphic') {
      const polySelection = await resolvePolymorphicRelationSelection(
        table,
        decision,
        relName,
        relSchema,
        relSubTree,
        childDeep,
        nextDepth,
        ctx,
      );
      relations.push(polySelection);
      continue;
    }

    const targetTable = ctx.schemaRegistry.tables.get(relSchema.targetTable);
    if (!targetTable) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${relName}" on table "${table.name}"`,
        { table: table.name, column: relName },
      );
    }

    const targetDecision = await getOrLoadReadDecision(
      ctx.accessGate,
      ctx.actor,
      targetTable.name,
      ctx.readDecisionCache,
      ctx.executor,
    );

    if (!targetDecision.allowed) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${relName}" on table "${table.name}"`,
        { table: table.name, column: relName },
      );
    }

    let junctionTable: TableSchema | undefined;
    let junctionDecision: AccessDecision | undefined;
    if (relSchema.kind === 'many-to-many') {
      junctionTable = ctx.schemaRegistry.tables.get(relSchema.junctionTable);
      if (!junctionTable) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown column "${relName}" on table "${table.name}"`,
          { table: table.name, column: relName },
        );
      }
      junctionDecision = await getOrLoadReadDecision(
        ctx.accessGate,
        ctx.actor,
        junctionTable.name,
        ctx.readDecisionCache,
        ctx.executor,
      );
      if (!junctionDecision.allowed) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown column "${relName}" on table "${table.name}"`,
          { table: table.name, column: relName },
        );
      }
    }

    const targetNode = await resolveSelectionNode(
      targetTable,
      targetDecision,
      relSubTree,
      childDeep,
      nextDepth,
      ctx,
    );

    relations.push({
      kind: 'standard',
      name: relName,
      relation: relSchema,
      targetNode,
      deepNode: childDeep,
      junctionTable,
      junctionDecision,
    });
  }

  if (
    !allowEmptyForPolymorphicTarget &&
    scalarColumns.length === 0 &&
    relations.length === 0
  ) {
    throw new AppError('NOT_FOUND');
  }

  return {
    table,
    decision,
    scalarColumns,
    relations,
  };
}

function tableHasAnyReadableColumn(
  table: TableSchema,
  decision: AccessDecision,
): boolean {
  if (!decision.allowed) {
    return false;
  }
  for (const col of table.columns.values()) {
    if (
      isWriteOnlyColumn(table.name, col.name) ||
      (table.name === 'system_settings' && col.name === 'id')
    ) {
      continue;
    }
    if (decision.allowedFields === '*' || decision.allowedFields.has(col.name)) {
      return true;
    }
  }
  return false;
}

function canReadPolymorphicColumnsOnSource(
  table: TableSchema,
  decision: AccessDecision,
  rel: PolymorphicRelation,
): boolean {
  return (
    decision.allowed &&
    isReadableColumnOnTable(table, decision, rel.typeColumn) &&
    isReadableColumnOnTable(table, decision, rel.keyColumn)
  );
}

async function isRelationReadableOnTable(
  table: TableSchema,
  relName: string,
  ctx: SelectionBuildContext,
): Promise<boolean> {
  const rel = table.relations.get(relName);
  if (!rel) {
    return false;
  }

  if (rel.kind === 'polymorphic') {
    const srcDecision = await getOrLoadReadDecision(
      ctx.accessGate,
      ctx.actor,
      table.name,
      ctx.readDecisionCache,
      ctx.executor,
    );
    if (!canReadPolymorphicColumnsOnSource(table, srcDecision, rel)) {
      return false;
    }

    for (const allowedName of rel.allowedTables) {
      const dst = ctx.schemaRegistry.tables.get(allowedName);
      if (!dst || dst.primaryKey.length !== 1) {
        continue;
      }
      const dstDecision = await getOrLoadReadDecision(
        ctx.accessGate,
        ctx.actor,
        dst.name,
        ctx.readDecisionCache,
        ctx.executor,
      );
      if (tableHasAnyReadableColumn(dst, dstDecision)) {
        return true;
      }
    }
    return false;
  }

  const dst = ctx.schemaRegistry.tables.get(rel.targetTable);
  if (!dst) {
    return false;
  }
  const dstDecision = await getOrLoadReadDecision(
    ctx.accessGate,
    ctx.actor,
    dst.name,
    ctx.readDecisionCache,
    ctx.executor,
  );
  if (!dstDecision.allowed) {
    return false;
  }

  if (rel.kind === 'many-to-many') {
    const junc = ctx.schemaRegistry.tables.get(rel.junctionTable);
    if (!junc) {
      return false;
    }
    const juncDecision = await getOrLoadReadDecision(
      ctx.accessGate,
      ctx.actor,
      junc.name,
      ctx.readDecisionCache,
      ctx.executor,
    );
    if (!juncDecision.allowed) {
      return false;
    }
  }

  return true;
}

function isReadableColumnOnTable(
  table: TableSchema,
  decision: AccessDecision,
  colName: string,
): boolean {
  const col = table.columns.get(colName);
  if (!col || isWriteOnlyColumn(table.name, col.name)) {
    return false;
  }
  return decision.allowedFields === '*' || decision.allowedFields.has(col.name);
}

async function resolvePolymorphicRelationSelection(
  sourceTable: TableSchema,
  sourceDecision: AccessDecision,
  relName: string,
  relSchema: PolymorphicRelation,
  relSubTree: RawFieldTree,
  childDeep: ParsedDeepNode | undefined,
  nextDepth: number,
  ctx: SelectionBuildContext,
): Promise<ResolvedRelationSelection> {
  if (!canReadPolymorphicColumnsOnSource(sourceTable, sourceDecision, relSchema)) {
    throw new AppError(
      'UNKNOWN_COLUMN',
      `Unknown column "${relName}" on table "${sourceTable.name}"`,
      { table: sourceTable.name, column: relName },
    );
  }

  const permittedTargets: Array<{ table: TableSchema; decision: AccessDecision }> = [];

  for (const allowedName of relSchema.allowedTables) {
    const targetTable = ctx.schemaRegistry.tables.get(allowedName);
    if (!targetTable || targetTable.primaryKey.length !== 1) {
      continue;
    }
    const targetDecision = await getOrLoadReadDecision(
      ctx.accessGate,
      ctx.actor,
      targetTable.name,
      ctx.readDecisionCache,
      ctx.executor,
    );
    if (!tableHasAnyReadableColumn(targetTable, targetDecision)) {
      continue;
    }
    permittedTargets.push({ table: targetTable, decision: targetDecision });
  }

  if (permittedTargets.length === 0) {
    throw new AppError(
      'UNKNOWN_COLUMN',
      `Unknown column "${relName}" on table "${sourceTable.name}"`,
      { table: sourceTable.name, column: relName },
    );
  }

  // Validate that every explicit sub-field / target-qualified sub-field matches >= 1 permitted target
  for (const [rawSubKey, subChildTree] of relSubTree.explicitEntries.entries()) {
    if (rawSubKey === '_table' && subChildTree === null) {
      continue;
    }

    const colonIdx = rawSubKey.indexOf(':');
    if (colonIdx > 0 && colonIdx < rawSubKey.length - 1) {
      const qualTargetName = rawSubKey.slice(0, colonIdx);
      const qualFieldName = rawSubKey.slice(colonIdx + 1);
      const matchedTarget = permittedTargets.find(
        (pt) => pt.table.name === qualTargetName,
      );
      if (!matchedTarget) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `Unknown target "${qualTargetName}" on polymorphic relation "${relName}"`,
          { table: sourceTable.name, relation: relName, target: qualTargetName },
        );
      }

      if (
        qualFieldName !== '*' &&
        !(qualFieldName === '_table' && subChildTree === null)
      ) {
        const matchesCol =
          subChildTree === null &&
          isReadableColumnOnTable(
            matchedTarget.table,
            matchedTarget.decision,
            qualFieldName,
          );
        const matchesRel = await isRelationReadableOnTable(
          matchedTarget.table,
          qualFieldName,
          ctx,
        );
        if (!matchesCol && !matchesRel) {
          throw new AppError(
            'UNKNOWN_COLUMN',
            `Unknown column "${qualFieldName}" on target "${qualTargetName}" of polymorphic relation "${relName}"`,
            {
              table: sourceTable.name,
              relation: relName,
              target: qualTargetName,
              column: qualFieldName,
            },
          );
        }
      }
      continue;
    }

    let matchedAny = false;
    for (const pt of permittedTargets) {
      if (
        subChildTree === null &&
        isReadableColumnOnTable(pt.table, pt.decision, rawSubKey)
      ) {
        matchedAny = true;
        break;
      }
      if (await isRelationReadableOnTable(pt.table, rawSubKey, ctx)) {
        matchedAny = true;
        break;
      }
    }

    if (!matchedAny) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${rawSubKey}" on polymorphic relation "${relName}"`,
        { table: sourceTable.name, relation: relName, column: rawSubKey },
      );
    }
  }

  const baseLeafFields = ctx.totalLeafFields;
  let maxBranchLeafFields = baseLeafFields + 1; // +1 for `_table`
  if (maxBranchLeafFields > ctx.config.maxColumnsPerRequest) {
    throw new AppError(
      'LIMIT_EXCEEDED',
      `Requested column count (${maxBranchLeafFields}) exceeds maximum of ${ctx.config.maxColumnsPerRequest}`,
      { maxColumnsPerRequest: ctx.config.maxColumnsPerRequest },
    );
  }

  const targetNodes: ResolvedSelectionNode[] = [];

  for (const { table: ptTable, decision: ptDecision } of permittedTargets) {
    const targetTree: RawFieldTree = {
      includeWildcard: relSubTree.includeWildcard,
      explicitEntries: new Map(),
    };

    for (const [rawSubKey, subChildTree] of relSubTree.explicitEntries.entries()) {
      if (rawSubKey === '_table' && subChildTree === null) {
        continue;
      }

      const colonIdx = rawSubKey.indexOf(':');
      if (colonIdx > 0 && colonIdx < rawSubKey.length - 1) {
        const qualTargetName = rawSubKey.slice(0, colonIdx);
        const qualFieldName = rawSubKey.slice(colonIdx + 1);
        if (qualTargetName !== ptTable.name) {
          continue;
        }
        if (qualFieldName === '*') {
          targetTree.includeWildcard = true;
        } else if (!(qualFieldName === '_table' && subChildTree === null)) {
          targetTree.explicitEntries.set(qualFieldName, subChildTree);
        }
        continue;
      }

      if (
        subChildTree === null &&
        isReadableColumnOnTable(ptTable, ptDecision, rawSubKey)
      ) {
        targetTree.explicitEntries.set(rawSubKey, null);
        continue;
      }

      if (await isRelationReadableOnTable(ptTable, rawSubKey, ctx)) {
        targetTree.explicitEntries.set(rawSubKey, subChildTree);
      }
    }

    // Account for `_table` on this target branch
    ctx.totalLeafFields = baseLeafFields + 1;
    const resolvedTarget = await resolveSelectionNode(
      ptTable,
      ptDecision,
      targetTree,
      childDeep,
      nextDepth,
      ctx,
      true,
    );
    if (ctx.totalLeafFields > maxBranchLeafFields) {
      maxBranchLeafFields = ctx.totalLeafFields;
    }
    targetNodes.push(resolvedTarget);
  }

  ctx.totalLeafFields = maxBranchLeafFields;

  return {
    kind: 'polymorphic',
    name: relName,
    relation: relSchema,
    targets: targetNodes,
    deepNode: childDeep,
  };
}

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

function toSafeExpression<T>(builder: RawBuilder<T>): Expression<T> {
  return new SafeSqlExpression(builder);
}

function ruleGrantsColumn(rule: NormalizedPolicyRule, colName: string): boolean {
  return rule.columns === '*' || rule.columns.has(colName);
}

async function buildSelectionJsonSql(
  node: ResolvedSelectionNode,
  alias: string,
  depth: number,
  state: SqlGenState,
  prependEntries?: ReadonlyArray<readonly [string, Expression<unknown>]>,
): Promise<Expression<Record<string, unknown>>> {
  const entries: Array<[string, Expression<unknown>]> = [];
  if (prependEntries) {
    for (const [k, v] of prependEntries) {
      entries.push([k, v]);
    }
  }
  const rules = node.decision.rules;
  const checkRuleMasking =
    !state.actor.isAdmin && rules !== undefined && rules.length > 1;
  const compiledRuleSubsetCache = new Map<string, Expression<SqlBool>>();

  for (const col of node.scalarColumns) {
    const formattedCol = formatColumnForJsonb(alias, col);

    if (!checkRuleMasking) {
      entries.push([col.name, formattedCol]);
      continue;
    }

    const grantingIndices: number[] = [];
    const grantingRowFilters: Array<FilterNode | null> = [];
    let hasUnrestrictedGrant = false;

    for (let i = 0; i < rules.length; i += 1) {
      const rule = rules[i];
      if (rule && ruleGrantsColumn(rule, col.name)) {
        grantingIndices.push(i);
        grantingRowFilters.push(rule.rowFilter);
        if (rule.rowFilter === null) {
          hasUnrestrictedGrant = true;
        }
      }
    }

    if (hasUnrestrictedGrant || grantingIndices.length === rules.length) {
      entries.push([col.name, formattedCol]);
      continue;
    }

    if (grantingIndices.length === 0) {
      entries.push([col.name, sql`NULL`]);
      continue;
    }

    const subsetKey = grantingIndices.join(',');
    let fieldConditionExpr = compiledRuleSubsetCache.get(subsetKey);

    if (!fieldConditionExpr) {
      const combinedSubsetFilter = combineFiltersWithOr(grantingRowFilters);
      if (!combinedSubsetFilter) {
        entries.push([col.name, formattedCol]);
        continue;
      }

      fieldConditionExpr = await compileFilterToSql(combinedSubsetFilter, node.table, {
        schemaRegistry: state.schemaRegistry,
        accessGate: state.accessGate,
        actor: state.actor,
        executor: state.executor,
        alias,
        depth,
        maxDepth: state.config.maxNestingDepth,
        enforceFieldVisibility: false,
        now: state.now,
      });
      compiledRuleSubsetCache.set(subsetKey, fieldConditionExpr);
    }

    entries.push([
      col.name,
      sql`CASE WHEN ${fieldConditionExpr} THEN ${formattedCol} ELSE NULL END`,
    ]);
  }

  for (const relSel of node.relations) {
    const relExpr = await buildRelationSubquerySql(
      alias,
      node.table,
      node.decision,
      relSel,
      depth + 1,
      state,
    );
    entries.push([relSel.name, relExpr]);
  }

  return toSafeExpression(buildJsonObjectSql(entries));
}

async function buildRelationSubquerySql(
  parentAlias: string,
  parentTable: TableSchema,
  parentDecision: AccessDecision,
  relSel: ResolvedRelationSelection,
  depth: number,
  state: SqlGenState,
): Promise<Expression<unknown>> {
  if (relSel.kind === 'polymorphic') {
    if (relSel.targets.length === 0) {
      return toSafeExpression(sql`NULL`);
    }

    const parentDepth = Math.max(0, depth - 1);
    const typeExpr = columnRequiresRuleMasking(
      relSel.relation.typeColumn,
      parentDecision,
      state.actor.isAdmin,
    )
      ? await buildRuleMaskedColumnSql(
          sql.id(parentAlias, relSel.relation.typeColumn),
          relSel.relation.typeColumn,
          parentTable,
          parentDecision,
          {
            schemaRegistry: state.schemaRegistry,
            accessGate: state.accessGate,
            actor: state.actor,
            executor: state.executor,
            alias: parentAlias,
            depth: parentDepth,
            maxDepth: state.config.maxNestingDepth,
            enforceFieldVisibility: false,
            now: state.now,
          },
        )
      : toSafeExpression(sql.id(parentAlias, relSel.relation.typeColumn));

    const keyExpr = columnRequiresRuleMasking(
      relSel.relation.keyColumn,
      parentDecision,
      state.actor.isAdmin,
    )
      ? await buildRuleMaskedColumnSql(
          sql.id(parentAlias, relSel.relation.keyColumn),
          relSel.relation.keyColumn,
          parentTable,
          parentDecision,
          {
            schemaRegistry: state.schemaRegistry,
            accessGate: state.accessGate,
            actor: state.actor,
            executor: state.executor,
            alias: parentAlias,
            depth: parentDepth,
            maxDepth: state.config.maxNestingDepth,
            enforceFieldVisibility: false,
            now: state.now,
          },
        )
      : toSafeExpression(sql.id(parentAlias, relSel.relation.keyColumn));

    if (relSel.deepNode?.filter) {
      // Validate include.filter across the polymorphic relation's permitted targets once
      const syntheticRelFilter: FilterNode = {
        kind: 'relation',
        relation: relSel.name,
        filter: relSel.deepNode.filter,
      };
      await compileFilterToSql(syntheticRelFilter, parentTable, {
        schemaRegistry: state.schemaRegistry,
        accessGate: state.accessGate,
        actor: state.actor,
        executor: state.executor,
        alias: parentAlias,
        depth: parentDepth,
        maxDepth: state.config.maxNestingDepth,
        enforceFieldVisibility: true,
        now: state.now,
      });
    }

    const whenClauses: RawBuilder<unknown>[] = [];

    for (const targetNode of relSel.targets) {
      state.nextAliasId += 1;
      const relId = state.nextAliasId;
      const relAlias = `__rel_${relId}`;
      const targetTable = targetNode.table;
      const targetDecision = targetNode.decision;
      const targetTableIdent = sql.id(targetTable.schemaName, targetTable.name);

      const nestedJsonSql = await buildSelectionJsonSql(
        targetNode,
        relAlias,
        depth,
        state,
        [['_table', sql`${targetTable.name}::text`]],
      );

      const safeJoinCond = buildSafePolymorphicJoinCondition(
        parentAlias,
        relSel.relation.typeColumn,
        relSel.relation.keyColumn,
        targetTable,
        relAlias,
        typeExpr,
        keyExpr,
      );

      const preds: Expression<SqlBool>[] = [safeJoinCond];

      if (targetDecision.rowFilter) {
        const policySql = await compileFilterToSql(
          targetDecision.rowFilter,
          targetTable,
          {
            schemaRegistry: state.schemaRegistry,
            accessGate: state.accessGate,
            actor: state.actor,
            executor: state.executor,
            alias: relAlias,
            depth,
            maxDepth: state.config.maxNestingDepth,
            enforceFieldVisibility: false,
            now: state.now,
          },
        );
        preds.push(policySql);
      }

      if (relSel.deepNode?.filter) {
        const deepFilterSql = await compileFilterToSql(
          relSel.deepNode.filter,
          targetTable,
          {
            schemaRegistry: state.schemaRegistry,
            accessGate: state.accessGate,
            actor: state.actor,
            executor: state.executor,
            alias: relAlias,
            depth,
            maxDepth: state.config.maxNestingDepth,
            enforceFieldVisibility: true,
            polymorphicTargetTableName: targetTable.name,
            lenientPolymorphicFieldCheck: true,
            now: state.now,
          },
        );
        preds.push(deepFilterSql);
      }

      const subSql = sql`(SELECT ${nestedJsonSql} FROM ${targetTableIdent} AS ${sql.id(relAlias)} WHERE ${sql.join(
        preds,
        sql` AND `,
      )} LIMIT 1)`;

      whenClauses.push(sql`WHEN ${typeExpr} = ${targetTable.name} THEN ${subSql}`);
    }

    return toSafeExpression(sql`(CASE ${sql.join(whenClauses, sql` `)} ELSE NULL END)`);
  }

  state.nextAliasId += 1;
  const relId = state.nextAliasId;
  const relAlias = `__rel_${relId}`;
  const targetTable = relSel.targetNode.table;
  const targetDecision = relSel.targetNode.decision;
  const targetTableIdent = sql.id(targetTable.schemaName, targetTable.name);

  const nestedJsonSql = await buildSelectionJsonSql(
    relSel.targetNode,
    relAlias,
    depth,
    state,
  );

  const filterPredicates: Expression<SqlBool>[] = [];

  if (targetDecision.rowFilter) {
    const policySql = await compileFilterToSql(targetDecision.rowFilter, targetTable, {
      schemaRegistry: state.schemaRegistry,
      accessGate: state.accessGate,
      actor: state.actor,
      executor: state.executor,
      alias: relAlias,
      depth,
      maxDepth: state.config.maxNestingDepth,
      enforceFieldVisibility: false,
      now: state.now,
    });
    filterPredicates.push(policySql);
  }

  if (relSel.deepNode?.filter) {
    const deepFilterSql = await compileFilterToSql(relSel.deepNode.filter, targetTable, {
      schemaRegistry: state.schemaRegistry,
      accessGate: state.accessGate,
      actor: state.actor,
      executor: state.executor,
      alias: relAlias,
      depth,
      maxDepth: state.config.maxNestingDepth,
      enforceFieldVisibility: true,
      now: state.now,
    });
    filterPredicates.push(deepFilterSql);
  }

  if (relSel.relation.kind === 'many-to-one') {
    const joinPred = sql<SqlBool>`${sql.id(relAlias, relSel.relation.targetColumn)} = ${sql.id(parentAlias, relSel.relation.sourceColumn)}`;
    const allPreds = [joinPred, ...filterPredicates];
    return toSafeExpression(
      sql`(SELECT ${nestedJsonSql} FROM ${targetTableIdent} AS ${sql.id(relAlias)} WHERE ${sql.join(
        allPreds,
        sql` AND `,
      )} LIMIT 1)`,
    );
  }

  // O2M or M2M array subquery
  const requestedSort = relSel.deepNode?.sort ?? [];
  validateSortFields(requestedSort, targetTable, targetDecision);
  const effectiveSort = normalizeSortWithTiebreaker(
    requestedSort,
    targetTable.primaryKey,
  );

  const nestedLimit = relSel.deepNode?.limit ?? state.config.maxPageLimit;
  if (nestedLimit === 0) {
    return toSafeExpression(sql`'[]'::jsonb`);
  }

  const nestedSortExpressions = new Map<string, Expression<unknown>>();
  for (const spec of effectiveSort) {
    if (columnRequiresRuleMasking(spec.field, targetDecision, state.actor.isAdmin)) {
      const maskedExpr = await buildRuleMaskedColumnSql(
        sql.id(relAlias, spec.field),
        spec.field,
        targetTable,
        targetDecision,
        {
          schemaRegistry: state.schemaRegistry,
          accessGate: state.accessGate,
          actor: state.actor,
          executor: state.executor,
          alias: relAlias,
          depth,
          maxDepth: state.config.maxNestingDepth,
          enforceFieldVisibility: false,
          now: state.now,
        },
      );
      nestedSortExpressions.set(spec.field, maskedExpr);
    }
  }

  const subWrapperAlias = `__sub_${relId}`;
  const innerSelectCols: RawBuilder<unknown>[] = [
    sql`${nestedJsonSql} AS ${sql.id('__obj')}`,
  ];
  const outerOrderItems: RawBuilder<unknown>[] = [];

  for (const [i, spec] of effectiveSort.entries()) {
    const ordColName = `__ord_${i}`;
    const sortColExpr =
      nestedSortExpressions.get(spec.field) ?? sql.id(relAlias, spec.field);
    innerSelectCols.push(sql`${sortColExpr} AS ${sql.id(ordColName)}`);
    outerOrderItems.push(
      spec.direction === 'asc'
        ? sql`${sql.id(subWrapperAlias, ordColName)} ASC NULLS LAST`
        : sql`${sql.id(subWrapperAlias, ordColName)} DESC NULLS FIRST`,
    );
  }

  const innerOrderBySql =
    effectiveSort.length > 0
      ? sql` ORDER BY ${buildOrderByClause(relAlias, effectiveSort, nestedSortExpressions)}`
      : sql``;
  const innerLimitSql = sql` LIMIT ${sql.val(nestedLimit)}`;

  let innerSubquerySql: RawBuilder<unknown>;

  if (relSel.relation.kind === 'one-to-many') {
    const joinPred = sql<SqlBool>`${sql.id(relAlias, relSel.relation.targetColumn)} = ${sql.id(parentAlias, relSel.relation.sourceColumn)}`;
    const allPreds = [joinPred, ...filterPredicates];
    innerSubquerySql = sql`SELECT ${sql.join(
      innerSelectCols,
      sql`, `,
    )} FROM ${targetTableIdent} AS ${sql.id(relAlias)} WHERE ${sql.join(
      allPreds,
      sql` AND `,
    )}${innerOrderBySql}${innerLimitSql}`;
  } else {
    const junctionTable = relSel.junctionTable;
    const junctionDecision = relSel.junctionDecision;
    if (!junctionTable || !junctionDecision?.allowed) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${relSel.name}" on table "${parentTable.name}"`,
        { table: parentTable.name, column: relSel.name },
      );
    }

    const juncAlias = `__junc_${relId}`;
    const junctionTableIdent = sql.id(junctionTable.schemaName, junctionTable.name);
    const outerJoinPred = sql<SqlBool>`${sql.id(juncAlias, relSel.relation.junctionSourceColumn)} = ${sql.id(parentAlias, relSel.relation.sourceColumn)}`;
    const allPreds: Expression<SqlBool>[] = [outerJoinPred, ...filterPredicates];

    if (junctionDecision.rowFilter) {
      const junctionPolicySql = await compileFilterToSql(
        junctionDecision.rowFilter,
        junctionTable,
        {
          schemaRegistry: state.schemaRegistry,
          accessGate: state.accessGate,
          actor: state.actor,
          executor: state.executor,
          alias: juncAlias,
          depth,
          maxDepth: state.config.maxNestingDepth,
          enforceFieldVisibility: false,
          now: state.now,
        },
      );
      allPreds.push(junctionPolicySql);
    }

    innerSubquerySql = sql`SELECT ${sql.join(
      innerSelectCols,
      sql`, `,
    )} FROM ${junctionTableIdent} AS ${sql.id(juncAlias)} INNER JOIN ${targetTableIdent} AS ${sql.id(relAlias)} ON ${sql.id(relAlias, relSel.relation.targetColumn)} = ${sql.id(juncAlias, relSel.relation.junctionTargetColumn)} WHERE ${sql.join(
      allPreds,
      sql` AND `,
    )}${innerOrderBySql}${innerLimitSql}`;
  }

  const aggExpr =
    outerOrderItems.length > 0
      ? sql`jsonb_agg(${sql.id(subWrapperAlias, '__obj')} ORDER BY ${sql.join(
          outerOrderItems,
          sql`, `,
        )})`
      : sql`jsonb_agg(${sql.id(subWrapperAlias, '__obj')})`;

  return toSafeExpression(
    sql`COALESCE((SELECT ${aggExpr} FROM (${innerSubquerySql}) AS ${sql.id(subWrapperAlias)}), '[]'::jsonb)`,
  );
}

function parseFieldsTree(
  rawFields: string | readonly string[] | undefined,
  maxNestingDepth: number,
): RawFieldTree {
  const root: RawFieldTree = {
    includeWildcard: false,
    explicitEntries: new Map(),
  };

  if (rawFields === undefined) {
    root.includeWildcard = true;
    return root;
  }

  const tokens: string[] = [];
  if (typeof rawFields === 'string') {
    const trimmed = rawFields.trim();
    if (trimmed === '') {
      root.includeWildcard = true;
      return root;
    }
    for (const part of trimmed.split(',')) {
      const item = part.trim();
      if (item === '') {
        throw new AppError('BAD_REQUEST', 'Invalid empty column in select parameter');
      }
      tokens.push(item);
    }
  } else {
    if (rawFields.length === 0) {
      root.includeWildcard = true;
      return root;
    }
    for (const part of rawFields) {
      if (typeof part !== 'string' || part.trim() === '') {
        throw new AppError('BAD_REQUEST', 'Invalid column in select parameter');
      }
      // Support entries that themselves may contain commas
      for (const sub of part.split(',')) {
        const item = sub.trim();
        if (item === '') {
          throw new AppError('BAD_REQUEST', 'Invalid empty column in select parameter');
        }
        tokens.push(item);
      }
    }
  }

  for (const pathToken of tokens) {
    const segments = pathToken.split('.').map((s) => s.trim());
    if (segments.some((s) => s === '')) {
      throw new AppError('BAD_REQUEST', `Malformed field path "${pathToken}"`);
    }

    const depth = segments.length - 1;
    if (depth > maxNestingDepth) {
      throw new AppError(
        'LIMIT_EXCEEDED',
        `Field path "${pathToken}" exceeds maximum nesting depth of ${maxNestingDepth}`,
        { maxNestingDepth, path: pathToken },
      );
    }

    insertFieldPath(root, segments, 0, pathToken);
  }

  return root;
}

function insertFieldPath(
  node: RawFieldTree,
  segments: readonly string[],
  index: number,
  fullPath: string,
): void {
  const segment = segments[index];
  if (segment === undefined) {
    return;
  }
  const isLast = index === segments.length - 1;

  if (segment === '*') {
    if (!isLast) {
      throw new AppError(
        'BAD_REQUEST',
        `Wildcard "*" must be the final segment in field path "${fullPath}"`,
      );
    }
    node.includeWildcard = true;
    return;
  }

  if (isLast) {
    if (!node.explicitEntries.has(segment)) {
      node.explicitEntries.set(segment, null);
    }
    return;
  }

  let child = node.explicitEntries.get(segment);
  if (child === undefined) {
    child = {
      includeWildcard: false,
      explicitEntries: new Map(),
    };
    node.explicitEntries.set(segment, child);
  } else if (child === null) {
    // Previously added as shorthand relation e.g. `author` followed by `author.name`
    child = {
      includeWildcard: true,
      explicitEntries: new Map(),
    };
    node.explicitEntries.set(segment, child);
  }

  insertFieldPath(child, segments, index + 1, fullPath);
}

function parseIncludeOptions(
  rawInclude: Record<string, unknown> | string | null | undefined,
  config: QueryEngineConfig,
  currentDepth: number,
): ParsedDeepNode | undefined {
  if (rawInclude === undefined || rawInclude === null || rawInclude === '') {
    return undefined;
  }

  let obj: unknown = rawInclude;
  if (typeof rawInclude === 'string') {
    try {
      const parsed: unknown = JSON.parse(rawInclude);
      obj = parsed;
    } catch {
      throw new AppError('BAD_REQUEST', 'include parameter must be valid JSON');
    }
  }

  if (!isPlainObject(obj)) {
    throw new AppError('BAD_REQUEST', 'include parameter must be a JSON object');
  }

  return parseIncludeNodeObject(obj, config, currentDepth);
}

function parseIncludeNodeObject(
  obj: Record<string, unknown>,
  config: QueryEngineConfig,
  currentDepth: number,
): ParsedDeepNode {
  const node: ParsedDeepNode = {
    children: new Map(),
  };

  for (const [key, val] of Object.entries(obj)) {
    if (currentDepth === 0 && (key === 'filter' || key === 'sort' || key === 'limit')) {
      throw new AppError(
        'BAD_REQUEST',
        `Include modifier "${key}" must be nested under a relation name`,
      );
    }

    if (currentDepth >= 1 && key === 'sort') {
      if (val !== undefined && val !== null) {
        if (typeof val !== 'string' && !Array.isArray(val)) {
          throw new AppError(
            'BAD_REQUEST',
            'include.sort must be a comma-separated string or array',
          );
        }
        node.sort = parseSortInput(val);
      }
      continue;
    }

    if (currentDepth >= 1 && key === 'limit') {
      if (val !== undefined && val !== null) {
        const parsedLimit =
          typeof val === 'number'
            ? val
            : typeof val === 'string' && /^\d+$/.test(val.trim())
              ? Number.parseInt(val.trim(), 10)
              : NaN;
        if (!Number.isInteger(parsedLimit) || parsedLimit < 0) {
          throw new AppError(
            'BAD_REQUEST',
            'include.limit must be a non-negative integer',
          );
        }
        if (parsedLimit > config.maxPageLimit) {
          throw new AppError(
            'LIMIT_EXCEEDED',
            `include.limit (${parsedLimit}) exceeds maximum of ${config.maxPageLimit}`,
            { maxPageLimit: config.maxPageLimit },
          );
        }
        node.limit = parsedLimit;
      }
      continue;
    }

    if (currentDepth >= 1 && key === 'filter') {
      const remainingDepth = Math.max(0, config.maxNestingDepth - currentDepth);
      node.filter = normalizeFilterInput(val, remainingDepth);
      continue;
    }

    if (key.startsWith('_')) {
      throw new AppError('BAD_REQUEST', `Unknown include modifier "${key}"`);
    }

    const nextDepth = currentDepth + 1;
    if (nextDepth > config.maxNestingDepth) {
      throw new AppError(
        'LIMIT_EXCEEDED',
        `include relation nesting exceeds maximum depth of ${config.maxNestingDepth}`,
        { maxNestingDepth: config.maxNestingDepth },
      );
    }

    if (!isPlainObject(val)) {
      throw new AppError('BAD_REQUEST', `include["${key}"] must be a JSON object`);
    }

    node.children.set(key, parseIncludeNodeObject(val, config, nextDepth));
  }

  return node;
}

function normalizeFilterInput(rawFilter: unknown, maxDepth: number): FilterNode | null {
  if (rawFilter === undefined || rawFilter === null || rawFilter === '') {
    return null;
  }

  if (isFilterNode(rawFilter)) {
    assertFilterAstDepth(rawFilter, 0, maxDepth, 0);
    return rawFilter;
  }

  try {
    return parseFilterInput(rawFilter, { maxDepth });
  } catch (err) {
    if (err instanceof FilterParseError) {
      if (
        err.message.includes('maximum depth') ||
        err.message.includes('maximum logical depth') ||
        err.message.includes('maximum length')
      ) {
        throw new AppError('LIMIT_EXCEEDED', err.message, { path: err.path });
      }
      throw new AppError('INVALID_FILTER', err.message, { path: err.path });
    }
    throw err;
  }
}

function assertFilterAstDepth(
  node: FilterNode,
  relationDepth: number,
  maxDepth: number,
  astDepth: number,
): void {
  if (astDepth > MAX_LOGICAL_AST_DEPTH) {
    throw new AppError(
      'LIMIT_EXCEEDED',
      `Filter expression exceeds maximum logical depth of ${MAX_LOGICAL_AST_DEPTH}`,
      { maxLogicalDepth: MAX_LOGICAL_AST_DEPTH },
    );
  }
  if (relationDepth > maxDepth) {
    throw new AppError(
      'LIMIT_EXCEEDED',
      `Filter nesting exceeds maximum depth of ${maxDepth}`,
      { maxDepth },
    );
  }
  switch (node.kind) {
    case 'logical':
      for (const child of node.children) {
        assertFilterAstDepth(child, relationDepth, maxDepth, astDepth + 1);
      }
      break;
    case 'not':
      assertFilterAstDepth(node.child, relationDepth, maxDepth, astDepth + 1);
      break;
    case 'relation':
      assertFilterAstDepth(node.filter, relationDepth + 1, maxDepth, astDepth + 1);
      break;
    case 'comparison':
      if (
        (node.operator === '_in' || node.operator === '_notIn') &&
        Array.isArray(node.value) &&
        node.value.length > MAX_IN_ARRAY_LENGTH
      ) {
        throw new AppError(
          'LIMIT_EXCEEDED',
          `_in/_notIn array exceeds maximum length of ${MAX_IN_ARRAY_LENGTH}`,
          { maxInLength: MAX_IN_ARRAY_LENGTH },
        );
      }
      break;
  }
}

function canAutoGenerateCursor(
  table: TableSchema,
  effectiveSort: readonly SortSpec[],
  decision: AccessDecision,
  isAdmin: boolean,
): boolean {
  if (table.primaryKey.length === 0 || effectiveSort.length === 0) {
    return false;
  }
  if (table.name === 'system_settings') {
    return false;
  }
  for (const pkCol of table.primaryKey) {
    if (columnRequiresRuleMasking(pkCol, decision, isAdmin)) {
      return false;
    }
  }
  for (const spec of effectiveSort) {
    const col = table.columns.get(spec.field);
    if (
      !col ||
      isWriteOnlyColumn(table.name, col.name) ||
      (decision.allowedFields !== '*' && !decision.allowedFields.has(col.name)) ||
      !isCursorSortableColumn(col)
    ) {
      return false;
    }
  }
  return true;
}

function validateSortFields(
  sort: readonly SortSpec[],
  table: TableSchema,
  decision: AccessDecision,
  isUserSort = false,
): void {
  for (const spec of sort) {
    const col = table.columns.get(spec.field);
    if (
      !col ||
      isWriteOnlyColumn(table.name, col.name) ||
      (isUserSort && table.name === 'system_settings' && col.name === 'id') ||
      (decision.allowedFields !== '*' && !decision.allowedFields.has(col.name))
    ) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${spec.field}" on table "${table.name}"`,
        { table: table.name, column: spec.field },
      );
    }
  }
}

function formatCursorBookmarkColumn(
  alias: string,
  column: ColumnSchema,
  colRefOverride?: Expression<unknown>,
): RawBuilder<unknown> {
  const colRef = colRefOverride ?? sql.id(alias, column.name);

  if (
    column.isLargeInteger ||
    column.udtName === 'int8' ||
    column.dataType === 'bigint' ||
    column.udtName === 'numeric'
  ) {
    return sql`(${colRef})::text`;
  }

  if (
    column.udtName === 'timestamptz' ||
    column.dataType === 'timestamp with time zone'
  ) {
    return sql`to_char(${colRef} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  }

  if (
    column.udtName === 'timestamp' ||
    column.dataType === 'timestamp without time zone'
  ) {
    return sql`to_char(${colRef}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`;
  }

  if (
    column.udtName === 'date' ||
    column.udtName === 'uuid' ||
    column.isEnum ||
    column.dataType === 'USER-DEFINED'
  ) {
    return sql`(${colRef})::text`;
  }

  return sql`${colRef}`;
}

function parseAggregateSpec(
  raw: AggregateSpec | Record<string, unknown> | string,
): Record<AggregateFunctionName, string[]> {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      obj = parsed;
    } catch {
      throw new AppError('BAD_REQUEST', 'aggregate parameter must be valid JSON');
    }
  }

  if (!isPlainObject(obj)) {
    throw new AppError('BAD_REQUEST', 'aggregate parameter must be a JSON object');
  }

  const normalized: Record<AggregateFunctionName, string[]> = {
    count: [],
    sum: [],
    avg: [],
    min: [],
    max: [],
  };

  let totalCount = 0;

  for (const [key, val] of Object.entries(obj)) {
    if (!isAggregateFunctionName(key)) {
      throw new AppError('BAD_REQUEST', `Unsupported aggregate function "${key}"`);
    }

    if (val === undefined || val === null) {
      continue;
    }

    const list: unknown[] =
      typeof val === 'string'
        ? val.split(',').map((s) => s.trim())
        : Array.isArray(val)
          ? val
          : [];

    if (!Array.isArray(val) && typeof val !== 'string') {
      throw new AppError(
        'BAD_REQUEST',
        `Aggregate "${key}" must be an array of field names`,
      );
    }

    const dedup = new Set<string>();
    for (const item of list) {
      if (typeof item !== 'string' || item.trim() === '') {
        throw new AppError(
          'BAD_REQUEST',
          `Aggregate "${key}" contains an invalid field name`,
        );
      }
      const trimmed = item.trim();
      if (!dedup.has(trimmed)) {
        dedup.add(trimmed);
        normalized[key].push(trimmed);
        totalCount += 1;
      }
    }
  }

  if (totalCount === 0) {
    throw new AppError('BAD_REQUEST', 'At least one aggregate metric must be specified');
  }

  return normalized;
}

function parseGroupByInput(raw: readonly string[] | string | undefined): string[] {
  if (!raw) {
    return [];
  }

  const seen = new Set<string>();
  const result: string[] = [];

  const parts = typeof raw === 'string' ? raw.split(',') : raw;
  for (const part of parts) {
    if (typeof part !== 'string') {
      throw new AppError('BAD_REQUEST', 'Invalid groupBy field');
    }
    for (const token of part.split(',')) {
      const trimmed = token.trim();
      if (trimmed !== '' && !seen.has(trimmed)) {
        seen.add(trimmed);
        result.push(trimmed);
      }
    }
  }

  return result;
}

function buildAggregateMetricSql(
  fnName: AggregateFunctionName,
  alias: string,
  column: ColumnSchema,
  colRefOverride?: Expression<unknown>,
): RawBuilder<unknown> {
  const colRef = colRefOverride ?? sql.id(alias, column.name);

  switch (fnName) {
    case 'count':
      return sql`count(${colRef})`;

    case 'sum':
      if (
        column.isLargeInteger ||
        column.udtName === 'int8' ||
        column.dataType === 'bigint'
      ) {
        return sql`(sum(${colRef}))::text`;
      }
      return sql`(sum(${colRef}))::double precision`;

    case 'avg':
      return sql`(avg(${colRef}))::double precision`;

    case 'min':
      return formatAggregatedMinMaxSql('min', colRef, column);

    case 'max':
      return formatAggregatedMinMaxSql('max', colRef, column);
  }
}

function formatAggregatedMinMaxSql(
  fn: 'min' | 'max',
  colRef: Expression<unknown>,
  column: ColumnSchema,
): RawBuilder<unknown> {
  const aggCall = fn === 'min' ? sql`min(${colRef})` : sql`max(${colRef})`;

  if (
    column.isLargeInteger ||
    column.udtName === 'int8' ||
    column.dataType === 'bigint'
  ) {
    return sql`(${aggCall})::text`;
  }

  if (
    column.udtName === 'timestamptz' ||
    column.dataType === 'timestamp with time zone'
  ) {
    return sql`to_char(${aggCall} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  }

  if (
    column.udtName === 'timestamp' ||
    column.dataType === 'timestamp without time zone'
  ) {
    return sql`to_char(${aggCall}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  }

  if (column.isEnum) {
    const textRef = sql`(${colRef})::text`;
    return fn === 'min' ? sql`min(${textRef})` : sql`max(${textRef})`;
  }

  return aggCall;
}

function assertNumericColumn(
  column: ColumnSchema,
  fnName: 'sum' | 'avg',
  tableName: string,
): void {
  const numericUdts = new Set(['int2', 'int4', 'int8', 'float4', 'float8', 'numeric']);
  if (
    column.jsonType !== 'number' &&
    column.jsonType !== 'integer' &&
    !numericUdts.has(column.udtName)
  ) {
    throw new AppError(
      'BAD_REQUEST',
      `Cannot compute "${fnName}" on non-numeric field "${column.name}"`,
      { table: tableName, field: column.name, aggregate: fnName },
    );
  }
}

function assertMinMaxColumn(
  column: ColumnSchema,
  fnName: 'min' | 'max',
  tableName: string,
): void {
  if (NON_MIN_MAX_UDTS.has(column.udtName.toLowerCase())) {
    throw new AppError(
      'BAD_REQUEST',
      `Cannot compute min/max on column "${column.name}" of type "${column.udtName}"`,
      { table: tableName, field: column.name, aggregate: fnName },
    );
  }
}

function getOrLoadReadDecision(
  accessGate: AccessGate,
  actor: RequestActor,
  tableName: string,
  cache: Map<string, Promise<AccessDecision>>,
  executor: KyselyExecutor,
): Promise<AccessDecision> {
  const existing = cache.get(tableName);
  if (existing) {
    return existing;
  }
  const promise = accessGate.authorizeTableAction(actor, tableName, 'read', executor);
  cache.set(tableName, promise);
  return promise;
}

function extractJsonRow(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    const parsed: unknown = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  }
  if (isPlainObject(raw)) {
    return raw;
  }
  return {};
}

function isAggregateFunctionName(value: string): value is AggregateFunctionName {
  return (AGGREGATE_FUNCTIONS as readonly string[]).includes(value);
}

function isFilterNode(value: unknown): value is FilterNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    typeof (value as { kind?: unknown }).kind === 'string'
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
