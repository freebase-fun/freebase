import { parseFilterInput } from '@baas/filters';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  sql,
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  type QueryResult,
} from 'kysely';
import { describe, expect, it } from 'vitest';
import { createAccessGate, type PolicyProvider } from '../access/access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import type { DynamicDatabase } from '../db/database-types.js';
import { AppError } from '../errors/app-error.js';
import type {
  ColumnSchema,
  RelationSchema,
  SchemaRegistry,
  TableSchema,
} from '../schema/schema-types.js';
import {
  buildCursorWhereExpression,
  buildOrderByClause,
  decodeCursor,
  encodeCursor,
  normalizeSortWithTiebreaker,
  parseSortInput,
  type SortSpec,
} from './cursor.js';
import { compileFilterToSql } from './filter-compiler.js';
import {
  buildJsonObjectSql,
  executeAggregateQuery,
  executeGetByIdQuery,
  executeListQuery,
  isValidPrimaryKeyValue,
  type QueryEngineConfig,
} from './query-executor.js';

const TEST_SECRET = 'test-hmac-cursor-secret-key-2026';

const TEST_CONFIG: QueryEngineConfig = {
  cursorSecret: TEST_SECRET,
  defaultPageLimit: 100,
  maxPageLimit: 1000,
  maxNestingDepth: 3,
  maxColumnsPerRequest: 70,
};

const ADMIN_ACTOR: RequestActor = {
  userId: 'admin-1',
  isAdmin: true,
  roleIds: ['admin'],
};

const USER_ACTOR: RequestActor = {
  userId: 'user-42',
  isAdmin: false,
  roleIds: ['member'],
};

function defined<T>(
  value: T | null | undefined,
  message = 'Expected value to be defined',
): T {
  if (value === null || value === undefined) {
    throw new Error(message);
  }
  return value;
}

function createMockDb(
  handler?: (compiled: CompiledQuery) => QueryResult<Record<string, unknown>>,
): { db: Kysely<DynamicDatabase>; queries: CompiledQuery[] } {
  const queries: CompiledQuery[] = [];

  const connection: DatabaseConnection = {
    executeQuery<R>(compiledQuery: CompiledQuery): Promise<QueryResult<R>> {
      queries.push(compiledQuery);
      if (handler) {
        return Promise.resolve(handler(compiledQuery) as unknown as QueryResult<R>);
      }
      return Promise.resolve({ rows: [] });
    },
    streamQuery(): AsyncIterableIterator<never> {
      throw new Error('Streaming not used');
    },
  };

  const driver: Driver = {
    async init() {},
    acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve(connection);
    },
    async beginTransaction() {},
    async commitTransaction() {},
    async rollbackTransaction() {},
    async releaseConnection() {},
    async destroy() {},
  };

  const db = new Kysely<DynamicDatabase>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (k) => new PostgresIntrospector(k),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });

  return { db, queries };
}

function createCompileOnlyDb(): Kysely<DynamicDatabase> {
  return new Kysely<DynamicDatabase>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (k) => new PostgresIntrospector(k),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
}

function makeCol(name: string, overrides: Partial<ColumnSchema> = {}): ColumnSchema {
  return {
    name,
    dataType: 'text',
    udtName: 'text',
    jsonType: 'string',
    isNullable: false,
    hasDefault: false,
    isPrimaryKey: false,
    isEnum: false,
    isLargeInteger: false,
    ...overrides,
  };
}

function makeTable(
  name: string,
  columns: ColumnSchema[],
  relations: RelationSchema[] = [],
  primaryKey = ['id'],
): TableSchema {
  return {
    name,
    schemaName: 'public',
    routePath: `/${name}`,
    routeSlug: name,
    isSystem: false,
    isView: false,
    isInternal: false,
    primaryKey,
    columns: new Map(columns.map((c) => [c.name, c])),
    foreignKeys: [],
    relations: new Map(relations.map((r) => [r.name, r])),
  };
}

function buildBlogRegistry(): {
  registry: SchemaRegistry;
  usersTable: TableSchema;
  postsTable: TableSchema;
  tagsTable: TableSchema;
  postTagsTable: TableSchema;
} {
  const usersTable = makeTable(
    'users',
    [
      makeCol('id', {
        dataType: 'bigint',
        udtName: 'int8',
        jsonType: 'string',
        isPrimaryKey: true,
        isLargeInteger: true,
      }),
      makeCol('name'),
      makeCol('country', { isNullable: true }),
      makeCol('secret_hash'),
      makeCol('is_active', {
        dataType: 'boolean',
        udtName: 'bool',
        jsonType: 'boolean',
      }),
    ],
    [
      {
        kind: 'one-to-many',
        name: 'posts',
        sourceTable: 'users',
        sourceColumn: 'id',
        targetTable: 'posts',
        targetColumn: 'author_id',
      },
    ],
  );

  const postsTable = makeTable(
    'posts',
    [
      makeCol('id', {
        dataType: 'bigint',
        udtName: 'int8',
        jsonType: 'string',
        isPrimaryKey: true,
        isLargeInteger: true,
      }),
      makeCol('title'),
      makeCol('score', {
        dataType: 'integer',
        udtName: 'int4',
        jsonType: 'integer',
        isNullable: true,
      }),
      makeCol('name', { isNullable: true }),
      makeCol('author_id', {
        dataType: 'bigint',
        udtName: 'int8',
        jsonType: 'string',
        isNullable: true,
        isLargeInteger: true,
      }),
      makeCol('owner_id'),
      makeCol('created_at', {
        dataType: 'timestamp with time zone',
        udtName: 'timestamptz',
        jsonType: 'string',
      }),
    ],
    [
      {
        kind: 'many-to-one',
        name: 'author',
        sourceTable: 'posts',
        sourceColumn: 'author_id',
        targetTable: 'users',
        targetColumn: 'id',
      },
      {
        kind: 'many-to-many',
        name: 'tags',
        sourceTable: 'posts',
        sourceColumn: 'id',
        junctionTable: 'post_tags',
        junctionSourceColumn: 'post_id',
        junctionTargetColumn: 'tag_id',
        targetTable: 'tags',
        targetColumn: 'id',
      },
    ],
  );

  const tagsTable = makeTable('tags', [
    makeCol('id', {
      dataType: 'integer',
      udtName: 'int4',
      jsonType: 'integer',
      isPrimaryKey: true,
    }),
    makeCol('label'),
  ]);

  const postTagsTable = makeTable(
    'post_tags',
    [
      makeCol('post_id', {
        dataType: 'bigint',
        udtName: 'int8',
        isPrimaryKey: true,
        isLargeInteger: true,
      }),
      makeCol('tag_id', {
        dataType: 'integer',
        udtName: 'int4',
        isPrimaryKey: true,
      }),
    ],
    [],
    ['post_id', 'tag_id'],
  );

  const tables = new Map<string, TableSchema>([
    ['users', usersTable],
    ['posts', postsTable],
    ['tags', tagsTable],
    ['post_tags', postTagsTable],
  ]);

  const registry: SchemaRegistry = {
    schemaName: 'public',
    tables,
    userRouteMap: tables,
    systemRouteMap: new Map(),
    warnings: [],
    refreshedAt: new Date().toISOString(),
  };

  return { registry, usersTable, postsTable, tagsTable, postTagsTable };
}

