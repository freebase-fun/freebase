import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';
import {
  COMPARISON_OPERATORS,
  parseFilterInput,
  type ComparisonOperator,
  type LogicalFilterNode,
} from '../packages/filters/src/index.js';
import {
  SERVER_CONFIG_SPECS,
  type ServerConfigCategory,
  type ServerConfigSpec,
} from '../packages/server/src/config/server-config.js';
import {
  ERROR_CATALOG,
  ERROR_CATALOG_ENTRIES,
} from '../packages/server/src/errors/app-error.js';
import { generateOpenApiDocument } from '../packages/server/src/openapi/openapi-generator.js';
import type { IncludeQueryOptions } from '../packages/server/src/query-engine/query-executor.js';
import {
  FOREIGN_KEY_DELETE_ACTIONS,
  MANAGED_FIELD_TYPES,
  MANAGED_FIELD_TYPE_SPECS,
  type ManagedFieldTypeSpec,
} from '../packages/server/src/schema-manager/ddl-helpers.js';
import type {
  ColumnSchema,
  SchemaRegistry,
  TableSchema,
} from '../packages/server/src/schema/schema-types.js';

type LogicalOperatorKey = LogicalFilterNode['operator'] | '_not';

interface LogicalOperatorDoc {
  readonly syntax: string;
  readonly description: string;
}

interface ComparisonOperatorDoc {
  readonly operandType: string;
  readonly sqlSemantics: string;
  readonly example: string;
  readonly description: string;
}

type IncludeModifierKey = keyof Pick<IncludeQueryOptions, 'filter' | 'sort' | 'limit'>;

interface IncludeModifierDoc {
  readonly modifier: IncludeModifierKey;
  readonly valueType: string;
  readonly example: string;
  readonly description: string;
}

const LOGICAL_OPERATOR_DOCS: Readonly<Record<LogicalOperatorKey, LogicalOperatorDoc>> = {
  _and: {
    syntax: '{ "_and": [ <filter>, <filter>, ... ] }',
    description:
      'Requires every child filter expression in the non-empty array to match (`AND`). Multiple keys in the same filter object also combine with implicit `_and`.',
  },
  _or: {
    syntax: '{ "_or": [ <filter>, <filter>, ... ] }',
    description:
      'Matches when at least one child filter expression in the non-empty array matches (`OR`).',
  },
  _not: {
    syntax: '{ "_not": <filter> }',
    description: 'Negates the nested filter object (`NOT (...)`).',
  },
};

const COMPARISON_OPERATOR_DOCS: Readonly<
  Record<ComparisonOperator, ComparisonOperatorDoc>
> = {
  _equals: {
    operandType: 'scalar | "$USER_ID" | "$NOW"',
    sqlSemantics: '= $1',
    example: '{ "status": { "_equals": "published" } }',
    description:
      'Exact equality comparison. Use `_isNull` rather than `null` to test SQL `NULL`.',
  },
  _notEquals: {
    operandType: 'scalar | "$USER_ID" | "$NOW"',
    sqlSemantics: '<> $1',
    example: '{ "status": { "_notEquals": "archived" } }',
    description: 'Inequality comparison on non-null column values.',
  },
  _lessThan: {
    operandType: 'number | string | "$NOW"',
    sqlSemantics: '< $1',
    example: '{ "views": { "_lessThan": 100 } }',
    description: 'Strictly less than operand.',
  },
  _lessThanOrEquals: {
    operandType: 'number | string | "$NOW"',
    sqlSemantics: '<= $1',
    example: '{ "published_at": { "_lessThanOrEquals": "$NOW" } }',
    description: 'Less than or equal to operand.',
  },
  _greaterThan: {
    operandType: 'number | string | "$NOW"',
    sqlSemantics: '> $1',
    example: '{ "score": { "_greaterThan": 50 } }',
    description: 'Strictly greater than operand.',
  },
  _greaterThanOrEquals: {
    operandType: 'number | string | "$NOW"',
    sqlSemantics: '>= $1',
    example: '{ "created_at": { "_greaterThanOrEquals": "2026-01-01T00:00:00Z" } }',
    description: 'Greater than or equal to operand.',
  },
  _in: {
    operandType: 'array (max 5,000 items)',
    sqlSemantics: 'IN ($1, $2, ...)',
    example: '{ "status": { "_in": ["draft", "published"] } }',
    description:
      'Matches when the column equals any value in the array (an empty array safely evaluates to `FALSE`).',
  },
  _notIn: {
    operandType: 'array (max 5,000 items)',
    sqlSemantics: 'NOT IN ($1, $2, ...)',
    example: '{ "role": { "_notIn": ["banned", "suspended"] } }',
    description:
      'Matches when the column does not match any value in the array (an empty array evaluates to `TRUE`).',
  },
  _isNull: {
    operandType: 'boolean',
    sqlSemantics: 'IS NULL / IS NOT NULL',
    example: '{ "deleted_at": { "_isNull": true } }',
    description:
      'Checks whether the column is `NULL` (`true` -> `IS NULL`, `false` -> `IS NOT NULL`).',
  },
  _isNotNull: {
    operandType: 'boolean',
    sqlSemantics: 'IS NOT NULL / IS NULL',
    example: '{ "published_at": { "_isNotNull": true } }',
    description:
      'Checks whether the column is non-null (`true` -> `IS NOT NULL`, `false` -> `IS NULL`).',
  },
  _contains: {
    operandType: 'string',
    sqlSemantics: "LIKE '%' || escaped($1) || '%' ESCAPE '\\'",
    example: '{ "title": { "_contains": "Postgres" } }',
    description:
      'Case-sensitive substring match with `%`, `_`, and `\\` metacharacters escaped automatically.',
  },
  _notContains: {
    operandType: 'string',
    sqlSemantics: "NOT LIKE '%' || escaped($1) || '%' ESCAPE '\\'",
    example: '{ "title": { "_notContains": "WIP" } }',
    description:
      'Case-sensitive negative substring match with wildcard metacharacters escaped automatically.',
  },
  _containsInsensitive: {
    operandType: 'string',
    sqlSemantics: "ILIKE '%' || escaped($1) || '%' ESCAPE '\\'",
    example: '{ "email": { "_containsInsensitive": "@example.com" } }',
    description:
      'Case-insensitive substring match (`ILIKE`) with wildcard metacharacters escaped automatically.',
  },
  _startsWith: {
    operandType: 'string',
    sqlSemantics: "LIKE escaped($1) || '%' ESCAPE '\\'",
    example: '{ "slug": { "_startsWith": "2026-" } }',
    description: 'Case-sensitive prefix match with wildcard metacharacters escaped.',
  },
  _endsWith: {
    operandType: 'string',
    sqlSemantics: "LIKE '%' || escaped($1) ESCAPE '\\'",
    example: '{ "filename": { "_endsWith": ".pdf" } }',
    description: 'Case-sensitive suffix match with wildcard metacharacters escaped.',
  },
};

const INCLUDE_MODIFIER_DOCS: readonly IncludeModifierDoc[] = [
  {
    modifier: 'filter',
    valueType: 'Filter JSON object',
    example: '{ "comments": { "filter": { "approved": { "_equals": true } } } }',
    description:
      'Applies a scoped filter expression to the nested relation without filtering out parent rows.',
  },
  {
    modifier: 'sort',
    valueType: 'string (comma-separated)',
    example: '{ "comments": { "sort": "-created_at,id" } }',
    description:
      'Orders nested relation records; prefix a column name with `-` for `DESC` ordering.',
  },
  {
    modifier: 'limit',
    valueType: 'integer (0..MAX_PAGE_LIMIT)',
    example: '{ "comments": { "limit": 5 } }',
    description: 'Caps how many nested rows come back per parent row.',
  },
];

const CONFIG_CATEGORY_ORDER: readonly ServerConfigCategory[] = [
  'HTTP Server',
  'PostgreSQL Connection',
  'API Limits & Signed Pagination',
  'Auth, JWT & Bootstrap',
  'Outbound Email',
  'File Storage',
  'WebSockets',
  'Triggers & Automations',
];

const HTTP_METHOD_ORDER = ['get', 'post', 'patch', 'put', 'delete'] as const;

interface ExtractedOperation {
  readonly category: string;
  readonly method: string;
  readonly path: string;
  readonly summary: string;
}