/**
 * Evaluates exact Postgres ORDER BY (`ASC NULLS LAST` / `DESC NULLS FIRST`)
 * and evaluates the SQL predicate generated by `buildCursorWhereExpression`
 * to prove page-walking equivalence over arbitrary mixed-direction + nullable datasets.
 */
interface SyntheticRow {
  id: number;
  score: number | null;
  name: string | null;
}

function comparePostgresOrder(
  a: SyntheticRow,
  b: SyntheticRow,
  sort: readonly SortSpec[],
): number {
  for (const spec of sort) {
    const va = a[spec.field as keyof SyntheticRow];
    const vb = b[spec.field as keyof SyntheticRow];
    if (va === vb) {
      continue;
    }

    if (spec.direction === 'asc') {
      // ASC NULLS LAST
      if (va === null) return 1;
      if (vb === null) return -1;
      return va < vb ? -1 : 1;
    } else {
      // DESC NULLS FIRST
      if (va === null) return -1;
      if (vb === null) return 1;
      return va > vb ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Compiles `buildCursorWhereExpression` through Kysely's PostgresQueryCompiler,
 * binds `$1, $2, ...` from `compiled.parameters`, and evaluates the compiled SQL boolean
 * expression directly using exact Postgres three-valued NULL semantics.
 */
function evaluateCompiledPostgresWhere(
  compiled: CompiledQuery,
  row: Record<string, string | number | null>,
  alias: string,
): boolean {
  // Parse recursive boolean SQL grammar produced by PostgresQueryCompiler:
  // Identifiers `"alias"."col"`, params `$1`, `IS NULL`, `IS NOT NULL`, `=`, `<`, `>`, `<=`, `>=`, `AND`, `OR`, parentheses, `false`.
  const tokens = tokenizeCompiledSql(compiled.sql);
  let pos = 0;

  function peek(): string | undefined {
    return tokens[pos];
  }

  function consume(expected?: string): string {
    const tok = tokens[pos];
    if (tok === undefined) {
      throw new Error(`Unexpected end of SQL: ${compiled.sql}`);
    }
    if (expected !== undefined && tok !== expected) {
      throw new Error(
        `Expected "${expected}" but found "${tok}" in SQL: ${compiled.sql}`,
      );
    }
    pos += 1;
    return tok;
  }

  // Three-valued SQL logic: true | false | null (UNKNOWN)
  type SqlTruth = boolean | null;

  function sqlOr(left: SqlTruth, right: SqlTruth): SqlTruth {
    if (left === true || right === true) return true;
    if (left === false && right === false) return false;
    return null;
  }

  function sqlAnd(left: SqlTruth, right: SqlTruth): SqlTruth {
    if (left === false || right === false) return false;
    if (left === true && right === true) return true;
    return null;
  }

  function parseOr(): SqlTruth {
    let left = parseAnd();
    while (peek() === 'OR') {
      consume('OR');
      const right = parseAnd();
      left = sqlOr(left, right);
    }
    return left;
  }

  function parseAnd(): SqlTruth {
    let left = parseAtom();
    while (peek() === 'AND') {
      consume('AND');
      const right = parseAtom();
      left = sqlAnd(left, right);
    }
    return left;
  }

  function parseAtom(): SqlTruth {
    if (peek() === '(') {
      consume('(');
      const inner = parseOr();
      consume(')');
      return inner;
    }

    if (peek() === 'false') {
      consume('false');
      return false;
    }

    if (peek() === 'true') {
      consume('true');
      return true;
    }

    // Column reference `"alias"."col"`
    const colTok = consume();
    const prefix = `"${alias}".`;
    if (!colTok.startsWith(prefix)) {
      throw new Error(`Unexpected column token ${colTok} in ${compiled.sql}`);
    }
    const colName = colTok.slice(prefix.length).replace(/^"|"$/g, '');
    const colVal = row[colName] ?? null;

    if (peek() === 'IS') {
      consume('IS');
      if (peek() === 'NOT') {
        consume('NOT');
        consume('NULL');
        return colVal !== null;
      }
      consume('NULL');
      return colVal === null;
    }

    const op = consume();
    const paramTok = consume();
    if (!paramTok.startsWith('$')) {
      throw new Error(`Expected parameter token, got ${paramTok}`);
    }
    const paramIdx = Number.parseInt(paramTok.slice(1), 10) - 1;
    const paramVal = compiled.parameters[paramIdx] as string | number | null;

    if (colVal === null || paramVal === null) {
      return null; // SQL UNKNOWN
    }

    switch (op) {
      case '=':
        return colVal === paramVal;
      case '<':
        return colVal < paramVal;
      case '<=':
        return colVal <= paramVal;
      case '>':
        return colVal > paramVal;
      case '>=':
        return colVal >= paramVal;
      default:
        throw new Error(`Unsupported operator ${op} in ${compiled.sql}`);
    }
  }

  const result = parseOr();
  if (pos !== tokens.length) {
    throw new Error(`Unparsed trailing SQL at ${tokens[pos]} in ${compiled.sql}`);
  }
  // WHERE treats TRUE as matching, FALSE and UNKNOWN as non-matching
  return result === true;
}

function tokenizeCompiledSql(sqlText: string): string[] {
  const re = /"[^"]+"\."[^"]+"|<=|>=|=|<|>|\(|\)|\$\d+|[A-Za-z_]+/g;
  return sqlText.match(re) ?? [];
}

describe('Cursor & Sort Helpers', () => {
  it('parses sort strings and normalizes deterministic PK tiebreakers', () => {
    const parsed = parseSortInput('-score, name, +score');
    expect(parsed).toEqual([
      { field: 'score', direction: 'desc' },
      { field: 'name', direction: 'asc' },
    ]);

    const withSinglePk = normalizeSortWithTiebreaker(parsed, ['id']);
    expect(withSinglePk).toEqual([
      { field: 'score', direction: 'desc' },
      { field: 'name', direction: 'asc' },
      { field: 'id', direction: 'asc' },
    ]);

    // Preserves explicit descending PK direction when user already sorted by -id
    const explicitDescPk = normalizeSortWithTiebreaker(parseSortInput('-id'), ['id']);
    expect(explicitDescPk).toEqual([{ field: 'id', direction: 'desc' }]);

    // Appends remaining composite PK columns in order
    const composite = normalizeSortWithTiebreaker(parseSortInput('-tag_id'), [
      'post_id',
      'tag_id',
    ]);
    expect(composite).toEqual([
      { field: 'tag_id', direction: 'desc' },
      { field: 'post_id', direction: 'asc' },
    ]);
  });

  it('encodes and verifies HMAC-SHA256 signed cursors and rejects tampering or mismatches', () => {
    const sort: SortSpec[] = [
      { field: 'score', direction: 'desc' },
      { field: 'id', direction: 'asc' },
    ];

    const token = encodeCursor(
      {
        v: 1,
        t: 'posts',
        s: [
          ['score', 'desc'],
          ['id', 'asc'],
        ],
        vals: [null, '9007199254740993'],
      },
      TEST_SECRET,
    );

    const decoded = decodeCursor(token, 'posts', sort, TEST_SECRET);
    expect(decoded.vals).toEqual([null, '9007199254740993']);

    // Tampered signature
    const [rawPB64, rawSB64] = token.split('.');
    const pB64 = defined(rawPB64, 'Expected payload segment');
    const sB64 = defined(rawSB64, 'Expected signature segment');
    const flippedSig = (sB64[0] === 'A' ? 'B' : 'A') + sB64.slice(1);
    expect(() =>
      decodeCursor(`${pB64}.${flippedSig}`, 'posts', sort, TEST_SECRET),
    ).toThrowError(AppError);

    try {
      decodeCursor(`${pB64}.${flippedSig}`, 'posts', sort, TEST_SECRET);
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('INVALID_CURSOR');
      expect((err as AppError).status).toBe(400);
    }

    // Tampered payload
    const forgedPayload = Buffer.from(
      JSON.stringify({
        v: 1,
        t: 'posts',
        s: [
          ['score', 'desc'],
          ['id', 'asc'],
        ],
        vals: [999, '1'],
      }),
    ).toString('base64url');
    expect(() =>
      decodeCursor(`${forgedPayload}.${sB64}`, 'posts', sort, TEST_SECRET),
    ).toThrow(/Invalid, tampered, or mismatched pagination cursor/);

    // Wrong table
    expect(() => decodeCursor(token, 'users', sort, TEST_SECRET)).toThrow(
      /Invalid, tampered, or mismatched pagination cursor/,
    );

    // Mismatched sort order
    expect(() =>
      decodeCursor(
        token,
        'posts',
        [
          { field: 'score', direction: 'asc' },
          { field: 'id', direction: 'asc' },
        ],
        TEST_SECRET,
      ),
    ).toThrow(/Invalid, tampered, or mismatched pagination cursor/);

    // Wrong secret
    expect(() => decodeCursor(token, 'posts', sort, 'wrong-secret')).toThrow(
      /Invalid, tampered, or mismatched pagination cursor/,
    );

    // Malformed strings
    for (const bad of ['', 'no-dot', 'a.b.c', '!.@']) {
      expect(() => decodeCursor(bad, 'posts', sort, TEST_SECRET)).toThrow(AppError);
    }

    // Non-canonical trailing-bit mutation on 43-char base64url HMAC-SHA256 signature
    const b64urlAlphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const lastSigChar = defined(sB64[sB64.length - 1], 'Expected last signature char');
    const lastCharIdx = b64urlAlphabet.indexOf(lastSigChar);
    const mutatedLastChar = defined(
      b64urlAlphabet[lastCharIdx ^ 1],
      'Expected mutated base64url char',
    );
    const nonCanonicalSig = sB64.slice(0, -1) + mutatedLastChar;
    // Confirm Node's Buffer.from(..., 'base64url') decodes to the exact same 32 bytes
    expect(Buffer.from(nonCanonicalSig, 'base64url')).toEqual(
      Buffer.from(sB64, 'base64url'),
    );
    expect(() =>
      decodeCursor(`${pB64}.${nonCanonicalSig}`, 'posts', sort, TEST_SECRET),
    ).toThrow(/Invalid, tampered, or mismatched pagination cursor/);
  });

  it('emits B-tree index-friendly leading hints and binds all cursor values as parameters', () => {
    const db = createCompileOnlyDb();
    const { postsTable } = buildBlogRegistry();

    // DESC on nullable score with non-null cursor value -> exact `<= $1` hint without OR IS NULL!
    const descExpr = buildCursorWhereExpression(
      'p',
      postsTable,
      [
        { field: 'score', direction: 'desc' },
        { field: 'id', direction: 'asc' },
      ],
      [42, '100'],
    );
    const compiledDesc = sql`${descExpr}`.compile(db);
    expect(compiledDesc.sql).toBe(
      `("p"."score" <= $1 AND ("p"."score" < $2 OR ("p"."score" = $3 AND "p"."id" > $4)))`,
    );
    expect(compiledDesc.parameters).toEqual([42, 42, 42, '100']);

    // ASC on non-nullable created_at -> exact `>= $1` range hint!
    const ascNotNullExpr = buildCursorWhereExpression(
      'p',
      postsTable,
      [
        { field: 'created_at', direction: 'asc' },
        { field: 'id', direction: 'asc' },
      ],
      ['2026-11-25T00:00:00.000000Z', '55'],
    );
    const compiledAsc = sql`${ascNotNullExpr}`.compile(db);
    expect(compiledAsc.sql).toBe(
      `("p"."created_at" >= $1 AND ("p"."created_at" > $2 OR ("p"."created_at" = $3 AND "p"."id" > $4)))`,
    );

    // ORDER BY clause matches Postgres default B-tree null order
    const orderCompiled = buildOrderByClause('p', [
      { field: 'score', direction: 'desc' },
      { field: 'name', direction: 'asc' },
      { field: 'id', direction: 'asc' },
    ]).compile(db);
    expect(orderCompiled.sql).toBe(
      `"p"."score" DESC NULLS FIRST, "p"."name" ASC NULLS LAST, "p"."id" ASC NULLS LAST`,
    );
  });

  it('walks mixed-direction nullable datasets page-by-page with zero duplicates and zero skipped rows', () => {
    const db = createCompileOnlyDb();
    const table = makeTable('items', [
      makeCol('id', {
        dataType: 'integer',
        udtName: 'int4',
        jsonType: 'integer',
        isPrimaryKey: true,
        isNullable: false,
      }),
      makeCol('score', {
        dataType: 'integer',
        udtName: 'int4',
        jsonType: 'integer',
        isNullable: true,
      }),
      makeCol('name', {
        dataType: 'text',
        udtName: 'text',
        jsonType: 'string',
        isNullable: true,
      }),
    ]);

    // Dataset covering every combination of ties and NULLs across columns
    const scores: Array<number | null> = [null, 100, 50, 10];
    const names: Array<string | null> = [null, 'ada', 'grace', 'linus'];
    const dataset: SyntheticRow[] = [];
    let nextId = 1;
    for (const s of scores) {
      for (const n of names) {
        // Two rows per (score, name) pair to force tiebreaking on `id`
        dataset.push({ id: nextId++, score: s, name: n });
        dataset.push({ id: nextId++, score: s, name: n });
      }
    }
    expect(dataset.length).toBe(32);

    const sortConfigurations: SortSpec[][] = [
      normalizeSortWithTiebreaker(parseSortInput('-score,name'), ['id']),
      normalizeSortWithTiebreaker(parseSortInput('name,-score'), ['id']),
      normalizeSortWithTiebreaker(parseSortInput('-score,-name,-id'), ['id']),
      normalizeSortWithTiebreaker(parseSortInput('score,name,id'), ['id']),
      normalizeSortWithTiebreaker(parseSortInput('-id'), ['id']),
    ];

    const pageSizes = [1, 2, 3, 5, 7, 16, 32, 50];

    for (const sort of sortConfigurations) {
      const expectedSorted = [...dataset].sort((a, b) =>
        comparePostgresOrder(a, b, sort),
      );

      for (const pageSize of pageSizes) {
        const collected: SyntheticRow[] = [];
        let cursorToken: string | null = null;
        let safetyIterations = 0;
        let hasMorePages = true;

        while (hasMorePages) {
          safetyIterations += 1;
          expect(safetyIterations).toBeLessThanOrEqual(dataset.length + 2);

          let matchingRows = expectedSorted;

          if (cursorToken !== null) {
            const decoded = decodeCursor(cursorToken, table.name, sort, TEST_SECRET);
            const whereExpr = buildCursorWhereExpression('t', table, sort, decoded.vals);
            const compiled = sql`${whereExpr}`.compile(db);

            matchingRows = expectedSorted.filter((row) =>
              evaluateCompiledPostgresWhere(
                compiled,
                { id: row.id, score: row.score, name: row.name },
                't',
              ),
            );
          }

          // Simulate `limit + 1` probe
          const fetched = matchingRows.slice(0, pageSize + 1);
          const hasMore = fetched.length > pageSize;
          const page = hasMore ? fetched.slice(0, pageSize) : fetched;
          collected.push(...page);

          if (!hasMore || page.length === 0) {
            cursorToken = null;
            hasMorePages = false;
          } else {
            const lastRow = defined(page[page.length - 1]);
            cursorToken = encodeCursor(
              {
                v: 1,
                t: table.name,
                s: sort.map((s) => [s.field, s.direction]),
                vals: sort.map((s) => lastRow[s.field as keyof SyntheticRow]),
              },
              TEST_SECRET,
            );
          }
        }

        expect(collected).toEqual(expectedSorted);
      }
    }
  });
});

describe('Filter Compiler & Query Executor', () => {
  it('compiles comparisons, LIKE escaping, $ACTOR_ID, hidden column checks, and M2O/O2M/M2M EXISTS subqueries', async () => {
    const db = createCompileOnlyDb();
    const { registry, postsTable } = buildBlogRegistry();

    const policyProvider: PolicyProvider = {
      getRulesForActor(_actor, tableName) {
        if (tableName === 'posts') {
          return [
            {
              table: 'posts',
              action: 'read',
              // Note: `owner_id` is hidden from client `allowedFields`!
              columns: ['id', 'title', 'score', 'author_id', 'created_at'],
              rowFilter: { owner_id: { _equals: '$ACTOR_ID' } },
            },
          ];
        }
        if (tableName === 'users') {
          return [
            {
              table: 'users',
              action: 'read',
              columns: ['id', 'name', 'country'],
              rowFilter: { is_active: { _equals: true } },
            },
          ];
        }
        if (tableName === 'tags') {
          return [{ table: 'tags', action: 'read', columns: '*' }];
        }
        if (tableName === 'post_tags') {
          return [{ table: 'post_tags', action: 'read', columns: '*' }];
        }
        return [];
      },
    };

    const accessGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider,
    });

    // 1. Policy rowFilter CAN filter on hidden `owner_id` when enforceFieldVisibility is false
    const policyAst = defined(parseFilterInput({ owner_id: { _equals: '$ACTOR_ID' } }));
    const policyExpr = await compileFilterToSql(policyAst, postsTable, {
      schemaRegistry: registry,
      accessGate,
      actor: USER_ACTOR,
      alias: 'p',
    });
    const compiledPolicy = sql`${policyExpr}`.compile(db);
    expect(compiledPolicy.sql).toBe(`"p"."owner_id" = $1`);
    expect(compiledPolicy.parameters).toEqual(['user-42']);

    // 2. Client filter on hidden `owner_id` is rejected with UNKNOWN_COLUMN!
    await expect(
      compileFilterToSql(policyAst, postsTable, {
        schemaRegistry: registry,
        accessGate,
        actor: USER_ACTOR,
        alias: 'p',
        enforceFieldVisibility: true,
      }),
    ).rejects.toMatchObject({ code: 'UNKNOWN_COLUMN', status: 400 });

    // 3. Complex filter with LIKE escaping + M2O + M2M nested relation filters + target rowFilter
    const clientAst = defined(
      parseFilterInput({
        _and: [
          { title: { _containsInsensitive: '100%_real\\test' } },
          { score: { _notEquals: 5 } },
          { author: { name: { _startsWith: 'Ada' } } },
          { tags: { label: { _in: ['ts', 'sql'] } } },
        ],
      }),
    );

    const clientExpr = await compileFilterToSql(clientAst, postsTable, {
      schemaRegistry: registry,
      accessGate,
      actor: USER_ACTOR,
      alias: 'p',
      enforceFieldVisibility: true,
    });
    const compiledClient = sql`${clientExpr}`.compile(db);

    expect(compiledClient.sql).toContain(`ESCAPE '\\'`);
    expect(compiledClient.sql).toContain(`EXISTS (SELECT 1 FROM "public"."users"`);
    expect(compiledClient.sql).toContain(`"is_active" = `);
    expect(compiledClient.sql).toContain(`EXISTS (SELECT 1 FROM "public"."post_tags"`);
    expect(compiledClient.parameters).toEqual([
      '%100\\%\\_real\\\\test%',
      5,
      'Ada%',
      true,
      'ts',
      'sql',
    ]);
  });

  it('chunks wide tables (65 columns) across jsonb_build_object || concatenation to avoid Postgres 100-arg limit', () => {
    const db = createCompileOnlyDb();
    const entries = Array.from(
      { length: 65 },
      (_, idx) => [`col_${idx}`, sql`${sql.id('t', `col_${idx}`)}`] as const,
    );

    const wideJson = buildJsonObjectSql(entries).compile(db);
    expect(wideJson.sql).toContain(' || ');
    expect(wideJson.parameters.length).toBe(65);
  });

  it('executes single-SQL list queries, get-by-id, and M2O aggregates with strict limits and permissions', async () => {
    const { registry, postsTable } = buildBlogRegistry();
    const accessGate = createAccessGate({ bootstrapOpenAccess: true });

    const { db, queries } = createMockDb((compiled) => {
      if (compiled.sql.includes('count(*)')) {
        return { rows: [{ total: '2' }] };
      }
      return {
        rows: [
          {
            __row: {
              id: '9007199254740993',
              title: 'First',
              author: { id: '10', name: 'Ada' },
              tags: [{ id: 1, label: 'db' }],
            },
            __ord_0: '9007199254740993',
          },
          {
            __row: {
              id: '9007199254740994',
              title: 'Second',
              author: null,
              tags: [],
            },
            __ord_0: '9007199254740994',
          },
        ],
      };
    });

    const listRes = await executeListQuery({
      db,
      schemaRegistry: registry,
      accessGate,
      config: TEST_CONFIG,
      actor: ADMIN_ACTOR,
      table: postsTable,
      select: 'id,title,author.id,author.name,tags.id,tags.label',
      include: { tags: { limit: 3, sort: 'label' } },
      limit: 1,
      count: true,
    });

    // Only 2 SQL queries executed: 1 for root + nested M2O + nested M2M, and 1 for total_count!
    expect(queries.length).toBe(2);
    // Verify int8 cast to ::text inside jsonb_build_object
    expect(defined(queries[0]).sql).toContain(`("__root"."id")::text`);
    expect(listRes.data).toHaveLength(1);
    expect(listRes.data[0]?.id).toBe('9007199254740993');
    expect(listRes.meta?.total_count).toBe(2);
    expect(typeof listRes.meta?.next_cursor).toBe('string');

    // Rejects combining offset > 0 and after cursor
    await expect(
      executeListQuery({
        db,
        schemaRegistry: registry,
        accessGate,
        config: TEST_CONFIG,
        actor: ADMIN_ACTOR,
        table: postsTable,
        offset: 10,
        after: defined(listRes.meta?.next_cursor),
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    // Get by ID throws NOT_FOUND when 0 rows match
    const emptyMock = createMockDb(() => ({ rows: [] }));
    await expect(
      executeGetByIdQuery({
        db: emptyMock.db,
        schemaRegistry: registry,
        accessGate,
        config: TEST_CONFIG,
        actor: ADMIN_ACTOR,
        table: postsTable,
        id: '999',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });

    // Aggregate with M2O groupBy `author.country`
    const aggMock = createMockDb(() => ({
      rows: [
        {
          __row: {
            'author.country': 'UK',
            count: { '*': 5 },
            avg: { score: 88.5 },
          },
        },
      ],
    }));

    const aggRes = await executeAggregateQuery({
      db: aggMock.db,
      schemaRegistry: registry,
      accessGate,
      config: TEST_CONFIG,
      actor: ADMIN_ACTOR,
      table: postsTable,
      aggregate: { count: ['*'], avg: ['score'] },
      groupBy: ['author.country'],
    });

    expect(aggMock.queries).toHaveLength(1);
    expect(defined(aggMock.queries[0]).sql).toContain(
      `LEFT JOIN "public"."users" AS "__grp_1"`,
    );
    expect(aggRes.data).toEqual([
      {
        'author.country': 'UK',
        count: { '*': 5 },
        avg: { score: 88.5 },
      },
    ]);
  });

  it('handles empty _in/_notIn, null operators, $NOW, O2M subqueries, final-page null cursor, and request limits', async () => {
    const compileDb = createCompileOnlyDb();
    const { registry, usersTable, postsTable } = buildBlogRegistry();
    const accessGate = createAccessGate({ bootstrapOpenAccess: true });

    const fixedNow = new Date('2026-11-25T15:30:00.000Z');
    const edgeFilterAst = defined(
      parseFilterInput({
        _and: [
          { score: { _in: [] } },
          { title: { _notIn: [] } },
          { author_id: { _equals: null } },
          { name: { _notEquals: null } },
          { score: { _isNull: false } },
          { name: { _isNotNull: false } },
          { created_at: { _lessThanOrEquals: '$NOW' } },
        ],
      }),
    );

    const compiledEdge = sql`${await compileFilterToSql(edgeFilterAst, postsTable, {
      schemaRegistry: registry,
      accessGate,
      actor: ADMIN_ACTOR,
      alias: 'p',
      enforceFieldVisibility: true,
      now: fixedNow,
    })}`.compile(compileDb);

    expect(compiledEdge.sql).toBe(
      `(false AND true AND "p"."author_id" IS NULL AND "p"."name" IS NOT NULL AND "p"."score" IS NOT NULL AND "p"."name" IS NULL AND "p"."created_at" <= $1)`,
    );
    expect(compiledEdge.parameters).toEqual(['2026-11-25T15:30:00.000Z']);

    // O2M correlated jsonb_agg subquery + final page next_cursor === null
    const o2mMock = createMockDb(() => ({
      rows: [
        {
          __row: {
            id: '10',
            name: 'Ada',
            posts: [{ id: '1', title: 'Hello' }],
          },
          __ord_0: '10',
        },
      ],
    }));

    const o2mRes = await executeListQuery({
      db: o2mMock.db,
      schemaRegistry: registry,
      accessGate,
      config: TEST_CONFIG,
      actor: ADMIN_ACTOR,
      table: usersTable,
      select: 'id,name,posts.id,posts.title',
      include: {
        posts: {
          sort: '-created_at',
          limit: 5,
          filter: { score: { _greaterThanOrEquals: 10 } },
        },
      },
      limit: 5,
    });

    const firstO2mSql = defined(o2mMock.queries[0]).sql;
    expect(firstO2mSql).toContain(`COALESCE((SELECT jsonb_agg(`);
    expect(firstO2mSql).toContain(`'[]'::jsonb)`);
    expect(o2mRes.meta?.next_cursor).toBeNull();

    // Enforces maxPageLimit, maxNestingDepth, and maxColumnsPerRequest
    await expect(
      executeListQuery({
        db: o2mMock.db,
        schemaRegistry: registry,
        accessGate,
        config: TEST_CONFIG,
        actor: ADMIN_ACTOR,
        table: usersTable,
        limit: 5000,
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    await expect(
      executeListQuery({
        db: o2mMock.db,
        schemaRegistry: registry,
        accessGate,
        config: TEST_CONFIG,
        actor: usersTable.name === 'users' ? ADMIN_ACTOR : USER_ACTOR,
        table: usersTable,
        select: 'posts.author.posts.author.name',
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    await expect(
      executeListQuery({
        db: o2mMock.db,
        schemaRegistry: registry,
        accessGate,
        config: { ...TEST_CONFIG, maxColumnsPerRequest: 2 },
        actor: ADMIN_ACTOR,
        table: usersTable,
        select: 'id,name,country',
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  });

  it('compiles anonymous $ACTOR_ID to false instead of IS NULL and strips it from _in arrays', async () => {
    const db = createCompileOnlyDb();
    const { registry, postsTable } = buildBlogRegistry();
    const accessGate = createAccessGate({ bootstrapOpenAccess: true });
    const anonActor: RequestActor = { userId: null, isAdmin: false, roleIds: [] };

    for (const op of [
      '_equals',
      '_notEquals',
      '_lessThan',
      '_lessThanOrEquals',
      '_greaterThan',
      '_greaterThanOrEquals',
    ] as const) {
      const ast = defined(parseFilterInput({ owner_id: { [op]: '$ACTOR_ID' } }));
      const expr = await compileFilterToSql(ast, postsTable, {
        schemaRegistry: registry,
        accessGate,
        actor: anonActor,
        executor: db,
        alias: 'p',
      });
      const compiled = sql`${expr}`.compile(db);
      expect(compiled.sql).toBe('false');
      expect(compiled.parameters).toEqual([]);
    }

    const singleInAst = defined(parseFilterInput({ owner_id: { _in: ['$ACTOR_ID'] } }));
    const singleInCompiled = sql`${await compileFilterToSql(singleInAst, postsTable, {
      schemaRegistry: registry,
      accessGate,
      actor: anonActor,
      executor: db,
      alias: 'p',
    })}`.compile(db);
    expect(singleInCompiled.sql).toBe('false');

    const mixedInAst = defined(
      parseFilterInput({
        owner_id: { _in: ['$ACTOR_ID', 'public-id'] },
      }),
    );
    const mixedInCompiled = sql`${await compileFilterToSql(mixedInAst, postsTable, {
      schemaRegistry: registry,
      accessGate,
      actor: anonActor,
      executor: db,
      alias: 'p',
    })}`.compile(db);
    expect(mixedInCompiled.sql).toBe(`"p"."owner_id" IN ($1)`);
    expect(mixedInCompiled.parameters).toEqual(['public-id']);
  });

  it('enforces M2M junction table read permission and rowFilter on reads and filters', async () => {
    const compileDb = createCompileOnlyDb();
    const { registry, postsTable } = buildBlogRegistry();

    const denyJunctionGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor(_actor, tableName) {
          if (tableName === 'posts' || tableName === 'tags') {
            return [{ table: tableName, action: 'read', columns: '*' }];
          }
          // `post_tags` intentionally denied!
          return [];
        },
      },
    });

    const m2mFilterAst = defined(
      parseFilterInput({ tags: { label: { _equals: 'ts' } } }),
    );

    // Client filter throws UNKNOWN_COLUMN when junction table is denied
    await expect(
      compileFilterToSql(m2mFilterAst, postsTable, {
        schemaRegistry: registry,
        accessGate: denyJunctionGate,
        actor: USER_ACTOR,
        executor: compileDb,
        alias: 'p',
        enforceFieldVisibility: true,
      }),
    ).rejects.toMatchObject({ code: 'UNKNOWN_COLUMN' });

    // Internal policy filter evaluates to false when junction table is denied
    const internalDenied = sql`${await compileFilterToSql(m2mFilterAst, postsTable, {
      schemaRegistry: registry,
      accessGate: denyJunctionGate,
      actor: USER_ACTOR,
      executor: compileDb,
      alias: 'p',
      enforceFieldVisibility: false,
    })}`.compile(compileDb);
    expect(internalDenied.sql).toBe('false');

    // Selecting M2M relation throws UNKNOWN_COLUMN when junction table is denied
    const { db } = createMockDb();
    await expect(
      executeListQuery({
        db,
        schemaRegistry: registry,
        accessGate: denyJunctionGate,
        config: TEST_CONFIG,
        actor: USER_ACTOR,
        table: postsTable,
        select: 'id,tags.label',
      }),
    ).rejects.toMatchObject({ code: 'UNKNOWN_COLUMN' });

    // Junction rowFilter is appended to both M2M filter subqueries and M2M selection subqueries
    const filteredJunctionGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor(_actor, tableName) {
          if (tableName === 'posts' || tableName === 'tags') {
            return [{ table: tableName, action: 'read', columns: '*' }];
          }
          if (tableName === 'post_tags') {
            return [
              {
                table: 'post_tags',
                action: 'read',
                columns: '*',
                rowFilter: { tag_id: { _greaterThanOrEquals: 10 } },
              },
            ];
          }
          return [];
        },
      },
    });

    const m2mFilteredSql = sql`${await compileFilterToSql(m2mFilterAst, postsTable, {
      schemaRegistry: registry,
      accessGate: filteredJunctionGate,
      actor: USER_ACTOR,
      executor: compileDb,
      alias: 'p',
      enforceFieldVisibility: true,
    })}`.compile(compileDb);
    expect(m2mFilteredSql.sql).toContain(`"__fjunc_1"."tag_id" >= $2`);

    const listMock = createMockDb();
    await executeListQuery({
      db: listMock.db,
      schemaRegistry: registry,
      accessGate: filteredJunctionGate,
      config: TEST_CONFIG,
      actor: USER_ACTOR,
      table: postsTable,
      select: 'id,tags.label',
      limit: 5,
    });
    expect(defined(listMock.queries[0]).sql).toContain(`"__junc_1"."tag_id" >= $`);
  });

  it('blocks write-only credentials, masks rule-scoped fields, validates PK syntax & min/max types, and propagates executor', async () => {
    const { registry, postsTable } = buildBlogRegistry();
    const systemUsersTable = makeTable('system_users', [
      makeCol('id', {
        dataType: 'uuid',
        udtName: 'uuid',
        jsonType: 'string',
        isPrimaryKey: true,
      }),
      makeCol('email'),
      makeCol('password_hash'),
      makeCol('meta', { dataType: 'jsonb', udtName: 'jsonb', jsonType: 'object' }),
    ]);
    (registry.tables as Map<string, TableSchema>).set('system_users', systemUsersTable);

    const seenExecutors: unknown[] = [];
    const ruleMaskGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor(_actor, tableName, _action, executor) {
          seenExecutors.push(executor);
          if (tableName === 'posts') {
            return [
              {
                table: 'posts',
                action: 'read',
                columns: ['id', 'title'],
                rowFilter: { name: { _equals: 'published' } },
              },
              {
                table: 'posts',
                action: 'read',
                columns: ['id', 'title', 'owner_id'],
                rowFilter: { author_id: { _equals: '$ACTOR_ID' } },
              },
            ];
          }
          return [];
        },
      },
    });

    const maskMock = createMockDb();
    await executeListQuery({
      db: maskMock.db,
      schemaRegistry: registry,
      accessGate: ruleMaskGate,
      config: TEST_CONFIG,
      actor: USER_ACTOR,
      table: postsTable,
      select: '*',
      limit: 5,
    });

    expect(seenExecutors.length).toBeGreaterThan(0);
    expect(seenExecutors.every((ex) => ex === maskMock.db)).toBe(true);
    const maskQuerySql = defined(maskMock.queries[0]).sql;
    expect(maskQuerySql).toContain(`CASE WHEN "__root"."author_id" = `);
    expect(maskQuerySql).toContain(`THEN "__root"."owner_id" ELSE NULL END`);

    // Write-only `password_hash` excluded from `*` even for ADMIN_ACTOR and rejected on explicit reference
    const openGate = createAccessGate({ bootstrapOpenAccess: true });
    const adminMock = createMockDb();
    await executeListQuery({
      db: adminMock.db,
      schemaRegistry: registry,
      accessGate: openGate,
      config: TEST_CONFIG,
      actor: ADMIN_ACTOR,
      table: systemUsersTable,
      select: '*',
      limit: 5,
    });
    expect(defined(adminMock.queries[0]).sql).not.toContain('password_hash');

    await expect(
      executeListQuery({
        db: adminMock.db,
        schemaRegistry: registry,
        accessGate: openGate,
        config: TEST_CONFIG,
        actor: ADMIN_ACTOR,
        table: systemUsersTable,
        select: 'id,password_hash',
      }),
    ).rejects.toMatchObject({ code: 'UNKNOWN_COLUMN' });

    await expect(
      executeListQuery({
        db: adminMock.db,
        schemaRegistry: registry,
        accessGate: openGate,
        config: TEST_CONFIG,
        actor: ADMIN_ACTOR,
        table: systemUsersTable,
        sort: 'password_hash',
      }),
    ).rejects.toMatchObject({ code: 'UNKNOWN_COLUMN' });

    // PK syntax validation before SQL
    const sysUserIdCol = defined(systemUsersTable.columns.get('id'));
    const postIdCol = defined(postsTable.columns.get('id'));
    expect(
      isValidPrimaryKeyValue('550e8400-e29b-41d4-a716-446655440000', sysUserIdCol),
    ).toBe(true);
    expect(isValidPrimaryKeyValue('not-a-uuid', sysUserIdCol)).toBe(false);
    expect(isValidPrimaryKeyValue('abc', postIdCol)).toBe(false);

    const pkMock = createMockDb();
    await expect(
      executeGetByIdQuery({
        db: pkMock.db,
        schemaRegistry: registry,
        accessGate: openGate,
        config: TEST_CONFIG,
        actor: ADMIN_ACTOR,
        table: systemUsersTable,
        id: 'not-a-uuid',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(pkMock.queries).toHaveLength(0);

    // min / max aggregate column type validation
    await expect(
      executeAggregateQuery({
        db: pkMock.db,
        schemaRegistry: registry,
        accessGate: openGate,
        config: TEST_CONFIG,
        actor: ADMIN_ACTOR,
        table: systemUsersTable,
        aggregate: { min: ['id'] },
      }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Cannot compute min/max on column "id" of type "uuid"',
    });

    await expect(
      executeAggregateQuery({
        db: pkMock.db,
        schemaRegistry: registry,
        accessGate: openGate,
        config: TEST_CONFIG,
        actor: ADMIN_ACTOR,
        table: systemUsersTable,
        aggregate: { max: ['meta'] },
      }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Cannot compute min/max on column "meta" of type "jsonb"',
    });
  });

  it('rejects PK-less view cursors, offset=0 + after, hidden PK tiebreakers, and unauthorized O2M groupBy', async () => {
    const { registry, usersTable, postsTable } = buildBlogRegistry();
    const pklessView: TableSchema = {
      ...makeTable('posts_summary_view', [makeCol('title')], [], []),
      isView: true,
    };
    (registry.tables as Map<string, TableSchema>).set(pklessView.name, pklessView);

    const openGate = createAccessGate({ bootstrapOpenAccess: true });
    const mock = createMockDb();

    // 1. PK-less views omit auto-generated next_cursor and reject explicit `after` with 400 BAD_REQUEST
    const pklessRes = await executeListQuery({
      db: mock.db,
      schemaRegistry: registry,
      accessGate: openGate,
      config: TEST_CONFIG,
      actor: ADMIN_ACTOR,
      table: pklessView,
    });
    expect(pklessRes.meta?.next_cursor).toBeUndefined();

    await expect(
      executeListQuery({
        db: mock.db,
        schemaRegistry: registry,
        accessGate: openGate,
        config: TEST_CONFIG,
        actor: ADMIN_ACTOR,
        table: pklessView,
        after: 'any-cursor-token',
      }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      status: 400,
    });

    // 2. Rejects combining offset=0 with after cursor (400 BAD_REQUEST)
    const sampleCursor = encodeCursor(
      {
        v: 1,
        t: 'posts',
        s: [['id', 'asc']],
        vals: ['1'],
      },
      TEST_SECRET,
    );

    await expect(
      executeListQuery({
        db: mock.db,
        schemaRegistry: registry,
        accessGate: openGate,
        config: TEST_CONFIG,
        actor: ADMIN_ACTOR,
        table: postsTable,
        offset: 0,
        after: sampleCursor,
      }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      status: 400,
    });

    // 3. Hidden PK tiebreakers omit auto-generated next_cursor and reject explicit `after` with 400 UNKNOWN_COLUMN
    const hiddenPkGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor(_actor, tableName) {
          if (tableName === 'posts') {
            return [
              {
                table: 'posts',
                action: 'read',
                // `id` PK intentionally excluded from allowedFields
                columns: ['title', 'score'],
              },
            ];
          }
          return [];
        },
      },
    });

    const hiddenPkRes = await executeListQuery({
      db: mock.db,
      schemaRegistry: registry,
      accessGate: hiddenPkGate,
      config: TEST_CONFIG,
      actor: USER_ACTOR,
      table: postsTable,
      select: 'title,score',
      sort: '-score',
    });
    expect(hiddenPkRes.meta?.next_cursor).toBeUndefined();

    await expect(
      executeListQuery({
        db: mock.db,
        schemaRegistry: registry,
        accessGate: hiddenPkGate,
        config: TEST_CONFIG,
        actor: USER_ACTOR,
        table: postsTable,
        select: 'title,score',
        sort: '-score',
        after: sampleCursor,
      }),
    ).rejects.toMatchObject({
      code: 'UNKNOWN_COLUMN',
      status: 400,
    });

    // 4. Aggregate groupBy hides unauthorized O2M relations with 400 UNKNOWN_COLUMN
    const usersOnlyGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor(_actor, tableName) {
          if (tableName === 'users') {
            return [{ table: 'users', action: 'read', columns: '*' }];
          }
          // `posts` O2M target intentionally denied
          return [];
        },
      },
    });

    await expect(
      executeAggregateQuery({
        db: mock.db,
        schemaRegistry: registry,
        accessGate: usersOnlyGate,
        config: TEST_CONFIG,
        actor: USER_ACTOR,
        table: usersTable,
        aggregate: { count: ['*'] },
        groupBy: ['posts.title'],
      }),
    ).rejects.toMatchObject({
      code: 'UNKNOWN_COLUMN',
      status: 400,
    });

    // Authorized actor attempting O2M groupBy gets 400 BAD_REQUEST (not UNKNOWN_COLUMN)
    await expect(
      executeAggregateQuery({
        db: mock.db,
        schemaRegistry: registry,
        accessGate: openGate,
        config: TEST_CONFIG,
        actor: ADMIN_ACTOR,
        table: usersTable,
        aggregate: { count: ['*'] },
        groupBy: ['posts.title'],
      }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      status: 400,
    });
  });

  it('omits auto meta.next_cursor under multi-rule partial PK permissions so ungranted-PK rows are not truncated', async () => {
    const { registry, postsTable } = buildBlogRegistry();

    const partialPkGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor(_actor, tableName) {
          if (tableName === 'posts') {
            return [
              {
                table: 'posts',
                action: 'read',
                columns: ['id', 'title'],
                rowFilter: { name: { _equals: 'subset_x' } },
              },
              {
                table: 'posts',
                action: 'read',
                columns: ['title'],
                rowFilter: { name: { _equals: 'subset_y' } },
              },
            ];
          }
          return [];
        },
      },
    });

    const mock = createMockDb(() => ({
      rows: [
        { __row: { id: '1', title: 'From Rule A' } },
        { __row: { id: null, title: 'From Rule B' } },
      ],
    }));

    const res = await executeListQuery({
      db: mock.db,
      schemaRegistry: registry,
      accessGate: partialPkGate,
      config: TEST_CONFIG,
      actor: USER_ACTOR,
      table: postsTable,
      select: 'id,title',
      limit: 2,
    });

    expect(res.data).toEqual([
      { id: '1', title: 'From Rule A' },
      { id: null, title: 'From Rule B' },
    ]);
    expect(res.meta).toBeUndefined();
    expect(res.meta?.next_cursor).toBeUndefined();
    expect(defined(mock.queries[0]).sql).not.toContain('__ord_0');
  });

  it('suppresses auto meta.next_cursor when offset is explicitly 0', async () => {
    const { registry, postsTable } = buildBlogRegistry();
    const openGate = createAccessGate({ bootstrapOpenAccess: true });

    const mock = createMockDb((compiled) => {
      if (compiled.sql.includes('count(*)')) {
        return { rows: [{ total: '5' }] };
      }
      return {
        rows: [
          { __row: { id: '1', title: 'First' } },
          { __row: { id: '2', title: 'Second' } },
        ],
      };
    });

    const resNoCount = await executeListQuery({
      db: mock.db,
      schemaRegistry: registry,
      accessGate: openGate,
      config: TEST_CONFIG,
      actor: ADMIN_ACTOR,
      table: postsTable,
      select: 'id,title',
      limit: 2,
      offset: 0,
    });

    expect(resNoCount.data).toHaveLength(2);
    expect(resNoCount.meta).toBeUndefined();
    expect(resNoCount.meta?.next_cursor).toBeUndefined();
    expect(defined(mock.queries[0]).sql).not.toContain('__ord_0');

    const resWithCount = await executeListQuery({
      db: mock.db,
      schemaRegistry: registry,
      accessGate: openGate,
      config: TEST_CONFIG,
      actor: ADMIN_ACTOR,
      table: postsTable,
      select: 'id,title',
      limit: 2,
      offset: 0,
      count: true,
    });

    expect(resWithCount.meta).toEqual({ total_count: 5 });
    expect(resWithCount.meta?.next_cursor).toBeUndefined();
  });

  it('rejects legacy underscore include modifiers and top-level include modifiers with 400 BAD_REQUEST', async () => {
    const { registry, usersTable } = buildBlogRegistry();
    const openGate = createAccessGate({ bootstrapOpenAccess: true });
    const mock = createMockDb();

    for (const [modifier, val] of [
      ['_filter', { score: { _equals: 10 } }],
      ['_sort', '-created_at'],
      ['_limit', 5],
    ] as const) {
      await expect(
        executeListQuery({
          db: mock.db,
          schemaRegistry: registry,
          accessGate: openGate,
          config: TEST_CONFIG,
          actor: ADMIN_ACTOR,
          table: usersTable,
          include: { posts: { [modifier]: val } },
        }),
      ).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        status: 400,
        message: `Unknown include modifier "${modifier}"`,
      });
    }

    for (const [modifier, val] of [
      ['filter', {}],
      ['sort', 'id'],
      ['limit', 5],
    ] as const) {
      await expect(
        executeListQuery({
          db: mock.db,
          schemaRegistry: registry,
          accessGate: openGate,
          config: TEST_CONFIG,
          actor: ADMIN_ACTOR,
          table: usersTable,
          include: { [modifier]: val },
        }),
      ).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        status: 400,
        message: `Include modifier "${modifier}" must be nested under a relation name`,
      });
    }

    expect(mock.queries).toHaveLength(0);
  });
});