interface ExtractedQueryParam {
  readonly name: string;
  readonly schemaType: string;
  readonly description: string;
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function createSampleSchemaRegistry(): SchemaRegistry {
  const idCol: ColumnSchema = {
    name: 'id',
    dataType: 'bigint',
    udtName: 'int8',
    jsonType: 'string',
    isNullable: false,
    hasDefault: true,
    isPrimaryKey: true,
    isEnum: false,
    isLargeInteger: true,
  };

  const sampleTable: TableSchema = {
    name: 'example_records',
    schemaName: 'public',
    routePath: '/example_records',
    routeSlug: 'example_records',
    isSystem: false,
    isView: false,
    isInternal: false,
    primaryKey: ['id'],
    columns: new Map([['id', idCol]]),
    foreignKeys: [],
    relations: new Map(),
  };

  const fileIdCol: ColumnSchema = {
    name: 'id',
    dataType: 'uuid',
    udtName: 'uuid',
    jsonType: 'string',
    isNullable: false,
    hasDefault: true,
    isPrimaryKey: true,
    isEnum: false,
    isLargeInteger: false,
  };

  const fileTitleCol: ColumnSchema = {
    name: 'title',
    dataType: 'text',
    udtName: 'text',
    jsonType: 'string',
    isNullable: true,
    hasDefault: false,
    isPrimaryKey: false,
    isEnum: false,
    isLargeInteger: false,
  };

  const systemFilesTable: TableSchema = {
    name: 'system_files',
    schemaName: 'public',
    routePath: '/system/files',
    routeSlug: 'files',
    isSystem: true,
    isView: false,
    isInternal: false,
    primaryKey: ['id'],
    columns: new Map([
      ['id', fileIdCol],
      ['title', fileTitleCol],
    ]),
    foreignKeys: [],
    relations: new Map(),
  };

  const tokenNameCol: ColumnSchema = {
    name: 'name',
    dataType: 'text',
    udtName: 'text',
    jsonType: 'string',
    isNullable: false,
    hasDefault: false,
    isPrimaryKey: false,
    isEnum: false,
    isLargeInteger: false,
  };

  const systemApiTokensTable: TableSchema = {
    name: 'system_api_tokens',
    schemaName: 'public',
    routePath: '/system/api_tokens',
    routeSlug: 'api_tokens',
    isSystem: true,
    isView: false,
    isInternal: false,
    primaryKey: ['id'],
    columns: new Map([
      ['id', fileIdCol],
      ['name', tokenNameCol],
    ]),
    foreignKeys: [],
    relations: new Map(),
  };

  const boolIdCol: ColumnSchema = {
    name: 'id',
    dataType: 'boolean',
    udtName: 'bool',
    jsonType: 'boolean',
    isNullable: false,
    hasDefault: true,
    isPrimaryKey: true,
    isEnum: false,
    isLargeInteger: false,
  };

  const wsEnabledCol: ColumnSchema = {
    name: 'websockets_enabled',
    dataType: 'boolean',
    udtName: 'bool',
    jsonType: 'boolean',
    isNullable: false,
    hasDefault: true,
    isPrimaryKey: false,
    isEnum: false,
    isLargeInteger: false,
  };

  const systemSettingsTable: TableSchema = {
    name: 'system_settings',
    schemaName: 'public',
    routePath: '/system/settings',
    routeSlug: 'settings',
    isSystem: true,
    isView: false,
    isInternal: false,
    primaryKey: ['id'],
    columns: new Map([
      ['id', boolIdCol],
      ['websockets_enabled', wsEnabledCol],
    ]),
    foreignKeys: [],
    relations: new Map(),
  };

  const systemTablesTable: TableSchema = {
    name: 'system_tables',
    schemaName: 'public',
    routePath: '/system/tables',
    routeSlug: 'tables',
    isSystem: true,
    isView: false,
    isInternal: false,
    primaryKey: ['id'],
    columns: new Map([
      ['id', fileIdCol],
      ['name', tokenNameCol],
      ['websockets_enabled', wsEnabledCol],
    ]),
    foreignKeys: [],
    relations: new Map(),
  };

  const triggerKindCol: ColumnSchema = {
    name: 'kind',
    dataType: 'text',
    udtName: 'text',
    jsonType: 'string',
    isNullable: false,
    hasDefault: false,
    isPrimaryKey: false,
    isEnum: false,
    isLargeInteger: false,
  };

  const triggerTargetUrlCol: ColumnSchema = {
    name: 'target_url',
    dataType: 'text',
    udtName: 'text',
    jsonType: 'string',
    isNullable: false,
    hasDefault: false,
    isPrimaryKey: false,
    isEnum: false,
    isLargeInteger: false,
  };

  const triggerSigningSecretCol: ColumnSchema = {
    name: 'signing_secret',
    dataType: 'text',
    udtName: 'text',
    jsonType: 'string',
    isNullable: false,
    hasDefault: false,
    isPrimaryKey: false,
    isEnum: false,
    isLargeInteger: false,
  };

  const triggerEnabledCol: ColumnSchema = {
    name: 'enabled',
    dataType: 'boolean',
    udtName: 'bool',
    jsonType: 'boolean',
    isNullable: false,
    hasDefault: true,
    isPrimaryKey: false,
    isEnum: false,
    isLargeInteger: false,
  };

  const systemTriggersTable: TableSchema = {
    name: 'system_triggers',
    schemaName: 'public',
    routePath: '/system/triggers',
    routeSlug: 'triggers',
    isSystem: true,
    isView: false,
    isInternal: false,
    primaryKey: ['id'],
    columns: new Map([
      ['id', fileIdCol],
      ['name', tokenNameCol],
      ['enabled', triggerEnabledCol],
      ['kind', triggerKindCol],
      ['target_url', triggerTargetUrlCol],
      ['signing_secret', triggerSigningSecretCol],
    ]),
    foreignKeys: [],
    relations: new Map(),
  };

  const jobStatusCol: ColumnSchema = {
    name: 'status',
    dataType: 'text',
    udtName: 'text',
    jsonType: 'string',
    isNullable: false,
    hasDefault: true,
    isPrimaryKey: false,
    isEnum: false,
    isLargeInteger: false,
  };

  const systemJobsTable: TableSchema = {
    name: 'system_jobs',
    schemaName: 'public',
    routePath: '/system/jobs',
    routeSlug: 'jobs',
    isSystem: true,
    isView: false,
    isInternal: false,
    primaryKey: ['id'],
    columns: new Map([
      ['id', fileIdCol],
      ['status', jobStatusCol],
    ]),
    foreignKeys: [],
    relations: new Map(),
  };

  const emailToCol: ColumnSchema = {
    name: 'to_address',
    dataType: 'text',
    udtName: 'text',
    jsonType: 'string',
    isNullable: false,
    hasDefault: false,
    isPrimaryKey: false,
    isEnum: false,
    isLargeInteger: false,
  };

  const emailSubjectCol: ColumnSchema = {
    name: 'subject',
    dataType: 'text',
    udtName: 'text',
    jsonType: 'string',
    isNullable: false,
    hasDefault: false,
    isPrimaryKey: false,
    isEnum: false,
    isLargeInteger: false,
  };

  const systemEmailsTable: TableSchema = {
    name: 'system_emails',
    schemaName: 'public',
    routePath: '/system/emails',
    routeSlug: 'emails',
    isSystem: true,
    isView: false,
    isInternal: false,
    primaryKey: ['id'],
    columns: new Map([
      ['id', fileIdCol],
      ['status', jobStatusCol],
      ['to_address', emailToCol],
      ['subject', emailSubjectCol],
    ]),
    foreignKeys: [],
    relations: new Map(),
  };

  return {
    schemaName: 'public',
    tables: new Map([
      ['example_records', sampleTable],
      ['system_files', systemFilesTable],
      ['system_api_tokens', systemApiTokensTable],
      ['system_settings', systemSettingsTable],
      ['system_tables', systemTablesTable],
      ['system_triggers', systemTriggersTable],
      ['system_jobs', systemJobsTable],
      ['system_emails', systemEmailsTable],
    ]),
    userRouteMap: new Map([['example_records', sampleTable]]),
    systemRouteMap: new Map([
      ['files', systemFilesTable],
      ['api_tokens', systemApiTokensTable],
      ['settings', systemSettingsTable],
      ['tables', systemTablesTable],
      ['triggers', systemTriggersTable],
      ['jobs', systemJobsTable],
      ['emails', systemEmailsTable],
    ]),
    warnings: [],
    refreshedAt: '2026-01-01T00:00:00.000Z',
  };
}

function extractOpenApiReferenceData(): {
  systemOperations: ExtractedOperation[];
  collectionQueryParams: ExtractedQueryParam[];
} {
  const doc = generateOpenApiDocument(createSampleSchemaRegistry(), {
    enableSystemTables: true,
  });

  const pathsObj = doc.paths;
  if (typeof pathsObj !== 'object' || pathsObj === null || Array.isArray(pathsObj)) {
    throw new Error('OpenAPI generator did not produce a paths object');
  }

  const pathsRecord = pathsObj as Record<string, unknown>;
  const systemOperations: ExtractedOperation[] = [];

  for (const [routePath, pathItem] of Object.entries(pathsRecord)) {
    if (!routePath.startsWith('/system/')) {
      continue;
    }
    if (typeof pathItem !== 'object' || pathItem === null || Array.isArray(pathItem)) {
      continue;
    }
    const itemRecord = pathItem as Record<string, unknown>;
    for (const method of HTTP_METHOD_ORDER) {
      const opVal = itemRecord[method];
      if (typeof opVal !== 'object' || opVal === null || Array.isArray(opVal)) {
        continue;
      }
      const opRecord = opVal as Record<string, unknown>;
      const tags = Array.isArray(opRecord.tags) ? opRecord.tags : [];
      const firstTag = typeof tags[0] === 'string' ? tags[0] : 'Platform';
      const summary =
        typeof opRecord.summary === 'string' ? opRecord.summary : 'System endpoint';

      systemOperations.push({
        category: firstTag,
        method: method.toUpperCase(),
        path: routePath,
        summary,
      });
    }
  }

  const samplePathItem = pathsRecord['/example_records'];
  if (
    typeof samplePathItem !== 'object' ||
    samplePathItem === null ||
    Array.isArray(samplePathItem)
  ) {
    throw new Error('Expected /example_records path item in sample OpenAPI document');
  }

  const getOp = (samplePathItem as Record<string, unknown>).get;
  if (typeof getOp !== 'object' || getOp === null || Array.isArray(getOp)) {
    throw new Error('Expected GET operation on /example_records in sample OpenAPI');
  }

  const rawParams = (getOp as Record<string, unknown>).parameters;
  if (!Array.isArray(rawParams)) {
    throw new Error('Expected query parameters array on GET /example_records');
  }

  const collectionQueryParams: ExtractedQueryParam[] = rawParams.map((param) => {
    const paramObj = param as Record<string, unknown>;
    const name = typeof paramObj.name === 'string' ? paramObj.name : '';
    const description =
      typeof paramObj.description === 'string' ? paramObj.description : '';
    const schema =
      typeof paramObj.schema === 'object' && paramObj.schema !== null
        ? (paramObj.schema as Record<string, unknown>)
        : {};
    const schemaType = typeof schema.type === 'string' ? schema.type : 'string';
    return { name, schemaType, description };
  });

  return { systemOperations, collectionQueryParams };
}

function verifySourceContracts(): void {
  // 1. Verify logical operators parse cleanly against @freebase-fun/filters AST parser
  const andAst = parseFilterInput({
    _and: [{ id: { _equals: 1 } }, { id: { _notEquals: 2 } }],
  });
  const orAst = parseFilterInput({
    _or: [{ id: { _equals: 1 } }, { id: { _equals: 2 } }],
  });
  const notAst = parseFilterInput({
    _not: { id: { _equals: 1 } },
  });
  if (andAst?.kind !== 'logical' || orAst?.kind !== 'logical' || notAst?.kind !== 'not') {
    throw new Error('Logical operator contract mismatch with @freebase-fun/filters');
  }

  // 2. Verify every ComparisonOperator in @freebase-fun/filters has a non-empty documentation entry
  const comparisonMap = new Map<string, ComparisonOperatorDoc>(
    Object.entries(COMPARISON_OPERATOR_DOCS),
  );
  if (comparisonMap.size !== COMPARISON_OPERATORS.size) {
    throw new Error(
      `Comparison operator count mismatch: @freebase-fun/filters exports ${COMPARISON_OPERATORS.size}, docs script defines ${comparisonMap.size}`,
    );
  }
  for (const op of COMPARISON_OPERATORS) {
    const docEntry = comparisonMap.get(op);
    if (!docEntry || docEntry.description.trim().length === 0) {
      throw new Error(
        `Missing documentation entry for @freebase-fun/filters operator "${op}"`,
      );
    }
  }

  // 3. Verify ManagedFieldType specs match MANAGED_FIELD_TYPES set
  const fieldTypeSpecMap = new Map<string, ManagedFieldTypeSpec>(
    Object.entries(MANAGED_FIELD_TYPE_SPECS),
  );
  if (fieldTypeSpecMap.size !== MANAGED_FIELD_TYPES.size) {
    throw new Error(
      `ManagedFieldType count mismatch: ddl-helpers exports ${MANAGED_FIELD_TYPES.size}, specs define ${fieldTypeSpecMap.size}`,
    );
  }
  for (const fieldType of MANAGED_FIELD_TYPES) {
    if (!fieldTypeSpecMap.has(fieldType)) {
      throw new Error(`Missing ManagedFieldTypeSpec for "${fieldType}"`);
    }
  }

  // 4. Verify ErrorCode catalog entries match ERROR_CATALOG
  const catalogCount = Object.keys(ERROR_CATALOG).length;
  if (ERROR_CATALOG_ENTRIES.length !== catalogCount) {
    throw new Error(
      `Error catalog count mismatch: ERROR_CATALOG has ${catalogCount} codes, ERROR_CATALOG_ENTRIES has ${ERROR_CATALOG_ENTRIES.length}`,
    );
  }
}

export function buildReferenceMarkdown(): string {
  verifySourceContracts();
  const { systemOperations, collectionQueryParams } = extractOpenApiReferenceData();

  const lines: string[] = [];

  lines.push(
    '<!-- AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY. Run "pnpm docs:generate" to regenerate from source. -->',
    '',
    '# API & Configuration Reference',
    '',
    'Complete technical reference for **Freebase**, generated directly from the live TypeScript source code (`@freebase-fun/server` and `@freebase-fun/filters`).',
    '',
    '## Table of Contents',
    '',
    '1. [Interactive API Explorer & OpenAPI](#1-interactive-api-explorer--openapi)',
    '2. [Filter Operators & Server Placeholders](#2-filter-operators--server-placeholders)',
    '3. [Schema Builder Column Types & Relationship Actions](#3-schema-builder-column-types--relationship-actions)',
    '4. [Environment Variables](#4-environment-variables)',
    '5. [Error Codes](#5-error-codes)',
    '',
    '---',
    '',
    '## 1. Interactive API Explorer & OpenAPI',
    '',
    'Every running server instance exposes both a live, permission-scoped OpenAPI 3.1.0 specification and a self-hosted MIT Scalar interactive API explorer:',
    '',
    '- **`GET /system/docs`** — Self-hosted Scalar interactive API UI (`text/html; charset=utf-8`). Serves the local `@scalar/api-reference` standalone bundle from **`GET /system/docs/scalar.js`** with **zero** external CDN links, **zero** external proxy URLs (`proxyUrl` omitted so browser requests execute directly against your server), and telemetry disabled (`telemetry: false`). Includes a built-in Bearer token bar (accepting short-lived JWTs, `freebase_...` API tokens, or external OIDC / SSO tokens) that re-fetches `/system/openapi.json` with `Authorization: Bearer <token>` (revealing caller-scoped tables and admin routes) and pre-populates `bearerAuth` for interactive Try-It requests.',
    '- **`GET /system/openapi.json`** — Live OpenAPI 3.1.0 JSON document (`application/json`) generated from the introspected PostgreSQL catalog and filtered through `AccessGate` for the requesting caller. Unpermitted tables, views, columns, nested write relations, and administrative system routes are omitted automatically.',
    '- Both endpoints are gated by the `openapi` system action (`AccessGate.authorizeSystemAction(actor, "openapi")`) and return `404 NOT_FOUND` when concealed by policy.',
    '',
    '### Built-in `/system/*` Endpoints',
    '',
    '| Category | Method | Path | Summary |',
    '| --- | --- | --- | --- |',
  );

  for (const op of systemOperations) {
    lines.push(
      `| ${escapeCell(op.category)} | \`${escapeCell(op.method)}\` | \`${escapeCell(op.path)}\` | ${escapeCell(op.summary)} |`,
    );
  }

  lines.push(
    '',
    '> **Asset helper route:** `GET /system/docs/scalar.js` serves the cached local `@scalar/api-reference` browser bundle (`application/javascript; charset=utf-8`) under the same `openapi` permission check as `GET /system/docs`.',
    '',
    '### Dynamic Table & View CRUD Route Patterns',
    '',
    'Every non-internal PostgreSQL table and view in `DATABASE_SCHEMA` is automatically mounted as REST endpoints:',
    '',
    '| Target | Method | Path Pattern | Description |',
    '| --- | --- | --- | --- |',
    '| User table | `GET` | `/:table` | List rows (pagination, filtering, sorting, nested relational reads) or run grouped aggregations (`aggregate` / `groupBy`). |',
    '| User table | `POST` | `/:table` | Create a record (supports transactional nested M2O, O2M, and M2M writes). Returns `201 Created`. |',
    '| User table | `DELETE` | `/:table?filter=...` | Bulk-delete rows matching a required non-empty JSON `filter` expression. Returns `{ data, meta: { deleted_count } }`. |',
    '| User table (single-column PK) | `GET` | `/:table/:id` | Fetch one record by primary key with optional `select` and `include` nested projections. |',
    '| User table (single-column PK) | `PATCH` | `/:table/:id` | Partially update a record (and optional nested relations) in a single transaction. |',
    '| User table (single-column PK) | `DELETE` | `/:table/:id` | Delete a single record by primary key and return the permitted deleted projection. |',
    '| PostgreSQL view | `GET` | `/:view`, `/:view/:id` | Read-only collection and single-row queries (`POST`, `PATCH`, and `DELETE` return `403 READ_ONLY_VIEW`). |',
    '| Exposed system table | `GET`, `POST`, `PATCH`, `DELETE` | `/system/:slug`, `/system/:slug/:id` | Same CRUD contract for exposed `system_*` tables (such as `/system/users`, `/system/roles`, `/system/policies`, `/system/user_roles`, `/system/files`, `/system/api_tokens`, `/system/triggers`, `/system/jobs`, `/system/emails`) when `ENABLE_SYSTEM_TABLES=true` (`system_files` creates go through `POST /system/files/upload`; `system_api_tokens` creates go through `POST /system/api_tokens`; `system_jobs` rows are created only by triggers and retried via `POST /system/jobs/:id/retry`; `system_emails` rows are queued via `POST /system/emails/send`). Internal tables (`system_sessions`, `system_password_resets`, `system_identities`, `system_auth_codes`, `system_relations`) are never exposed. |',
    '',
    '### Collection Query Parameters (`GET /:table` & `GET /system/:slug`)',
    '',
    '| Parameter | Type | Description |',
    '| --- | --- | --- |',
  );

  for (const param of collectionQueryParams) {
    lines.push(
      `| \`${escapeCell(param.name)}\` | \`${escapeCell(param.schemaType)}\` | ${escapeCell(param.description)} |`,
    );
  }

  lines.push(
    '',
    '---',
    '',
    '## 2. Filter Operators & Server Placeholders',
    '',
    'The JSON filter AST (`@freebase-fun/filters`) is shared identically across REST `filter` / `include.<rel>.filter` query parameters, collection `DELETE ?filter=...` guards, `/system/batch` filter deletes, and `system_policies` row/check rules.',
    '',
    '### Logical Operators',
    '',
    '| Operator | Syntax | Description |',
    '| --- | --- | --- |',
  );

  const logicalKeys: readonly LogicalOperatorKey[] = ['_and', '_or', '_not'];
  for (const key of logicalKeys) {
    const entry = LOGICAL_OPERATOR_DOCS[key];
    lines.push(
      `| \`${escapeCell(key)}\` | \`${escapeCell(entry.syntax)}\` | ${escapeCell(entry.description)} |`,
    );
  }

  lines.push(
    '',
    '### Comparison Operators',
    '',
    '| Operator | Operand Type | SQL Semantics | Example | Description |',
    '| --- | --- | --- | --- | --- |',
  );

  for (const op of COMPARISON_OPERATORS) {
    const entry = COMPARISON_OPERATOR_DOCS[op];
    lines.push(
      `| \`${escapeCell(op)}\` | \`${escapeCell(entry.operandType)}\` | \`${escapeCell(entry.sqlSemantics)}\` | \`${escapeCell(entry.example)}\` | ${escapeCell(entry.description)} |`,
    );
  }

  lines.push(
    '',
    '### Relational & Polymorphic Filtering',
    '',
    '- **Standard relations (`many-to-one`, `one-to-many`, `many-to-many`):** Nest a filter object under the relation name (for example, `{ "author": { "name": { "_equals": "Ada" } } }`). Compiled into permission-enforced `EXISTS (...)` subqueries up to `MAX_NESTING_DEPTH`.',
    '- **Polymorphic relations (`polymorphic`):** Filter across allowed target tables or narrow by target table using the reserved `_table` discriminator key (for example, `{ "subject": { "_table": { "_equals": "posts" }, "title": { "_containsInsensitive": "launch" } } }`).',
    '',
    '### Server-Side Filter Placeholders',
    '',
    '| Placeholder | Resolved Value | Anonymous / Edge Behavior |',
    '| --- | --- | --- |',
    '| `$USER_ID` | Authenticated `actor.userId` bound as a SQL parameter (`$1`). | Never interpolated into SQL text. When the caller is unauthenticated (`userId === null`), scalar comparisons safely evaluate to `FALSE` (never matching `IS NULL` rows) and `$USER_ID` entries are stripped from `_in` / `_notIn` arrays. |',
    '| `$NOW` | Server UTC timestamp (`new Date().toISOString()`) bound as a SQL parameter (`$1`). | Evaluated consistently across the query execution so date/timestamp comparisons remain deterministic. |',
    '',
    '### `include` Nested Relation Modifiers',
    '',
    'Pass a JSON object in `?include=...` keyed by relation name to filter, sort, or cap nested records (modifiers can also be nested inside deeper child relations):',
    '',
    '| Modifier | Type | Example | Description |',
    '| --- | --- | --- | --- |',
  );

  for (const mod of INCLUDE_MODIFIER_DOCS) {
    lines.push(
      `| \`${escapeCell(mod.modifier)}\` | \`${escapeCell(mod.valueType)}\` | \`${escapeCell(mod.example)}\` | ${escapeCell(mod.description)} |`,
    );
  }

  lines.push(
    '',
    '---',
    '',
    '## 3. Schema Builder Column Types & Relationship Actions',
    '',
    'Runtime DDL endpoints under `/system/schema/*` execute inside serialized transactions, validate all identifiers against `/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/`, and automatically refresh the live `SchemaRegistry` and OpenAPI document upon commit.',
    '',
    '### Managed Column Types',
    '',
    '| Column Type | PostgreSQL DDL Type | JSON / OpenAPI Type | Special `defaultValue` Tokens | Description |',
    '| --- | --- | --- | --- | --- |',
  );

  for (const fieldType of MANAGED_FIELD_TYPES) {
    const spec = MANAGED_FIELD_TYPE_SPECS[fieldType];
    const defaultsCell =
      spec.specialDefaults.length > 0
        ? spec.specialDefaults.map((token) => `\`${token}\``).join(', ')
        : '—';
    lines.push(
      `| \`${escapeCell(spec.type)}\` | \`${escapeCell(spec.postgresType)}\` | \`${escapeCell(spec.jsonType)}\` | ${defaultsCell} | ${escapeCell(spec.description)} |`,
    );
  }

  lines.push(
    '',
    '### Table Primary Key & Timestamp Options (`POST /system/schema/tables`)',
    '',
    '- **`primaryKey: "bigint"` (default):** Creates `id BIGSERIAL PRIMARY KEY` (returned as a JSON string to preserve 64-bit integer precision).',
    '- **`primaryKey: "uuid"`:** Creates `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`.',
    '- **`timestamps: true` (default `true`):** Appends `created_at TIMESTAMPTZ NOT NULL DEFAULT now()` and `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`.',
    '',
    '### Relationship Kinds (`POST /system/schema/relationships`)',
    '',
    '| Kind | Required Payload Fields | Database Objects Created |',
    '| --- | --- | --- |',
    '| `many-to-one` | `kind`, `sourceTable`, `sourceColumn`, `targetTable` (optional: `targetColumn`, `nullable`, `onDelete`) | Adds `sourceColumn` (if not already present) with matching target type, `FOREIGN KEY` constraint, and covering B-tree index; exposes both M2O on `sourceTable` and reverse O2M on `targetTable`. |',
    '| `many-to-many` | `kind`, `sourceTable`, `targetTable` (optional: `junctionTable`, `sourceColumn`, `targetColumn`) | Creates the junction table with composite primary key, cascading foreign keys to both tables, and reverse covering index; exposes M2M relation on both tables. |',
    '| `polymorphic` | `kind`, `name`, `sourceTable`, `allowedTables` (optional: `typeColumn`, `keyColumn`, `nullable`) | Adds `<name>_table` (`TEXT` + `CHECK` constraint for `allowedTables`), `<name>_id` (`TEXT`), composite index, and registers polymorphic metadata in `system_relations`. |',
    '',
    '### Foreign Key `onDelete` Actions',
    '',
    '| Action | PostgreSQL Clause | Accepted on Create (`onDelete`) | Behavior |',
    '| --- | --- | --- | --- |',
  );

  for (const fkAction of FOREIGN_KEY_DELETE_ACTIONS) {
    const acceptedLabel = fkAction.creatableViaApi ? 'Yes' : 'Introspection only';
    lines.push(
      `| \`${escapeCell(fkAction.action)}\` | \`ON DELETE ${escapeCell(fkAction.postgresSql)}\` | ${acceptedLabel} | ${escapeCell(fkAction.description)} |`,
    );
  }

  lines.push(
    '',
    '---',
    '',
    '## 4. Environment Variables',
    '',
    `All **${SERVER_CONFIG_SPECS.length}** configuration variables loaded by \`loadServerConfig()\` in \`packages/server/src/config/server-config.ts\` are listed below. Setting \`NODE_ENV=production\` activates strict startup checks rejecting missing, short (< 32 chars), or default placeholder secrets.`,
  );

  const specsByCategory = new Map<ServerConfigCategory, ServerConfigSpec[]>();
  for (const category of CONFIG_CATEGORY_ORDER) {
    specsByCategory.set(category, []);
  }
  for (const spec of SERVER_CONFIG_SPECS) {
    const bucket = specsByCategory.get(spec.category);
    if (bucket) {
      bucket.push(spec);
    }
  }

  for (const category of CONFIG_CATEGORY_ORDER) {
    const entries = specsByCategory.get(category) ?? [];
    if (entries.length === 0) {
      continue;
    }
    lines.push(
      '',
      `### ${category}`,
      '',
      '| Variable | Default | Production Requirement | Description |',
      '| --- | --- | --- | --- |',
    );
    for (const spec of entries) {
      lines.push(
        `| \`${escapeCell(spec.envVar)}\` | \`${escapeCell(spec.defaultValue)}\` | ${escapeCell(spec.productionRequirement)} | ${escapeCell(spec.description)} |`,
      );
    }
  }

  lines.push(
    '',
    '---',
    '',
    '## 5. Error Codes',
    '',
    'Every error response uses a consistent JSON envelope:',
    '',
    '```json',
    '{',
    '  "error": {',
    '    "code": "VALIDATION_ERROR",',
    '    "message": "Column \\"title\\" cannot be null",',
    '    "details": {',
    '      "column": "title"',
    '    }',
    '  }',
    '}',
    '```',
    '',
    '| Error Code | HTTP Status | Default Message | When Callers See It |',
    '| --- | --- | --- | --- |',
  );

  for (const entry of ERROR_CATALOG_ENTRIES) {
    lines.push(
      `| \`${escapeCell(entry.code)}\` | \`${entry.status}\` | ${escapeCell(entry.defaultMessage)} | ${escapeCell(entry.whenSeen)} |`,
    );
  }

  lines.push('');
  return lines.join('\n');
}

async function main(): Promise<void> {
  const checkMode = process.argv.includes('--check');
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, '..');
  const outputPath = path.join(repoRoot, 'docs', 'reference.md');

  const rawMarkdown = buildReferenceMarkdown();
  const prettierConfig = await prettier.resolveConfig(outputPath);
  const formattedMarkdown = await prettier.format(rawMarkdown, {
    ...prettierConfig,
    filepath: outputPath,
    parser: 'markdown',
  });

  if (checkMode) {
    let existing = '';
    try {
      existing = await readFile(outputPath, 'utf8');
    } catch {
      process.stderr.write('docs/reference.md is missing. Run "pnpm docs:generate".\n');
      process.exitCode = 1;
      return;
    }

    if (existing !== formattedMarkdown) {
      process.stderr.write(
        'docs/reference.md is out of date. Run "pnpm docs:generate".\n',
      );
      process.exitCode = 1;
      return;
    }

    process.stdout.write('docs/reference.md is up to date.\n');
    return;
  }

  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, formattedMarkdown, 'utf8');
  process.stdout.write('Generated docs/reference.md\n');
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
