import { sql, type RawBuilder, type Transaction } from 'kysely';
import { INTERNAL_SYSTEM_TABLES, isWriteOnlyColumn } from '../access/access-gate.js';
import type { DatabaseClient, DynamicDatabase } from '../db/database-types.js';
import { AppError } from '../errors/app-error.js';
import type {
  ColumnSchema,
  ForeignKeyMetadata,
  PolymorphicRelationConfig,
  RelationSchema,
  SchemaRegistry,
  SchemaWarning,
  TableSchema,
} from '../schema/schema-types.js';
import {
  isBuiltInSystemColumn,
  isExtensibleSystemTable,
  isReservedSystemColumnOrVirtualField,
} from '../system-access/system-tables.js';
import {
  allocateSchemaObjectName,
  assertManagedFieldType,
  assertMutableOnDelete,
  assertPrimaryKeyKind,
  assertValidExtensibleOrUserTableName,
  assertValidIdentifier,
  assertValidUserTableName,
  buildDefaultValueSql,
  buildEscapedStringLiteralSql,
  buildManagedColumnTypeSql,
  buildMatchingFkColumnTypeSql,
  buildOnDeleteSql,
  buildPrimaryKeyColumnSql,
  buildSafeIdentifierBase,
  cleanupOrphanedEnumTypes,
  ensureManagedEnumType,
  inferManagedFieldType,
  mapPgConfDelType,
  singularizeIdentifier,
  validateEnumValues,
  type ForeignKeyDeleteAction,
  type ManagedFieldType,
  type ManagedPrimaryKeyKind,
  type MutableForeignKeyOnDelete,
} from './ddl-helpers.js';

const SYSTEM_PREFIX = 'system_';
const SCHEMA_DDL_LOCK_TIMEOUT = '3000ms';
const SCHEMA_DDL_LOCK_NAMESPACE = 'freebase_schema_ddl';

export interface CreateFieldReferenceInput {
  table: string;
  column?: string;
  onDelete?: MutableForeignKeyOnDelete;
}

export type FieldDefaultValueInput =
  string | number | boolean | Record<string, unknown> | unknown[] | null;

export interface CreateFieldInput {
  name: string;
  type: ManagedFieldType;
  nullable?: boolean;
  defaultValue?: FieldDefaultValueInput;
  unique?: boolean;
  indexed?: boolean;
  enumValues?: string[];
  references?: CreateFieldReferenceInput;
}

export interface CreateTableRequest {
  name: string;
  primaryKey?: ManagedPrimaryKeyKind;
  timestamps?: boolean;
  columns?: CreateFieldInput[];
}

export interface RenameTableRequest {
  newName: string;
}

export interface DeleteTableOptions {
  confirmDelete?: boolean;
  cascade?: boolean;
}

export interface UpdateFieldRequest {
  newName?: string;
  type?: ManagedFieldType;
  nullable?: boolean;
  defaultValue?: FieldDefaultValueInput;
  unique?: boolean;
  indexed?: boolean;
  enumValues?: string[];
}

export interface DeleteFieldOptions {
  confirmDelete?: boolean;
}

export type CreateRelationshipRequest =
  | {
      kind: 'many-to-one';
      sourceTable: string;
      sourceColumn: string;
      targetTable: string;
      targetColumn?: string;
      nullable?: boolean;
      onDelete?: MutableForeignKeyOnDelete;
    }
  | {
      kind: 'many-to-many';
      sourceTable: string;
      targetTable: string;
      junctionTable?: string;
      sourceColumn?: string;
      targetColumn?: string;
    }
  | {
      kind: 'polymorphic';
      name: string;
      sourceTable: string;
      typeColumn?: string;
      keyColumn?: string;
      allowedTables: string[];
      nullable?: boolean;
    };

export interface UpdateRelationshipRequest {
  onDelete?: MutableForeignKeyOnDelete;
  allowedTables?: string[];
}

export interface DeleteRelationshipOptions {
  dropColumn?: boolean;
  confirmDelete?: boolean;
}

export interface ManagedColumnMetadata {
  name: string;
  type: string;
  dataType: string;
  udtName: string;
  jsonType: ColumnSchema['jsonType'];
  nullable: boolean;
  hasDefault: boolean;
  defaultValue: string | null;
  isPrimaryKey: boolean;
  isSystem: boolean;
  unique: boolean;
  indexed: boolean;
  isEnum: boolean;
  enumValues?: string[];
  isLargeInteger: boolean;
}

export interface ManagedForeignKeyMetadata extends ForeignKeyMetadata {
  onDelete: ForeignKeyDeleteAction;
}

export interface ManagedTableMetadata {
  name: string;
  routePath: string;
  isSystem: boolean;
  isView: boolean;
  websocketsEnabled: boolean;
  primaryKey: string[];
  columns: ManagedColumnMetadata[];
  foreignKeys: ManagedForeignKeyMetadata[];
  relations: RelationSchema[];
}

export interface ManagedSchemaSnapshot {
  schemaName: string;
  refreshedAt: string;
  tables: ManagedTableMetadata[];
  warnings: SchemaWarning[];
}

export interface DeleteTableResult {
  deleted: true;
  table: string;
}

export interface DeleteFieldResult {
  deleted: true;
  table: string;
  column: string;
}

export type CreateRelationshipResult =
  | {
      kind: 'many-to-one';
      sourceTable: string;
      sourceColumn: string;
      targetTable: string;
      targetColumn: string;
      constraintName: string;
      onDelete: MutableForeignKeyOnDelete;
      relations: RelationSchema[];
    }
  | {
      kind: 'many-to-many';
      sourceTable: string;
      targetTable: string;
      junctionTable: string;
      sourceColumn: string;
      targetColumn: string;
      relations: RelationSchema[];
    }
  | {
      kind: 'polymorphic';
      name: string;
      sourceTable: string;
      typeColumn: string;
      keyColumn: string;
      allowedTables: string[];
      constraintName: string;
      relations: RelationSchema[];
    };

export type UpdateRelationshipResult =
  | {
      kind: 'many-to-one';
      sourceTable: string;
      sourceColumn: string;
      targetTable: string;
      targetColumn: string;
      constraintName: string;
      onDelete: MutableForeignKeyOnDelete;
      relations: RelationSchema[];
    }
  | {
      kind: 'polymorphic';
      name: string;
      sourceTable: string;
      typeColumn: string;
      keyColumn: string;
      allowedTables: string[];
      constraintName: string;
      relations: RelationSchema[];
    };

export interface DeleteRelationshipResult {
  deleted: true;
  table: string;
  constraintName: string;
  droppedColumn: string | null;
  droppedColumns?: string[];
}

export interface InspectManagedSchemaOptions {
  enableSystemTables?: boolean;
  tableName?: string;
}

export interface SchemaManagerDependencies {
  dbClient: DatabaseClient;
  getSchemaRegistry: () => SchemaRegistry;
  refreshSchema: () => Promise<SchemaRegistry>;
  enableSystemTables?: boolean;
  polymorphicRelations?: PolymorphicRelationConfig[];
}

export interface SchemaManager {
  inspectSchema: () => Promise<ManagedSchemaSnapshot>;
  inspectTable: (tableName: string) => Promise<ManagedTableMetadata>;
  createTable: (input: CreateTableRequest) => Promise<ManagedTableMetadata>;
  renameTable: (
    tableName: string,
    input: RenameTableRequest,
  ) => Promise<ManagedTableMetadata>;
  deleteTable: (
    tableName: string,
    options?: DeleteTableOptions,
  ) => Promise<DeleteTableResult>;
  createField: (
    tableName: string,
    input: CreateFieldInput,
  ) => Promise<ManagedColumnMetadata>;
  updateField: (
    tableName: string,
    fieldName: string,
    input: UpdateFieldRequest,
  ) => Promise<ManagedColumnMetadata>;
  deleteField: (
    tableName: string,
    fieldName: string,
    options?: DeleteFieldOptions,
  ) => Promise<DeleteFieldResult>;
  createRelationship: (
    input: CreateRelationshipRequest,
  ) => Promise<CreateRelationshipResult>;
  updateRelationship: (
    tableName: string,
    constraintName: string,
    input: UpdateRelationshipRequest,
  ) => Promise<UpdateRelationshipResult>;
  deleteRelationship: (
    tableName: string,
    constraintName: string,
    options?: DeleteRelationshipOptions,
  ) => Promise<DeleteRelationshipResult>;
}

interface RawDefaultRow {
  table_name: string;
  column_name: string;
  default_expr: string | null;
}

interface RawFkActionRow {
  table_name: string;
  constraint_name: string;
  conf_del_type: string;
}

interface RawSingleBtreeIndexRow {
  table_name: string;
  index_name: string;
  column_name: string;
}

interface RawSingleUniqueObjectRow {
  table_name: string;
  column_name: string;
  object_name: string;
  kind: 'constraint' | 'index';
}

interface ColumnLookupFilter {
  tableName: string;
  columnName?: string;
}

async function querySingleColumnNonUniqueBtreeIndexes(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  filter?: ColumnLookupFilter,
): Promise<RawSingleBtreeIndexRow[]> {
  const columnPredicate = filter
    ? filter.columnName !== undefined
      ? sql`AND c.relname = ${filter.tableName} AND a.attname = ${filter.columnName}`
      : sql`AND c.relname = ${filter.tableName}`
    : sql``;

  const res = await sql<RawSingleBtreeIndexRow>`
    SELECT
      c.relname AS table_name,
      ic.relname AS index_name,
      a.attname::text AS column_name
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
    JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
    JOIN pg_catalog.pg_am am ON am.oid = ic.relam
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_catalog.pg_attribute a
      ON a.attrelid = i.indrelid AND a.attnum = k.attnum
    WHERE n.nspname = ${schemaName}
      AND c.relkind IN ('r', 'p')
      AND am.amname = 'btree'
      AND i.indisvalid
      AND i.indisready
      AND i.indpred IS NULL
      AND i.indnkeyatts = 1
      AND k.ord = 1
      AND k.attnum > 0
      AND NOT i.indisprimary
      AND NOT i.indisunique
      AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_constraint con
        WHERE con.conindid = i.indexrelid
      )
      ${columnPredicate}
  `.execute(trx);

  return res.rows;
}

async function querySingleColumnUniqueObjects(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  filter?: ColumnLookupFilter,
): Promise<RawSingleUniqueObjectRow[]> {
  const columnPredicate = filter
    ? filter.columnName !== undefined
      ? sql`AND c.relname = ${filter.tableName} AND a.attname = ${filter.columnName}`
      : sql`AND c.relname = ${filter.tableName}`
    : sql``;

  const res = await sql<RawSingleUniqueObjectRow>`
    SELECT
      c.relname AS table_name,
      a.attname::text AS column_name,
      con.conname AS object_name,
      'constraint'::text AS kind
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_catalog.pg_attribute a
      ON a.attrelid = c.oid AND a.attnum = k.attnum
    WHERE n.nspname = ${schemaName}
      AND c.relkind IN ('r', 'p', 'v')
      AND con.contype = 'u'
      AND cardinality(con.conkey) = 1
      AND k.ord = 1
      ${columnPredicate}

    UNION ALL

    SELECT
      c.relname AS table_name,
      a.attname::text AS column_name,
      ic.relname AS object_name,
      'index'::text AS kind
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
    JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
    JOIN pg_catalog.pg_am am ON am.oid = ic.relam
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_catalog.pg_attribute a
      ON a.attrelid = i.indrelid AND a.attnum = k.attnum
    WHERE n.nspname = ${schemaName}
      AND c.relkind IN ('r', 'p')
      AND am.amname = 'btree'
      AND i.indisvalid
      AND i.indisready
      AND i.indpred IS NULL
      AND i.indnkeyatts = 1
      AND k.ord = 1
      AND k.attnum > 0
      AND i.indisunique
      AND NOT i.indisprimary
      AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_constraint con
        WHERE con.conindid = i.indexrelid
      )
      ${columnPredicate}
  `.execute(trx);

  return res.rows;
}

async function acquireSchemaDdlLock(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
): Promise<void> {
  await sql`SELECT set_config('lock_timeout', ${SCHEMA_DDL_LOCK_TIMEOUT}, true)`.execute(
    trx,
  );
  await sql`SELECT pg_advisory_xact_lock(hashtext(${SCHEMA_DDL_LOCK_NAMESPACE}), hashtext(${schemaName}))`.execute(
    trx,
  );
}

interface LiveSchemaState {
  registry: SchemaRegistry;
  singleUniqueColumns: ReadonlySet<string>;
  allRelationNames: ReadonlySet<string>;
}

interface LiveClassRow {
  relname: string;
  relkind: string;
}

interface LiveColumnRow {
  table_name: string;
  column_name: string;
  not_null: boolean;
  has_def: boolean;
  att_identity: string;
  type_oid: string;
  udt_name: string;
  typ_type: string;
  typ_category: string;
  data_type: string;
  has_attrdef: boolean;
}

interface LiveEnumRow {
  type_oid: string;
  enum_label: string;
}

interface LiveConstraintRow {
  constraint_name: string;
  constraint_type: string;
  table_name: string;
  key_columns: string[];
  ref_table_name: string | null;
  ref_schema_name: string | null;
  ref_columns: string[];
}

function mapLiveColumnJsonType(
  udtName: string,
  typCategory: string,
): { jsonType: ColumnSchema['jsonType']; isLargeInteger: boolean } {
  if (udtName.startsWith('_') || typCategory === 'A') {
    return { jsonType: 'array', isLargeInteger: false };
  }

  switch (udtName) {
    case 'int2':
    case 'int4':
      return { jsonType: 'integer', isLargeInteger: false };
    case 'int8':
      return { jsonType: 'string', isLargeInteger: true };
    case 'float4':
    case 'float8':
    case 'numeric':
      return { jsonType: 'number', isLargeInteger: false };
    case 'bool':
      return { jsonType: 'boolean', isLargeInteger: false };
    case 'json':
    case 'jsonb':
      return { jsonType: 'object', isLargeInteger: false };
    default:
      return { jsonType: 'string', isLargeInteger: false };
  }
}

async function loadLiveSchemaState(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
): Promise<LiveSchemaState> {
  const classesRes = await sql<LiveClassRow>`
    SELECT c.relname AS relname, c.relkind AS relkind
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${schemaName}
    ORDER BY c.relname ASC
  `.execute(trx);

  const columnsRes = await sql<LiveColumnRow>`
    SELECT
      c.relname AS table_name,
      a.attname AS column_name,
      a.attnotnull AS not_null,
      a.atthasdef AS has_def,
      a.attidentity AS att_identity,
      COALESCE(bt.oid, t.oid)::text AS type_oid,
      COALESCE(bt.typname, t.typname) AS udt_name,
      COALESCE(bt.typtype, t.typtype) AS typ_type,
      COALESCE(bt.typcategory, t.typcategory) AS typ_category,
      CASE
        WHEN COALESCE(bt.typtype, t.typtype) = 'e' THEN 'USER-DEFINED'
        WHEN COALESCE(bt.typcategory, t.typcategory) = 'A' THEN 'ARRAY'
        WHEN tn.nspname <> 'pg_catalog' THEN 'USER-DEFINED'
        ELSE pg_catalog.format_type(COALESCE(bt.oid, a.atttypid), NULL)
      END AS data_type,
      (d.oid IS NOT NULL) AS has_attrdef
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
    JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
    LEFT JOIN pg_catalog.pg_type bt
      ON bt.oid = CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE NULL END
    JOIN pg_catalog.pg_namespace tn
      ON tn.oid = COALESCE(bt.typnamespace, t.typnamespace)
    LEFT JOIN pg_catalog.pg_attrdef d
      ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE n.nspname = ${schemaName}
      AND c.relkind IN ('r', 'p', 'v')
      AND a.attnum > 0
      AND NOT a.attisdropped
    ORDER BY c.relname ASC, a.attnum ASC
  `.execute(trx);

  const enumsRes = await sql<LiveEnumRow>`
    SELECT
      e.enumtypid::text AS type_oid,
      e.enumlabel AS enum_label
    FROM pg_catalog.pg_enum e
    JOIN pg_catalog.pg_type t ON t.oid = e.enumtypid
    JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = ${schemaName}
    ORDER BY e.enumtypid, e.enumsortorder ASC
  `.execute(trx);

  const constraintsRes = await sql<LiveConstraintRow>`
    SELECT
      con.conname AS constraint_name,
      con.contype AS constraint_type,
      c.relname AS table_name,
      ARRAY(
        SELECT a.attname::text
        FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = con.conrelid AND a.attnum = k.attnum
        ORDER BY k.ord
      ) AS key_columns,
      fc.relname AS ref_table_name,
      fn.nspname AS ref_schema_name,
      CASE
        WHEN con.contype = 'f' THEN ARRAY(
          SELECT a.attname::text
          FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_catalog.pg_attribute a
            ON a.attrelid = con.confrelid AND a.attnum = k.attnum
          ORDER BY k.ord
        )
        ELSE ARRAY[]::text[]
      END AS ref_columns
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_catalog.pg_class fc ON fc.oid = con.confrelid
    LEFT JOIN pg_catalog.pg_namespace fn ON fn.oid = fc.relnamespace
    WHERE n.nspname = ${schemaName}
      AND c.relkind IN ('r', 'p', 'v')
      AND con.contype IN ('p', 'f')
    ORDER BY c.relname ASC, con.conname ASC
  `.execute(trx);

  const uniqueObjects = await querySingleColumnUniqueObjects(trx, schemaName);

  const allRelationNames = new Set<string>();
  const tableRows: LiveClassRow[] = [];
  for (const row of classesRes.rows) {
    allRelationNames.add(row.relname);
    if (row.relkind === 'r' || row.relkind === 'p' || row.relkind === 'v') {
      tableRows.push(row);
    }
  }

  const enumMap = new Map<string, string[]>();
  for (const row of enumsRes.rows) {
    let list = enumMap.get(row.type_oid);
    if (!list) {
      list = [];
      enumMap.set(row.type_oid, list);
    }
    list.push(row.enum_label);
  }

  const pkMap = new Map<string, string[]>();
  for (const row of constraintsRes.rows) {
    if (row.constraint_type === 'p') {
      pkMap.set(row.table_name, row.key_columns);
    }
  }

  const columnsByTable = new Map<string, Map<string, ColumnSchema>>();
  for (const row of columnsRes.rows) {
    let colMap = columnsByTable.get(row.table_name);
    if (!colMap) {
      colMap = new Map<string, ColumnSchema>();
      columnsByTable.set(row.table_name, colMap);
    }

    const tablePk = pkMap.get(row.table_name) ?? [];
    const isPrimaryKey = tablePk.includes(row.column_name);
    const isEnum = row.typ_type === 'e';
    const enumValues = isEnum ? (enumMap.get(row.type_oid) ?? []) : undefined;
    const { jsonType, isLargeInteger } = mapLiveColumnJsonType(
      row.udt_name,
      row.typ_category,
    );
    const hasDefault =
      (row.has_def && row.has_attrdef) ||
      row.att_identity === 'a' ||
      row.att_identity === 'd';

    colMap.set(row.column_name, {
      name: row.column_name,
      dataType: row.data_type,
      udtName: row.udt_name,
      jsonType,
      isNullable: !row.not_null,
      hasDefault,
      isPrimaryKey,
      isSystem: isBuiltInSystemColumn(row.table_name, row.column_name),
      isEnum,
      ...(enumValues !== undefined ? { enumValues } : {}),
      isLargeInteger,
    });
  }

  const tables = new Map<string, TableSchema>();
  const userRouteMap = new Map<string, TableSchema>();
  const systemRouteMap = new Map<string, TableSchema>();

  for (const row of tableRows) {
    const name = row.relname;
    const isSystem = name.toLowerCase().startsWith(SYSTEM_PREFIX);
    const isInternal = INTERNAL_SYSTEM_TABLES.has(name.toLowerCase());
    const isView = row.relkind === 'v';
    const routeSlug = isSystem ? name.slice(SYSTEM_PREFIX.length) : name;
    const routePath = isSystem ? `/system/${routeSlug}` : `/${routeSlug}`;

    const tableSchema: TableSchema = {
      name,
      schemaName,
      routePath,
      routeSlug,
      isSystem,
      isView,
      isInternal,
      primaryKey: pkMap.get(name) ?? [],
      columns: columnsByTable.get(name) ?? new Map<string, ColumnSchema>(),
      foreignKeys: [],
      relations: new Map<string, RelationSchema>(),
    };

    tables.set(name, tableSchema);
    if (!isInternal) {
      if (isSystem) {
        systemRouteMap.set(routeSlug, tableSchema);
      } else {
        userRouteMap.set(routeSlug, tableSchema);
      }
    }
  }

  for (const row of constraintsRes.rows) {
    if (
      row.constraint_type !== 'f' ||
      !row.ref_table_name ||
      row.ref_schema_name !== schemaName
    ) {
      continue;
    }
    const sourceTable = tables.get(row.table_name);
    if (!sourceTable) {
      continue;
    }
    sourceTable.foreignKeys.push({
      constraintName: row.constraint_name,
      columns: row.key_columns,
      referencedTable: row.ref_table_name,
      referencedColumns: row.ref_columns,
      hasCoveringIndex: true,
    });
  }

  const singleUniqueColumns = new Set<string>();
  for (const uRow of uniqueObjects) {
    singleUniqueColumns.add(`${uRow.table_name}.${uRow.column_name}`);
  }

  return {
    registry: {
      schemaName,
      tables,
      userRouteMap,
      systemRouteMap,
      warnings: [],
      refreshedAt: new Date().toISOString(),
    },
    singleUniqueColumns,
    allRelationNames,
  };
}

interface PolicyRulesUpdateRow {
  id: string;
  rules: unknown;
}

function parseRulesJsonArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function syncSystemPoliciesForTableChange(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  liveRegistry: SchemaRegistry,
  enableSystemTables: boolean,
  targetTableName: string,
  replacementTableName: string | null,
): Promise<void> {
  if (!enableSystemTables) {
    return;
  }

  const policiesTable = liveRegistry.tables.get('system_policies');
  if (
    !policiesTable ||
    policiesTable.isView ||
    !policiesTable.columns.has('id') ||
    !policiesTable.columns.has('rules')
  ) {
    return;
  }

  const matchingRes = await sql<PolicyRulesUpdateRow>`
    SELECT id::text AS id, rules
    FROM ${sql.id(schemaName, 'system_policies')}
    WHERE jsonb_typeof(rules) = 'array'
      AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements(rules) AS elem
        WHERE jsonb_typeof(elem) = 'object'
          AND elem->>'table' = ${targetTableName}
      )
    FOR UPDATE
  `.execute(trx);

  for (const row of matchingRes.rows) {
    const currentRules = parseRulesJsonArray(row.rules);
    const nextRules =
      replacementTableName === null
        ? currentRules.filter(
            (entry) => !(isPlainRecord(entry) && entry.table === targetTableName),
          )
        : currentRules.map((entry) =>
            isPlainRecord(entry) && entry.table === targetTableName
              ? { ...entry, table: replacementTableName }
              : entry,
          );

    await sql`
      UPDATE ${sql.id(schemaName, 'system_policies')}
      SET rules = ${JSON.stringify(nextRules)}::jsonb
      WHERE id::text = ${row.id}
    `.execute(trx);
  }
}

function canUseSystemTablesTable(liveRegistry: SchemaRegistry): boolean {
  const tbl = liveRegistry.tables.get('system_tables');
  return Boolean(
    tbl &&
    !tbl.isView &&
    tbl.columns.has('name') &&
    tbl.columns.has('websockets_enabled'),
  );
}

async function syncSystemTablesForTableCreate(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  liveRegistry: SchemaRegistry,
  enableSystemTables: boolean,
  tableName: string,
): Promise<void> {
  if (!enableSystemTables || !canUseSystemTablesTable(liveRegistry)) {
    return;
  }

  await sql`
    INSERT INTO ${sql.id(schemaName, 'system_tables')} (name, websockets_enabled)
    VALUES (${tableName}, false)
    ON CONFLICT (name) DO NOTHING
  `.execute(trx);
}

async function syncSystemTablesForTableRename(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  liveRegistry: SchemaRegistry,
  enableSystemTables: boolean,
  oldName: string,
  newName: string,
): Promise<void> {
  if (!enableSystemTables || !canUseSystemTablesTable(liveRegistry)) {
    return;
  }

  await sql`
    UPDATE ${sql.id(schemaName, 'system_tables')}
    SET name = ${newName}
    WHERE name = ${oldName}
  `.execute(trx);
}

async function syncSystemTablesForTableDelete(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  liveRegistry: SchemaRegistry,
  enableSystemTables: boolean,
  deletedTableName: string,
): Promise<void> {
  if (!enableSystemTables || !canUseSystemTablesTable(liveRegistry)) {
    return;
  }

  await sql`
    DELETE FROM ${sql.id(schemaName, 'system_tables')}
    WHERE name = ${deletedTableName}
  `.execute(trx);
}

function canUseSystemTriggersTable(liveRegistry: SchemaRegistry): boolean {
  const tbl = liveRegistry.tables.get('system_triggers');
  return Boolean(
    tbl &&
    !tbl.isView &&
    tbl.columns.has('kind') &&
    tbl.columns.has('table_name') &&
    tbl.columns.has('enabled') &&
    tbl.columns.has('updated_at'),
  );
}

async function syncSystemTriggersForTableRename(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  liveRegistry: SchemaRegistry,
  enableSystemTables: boolean,
  oldName: string,
  newName: string,
): Promise<void> {
  if (!enableSystemTables || !canUseSystemTriggersTable(liveRegistry)) {
    return;
  }

  await sql`
    UPDATE ${sql.id(schemaName, 'system_triggers')}
    SET
      table_name = ${newName},
      updated_at = now()
    WHERE kind = 'data'
      AND table_name = ${oldName}
  `.execute(trx);
}

async function syncSystemTriggersForTableDelete(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  liveRegistry: SchemaRegistry,
  enableSystemTables: boolean,
  deletedTableName: string,
): Promise<void> {
  if (!enableSystemTables || !canUseSystemTriggersTable(liveRegistry)) {
    return;
  }

  await sql`
    UPDATE ${sql.id(schemaName, 'system_triggers')}
    SET
      enabled = false,
      updated_at = now()
    WHERE kind = 'data'
      AND table_name = ${deletedTableName}
      AND enabled = true
  `.execute(trx);
}

async function syncSystemTriggersForColumnRename(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  liveRegistry: SchemaRegistry,
  enableSystemTables: boolean,
  tableName: string,
  oldColumnName: string,
  newColumnName: string,
): Promise<void> {
  const tbl = liveRegistry.tables.get('system_triggers');
  if (
    !enableSystemTables ||
    !canUseSystemTriggersTable(liveRegistry) ||
    !tbl?.columns.has('watch_columns')
  ) {
    return;
  }

  await sql`
    UPDATE ${sql.id(schemaName, 'system_triggers')}
    SET
      watch_columns = array_replace(watch_columns, ${oldColumnName}, ${newColumnName}),
      updated_at = now()
    WHERE kind = 'data'
      AND table_name = ${tableName}
      AND watch_columns IS NOT NULL
      AND ${oldColumnName} = ANY(watch_columns)
  `.execute(trx);
}

interface StoredSystemRelationRow {
  name: string;
  source_table: string;
  type_column: string;
  key_column: string;
  allowed_tables: string[];
}

function canUseSystemRelationsTable(liveRegistry: SchemaRegistry): boolean {
  const tbl = liveRegistry.tables.get('system_relations');
  return Boolean(
    tbl &&
    !tbl.isView &&
    tbl.columns.has('name') &&
    tbl.columns.has('source_table') &&
    tbl.columns.has('type_column') &&
    tbl.columns.has('key_column') &&
    tbl.columns.has('allowed_tables'),
  );
}

function buildPolymorphicCheckExprSql(
  typeCol: string,
  keyCol: string,
  allowedTables: readonly string[],
): RawBuilder<unknown> {
  const allowedLiterals = allowedTables.map((t) => buildEscapedStringLiteralSql(t));
  return sql`((${sql.id(typeCol)} IS NULL AND ${sql.id(keyCol)} IS NULL) OR (${sql.id(
    typeCol,
  )} IS NOT NULL AND ${sql.id(keyCol)} IS NOT NULL AND ${sql.id(
    typeCol,
  )} IN (${sql.join(allowedLiterals, sql`, `)})))`;
}

async function findManagedPolymorphicCheckConstraints(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  currentTableName: string,
  candidateSourceNames: readonly string[],
  relationName: string,
): Promise<string[]> {
  const checkRes = await sql<{ constraint_name: string }>`
    SELECT con.conname AS constraint_name
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${schemaName}
      AND c.relname = ${currentTableName}
      AND con.contype = 'c'
    ORDER BY con.conname ASC
  `.execute(trx);

  const prefixes: string[] = [];
  for (const srcName of candidateSourceNames) {
    prefixes.push(buildSafeIdentifierBase([srcName, relationName, 'poly_check']));
  }

  const matched: string[] = [];
  for (const row of checkRes.rows) {
    const conName = row.constraint_name;
    const isManaged = prefixes.some((prefix) => {
      if (conName === prefix) {
        return true;
      }
      if (!conName.startsWith(`${prefix}_`)) {
        return false;
      }
      const suffix = conName.slice(prefix.length + 1);
      return /^\d+$/.test(suffix);
    });
    if (isManaged) {
      matched.push(conName);
    }
  }

  return matched;
}

interface RebuildPolymorphicCheckOptions {
  beforeAdd?: () => Promise<void>;
  onlyIfExisting?: boolean;
}

async function rebuildPolymorphicCheckConstraint(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  tableName: string,
  searchTableNames: readonly string[],
  relationName: string,
  typeColumn: string,
  keyColumn: string,
  allowedTables: readonly string[],
  options?: RebuildPolymorphicCheckOptions,
): Promise<string | null> {
  const oldCheckCons = await findManagedPolymorphicCheckConstraints(
    trx,
    schemaName,
    tableName,
    searchTableNames,
    relationName,
  );

  if (options?.onlyIfExisting && oldCheckCons.length === 0) {
    return null;
  }

  for (const conName of oldCheckCons) {
    const validCon = assertValidIdentifier(conName);
    await sql`
      ALTER TABLE ${sql.id(schemaName, tableName)}
      DROP CONSTRAINT IF EXISTS ${sql.id(validCon)}
    `.execute(trx);
  }

  if (options?.beforeAdd) {
    await options.beforeAdd();
  }

  if (allowedTables.length === 0) {
    return null;
  }

  const nextConName = await allocateSchemaObjectName(
    trx,
    schemaName,
    buildSafeIdentifierBase([tableName, relationName, 'poly_check']),
  );
  await sql`
    ALTER TABLE ${sql.id(schemaName, tableName)}
    ADD CONSTRAINT ${sql.id(nextConName)}
    CHECK (${buildPolymorphicCheckExprSql(typeColumn, keyColumn, allowedTables)})
  `.execute(trx);

  return nextConName;
}

interface MatchedPolymorphicRelation {
  name: string;
  typeColumn: string;
  keyColumn: string;
  allowedTables: string[];
}

async function findPolymorphicRelationOnTable(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  liveRegistry: SchemaRegistry,
  polymorphicStore: PolymorphicRelationConfig[] | undefined,
  tableName: string,
  constraintOrRelName: string,
): Promise<MatchedPolymorphicRelation | null> {
  if (canUseSystemRelationsTable(liveRegistry)) {
    const sysRelRes = await sql<StoredSystemRelationRow>`
      SELECT
        name,
        source_table,
        type_column,
        key_column,
        allowed_tables
      FROM ${sql.id(schemaName, 'system_relations')}
      WHERE source_table = ${tableName}
      FOR UPDATE
    `.execute(trx);

    for (const row of sysRelRes.rows) {
      if (row.name === constraintOrRelName) {
        return {
          name: row.name,
          typeColumn: row.type_column,
          keyColumn: row.key_column,
          allowedTables: [...row.allowed_tables],
        };
      }
      const managedCons = await findManagedPolymorphicCheckConstraints(
        trx,
        schemaName,
        tableName,
        [tableName],
        row.name,
      );
      if (managedCons.includes(constraintOrRelName)) {
        return {
          name: row.name,
          typeColumn: row.type_column,
          keyColumn: row.key_column,
          allowedTables: [...row.allowed_tables],
        };
      }
    }
  }

  if (polymorphicStore) {
    for (const entry of polymorphicStore) {
      if (entry.sourceTable !== tableName) {
        continue;
      }
      const effectiveTypeCol = entry.typeColumn ?? `${entry.name}_table`;
      const effectiveKeyCol = entry.keyColumn ?? `${entry.name}_id`;
      if (entry.name === constraintOrRelName) {
        return {
          name: entry.name,
          typeColumn: effectiveTypeCol,
          keyColumn: effectiveKeyCol,
          allowedTables: [...entry.allowedTables],
        };
      }
      const managedCons = await findManagedPolymorphicCheckConstraints(
        trx,
        schemaName,
        tableName,
        [tableName],
        entry.name,
      );
      if (managedCons.includes(constraintOrRelName)) {
        return {
          name: entry.name,
          typeColumn: effectiveTypeCol,
          keyColumn: effectiveKeyCol,
          allowedTables: [...entry.allowedTables],
        };
      }
    }
  }

  return null;
}

async function syncPolymorphicRelationsForTableRename(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  liveRegistry: SchemaRegistry,
  polymorphicStore: PolymorphicRelationConfig[] | undefined,
  oldName: string,
  newName: string,
): Promise<() => void> {
  if (canUseSystemRelationsTable(liveRegistry)) {
    const rowsRes = await sql<StoredSystemRelationRow>`
      SELECT
        name,
        source_table,
        type_column,
        key_column,
        allowed_tables
      FROM ${sql.id(schemaName, 'system_relations')}
      WHERE source_table = ${oldName}
        OR ${oldName} = ANY(allowed_tables)
      FOR UPDATE
    `.execute(trx);

    for (const row of rowsRes.rows) {
      const effectiveSourceTable =
        row.source_table === oldName ? newName : row.source_table;
      const hadAllowedTarget = row.allowed_tables.includes(oldName);
      const nextAllowed = Array.from(
        new Set(row.allowed_tables.map((t) => (t === oldName ? newName : t))),
      );

      const sourceExists =
        row.source_table === oldName ||
        (liveRegistry.tables.has(row.source_table) &&
          !liveRegistry.tables.get(row.source_table)?.isView);

      if (sourceExists && (row.source_table === oldName || hadAllowedTarget)) {
        await rebuildPolymorphicCheckConstraint(
          trx,
          schemaName,
          effectiveSourceTable,
          row.source_table === oldName ? [oldName, newName] : [effectiveSourceTable],
          row.name,
          row.type_column,
          row.key_column,
          nextAllowed,
          hadAllowedTarget
            ? {
                beforeAdd: async () => {
                  await sql`
                    UPDATE ${sql.id(schemaName, effectiveSourceTable)}
                    SET ${sql.id(row.type_column)} = ${newName}
                    WHERE ${sql.id(row.type_column)} = ${oldName}
                  `.execute(trx);
                },
              }
            : undefined,
        );
      }

      await sql`
        UPDATE ${sql.id(schemaName, 'system_relations')}
        SET
          source_table = ${effectiveSourceTable},
          allowed_tables = ${nextAllowed}
        WHERE source_table = ${row.source_table}
          AND name = ${row.name}
      `.execute(trx);
    }
  }

  return () => {
    if (!polymorphicStore) {
      return;
    }
    for (const entry of polymorphicStore) {
      if (entry.sourceTable === oldName) {
        entry.sourceTable = newName;
      }
      if (entry.allowedTables.includes(oldName)) {
        entry.allowedTables = Array.from(
          new Set(entry.allowedTables.map((t) => (t === oldName ? newName : t))),
        );
      }
    }
  };
}

async function syncPolymorphicRelationsForTableDelete(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  liveRegistry: SchemaRegistry,
  polymorphicStore: PolymorphicRelationConfig[] | undefined,
  deletedTableName: string,
): Promise<() => void> {
  if (canUseSystemRelationsTable(liveRegistry)) {
    await sql`
      DELETE FROM ${sql.id(schemaName, 'system_relations')}
      WHERE source_table = ${deletedTableName}
    `.execute(trx);

    const rowsRes = await sql<StoredSystemRelationRow>`
      SELECT
        name,
        source_table,
        type_column,
        key_column,
        allowed_tables
      FROM ${sql.id(schemaName, 'system_relations')}
      WHERE ${deletedTableName} = ANY(allowed_tables)
      FOR UPDATE
    `.execute(trx);

    for (const row of rowsRes.rows) {
      const nextAllowed = row.allowed_tables.filter((t) => t !== deletedTableName);
      const srcTable = liveRegistry.tables.get(row.source_table);

      if (srcTable && !srcTable.isView && row.source_table !== deletedTableName) {
        let effectiveAllowedForCheck = nextAllowed;
        if (nextAllowed.length > 0) {
          const orphanRefCheck = await sql<{ found: number }>`
            SELECT 1 AS found
            FROM ${sql.id(schemaName, row.source_table)}
            WHERE ${sql.id(row.type_column)} = ${deletedTableName}
            LIMIT 1
          `.execute(trx);
          if (orphanRefCheck.rows.length > 0) {
            effectiveAllowedForCheck = [];
          }
        }

        await rebuildPolymorphicCheckConstraint(
          trx,
          schemaName,
          row.source_table,
          [row.source_table],
          row.name,
          row.type_column,
          row.key_column,
          effectiveAllowedForCheck,
        );
      }

      if (nextAllowed.length === 0) {
        await sql`
          DELETE FROM ${sql.id(schemaName, 'system_relations')}
          WHERE source_table = ${row.source_table}
            AND name = ${row.name}
        `.execute(trx);
      } else {
        await sql`
          UPDATE ${sql.id(schemaName, 'system_relations')}
          SET allowed_tables = ${nextAllowed}
          WHERE source_table = ${row.source_table}
            AND name = ${row.name}
        `.execute(trx);
      }
    }
  }

  return () => {
    if (!polymorphicStore) {
      return;
    }
    for (let i = polymorphicStore.length - 1; i >= 0; i -= 1) {
      const entry = polymorphicStore[i];
      if (!entry) {
        continue;
      }
      if (entry.sourceTable === deletedTableName) {
        polymorphicStore.splice(i, 1);
        continue;
      }
      if (entry.allowedTables.includes(deletedTableName)) {
        entry.allowedTables = entry.allowedTables.filter((t) => t !== deletedTableName);
        if (entry.allowedTables.length === 0) {
          polymorphicStore.splice(i, 1);
        }
      }
    }
  };
}

async function listPolymorphicRelationsOnTable(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  liveRegistry: SchemaRegistry,
  polymorphicStore: PolymorphicRelationConfig[] | undefined,
  tableName: string,
): Promise<StoredSystemRelationRow[]> {
  const results: StoredSystemRelationRow[] = [];
  const seenNames = new Set<string>();

  if (canUseSystemRelationsTable(liveRegistry)) {
    const res = await sql<StoredSystemRelationRow>`
      SELECT
        name,
        source_table,
        type_column,
        key_column,
        allowed_tables
      FROM ${sql.id(schemaName, 'system_relations')}
      WHERE source_table = ${tableName}
      FOR UPDATE
    `.execute(trx);
    for (const row of res.rows) {
      seenNames.add(row.name);
      results.push(row);
    }
  }

  if (polymorphicStore) {
    for (const entry of polymorphicStore) {
      if (entry.sourceTable !== tableName || seenNames.has(entry.name)) {
        continue;
      }
      seenNames.add(entry.name);
      results.push({
        name: entry.name,
        source_table: entry.sourceTable,
        type_column: entry.typeColumn ?? `${entry.name}_table`,
        key_column: entry.keyColumn ?? `${entry.name}_id`,
        allowed_tables: [...entry.allowedTables],
      });
    }
  }

  return results;
}

async function syncPolymorphicRelationsForColumnRename(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  liveRegistry: SchemaRegistry,
  polymorphicStore: PolymorphicRelationConfig[] | undefined,
  tableName: string,
  oldColumnName: string,
  newColumnName: string,
): Promise<() => void> {
  const rebuiltCheckRelations = new Set<string>();
  const pendingStoreMutations: Array<{
    entry: PolymorphicRelationConfig;
    nextTypeCol: string;
    nextKeyCol: string;
  }> = [];

  if (canUseSystemRelationsTable(liveRegistry)) {
    const rowsRes = await sql<StoredSystemRelationRow>`
      SELECT
        name,
        source_table,
        type_column,
        key_column,
        allowed_tables
      FROM ${sql.id(schemaName, 'system_relations')}
      WHERE source_table = ${tableName}
        AND (type_column = ${oldColumnName} OR key_column = ${oldColumnName})
      FOR UPDATE
    `.execute(trx);

    for (const row of rowsRes.rows) {
      const nextTypeCol =
        row.type_column === oldColumnName ? newColumnName : row.type_column;
      const nextKeyCol =
        row.key_column === oldColumnName ? newColumnName : row.key_column;

      await rebuildPolymorphicCheckConstraint(
        trx,
        schemaName,
        tableName,
        [tableName],
        row.name,
        nextTypeCol,
        nextKeyCol,
        row.allowed_tables,
      );

      await sql`
        UPDATE ${sql.id(schemaName, 'system_relations')}
        SET
          type_column = ${nextTypeCol},
          key_column = ${nextKeyCol}
        WHERE source_table = ${tableName}
          AND name = ${row.name}
      `.execute(trx);

      rebuiltCheckRelations.add(row.name);
    }
  }

  if (polymorphicStore) {
    for (const entry of polymorphicStore) {
      if (entry.sourceTable !== tableName) {
        continue;
      }
      const effectiveTypeCol = entry.typeColumn ?? `${entry.name}_table`;
      const effectiveKeyCol = entry.keyColumn ?? `${entry.name}_id`;
      const didMatch =
        effectiveTypeCol === oldColumnName || effectiveKeyCol === oldColumnName;
      if (!didMatch) {
        continue;
      }

      const nextTypeCol =
        effectiveTypeCol === oldColumnName ? newColumnName : effectiveTypeCol;
      const nextKeyCol =
        effectiveKeyCol === oldColumnName ? newColumnName : effectiveKeyCol;
      pendingStoreMutations.push({ entry, nextTypeCol, nextKeyCol });

      if (!rebuiltCheckRelations.has(entry.name)) {
        await rebuildPolymorphicCheckConstraint(
          trx,
          schemaName,
          tableName,
          [tableName],
          entry.name,
          nextTypeCol,
          nextKeyCol,
          entry.allowedTables,
          { onlyIfExisting: true },
        );
      }
    }
  }

  return () => {
    for (const { entry, nextTypeCol, nextKeyCol } of pendingStoreMutations) {
      entry.typeColumn = nextTypeCol;
      entry.keyColumn = nextKeyCol;
    }
  };
}

async function syncPolymorphicRelationsForColumnDelete(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  liveRegistry: SchemaRegistry,
  polymorphicStore: PolymorphicRelationConfig[] | undefined,
  tableName: string,
  deletedColumnName: string,
): Promise<() => void> {
  const affectedRelationNames = new Set<string>();

  if (canUseSystemRelationsTable(liveRegistry)) {
    const affectedRes = await sql<{ name: string }>`
      DELETE FROM ${sql.id(schemaName, 'system_relations')}
      WHERE source_table = ${tableName}
        AND (type_column = ${deletedColumnName} OR key_column = ${deletedColumnName})
      RETURNING name
    `.execute(trx);
    for (const row of affectedRes.rows) {
      affectedRelationNames.add(row.name);
    }
  }

  if (polymorphicStore) {
    for (const entry of polymorphicStore) {
      if (entry.sourceTable !== tableName) {
        continue;
      }
      const effectiveTypeCol = entry.typeColumn ?? `${entry.name}_table`;
      const effectiveKeyCol = entry.keyColumn ?? `${entry.name}_id`;
      if (
        effectiveTypeCol === deletedColumnName ||
        effectiveKeyCol === deletedColumnName
      ) {
        affectedRelationNames.add(entry.name);
      }
    }
  }

  for (const relName of affectedRelationNames) {
    const remainingCons = await findManagedPolymorphicCheckConstraints(
      trx,
      schemaName,
      tableName,
      [tableName],
      relName,
    );
    for (const conName of remainingCons) {
      const validCon = assertValidIdentifier(conName);
      await sql`
        ALTER TABLE ${sql.id(schemaName, tableName)}
        DROP CONSTRAINT IF EXISTS ${sql.id(validCon)}
      `.execute(trx);
    }
  }

  return () => {
    if (!polymorphicStore) {
      return;
    }
    for (let i = polymorphicStore.length - 1; i >= 0; i -= 1) {
      const entry = polymorphicStore[i];
      if (!entry || entry.sourceTable !== tableName) {
        continue;
      }
      const effectiveTypeCol = entry.typeColumn ?? `${entry.name}_table`;
      const effectiveKeyCol = entry.keyColumn ?? `${entry.name}_id`;
      if (
        effectiveTypeCol === deletedColumnName ||
        effectiveKeyCol === deletedColumnName
      ) {
        polymorphicStore.splice(i, 1);
      }
    }
  };
}

const PG_NULL_DEFAULT_EXPR_PATTERN = /^\s*\(*\s*null\s*\)*(?:\s*::[\w." ]+)?\s*$/i;

function stripOuterParens(expr: string): string {
  let trimmed = expr.trim();
  while (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    let depth = 0;
    let inSingleQuote = false;
    let inDoubleQuote = false;
    let wrapsEntireExpr = true;

    for (let i = 0; i < trimmed.length; i += 1) {
      const ch = trimmed[i];
      if (inSingleQuote) {
        if (ch === "'") {
          if (trimmed[i + 1] === "'") {
            i += 1;
          } else {
            inSingleQuote = false;
          }
        }
        continue;
      }
      if (inDoubleQuote) {
        if (ch === '"') {
          if (trimmed[i + 1] === '"') {
            i += 1;
          } else {
            inDoubleQuote = false;
          }
        }
        continue;
      }
      if (ch === "'") {
        inSingleQuote = true;
      } else if (ch === '"') {
        inDoubleQuote = true;
      } else if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
        if (depth === 0 && i < trimmed.length - 1) {
          wrapsEntireExpr = false;
          break;
        }
      }
    }

    if (!wrapsEntireExpr || depth !== 0) {
      break;
    }
    const inner = trimmed.slice(1, -1).trim();
    if (inner.length === 0) {
      break;
    }
    trimmed = inner;
  }
  return trimmed;
}

function isNonNullPgDefaultExpr(expr: string | null | undefined): boolean {
  if (expr === null || expr === undefined) {
    return false;
  }
  const trimmed = stripOuterParens(expr);
  if (trimmed.length === 0) {
    return false;
  }
  return (
    !/^\s*null(?:\s*::[\w." ]+)?\s*$/i.test(trimmed) &&
    !PG_NULL_DEFAULT_EXPR_PATTERN.test(trimmed)
  );
}

function extractSqlTextLiteral(defaultExpr: string): string | null {
  const trimmed = stripOuterParens(defaultExpr);

  const isEscapeString = trimmed.startsWith("E'") || trimmed.startsWith("e'");
  if (!trimmed.startsWith("'") && !isEscapeString) {
    return null;
  }

  let idx = isEscapeString ? 2 : 1;
  let label = '';
  let closed = false;

  while (idx < trimmed.length) {
    const ch = trimmed[idx];
    if (isEscapeString && ch === '\\') {
      const next = trimmed[idx + 1];
      if (next === undefined) {
        return null;
      }
      label += next;
      idx += 2;
      continue;
    }
    if (ch === "'") {
      if (trimmed[idx + 1] === "'") {
        label += "'";
        idx += 2;
        continue;
      }
      idx += 1;
      closed = true;
      break;
    }
    if (ch !== undefined) {
      label += ch;
    }
    idx += 1;
  }

  if (!closed) {
    return null;
  }

  const remainder = trimmed.slice(idx).trim();
  if (remainder.length > 0 && !/^::[a-zA-Z0-9_." ()]+$/.test(remainder)) {
    return null;
  }

  return label;
}

async function queryColumnDefaultExpr(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  tableName: string,
  columnName: string,
): Promise<string | null> {
  const res = await sql<{ default_expr: string | null }>`
    SELECT pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS default_expr
    FROM pg_catalog.pg_attrdef d
    JOIN pg_catalog.pg_attribute a
      ON a.attrelid = d.adrelid AND a.attnum = d.adnum
    JOIN pg_catalog.pg_class c
      ON c.oid = d.adrelid
    JOIN pg_catalog.pg_namespace n
      ON n.oid = c.relnamespace
    WHERE n.nspname = ${schemaName}
      AND c.relname = ${tableName}
      AND a.attname = ${columnName}
      AND a.attnum > 0
      AND NOT a.attisdropped
    LIMIT 1
  `.execute(trx);

  return res.rows[0]?.default_expr ?? null;
}

async function assertConfirmDeleteIfNonEmpty(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  tableName: string,
  confirmDelete: boolean | undefined,
  buildError: (cnt: string, rowCount: number) => AppError,
): Promise<void> {
  if (confirmDelete === true) {
    return;
  }

  const countRes = await sql<{ cnt: string }>`
    SELECT count(*)::bigint AS cnt
    FROM ${sql.id(schemaName, tableName)}
  `.execute(trx);

  const cnt = countRes.rows[0]?.cnt ?? '0';
  if (BigInt(cnt) > 0n) {
    throw buildError(cnt, Number(cnt));
  }
}

export async function inspectManagedSchema(
  dbClient: DatabaseClient,
  schemaRegistry: SchemaRegistry,
  options?: InspectManagedSchemaOptions,
): Promise<ManagedSchemaSnapshot> {
  const includeSystemTables = options?.enableSystemTables !== false;
  const targetTableName = options?.tableName;
  const schemaName = schemaRegistry.schemaName;

  const isTableVisible = (tableName: string): boolean => {
    const t = schemaRegistry.tables.get(tableName);
    if (!t) {
      return false;
    }
    if (t.isInternal || INTERNAL_SYSTEM_TABLES.has(t.name.toLowerCase())) {
      return false;
    }
    if (!includeSystemTables && t.isSystem) {
      return false;
    }
    return true;
  };

  if (targetTableName !== undefined && !isTableVisible(targetTableName)) {
    return {
      schemaName,
      refreshedAt: schemaRegistry.refreshedAt,
      tables: [],
      warnings: [],
    };
  }

  const tableRelPredicate =
    targetTableName !== undefined ? sql`AND c.relname = ${targetTableName}` : sql``;
  const columnLookupFilter: ColumnLookupFilter | undefined =
    targetTableName !== undefined ? { tableName: targetTableName } : undefined;

  const extraCatalog = await dbClient.withTimeout(async (trx) => {
    const defaultsRes = await sql<RawDefaultRow>`
      SELECT
        c.relname AS table_name,
        a.attname AS column_name,
        pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS default_expr
      FROM pg_catalog.pg_attrdef d
      JOIN pg_catalog.pg_attribute a
        ON a.attrelid = d.adrelid AND a.attnum = d.adnum
      JOIN pg_catalog.pg_class c
        ON c.oid = d.adrelid
      JOIN pg_catalog.pg_namespace n
        ON n.oid = c.relnamespace
      WHERE n.nspname = ${schemaName}
        AND c.relkind IN ('r', 'p', 'v')
        AND a.attnum > 0
        AND NOT a.attisdropped
        ${tableRelPredicate}
    `.execute(trx);

    const fkActionsRes = await sql<RawFkActionRow>`
      SELECT
        c.relname AS table_name,
        con.conname AS constraint_name,
        con.confdeltype AS conf_del_type
      FROM pg_catalog.pg_constraint con
      JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ${schemaName}
        AND c.relkind IN ('r', 'p', 'v')
        AND con.contype = 'f'
        ${tableRelPredicate}
    `.execute(trx);

    const uniqueObjects = await querySingleColumnUniqueObjects(
      trx,
      schemaName,
      columnLookupFilter,
    );
    const nonUniqueIndexes = await querySingleColumnNonUniqueBtreeIndexes(
      trx,
      schemaName,
      columnLookupFilter,
    );

    const systemTablesRows: Array<{ name: string; websockets_enabled: boolean }> =
      includeSystemTables && canUseSystemTablesTable(schemaRegistry)
        ? targetTableName !== undefined
          ? (
              await sql<{ name: string; websockets_enabled: boolean }>`
                SELECT name, websockets_enabled
                FROM ${sql.id(schemaName, 'system_tables')}
                WHERE name = ${targetTableName}
              `.execute(trx)
            ).rows
          : (
              await sql<{ name: string; websockets_enabled: boolean }>`
                SELECT name, websockets_enabled
                FROM ${sql.id(schemaName, 'system_tables')}
                ORDER BY name ASC
              `.execute(trx)
            ).rows
        : [];

    return {
      defaults: defaultsRes.rows,
      fkActions: fkActionsRes.rows,
      uniqueObjects,
      indexes: nonUniqueIndexes,
      systemTables: systemTablesRows,
    };
  });

  const liveWebsocketsMap = new Map<string, boolean>();
  for (const row of extraCatalog.systemTables) {
    liveWebsocketsMap.set(row.name, row.websockets_enabled);
  }

  const defaultsMap = new Map<string, string | null>();
  for (const row of extraCatalog.defaults) {
    defaultsMap.set(`${row.table_name}.${row.column_name}`, row.default_expr);
  }

  const singleUniqueColumns = new Set<string>();
  for (const uRow of extraCatalog.uniqueObjects) {
    singleUniqueColumns.add(`${uRow.table_name}.${uRow.column_name}`);
  }

  const fkOnDeleteMap = new Map<string, ForeignKeyDeleteAction>();
  for (const row of extraCatalog.fkActions) {
    fkOnDeleteMap.set(
      `${row.table_name}.${row.constraint_name}`,
      mapPgConfDelType(row.conf_del_type),
    );
  }

  const singleIndexedColumns = new Set<string>();
  for (const row of extraCatalog.indexes) {
    singleIndexedColumns.add(`${row.table_name}.${row.column_name}`);
  }

  const candidateTables: Iterable<TableSchema> =
    targetTableName !== undefined
      ? [schemaRegistry.tables.get(targetTableName)].filter(
          (t): t is TableSchema => t !== undefined,
        )
      : schemaRegistry.tables.values();

  const tables: ManagedTableMetadata[] = [];

  for (const table of candidateTables) {
    if (!isTableVisible(table.name)) {
      continue;
    }

    const columns: ManagedColumnMetadata[] = [];
    for (const col of table.columns.values()) {
      if (isWriteOnlyColumn(table.name, col.name)) {
        continue;
      }
      if (table.name === 'system_settings' && col.name === 'id') {
        continue;
      }

      const key = `${table.name}.${col.name}`;
      const defaultExpr = defaultsMap.get(key) ?? null;
      const isUnique = singleUniqueColumns.has(key);
      const isIndexed = singleIndexedColumns.has(key);
      const inferredType = inferManagedFieldType(col);

      columns.push({
        name: col.name,
        type: inferredType ?? col.udtName,
        dataType: col.dataType,
        udtName: col.udtName,
        jsonType: col.jsonType,
        nullable: col.isNullable,
        hasDefault: col.hasDefault,
        defaultValue: defaultExpr,
        isPrimaryKey: col.isPrimaryKey,
        isSystem: isBuiltInSystemColumn(table.name, col.name),
        unique: isUnique,
        indexed: isIndexed,
        isEnum: col.isEnum,
        ...(col.enumValues !== undefined ? { enumValues: [...col.enumValues] } : {}),
        isLargeInteger: col.isLargeInteger,
      });
    }

    const foreignKeys: ManagedForeignKeyMetadata[] = table.foreignKeys
      .filter((fk) => isTableVisible(fk.referencedTable))
      .map((fk) => ({
        ...fk,
        columns: [...fk.columns],
        referencedColumns: [...fk.referencedColumns],
        onDelete: fkOnDeleteMap.get(`${table.name}.${fk.constraintName}`) ?? 'no_action',
      }));

    const relations: RelationSchema[] = [];
    for (const rel of table.relations.values()) {
      if (rel.kind === 'polymorphic') {
        const visibleAllowed = rel.allowedTables.filter((t) => isTableVisible(t));
        if (visibleAllowed.length === 0) {
          continue;
        }
        relations.push({
          ...rel,
          allowedTables: visibleAllowed,
        });
        continue;
      }
      if (!isTableVisible(rel.targetTable)) {
        continue;
      }
      if (rel.kind === 'many-to-many' && !isTableVisible(rel.junctionTable)) {
        continue;
      }
      relations.push(rel);
    }

    tables.push({
      name: table.name,
      routePath: table.routePath,
      isSystem: table.isSystem,
      isView: table.isView,
      websocketsEnabled:
        liveWebsocketsMap.get(table.name) ?? table.websocketsEnabled ?? false,
      primaryKey: [...table.primaryKey],
      columns,
      foreignKeys,
      relations,
    });
  }

  const warnings = schemaRegistry.warnings.filter(
    (w) =>
      (targetTableName === undefined || w.table === targetTableName) &&
      isTableVisible(w.table) &&
      isTableVisible(w.referencedTable),
  );

  return {
    schemaName,
    refreshedAt: schemaRegistry.refreshedAt,
    tables,
    warnings,
  };
}

interface NormalizedFieldSpec {
  name: string;
  type: ManagedFieldType;
  nullable: boolean;
  hasExplicitDefault: boolean;
  defaultValue: unknown;
  unique: boolean;
  indexed: boolean;
  enumValues?: string[];
  reference?: {
    targetTable: string;
    targetColumn: string;
    onDelete: MutableForeignKeyOnDelete;
  };
}

function resolveForeignKeyOnDelete(
  rawOnDelete: unknown,
  targetTableName: string,
  isSourceColumnNullable: boolean,
  fieldLabel?: string,
): MutableForeignKeyOnDelete {
  if (isExtensibleSystemTable(targetTableName) && rawOnDelete === undefined) {
    return isSourceColumnNullable ? 'set_null' : 'cascade';
  }

  const parsed = assertMutableOnDelete(rawOnDelete);
  if (isExtensibleSystemTable(targetTableName) && parsed === 'restrict') {
    throw new AppError(
      'BAD_REQUEST',
      `Foreign keys referencing "${targetTableName}" cannot use onDelete: "restrict"; use "cascade" or "set_null"`,
      { targetTable: targetTableName, onDelete: parsed },
    );
  }
  if (parsed === 'set_null' && !isSourceColumnNullable) {
    throw new AppError(
      'BAD_REQUEST',
      fieldLabel
        ? `Column "${fieldLabel}" must be nullable when onDelete is "set_null"`
        : 'onDelete: "set_null" requires nullable !== false',
      {
        targetTable: targetTableName,
        onDelete: parsed,
        ...(fieldLabel ? { column: fieldLabel } : {}),
      },
    );
  }
  return parsed;
}

function assertTargetColumnIsUnique(
  targetTable: TableSchema,
  targetColumn: string,
  singleUniqueColumns: ReadonlySet<string>,
): void {
  const isSinglePk =
    targetTable.primaryKey.length === 1 && targetTable.primaryKey[0] === targetColumn;
  const isSingleUnique = singleUniqueColumns.has(`${targetTable.name}.${targetColumn}`);

  if (!isSinglePk && !isSingleUnique) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Referenced column "${targetTable.name}.${targetColumn}" must have a primary key or unique constraint`,
      { table: targetTable.name, column: targetColumn },
    );
  }
}

function normalizeCreateFieldSpec(
  rawInput: unknown,
  schemaRegistry: SchemaRegistry,
  enableSystemTables: boolean,
  singleUniqueColumns: ReadonlySet<string>,
  selfTableContext?: { name: string },
): NormalizedFieldSpec {
  const input = assertPlainObject(rawInput, 'Column definition');
  const name = assertValidIdentifier(input.name, 'Column name');
  const type = assertManagedFieldType(input.type);

  if (input.nullable !== undefined && typeof input.nullable !== 'boolean') {
    throw new AppError('BAD_REQUEST', 'nullable must be a boolean');
  }
  const nullable = input.nullable !== false;

  if (input.unique !== undefined && typeof input.unique !== 'boolean') {
    throw new AppError('BAD_REQUEST', 'unique must be a boolean');
  }
  const unique = input.unique === true;

  if (input.indexed !== undefined && typeof input.indexed !== 'boolean') {
    throw new AppError('BAD_REQUEST', 'indexed must be a boolean');
  }
  const indexed = input.indexed === true;

  let enumValues: string[] | undefined;
  if (type === 'enum') {
    enumValues = validateEnumValues(input.enumValues);
  } else if (input.enumValues !== undefined) {
    throw new AppError('BAD_REQUEST', 'enumValues is only allowed when type is "enum"');
  }

  const hasExplicitDefault = input.defaultValue !== undefined;
  const defaultValue = input.defaultValue;

  if (hasExplicitDefault) {
    if (defaultValue === null && !nullable) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Cannot set null default on non-nullable column "${name}"`,
      );
    }
    buildDefaultValueSql(defaultValue, type, { enumValues });
  }

  let reference: NormalizedFieldSpec['reference'];
  if (input.references !== undefined) {
    const rawRef = assertPlainObject(input.references, 'Column references');
    const targetTableName = assertValidIdentifier(rawRef.table, 'Referenced table');

    if (selfTableContext && targetTableName === selfTableContext.name) {
      const onDelete = resolveForeignKeyOnDelete(
        rawRef.onDelete,
        targetTableName,
        nullable,
        name,
      );
      const targetColumn =
        rawRef.column !== undefined
          ? assertValidIdentifier(rawRef.column, 'Referenced column')
          : 'id';
      if (targetColumn !== 'id') {
        throw new AppError(
          'BAD_REQUEST',
          `Self-referencing foreign key on new table "${selfTableContext.name}" must reference primary key "id"`,
        );
      }
      reference = {
        targetTable: targetTableName,
        targetColumn,
        onDelete,
      };
    } else {
      const targetTable = resolveReferencableTargetTable(
        schemaRegistry,
        targetTableName,
        enableSystemTables,
      );
      const onDelete = resolveForeignKeyOnDelete(
        rawRef.onDelete,
        targetTable.name,
        nullable,
        name,
      );
      const targetColumn = resolveTargetColumnName(targetTable, rawRef.column);
      assertTargetColumnIsUnique(targetTable, targetColumn, singleUniqueColumns);
      reference = {
        targetTable: targetTable.name,
        targetColumn,
        onDelete,
      };
    }
  }

  return {
    name,
    type,
    nullable,
    hasExplicitDefault,
    defaultValue,
    unique,
    indexed: !unique && (indexed || reference !== undefined),
    ...(enumValues !== undefined ? { enumValues } : {}),
    ...(reference !== undefined ? { reference } : {}),
  };
}

function resolveWritableUserTable(
  schemaRegistry: SchemaRegistry,
  rawTableName: unknown,
): TableSchema {
  const tableName = assertValidUserTableName(rawTableName, 'Table name');
  const table = schemaRegistry.tables.get(tableName);
  if (
    !table ||
    table.isInternal ||
    INTERNAL_SYSTEM_TABLES.has(table.name.toLowerCase())
  ) {
    throw new AppError('NOT_FOUND', `Table "${tableName}" not found`, {
      table: tableName,
    });
  }
  if (table.isView) {
    throw new AppError('READ_ONLY_VIEW', `View "${tableName}" is read-only`, {
      table: tableName,
    });
  }
  return table;
}

function resolveExtensibleOrUserTable(
  schemaRegistry: SchemaRegistry,
  rawTableName: unknown,
  enableSystemTables: boolean,
): TableSchema {
  const tableName = assertValidExtensibleOrUserTableName(rawTableName, 'Table name');
  const table = schemaRegistry.tables.get(tableName);
  if (
    !table ||
    table.isInternal ||
    INTERNAL_SYSTEM_TABLES.has(table.name.toLowerCase()) ||
    (table.isSystem && !enableSystemTables)
  ) {
    throw new AppError('NOT_FOUND', `Table "${tableName}" not found`, {
      table: tableName,
    });
  }
  if (table.isView) {
    throw new AppError('READ_ONLY_VIEW', `View "${tableName}" is read-only`, {
      table: tableName,
    });
  }
  return table;
}

function resolveReferencableTargetTable(
  schemaRegistry: SchemaRegistry,
  targetTableName: string,
  enableSystemTables: boolean,
): TableSchema {
  const lowerName = targetTableName.toLowerCase();
  if (lowerName.startsWith(SYSTEM_PREFIX) && !isExtensibleSystemTable(targetTableName)) {
    throw new AppError(
      'RESERVED_TABLE',
      `Cannot reference reserved system table "${targetTableName}"; only "system_users", "system_files", and "system_roles" may be referenced`,
      { table: targetTableName },
    );
  }

  const target = schemaRegistry.tables.get(targetTableName);
  if (
    !target ||
    target.isInternal ||
    INTERNAL_SYSTEM_TABLES.has(target.name.toLowerCase()) ||
    (!enableSystemTables && target.isSystem)
  ) {
    throw new AppError('NOT_FOUND', `Referenced table "${targetTableName}" not found`, {
      table: targetTableName,
    });
  }
  if (target.isView) {
    throw new AppError(
      'BAD_REQUEST',
      `Cannot reference view "${targetTableName}" in a foreign key`,
      { table: targetTableName },
    );
  }
  return target;
}

function validateAndDeduplicateAllowedTables(
  rawAllowedTables: readonly unknown[],
  liveRegistry: SchemaRegistry,
  enableSystemTables: boolean,
): string[] {
  const allowedTables: string[] = [];
  const seenAllowed = new Set<string>();
  for (const rawTarget of rawAllowedTables) {
    const targetName = assertValidIdentifier(rawTarget, 'Allowed table');
    const dstTable = resolveReferencableTargetTable(
      liveRegistry,
      targetName,
      enableSystemTables,
    );
    if (dstTable.primaryKey.length !== 1 || !dstTable.primaryKey[0]) {
      throw new AppError(
        'BAD_REQUEST',
        `Allowed target table "${dstTable.name}" must have a single-column primary key`,
        { table: dstTable.name },
      );
    }
    if (!seenAllowed.has(dstTable.name)) {
      seenAllowed.add(dstTable.name);
      allowedTables.push(dstTable.name);
    }
  }
  return allowedTables;
}

function resolveTargetColumnName(targetTable: TableSchema, rawColumn: unknown): string {
  let colName: string;
  if (rawColumn !== undefined) {
    colName = assertValidIdentifier(rawColumn, 'Target column');
  } else {
    if (targetTable.primaryKey.length !== 1) {
      throw new AppError(
        'BAD_REQUEST',
        `Table "${targetTable.name}" does not have a single-column primary key; specify target column explicitly`,
        { table: targetTable.name },
      );
    }
    const pk = targetTable.primaryKey[0];
    if (!pk) {
      throw new AppError(
        'BAD_REQUEST',
        `Table "${targetTable.name}" has no primary key`,
        { table: targetTable.name },
      );
    }
    colName = pk;
  }

  if (!targetTable.columns.has(colName) || isWriteOnlyColumn(targetTable.name, colName)) {
    throw new AppError(
      'NOT_FOUND',
      `Column "${colName}" not found on table "${targetTable.name}"`,
      { table: targetTable.name, column: colName },
    );
  }

  return colName;
}

function buildDefaultManyToManyJunctionName(
  srcTableName: string,
  cleanDstTableName: string,
): string {
  if (srcTableName.length + 1 + cleanDstTableName.length <= 63) {
    return buildSafeIdentifierBase([srcTableName, cleanDstTableName], 63);
  }
  return buildSafeIdentifierBase(
    [srcTableName.slice(0, 31), cleanDstTableName.slice(0, 31)],
    63,
  );
}

function assertPlainObject(
  value: unknown,
  label = 'Request body',
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AppError('BAD_REQUEST', `${label} must be a JSON object`);
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new AppError('BAD_REQUEST', `${label} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

export function createSchemaManager(deps: SchemaManagerDependencies): SchemaManager {
  const enableSystemTables = deps.enableSystemTables !== false;

  const inspectSingleTable = async (
    registry: SchemaRegistry,
    tableName: string,
    missingErrorCode: 'NOT_FOUND' | 'INTERNAL_ERROR',
  ): Promise<ManagedTableMetadata> => {
    const snapshot = await inspectManagedSchema(deps.dbClient, registry, {
      enableSystemTables,
      tableName,
    });
    const found = snapshot.tables.find((t) => t.name === tableName);
    if (!found) {
      if (missingErrorCode === 'NOT_FOUND') {
        throw new AppError('NOT_FOUND', `Table "${tableName}" not found`, {
          table: tableName,
        });
      }
      throw new AppError(
        'INTERNAL_ERROR',
        `Table "${tableName}" missing after schema refresh`,
      );
    }
    return found;
  };

  const inspectSingleColumn = async (
    registry: SchemaRegistry,
    tableName: string,
    columnName: string,
  ): Promise<ManagedColumnMetadata> => {
    const table = await inspectSingleTable(registry, tableName, 'INTERNAL_ERROR');
    const col = table.columns.find((c) => c.name === columnName);
    if (!col) {
      throw new AppError(
        'INTERNAL_ERROR',
        `Column "${tableName}.${columnName}" missing after schema refresh`,
      );
    }
    return col;
  };

  return {
    inspectSchema(): Promise<ManagedSchemaSnapshot> {
      return inspectManagedSchema(deps.dbClient, deps.getSchemaRegistry(), {
        enableSystemTables,
      });
    },

    async inspectTable(rawTableName: string): Promise<ManagedTableMetadata> {
      const tableName = assertValidIdentifier(rawTableName, 'Table name');
      const registry = deps.getSchemaRegistry();
      const regTable = registry.tables.get(tableName);
      if (
        !regTable ||
        regTable.isInternal ||
        INTERNAL_SYSTEM_TABLES.has(regTable.name.toLowerCase()) ||
        (!enableSystemTables && regTable.isSystem)
      ) {
        throw new AppError('NOT_FOUND', `Table "${tableName}" not found`, {
          table: tableName,
        });
      }

      return inspectSingleTable(registry, tableName, 'NOT_FOUND');
    },

    async createTable(rawInput: CreateTableRequest): Promise<ManagedTableMetadata> {
      const input = assertPlainObject(rawInput);
      const allowedCreateTableKeys = new Set([
        'name',
        'primaryKey',
        'timestamps',
        'columns',
      ]);
      for (const key of Object.keys(input)) {
        if (!allowedCreateTableKeys.has(key)) {
          if (key === 'fields') {
            throw new AppError(
              'BAD_REQUEST',
              'Unknown property "fields" on create table request; use "columns" instead',
              { property: key },
            );
          }
          throw new AppError(
            'BAD_REQUEST',
            `Unknown property "${key}" on create table request`,
            { property: key },
          );
        }
      }
      const schemaName = deps.getSchemaRegistry().schemaName;

      const tableName = assertValidUserTableName(input.name, 'Table name');
      const pkKind = assertPrimaryKeyKind(input.primaryKey);

      if (input.timestamps !== undefined && typeof input.timestamps !== 'boolean') {
        throw new AppError('BAD_REQUEST', 'timestamps must be a boolean');
      }
      const includeTimestamps = input.timestamps !== false;

      if (input.columns !== undefined && !Array.isArray(input.columns)) {
        throw new AppError('BAD_REQUEST', 'columns must be an array');
      }
      const rawFields: unknown[] = input.columns ?? [];

      await deps.dbClient.withTimeout(async (trx) => {
        await acquireSchemaDdlLock(trx, schemaName);
        const {
          registry: liveRegistry,
          singleUniqueColumns,
          allRelationNames,
        } = await loadLiveSchemaState(trx, schemaName);

        if (liveRegistry.tables.has(tableName) || allRelationNames.has(tableName)) {
          throw new AppError('CONFLICT', `Table "${tableName}" already exists`, {
            table: tableName,
          });
        }

        const seenColumns = new Set<string>(['id']);
        if (includeTimestamps) {
          seenColumns.add('created_at');
          seenColumns.add('updated_at');
        }

        const normalizedFields: NormalizedFieldSpec[] = [];
        for (const rawField of rawFields) {
          const spec = normalizeCreateFieldSpec(
            rawField,
            liveRegistry,
            enableSystemTables,
            singleUniqueColumns,
            { name: tableName },
          );
          if (seenColumns.has(spec.name)) {
            throw new AppError(
              'BAD_REQUEST',
              `Duplicate or reserved column name "${spec.name}" in table "${tableName}"`,
              { table: tableName, column: spec.name },
            );
          }
          seenColumns.add(spec.name);
          normalizedFields.push(spec);
        }

        const reservedInBatch = new Set<string>([tableName]);
        const tableElements: RawBuilder<unknown>[] = [buildPrimaryKeyColumnSql(pkKind)];
        const fieldsToIndex: string[] = [];

        for (const field of normalizedFields) {
          let enumRef: { schemaName: string; enumTypeName: string } | undefined;
          if (field.type === 'enum' && field.enumValues) {
            const enumTypeName = await ensureManagedEnumType(
              trx,
              schemaName,
              tableName,
              field.name,
              field.enumValues,
              reservedInBatch,
            );
            enumRef = { schemaName, enumTypeName };
          }

          const colTypeSql = buildManagedColumnTypeSql(field.type, enumRef);
          const nullabilitySql = field.nullable ? sql`NULL` : sql`NOT NULL`;
          const defaultClauseSql =
            field.hasExplicitDefault && field.defaultValue !== null
              ? sql` DEFAULT ${buildDefaultValueSql(field.defaultValue, field.type, {
                  enumValues: field.enumValues,
                  enumRef,
                })}`
              : sql``;

          tableElements.push(
            sql`${sql.id(field.name)} ${colTypeSql} ${nullabilitySql}${defaultClauseSql}`,
          );

          if (field.unique) {
            const uniqueConName = await allocateSchemaObjectName(
              trx,
              schemaName,
              buildSafeIdentifierBase([tableName, field.name, 'key']),
              reservedInBatch,
            );
            tableElements.push(
              sql`CONSTRAINT ${sql.id(uniqueConName)} UNIQUE (${sql.id(field.name)})`,
            );
          }

          if (field.reference) {
            const fkConName = await allocateSchemaObjectName(
              trx,
              schemaName,
              buildSafeIdentifierBase([tableName, field.name, 'fkey']),
              reservedInBatch,
            );
            const onDeleteSql = buildOnDeleteSql(field.reference.onDelete);
            tableElements.push(
              sql`CONSTRAINT ${sql.id(fkConName)} FOREIGN KEY (${sql.id(
                field.name,
              )}) REFERENCES ${sql.id(
                schemaName,
                field.reference.targetTable,
              )}(${sql.id(field.reference.targetColumn)}) ON DELETE ${onDeleteSql}`,
            );
          }

          if (field.indexed) {
            fieldsToIndex.push(field.name);
          }
        }

        if (includeTimestamps) {
          tableElements.push(
            sql`${sql.id('created_at')} TIMESTAMPTZ NOT NULL DEFAULT now()`,
          );
          tableElements.push(
            sql`${sql.id('updated_at')} TIMESTAMPTZ NOT NULL DEFAULT now()`,
          );
        }

        await sql`
          CREATE TABLE ${sql.id(schemaName, tableName)} (
            ${sql.join(tableElements, sql`, `)}
          )
        `.execute(trx);

        for (const colName of fieldsToIndex) {
          const indexName = await allocateSchemaObjectName(
            trx,
            schemaName,
            buildSafeIdentifierBase(['idx', tableName, colName]),
            reservedInBatch,
          );
          await sql`
            CREATE INDEX ${sql.id(indexName)}
            ON ${sql.id(schemaName, tableName)} (${sql.id(colName)})
          `.execute(trx);
        }

        await syncSystemTablesForTableCreate(
          trx,
          schemaName,
          liveRegistry,
          enableSystemTables,
          tableName,
        );
      });

      const refreshed = await deps.refreshSchema();
      return inspectSingleTable(refreshed, tableName, 'INTERNAL_ERROR');
    },

    async renameTable(
      rawTableName: string,
      rawInput: RenameTableRequest,
    ): Promise<ManagedTableMetadata> {
      const input = assertPlainObject(rawInput);
      const schemaName = deps.getSchemaRegistry().schemaName;

      const validatedOldName = assertValidUserTableName(rawTableName, 'Table name');
      const newName = assertValidUserTableName(input.newName, 'New table name');

      const commitPolyRename = await deps.dbClient.withTimeout(async (trx) => {
        await acquireSchemaDdlLock(trx, schemaName);
        const { registry: liveRegistry, allRelationNames } = await loadLiveSchemaState(
          trx,
          schemaName,
        );

        const existingTable = resolveWritableUserTable(liveRegistry, validatedOldName);

        if (liveRegistry.tables.has(newName) || allRelationNames.has(newName)) {
          throw new AppError('CONFLICT', `Table "${newName}" already exists`, {
            table: newName,
          });
        }

        await sql`
          ALTER TABLE ${sql.id(schemaName, existingTable.name)}
          RENAME TO ${sql.id(newName)}
        `.execute(trx);

        await syncSystemPoliciesForTableChange(
          trx,
          schemaName,
          liveRegistry,
          enableSystemTables,
          existingTable.name,
          newName,
        );

        const applyPolyStoreRename = await syncPolymorphicRelationsForTableRename(
          trx,
          schemaName,
          liveRegistry,
          deps.polymorphicRelations,
          existingTable.name,
          newName,
        );

        await syncSystemTablesForTableRename(
          trx,
          schemaName,
          liveRegistry,
          enableSystemTables,
          existingTable.name,
          newName,
        );

        await syncSystemTriggersForTableRename(
          trx,
          schemaName,
          liveRegistry,
          enableSystemTables,
          existingTable.name,
          newName,
        );

        return applyPolyStoreRename;
      });

      commitPolyRename();

      const refreshed = await deps.refreshSchema();
      return inspectSingleTable(refreshed, newName, 'INTERNAL_ERROR');
    },

    async deleteTable(
      rawTableName: string,
      options?: DeleteTableOptions,
    ): Promise<DeleteTableResult> {
      const schemaName = deps.getSchemaRegistry().schemaName;
      const validatedTableName = assertValidUserTableName(rawTableName, 'Table name');

      const commitPolyDelete = await deps.dbClient.withTimeout(async (trx) => {
        await acquireSchemaDdlLock(trx, schemaName);
        const { registry: liveRegistry } = await loadLiveSchemaState(trx, schemaName);
        const existingTable = resolveWritableUserTable(liveRegistry, validatedTableName);
        const tableName = existingTable.name;

        const enumTypesUsed: string[] = [];
        for (const col of existingTable.columns.values()) {
          if (col.isEnum) {
            enumTypesUsed.push(col.udtName);
          }
        }

        await assertConfirmDeleteIfNonEmpty(
          trx,
          schemaName,
          tableName,
          options?.confirmDelete,
          (cnt, rowCount) =>
            new AppError(
              'CONFLICT',
              `Table "${tableName}" contains ${cnt} row(s); pass confirmDelete: true to delete it`,
              { table: tableName, rowCount },
            ),
        );

        if (options?.cascade === true) {
          await sql`DROP TABLE ${sql.id(schemaName, tableName)} CASCADE`.execute(trx);
        } else {
          await sql`DROP TABLE ${sql.id(schemaName, tableName)}`.execute(trx);
        }

        await cleanupOrphanedEnumTypes(trx, schemaName, enumTypesUsed);

        await syncSystemPoliciesForTableChange(
          trx,
          schemaName,
          liveRegistry,
          enableSystemTables,
          tableName,
          null,
        );

        const applyPolyStoreDelete = await syncPolymorphicRelationsForTableDelete(
          trx,
          schemaName,
          liveRegistry,
          deps.polymorphicRelations,
          tableName,
        );

        await syncSystemTablesForTableDelete(
          trx,
          schemaName,
          liveRegistry,
          enableSystemTables,
          tableName,
        );

        await syncSystemTriggersForTableDelete(
          trx,
          schemaName,
          liveRegistry,
          enableSystemTables,
          tableName,
        );

        return applyPolyStoreDelete;
      });

      commitPolyDelete();

      await deps.refreshSchema();
      return {
        deleted: true,
        table: validatedTableName,
      };
    },

    async createField(
      rawTableName: string,
      rawInput: CreateFieldInput,
    ): Promise<ManagedColumnMetadata> {
      const schemaName = deps.getSchemaRegistry().schemaName;
      const validatedTableName = assertValidExtensibleOrUserTableName(
        rawTableName,
        'Table name',
      );
      assertPlainObject(rawInput, 'Column definition');

      const createdFieldName = await deps.dbClient.withTimeout(async (trx) => {
        await acquireSchemaDdlLock(trx, schemaName);
        const { registry: liveRegistry, singleUniqueColumns } = await loadLiveSchemaState(
          trx,
          schemaName,
        );

        const table = resolveExtensibleOrUserTable(
          liveRegistry,
          validatedTableName,
          enableSystemTables,
        );
        const spec = normalizeCreateFieldSpec(
          rawInput,
          liveRegistry,
          enableSystemTables,
          singleUniqueColumns,
        );

        if (
          table.isSystem &&
          isReservedSystemColumnOrVirtualField(table.name, spec.name)
        ) {
          throw new AppError(
            'RESERVED_COLUMN',
            `Column "${spec.name}" on table "${table.name}" is a built-in system column and cannot be added or modified`,
            { table: table.name, column: spec.name },
          );
        }

        if (
          table.isSystem &&
          !spec.nullable &&
          (!spec.hasExplicitDefault || spec.defaultValue === null)
        ) {
          throw new AppError(
            'BAD_REQUEST',
            `Custom column "${spec.name}" on system table "${table.name}" must be nullable or define a defaultValue`,
            { table: table.name, column: spec.name },
          );
        }

        if (table.columns.has(spec.name)) {
          throw new AppError(
            'CONFLICT',
            `Column "${spec.name}" already exists on table "${table.name}"`,
            { table: table.name, column: spec.name },
          );
        }

        const existingPolyOnCreate = await listPolymorphicRelationsOnTable(
          trx,
          schemaName,
          liveRegistry,
          deps.polymorphicRelations,
          table.name,
        );
        if (existingPolyOnCreate.some((rel) => rel.name === spec.name)) {
          throw new AppError(
            'CONFLICT',
            `Column "${spec.name}" collides with polymorphic relation "${spec.name}" on table "${table.name}"`,
            { table: table.name, column: spec.name },
          );
        }

        let enumRef: { schemaName: string; enumTypeName: string } | undefined;
        if (spec.type === 'enum' && spec.enumValues) {
          const enumTypeName = await ensureManagedEnumType(
            trx,
            schemaName,
            table.name,
            spec.name,
            spec.enumValues,
          );
          enumRef = { schemaName, enumTypeName };
        }

        const colTypeSql = buildManagedColumnTypeSql(spec.type, enumRef);
        const nullabilitySql = spec.nullable ? sql`NULL` : sql`NOT NULL`;
        const defaultClauseSql =
          spec.hasExplicitDefault && spec.defaultValue !== null
            ? sql` DEFAULT ${buildDefaultValueSql(spec.defaultValue, spec.type, {
                enumValues: spec.enumValues,
                enumRef,
              })}`
            : sql``;

        await sql`
          ALTER TABLE ${sql.id(schemaName, table.name)}
          ADD COLUMN ${sql.id(spec.name)} ${colTypeSql} ${nullabilitySql}${defaultClauseSql}
        `.execute(trx);

        if (spec.unique) {
          const uniqueConName = await allocateSchemaObjectName(
            trx,
            schemaName,
            buildSafeIdentifierBase([table.name, spec.name, 'key']),
          );
          await sql`
            ALTER TABLE ${sql.id(schemaName, table.name)}
            ADD CONSTRAINT ${sql.id(uniqueConName)} UNIQUE (${sql.id(spec.name)})
          `.execute(trx);
        }

        if (spec.reference) {
          const fkConName = await allocateSchemaObjectName(
            trx,
            schemaName,
            buildSafeIdentifierBase([table.name, spec.name, 'fkey']),
          );
          const onDeleteSql = buildOnDeleteSql(spec.reference.onDelete);
          await sql`
            ALTER TABLE ${sql.id(schemaName, table.name)}
            ADD CONSTRAINT ${sql.id(fkConName)}
            FOREIGN KEY (${sql.id(spec.name)})
            REFERENCES ${sql.id(
              schemaName,
              spec.reference.targetTable,
            )}(${sql.id(spec.reference.targetColumn)})
            ON DELETE ${onDeleteSql}
          `.execute(trx);
        }

        if (spec.indexed) {
          const indexName = await allocateSchemaObjectName(
            trx,
            schemaName,
            buildSafeIdentifierBase(['idx', table.name, spec.name]),
          );
          await sql`
            CREATE INDEX ${sql.id(indexName)}
            ON ${sql.id(schemaName, table.name)} (${sql.id(spec.name)})
          `.execute(trx);
        }

        return spec.name;
      });

      const refreshed = await deps.refreshSchema();
      return inspectSingleColumn(refreshed, validatedTableName, createdFieldName);
    },

    async updateField(
      rawTableName: string,
      rawFieldName: string,
      rawInput: UpdateFieldRequest,
    ): Promise<ManagedColumnMetadata> {
      const input = assertPlainObject(rawInput);
      const schemaName = deps.getSchemaRegistry().schemaName;

      const validatedTableName = assertValidExtensibleOrUserTableName(
        rawTableName,
        'Table name',
      );
      const fieldName = assertValidIdentifier(rawFieldName, 'Column name');

      const { finalColumnName, commitPolyColumnRename } = await deps.dbClient.withTimeout(
        async (trx) => {
          await acquireSchemaDdlLock(trx, schemaName);
          const { registry: liveRegistry } = await loadLiveSchemaState(trx, schemaName);

          const table = resolveExtensibleOrUserTable(
            liveRegistry,
            validatedTableName,
            enableSystemTables,
          );

          if (
            table.isSystem &&
            isReservedSystemColumnOrVirtualField(table.name, fieldName)
          ) {
            throw new AppError(
              'RESERVED_COLUMN',
              `Column "${fieldName}" on table "${table.name}" is a built-in system column and cannot be modified`,
              { table: table.name, column: fieldName },
            );
          }

          const existingCol = table.columns.get(fieldName);
          if (!existingCol) {
            throw new AppError(
              'NOT_FOUND',
              `Column "${fieldName}" not found on table "${table.name}"`,
              { table: table.name, column: fieldName },
            );
          }

          if (existingCol.isPrimaryKey || table.primaryKey.includes(fieldName)) {
            throw new AppError(
              'BAD_REQUEST',
              `Cannot alter primary key column "${fieldName}"`,
              { table: table.name, column: fieldName },
            );
          }

          const hasNewName = input.newName !== undefined;
          const hasType = input.type !== undefined;
          const hasEnumValues = input.enumValues !== undefined;
          const hasNullable = input.nullable !== undefined;
          const hasDefaultProp = Object.prototype.hasOwnProperty.call(
            input,
            'defaultValue',
          );
          const hasDefaultValue =
            hasDefaultProp &&
            input.defaultValue !== undefined &&
            input.defaultValue !== null;
          const shouldDropDefault = hasDefaultProp && input.defaultValue === null;
          const hasUnique = input.unique !== undefined;
          const hasIndexed = input.indexed !== undefined;

          if (
            !hasNewName &&
            !hasType &&
            !hasEnumValues &&
            !hasNullable &&
            !hasDefaultValue &&
            !shouldDropDefault &&
            !hasUnique &&
            !hasIndexed
          ) {
            throw new AppError(
              'BAD_REQUEST',
              'Update payload must specify at least one column change',
            );
          }

          const existingPolyOnUpdate = await listPolymorphicRelationsOnTable(
            trx,
            schemaName,
            liveRegistry,
            deps.polymorphicRelations,
            table.name,
          );

          let finalFieldName = fieldName;
          if (hasNewName) {
            finalFieldName = assertValidIdentifier(input.newName, 'New column name');
            if (
              table.isSystem &&
              isReservedSystemColumnOrVirtualField(table.name, finalFieldName)
            ) {
              throw new AppError(
                'RESERVED_COLUMN',
                `Column "${finalFieldName}" on table "${table.name}" is a built-in system column and cannot be used as a column name`,
                { table: table.name, column: finalFieldName },
              );
            }
            if (finalFieldName !== fieldName && table.columns.has(finalFieldName)) {
              throw new AppError(
                'CONFLICT',
                `Column "${finalFieldName}" already exists on table "${table.name}"`,
                { table: table.name, column: finalFieldName },
              );
            }
            if (
              finalFieldName !== fieldName &&
              existingPolyOnUpdate.some((rel) => rel.name === finalFieldName)
            ) {
              throw new AppError(
                'CONFLICT',
                `Column "${finalFieldName}" collides with polymorphic relation "${finalFieldName}" on table "${table.name}"`,
                { table: table.name, column: finalFieldName },
              );
            }
          }

          let targetType: ManagedFieldType | undefined;
          let nextEnumValues: string[] | undefined;
          if (hasType) {
            targetType = assertManagedFieldType(input.type);
            if (targetType === 'enum') {
              nextEnumValues = validateEnumValues(input.enumValues);
            } else if (hasEnumValues) {
              throw new AppError(
                'BAD_REQUEST',
                'enumValues is only allowed when type is "enum"',
              );
            }
          } else if (hasEnumValues) {
            if (existingCol.isEnum) {
              targetType = 'enum';
              nextEnumValues = validateEnumValues(input.enumValues);
            } else {
              throw new AppError(
                'BAD_REQUEST',
                'Specify type: "enum" when updating enumValues',
              );
            }
          }

          if (
            targetType !== undefined &&
            targetType !== 'text' &&
            existingPolyOnUpdate.some(
              (rel) => rel.type_column === fieldName || rel.key_column === fieldName,
            )
          ) {
            throw new AppError(
              'BAD_REQUEST',
              `Cannot change polymorphic relation column "${fieldName}" to type "${targetType}"; polymorphic columns must remain "text"`,
              { table: table.name, column: fieldName, type: targetType },
            );
          }

          if (hasNullable && typeof input.nullable !== 'boolean') {
            throw new AppError('BAD_REQUEST', 'nullable must be a boolean');
          }
          if (hasUnique && typeof input.unique !== 'boolean') {
            throw new AppError('BAD_REQUEST', 'unique must be a boolean');
          }
          if (hasIndexed && typeof input.indexed !== 'boolean') {
            throw new AppError('BAD_REQUEST', 'indexed must be a boolean');
          }

          const effectiveTypeForDefault: ManagedFieldType | null =
            targetType ?? inferManagedFieldType(existingCol);
          const effectiveEnumValuesForDefault: readonly string[] | undefined =
            targetType === 'enum'
              ? nextEnumValues
              : targetType === undefined && existingCol.isEnum
                ? existingCol.enumValues
                : undefined;

          if (hasDefaultValue) {
            if (!effectiveTypeForDefault) {
              throw new AppError(
                'BAD_REQUEST',
                `Cannot set default value on column "${fieldName}" of unsupported type "${existingCol.udtName}"`,
              );
            }
            buildDefaultValueSql(input.defaultValue, effectiveTypeForDefault, {
              enumValues: effectiveEnumValuesForDefault,
            });
          }

          let oldDefaultExpr: string | null = null;
          let preservedEnumDefaultLabel: string | null = null;
          if (targetType !== undefined || table.isSystem) {
            oldDefaultExpr = await queryColumnDefaultExpr(
              trx,
              schemaName,
              table.name,
              fieldName,
            );
            if (
              !hasDefaultValue &&
              !shouldDropDefault &&
              existingCol.isEnum &&
              targetType === 'enum' &&
              oldDefaultExpr !== null
            ) {
              const parsedLabel = extractSqlTextLiteral(oldDefaultExpr);
              if (parsedLabel !== null && nextEnumValues?.includes(parsedLabel)) {
                preservedEnumDefaultLabel = parsedLabel;
              }
            }
          }

          if (table.isSystem) {
            const effectiveNullable = hasNullable
              ? (input.nullable as boolean)
              : existingCol.isNullable;
            const willHaveDefault = hasDefaultValue
              ? true
              : shouldDropDefault
                ? false
                : targetType !== undefined
                  ? preservedEnumDefaultLabel !== null
                  : existingCol.hasDefault && isNonNullPgDefaultExpr(oldDefaultExpr);

            if (!effectiveNullable && !willHaveDefault) {
              throw new AppError(
                'BAD_REQUEST',
                `Custom column "${finalFieldName}" on system table "${table.name}" must remain nullable or have a defaultValue`,
                { table: table.name, column: finalFieldName },
              );
            }
          }

          let applyPolyStoreColumnRename: (() => void) | undefined;
          if (finalFieldName !== fieldName) {
            await sql`
            ALTER TABLE ${sql.id(schemaName, table.name)}
            RENAME COLUMN ${sql.id(fieldName)} TO ${sql.id(finalFieldName)}
          `.execute(trx);

            applyPolyStoreColumnRename = await syncPolymorphicRelationsForColumnRename(
              trx,
              schemaName,
              liveRegistry,
              deps.polymorphicRelations,
              table.name,
              fieldName,
              finalFieldName,
            );

            await syncSystemTriggersForColumnRename(
              trx,
              schemaName,
              liveRegistry,
              enableSystemTables,
              table.name,
              fieldName,
              finalFieldName,
            );
          }

          if (targetType !== undefined) {
            if (oldDefaultExpr !== null || shouldDropDefault) {
              await sql`
              ALTER TABLE ${sql.id(schemaName, table.name)}
              ALTER COLUMN ${sql.id(finalFieldName)} DROP DEFAULT
            `.execute(trx);
            }
          } else if (shouldDropDefault) {
            await sql`
            ALTER TABLE ${sql.id(schemaName, table.name)}
            ALTER COLUMN ${sql.id(finalFieldName)} DROP DEFAULT
          `.execute(trx);
          }

          let createdEnumRef: { schemaName: string; enumTypeName: string } | undefined;
          if (targetType !== undefined) {
            const previousEnumName = existingCol.isEnum ? existingCol.udtName : undefined;

            if (targetType === 'enum' && nextEnumValues) {
              const enumTypeName = await ensureManagedEnumType(
                trx,
                schemaName,
                table.name,
                finalFieldName,
                nextEnumValues,
              );
              createdEnumRef = { schemaName, enumTypeName };
            }

            const pgTypeSql = buildManagedColumnTypeSql(targetType, createdEnumRef);
            const usingExprSql = existingCol.isEnum
              ? sql`${sql.id(finalFieldName)}::text::${pgTypeSql}`
              : sql`${sql.id(finalFieldName)}::${pgTypeSql}`;

            await sql`
            ALTER TABLE ${sql.id(schemaName, table.name)}
            ALTER COLUMN ${sql.id(finalFieldName)}
            TYPE ${pgTypeSql}
            USING ${usingExprSql}
          `.execute(trx);

            if (previousEnumName) {
              await cleanupOrphanedEnumTypes(trx, schemaName, [previousEnumName]);
            }
          }

          if (hasNullable) {
            if (input.nullable === false) {
              await sql`
              ALTER TABLE ${sql.id(schemaName, table.name)}
              ALTER COLUMN ${sql.id(finalFieldName)} SET NOT NULL
            `.execute(trx);
            } else {
              await sql`
              ALTER TABLE ${sql.id(schemaName, table.name)}
              ALTER COLUMN ${sql.id(finalFieldName)} DROP NOT NULL
            `.execute(trx);
            }
          }

          if (hasDefaultValue && effectiveTypeForDefault) {
            const enumRef =
              createdEnumRef ??
              (effectiveTypeForDefault === 'enum' && existingCol.isEnum
                ? {
                    schemaName,
                    enumTypeName: assertValidIdentifier(existingCol.udtName),
                  }
                : undefined);
            const defaultSql = buildDefaultValueSql(
              input.defaultValue,
              effectiveTypeForDefault,
              {
                enumValues: effectiveEnumValuesForDefault,
                enumRef,
              },
            );
            await sql`
            ALTER TABLE ${sql.id(schemaName, table.name)}
            ALTER COLUMN ${sql.id(finalFieldName)} SET DEFAULT ${defaultSql}
          `.execute(trx);
          } else if (
            preservedEnumDefaultLabel !== null &&
            nextEnumValues &&
            createdEnumRef
          ) {
            const preservedDefaultSql = buildDefaultValueSql(
              preservedEnumDefaultLabel,
              'enum',
              {
                enumValues: nextEnumValues,
                enumRef: createdEnumRef,
              },
            );
            await sql`
            ALTER TABLE ${sql.id(schemaName, table.name)}
            ALTER COLUMN ${sql.id(finalFieldName)} SET DEFAULT ${preservedDefaultSql}
          `.execute(trx);
          }

          if (hasUnique) {
            const existingUniques = await querySingleColumnUniqueObjects(
              trx,
              schemaName,
              {
                tableName: table.name,
                columnName: finalFieldName,
              },
            );

            if (input.unique === true) {
              if (existingUniques.length === 0) {
                const conName = await allocateSchemaObjectName(
                  trx,
                  schemaName,
                  buildSafeIdentifierBase([table.name, finalFieldName, 'key']),
                );
                await sql`
                ALTER TABLE ${sql.id(schemaName, table.name)}
                ADD CONSTRAINT ${sql.id(conName)} UNIQUE (${sql.id(finalFieldName)})
              `.execute(trx);
              }
            } else {
              for (const uRow of existingUniques) {
                const validName = assertValidIdentifier(uRow.object_name);
                if (uRow.kind === 'constraint') {
                  await sql`
                  ALTER TABLE ${sql.id(schemaName, table.name)}
                  DROP CONSTRAINT ${sql.id(validName)}
                `.execute(trx);
                } else {
                  await sql`DROP INDEX ${sql.id(schemaName, validName)}`.execute(trx);
                }
              }
            }
          }

          if (hasIndexed) {
            const existingIndexes = await querySingleColumnNonUniqueBtreeIndexes(
              trx,
              schemaName,
              {
                tableName: table.name,
                columnName: finalFieldName,
              },
            );

            if (input.indexed === true) {
              if (existingIndexes.length === 0) {
                const idxName = await allocateSchemaObjectName(
                  trx,
                  schemaName,
                  buildSafeIdentifierBase(['idx', table.name, finalFieldName]),
                );
                await sql`
                CREATE INDEX ${sql.id(idxName)}
                ON ${sql.id(schemaName, table.name)} (${sql.id(finalFieldName)})
              `.execute(trx);
              }
            } else {
              for (const idxRow of existingIndexes) {
                const validIdx = assertValidIdentifier(idxRow.index_name);
                await sql`DROP INDEX ${sql.id(schemaName, validIdx)}`.execute(trx);
              }
            }
          }

          return {
            finalColumnName: finalFieldName,
            commitPolyColumnRename: applyPolyStoreColumnRename,
          };
        },
      );

      commitPolyColumnRename?.();

      const refreshed = await deps.refreshSchema();
      return inspectSingleColumn(refreshed, validatedTableName, finalColumnName);
    },

    async deleteField(
      rawTableName: string,
      rawFieldName: string,
      options?: DeleteFieldOptions,
    ): Promise<DeleteFieldResult> {
      const schemaName = deps.getSchemaRegistry().schemaName;
      const validatedTableName = assertValidExtensibleOrUserTableName(
        rawTableName,
        'Table name',
      );
      const fieldName = assertValidIdentifier(rawFieldName, 'Column name');

      const commitPolyColumnDelete = await deps.dbClient.withTimeout(async (trx) => {
        await acquireSchemaDdlLock(trx, schemaName);
        const { registry: liveRegistry } = await loadLiveSchemaState(trx, schemaName);

        const table = resolveExtensibleOrUserTable(
          liveRegistry,
          validatedTableName,
          enableSystemTables,
        );

        if (
          table.isSystem &&
          isReservedSystemColumnOrVirtualField(table.name, fieldName)
        ) {
          throw new AppError(
            'RESERVED_COLUMN',
            `Column "${fieldName}" on table "${table.name}" is a built-in system column and cannot be deleted`,
            { table: table.name, column: fieldName },
          );
        }

        const existingCol = table.columns.get(fieldName);

        if (!existingCol) {
          throw new AppError(
            'NOT_FOUND',
            `Column "${fieldName}" not found on table "${table.name}"`,
            { table: table.name, column: fieldName },
          );
        }

        if (existingCol.isPrimaryKey || table.primaryKey.includes(fieldName)) {
          throw new AppError(
            'BAD_REQUEST',
            `Cannot drop primary key column "${fieldName}"`,
            { table: table.name, column: fieldName },
          );
        }

        await assertConfirmDeleteIfNonEmpty(
          trx,
          schemaName,
          table.name,
          options?.confirmDelete,
          (cnt, rowCount) =>
            new AppError(
              'CONFLICT',
              `Table "${table.name}" contains ${cnt} row(s); pass confirmDelete: true to delete column "${fieldName}"`,
              {
                table: table.name,
                column: fieldName,
                rowCount,
              },
            ),
        );

        const applyPolyStoreColumnDelete = await syncPolymorphicRelationsForColumnDelete(
          trx,
          schemaName,
          liveRegistry,
          deps.polymorphicRelations,
          table.name,
          fieldName,
        );

        await sql`
          ALTER TABLE ${sql.id(schemaName, table.name)}
          DROP COLUMN ${sql.id(fieldName)}
        `.execute(trx);

        if (existingCol.isEnum) {
          await cleanupOrphanedEnumTypes(trx, schemaName, [existingCol.udtName]);
        }

        return applyPolyStoreColumnDelete;
      });

      commitPolyColumnDelete();

      await deps.refreshSchema();
      return {
        deleted: true,
        table: validatedTableName,
        column: fieldName,
      };
    },

    async createRelationship(
      rawInput: CreateRelationshipRequest,
    ): Promise<CreateRelationshipResult> {
      const input = assertPlainObject(rawInput);
      const schemaName = deps.getSchemaRegistry().schemaName;

      if (input.kind === 'many-to-one') {
        const validatedSrcName = assertValidExtensibleOrUserTableName(
          input.sourceTable,
          'Source table',
        );
        const sourceColumn = assertValidIdentifier(input.sourceColumn, 'Source column');
        const targetTableName = assertValidIdentifier(input.targetTable, 'Target table');

        if (input.nullable !== undefined && typeof input.nullable !== 'boolean') {
          throw new AppError('BAD_REQUEST', 'nullable must be a boolean');
        }
        const nullable = input.nullable !== false;

        const m2oOutcome = await deps.dbClient.withTimeout(async (trx) => {
          await acquireSchemaDdlLock(trx, schemaName);
          const { registry: liveRegistry, singleUniqueColumns } =
            await loadLiveSchemaState(trx, schemaName);

          const srcTable = resolveExtensibleOrUserTable(
            liveRegistry,
            validatedSrcName,
            enableSystemTables,
          );
          if (
            srcTable.isSystem &&
            isReservedSystemColumnOrVirtualField(srcTable.name, sourceColumn)
          ) {
            throw new AppError(
              'RESERVED_COLUMN',
              `Column "${sourceColumn}" on table "${srcTable.name}" is a built-in system column and cannot be modified`,
              { table: srcTable.name, column: sourceColumn },
            );
          }

          const dstTable = resolveReferencableTargetTable(
            liveRegistry,
            targetTableName,
            enableSystemTables,
          );
          const targetColumn = resolveTargetColumnName(dstTable, input.targetColumn);
          assertTargetColumnIsUnique(dstTable, targetColumn, singleUniqueColumns);

          const targetColSchema = dstTable.columns.get(targetColumn);
          if (!targetColSchema) {
            throw new AppError(
              'NOT_FOUND',
              `Column "${targetColumn}" not found on table "${dstTable.name}"`,
            );
          }

          const existingSrcCol = srcTable.columns.get(sourceColumn);
          if (srcTable.isSystem && !existingSrcCol && !nullable) {
            throw new AppError(
              'BAD_REQUEST',
              `Custom foreign key column "${sourceColumn}" on system table "${srcTable.name}" must be nullable (or create the column with a defaultValue first)`,
              { table: srcTable.name, column: sourceColumn },
            );
          }

          const effectiveNullable = existingSrcCol ? existingSrcCol.isNullable : nullable;
          const onDelete = resolveForeignKeyOnDelete(
            input.onDelete,
            dstTable.name,
            effectiveNullable,
          );

          const duplicateFk = srcTable.foreignKeys.find(
            (fk) =>
              fk.columns.length === 1 &&
              fk.columns[0] === sourceColumn &&
              fk.referencedTable === dstTable.name &&
              fk.referencedColumns.length === 1 &&
              fk.referencedColumns[0] === targetColumn,
          );
          if (duplicateFk) {
            throw new AppError(
              'CONFLICT',
              `Foreign key on "${srcTable.name}.${sourceColumn}" referencing "${dstTable.name}.${targetColumn}" already exists`,
              {
                table: srcTable.name,
                column: sourceColumn,
                constraintName: duplicateFk.constraintName,
              },
            );
          }

          if (!existingSrcCol) {
            const fkColTypeSql = buildMatchingFkColumnTypeSql(
              schemaName,
              targetColSchema,
            );
            const nullabilitySql = nullable ? sql`NULL` : sql`NOT NULL`;
            await sql`
              ALTER TABLE ${sql.id(schemaName, srcTable.name)}
              ADD COLUMN ${sql.id(sourceColumn)} ${fkColTypeSql} ${nullabilitySql}
            `.execute(trx);
          }

          const fkConName = await allocateSchemaObjectName(
            trx,
            schemaName,
            buildSafeIdentifierBase([srcTable.name, sourceColumn, 'fkey']),
          );
          const onDeleteSql = buildOnDeleteSql(onDelete);

          await sql`
            ALTER TABLE ${sql.id(schemaName, srcTable.name)}
            ADD CONSTRAINT ${sql.id(fkConName)}
            FOREIGN KEY (${sql.id(sourceColumn)})
            REFERENCES ${sql.id(schemaName, dstTable.name)}(${sql.id(targetColumn)})
            ON DELETE ${onDeleteSql}
          `.execute(trx);

          const coveringCheck = await sql<{ found: number }>`
            SELECT 1 AS found
            FROM pg_catalog.pg_index i
            JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
            JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
            JOIN pg_catalog.pg_am am ON am.oid = ic.relam
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
            JOIN pg_catalog.pg_attribute a
              ON a.attrelid = i.indrelid AND a.attnum = k.attnum
            WHERE n.nspname = ${schemaName}
              AND c.relname = ${srcTable.name}
              AND am.amname = 'btree'
              AND i.indisvalid
              AND i.indisready
              AND i.indpred IS NULL
              AND i.indnkeyatts >= 1
              AND k.ord = 1
              AND k.attnum > 0
              AND a.attname = ${sourceColumn}
            LIMIT 1
          `.execute(trx);

          if (coveringCheck.rows.length === 0) {
            const indexName = await allocateSchemaObjectName(
              trx,
              schemaName,
              buildSafeIdentifierBase(['idx', srcTable.name, sourceColumn]),
            );
            await sql`
              CREATE INDEX ${sql.id(indexName)}
              ON ${sql.id(schemaName, srcTable.name)} (${sql.id(sourceColumn)})
            `.execute(trx);
          }

          return {
            sourceTable: srcTable.name,
            targetTable: dstTable.name,
            targetColumn,
            constraintName: fkConName,
            onDelete,
          };
        });

        const refreshed = await deps.refreshSchema();
        const refreshedSrc = refreshed.tables.get(m2oOutcome.sourceTable);
        const relations = refreshedSrc
          ? Array.from(refreshedSrc.relations.values()).filter(
              (rel) =>
                rel.kind === 'many-to-one' &&
                rel.sourceColumn === sourceColumn &&
                rel.targetTable === m2oOutcome.targetTable,
            )
          : [];

        return {
          kind: 'many-to-one',
          sourceTable: m2oOutcome.sourceTable,
          sourceColumn,
          targetTable: m2oOutcome.targetTable,
          targetColumn: m2oOutcome.targetColumn,
          constraintName: m2oOutcome.constraintName,
          onDelete: m2oOutcome.onDelete,
          relations,
        };
      }

      if (input.kind === 'many-to-many') {
        const validatedSrcName = assertValidExtensibleOrUserTableName(
          input.sourceTable,
          'Source table',
        );
        const dstTableName = assertValidIdentifier(input.targetTable, 'Target table');

        const m2mOutcome = await deps.dbClient.withTimeout(async (trx) => {
          await acquireSchemaDdlLock(trx, schemaName);
          const { registry: liveRegistry, allRelationNames } = await loadLiveSchemaState(
            trx,
            schemaName,
          );

          const srcTable = resolveExtensibleOrUserTable(
            liveRegistry,
            validatedSrcName,
            enableSystemTables,
          );
          const dstTable = resolveReferencableTargetTable(
            liveRegistry,
            dstTableName,
            enableSystemTables,
          );

          const srcPkName = resolveTargetColumnName(srcTable, undefined);
          const dstPkName = resolveTargetColumnName(dstTable, undefined);
          const srcPkCol = srcTable.columns.get(srcPkName);
          const dstPkCol = dstTable.columns.get(dstPkName);
          if (!srcPkCol || !dstPkCol) {
            throw new AppError('BAD_REQUEST', 'Primary key metadata missing');
          }

          const cleanSrcTableName = srcTable.name.toLowerCase().startsWith(SYSTEM_PREFIX)
            ? srcTable.name.slice(SYSTEM_PREFIX.length)
            : srcTable.name;
          const cleanDstTableName = dstTable.name.toLowerCase().startsWith(SYSTEM_PREFIX)
            ? dstTable.name.slice(SYSTEM_PREFIX.length)
            : dstTable.name;

          const rawJunctionName =
            input.junctionTable !== undefined
              ? input.junctionTable
              : buildDefaultManyToManyJunctionName(cleanSrcTableName, cleanDstTableName);
          const junctionTable = assertValidUserTableName(
            rawJunctionName,
            'Junction table',
          );

          if (
            liveRegistry.tables.has(junctionTable) ||
            allRelationNames.has(junctionTable)
          ) {
            throw new AppError(
              'CONFLICT',
              `Junction table "${junctionTable}" already exists`,
              { table: junctionTable },
            );
          }

          const isSelfM2M = srcTable.name === dstTable.name;
          const singularSrc = singularizeIdentifier(srcTable.name);
          const singularDst = singularizeIdentifier(cleanDstTableName);

          let defaultSrcCol = isSelfM2M
            ? `source_${buildSafeIdentifierBase([singularSrc], 53)}_id`
            : `${buildSafeIdentifierBase([singularSrc], 60)}_id`;
          let defaultDstCol = isSelfM2M
            ? `target_${buildSafeIdentifierBase([singularDst], 53)}_id`
            : `${buildSafeIdentifierBase([singularDst], 60)}_id`;

          if (defaultSrcCol === defaultDstCol) {
            defaultSrcCol = `source_${buildSafeIdentifierBase([singularSrc], 53)}_id`;
            defaultDstCol = `target_${buildSafeIdentifierBase([singularDst], 53)}_id`;
          }

          const sourceColumn = assertValidIdentifier(
            input.sourceColumn ?? defaultSrcCol,
            'Source column',
          );
          const targetColumn = assertValidIdentifier(
            input.targetColumn ?? defaultDstCol,
            'Target column',
          );

          if (sourceColumn === targetColumn) {
            throw new AppError(
              'BAD_REQUEST',
              'sourceColumn and targetColumn on junction table must be distinct',
            );
          }

          const reservedInBatch = new Set<string>([junctionTable]);
          const srcFkTypeSql = buildMatchingFkColumnTypeSql(schemaName, srcPkCol);
          const dstFkTypeSql = buildMatchingFkColumnTypeSql(schemaName, dstPkCol);

          const srcConName = await allocateSchemaObjectName(
            trx,
            schemaName,
            buildSafeIdentifierBase([junctionTable, sourceColumn, 'fkey']),
            reservedInBatch,
          );
          const dstConName = await allocateSchemaObjectName(
            trx,
            schemaName,
            buildSafeIdentifierBase([junctionTable, targetColumn, 'fkey']),
            reservedInBatch,
          );

          await sql`
            CREATE TABLE ${sql.id(schemaName, junctionTable)} (
              ${sql.id(sourceColumn)} ${srcFkTypeSql} NOT NULL,
              ${sql.id(targetColumn)} ${dstFkTypeSql} NOT NULL,
              PRIMARY KEY (${sql.id(sourceColumn)}, ${sql.id(targetColumn)}),
              CONSTRAINT ${sql.id(srcConName)}
                FOREIGN KEY (${sql.id(sourceColumn)})
                REFERENCES ${sql.id(schemaName, srcTable.name)}(${sql.id(srcPkName)})
                ON DELETE CASCADE,
              CONSTRAINT ${sql.id(dstConName)}
                FOREIGN KEY (${sql.id(targetColumn)})
                REFERENCES ${sql.id(schemaName, dstTable.name)}(${sql.id(dstPkName)})
                ON DELETE CASCADE
            )
          `.execute(trx);

          const targetIndexName = await allocateSchemaObjectName(
            trx,
            schemaName,
            buildSafeIdentifierBase(['idx', junctionTable, targetColumn]),
            reservedInBatch,
          );
          await sql`
            CREATE INDEX ${sql.id(targetIndexName)}
            ON ${sql.id(schemaName, junctionTable)} (${sql.id(targetColumn)})
          `.execute(trx);

          await syncSystemTablesForTableCreate(
            trx,
            schemaName,
            liveRegistry,
            enableSystemTables,
            junctionTable,
          );

          return {
            sourceTable: srcTable.name,
            targetTable: dstTable.name,
            junctionTable,
            sourceColumn,
            targetColumn,
          };
        });

        const refreshed = await deps.refreshSchema();
        const relations: RelationSchema[] = [];
        const refreshedSrc = refreshed.tables.get(m2mOutcome.sourceTable);
        if (refreshedSrc) {
          for (const rel of refreshedSrc.relations.values()) {
            if (
              rel.kind === 'many-to-many' &&
              rel.junctionTable === m2mOutcome.junctionTable
            ) {
              relations.push(rel);
            }
          }
        }
        if (m2mOutcome.targetTable !== m2mOutcome.sourceTable) {
          const refreshedDst = refreshed.tables.get(m2mOutcome.targetTable);
          if (refreshedDst) {
            for (const rel of refreshedDst.relations.values()) {
              if (
                rel.kind === 'many-to-many' &&
                rel.junctionTable === m2mOutcome.junctionTable
              ) {
                relations.push(rel);
              }
            }
          }
        }

        return {
          kind: 'many-to-many',
          sourceTable: m2mOutcome.sourceTable,
          targetTable: m2mOutcome.targetTable,
          junctionTable: m2mOutcome.junctionTable,
          sourceColumn: m2mOutcome.sourceColumn,
          targetColumn: m2mOutcome.targetColumn,
          relations,
        };
      }

      if (input.kind === 'polymorphic') {
        const relationName = assertValidIdentifier(input.name, 'Relation name');
        if (relationName.startsWith('_')) {
          throw new AppError(
            'BAD_REQUEST',
            `Relation name "${relationName}" cannot start with "_"`,
            { name: relationName },
          );
        }

        const validatedSrcName = assertValidExtensibleOrUserTableName(
          input.sourceTable,
          'Source table',
        );
        const typeColumn = assertValidIdentifier(
          input.typeColumn ?? `${relationName}_table`,
          'Type column',
        );
        const keyColumn = assertValidIdentifier(
          input.keyColumn ?? `${relationName}_id`,
          'Key column',
        );

        if (typeColumn === keyColumn) {
          throw new AppError(
            'BAD_REQUEST',
            'typeColumn and keyColumn must be distinct column names',
            { typeColumn, keyColumn },
          );
        }

        if (relationName === typeColumn || relationName === keyColumn) {
          throw new AppError(
            'BAD_REQUEST',
            `Relation name "${relationName}" cannot match typeColumn or keyColumn`,
            { name: relationName, typeColumn, keyColumn },
          );
        }

        if (input.nullable !== undefined && typeof input.nullable !== 'boolean') {
          throw new AppError('BAD_REQUEST', 'nullable must be a boolean');
        }
        const nullable = input.nullable !== false;

        if (!Array.isArray(input.allowedTables) || input.allowedTables.length === 0) {
          throw new AppError(
            'BAD_REQUEST',
            'allowedTables must be a non-empty array of table names',
          );
        }
        const rawAllowedTables: unknown[] = input.allowedTables;

        const polyOutcome = await deps.dbClient.withTimeout(async (trx) => {
          await acquireSchemaDdlLock(trx, schemaName);
          const { registry: liveRegistry } = await loadLiveSchemaState(trx, schemaName);

          const srcTable = resolveExtensibleOrUserTable(
            liveRegistry,
            validatedSrcName,
            enableSystemTables,
          );

          if (srcTable.isSystem) {
            for (const candidateField of [relationName, typeColumn, keyColumn]) {
              if (isReservedSystemColumnOrVirtualField(srcTable.name, candidateField)) {
                throw new AppError(
                  'RESERVED_COLUMN',
                  `Column or relation name "${candidateField}" on table "${srcTable.name}" is reserved by the platform`,
                  { table: srcTable.name, column: candidateField },
                );
              }
            }
          }

          if (srcTable.columns.has(relationName)) {
            throw new AppError(
              'CONFLICT',
              `Relation name "${relationName}" collides with an existing column on table "${srcTable.name}"`,
              { table: srcTable.name, name: relationName },
            );
          }

          if (srcTable.foreignKeys.some((fk) => fk.constraintName === relationName)) {
            throw new AppError(
              'CONFLICT',
              `Relation name "${relationName}" collides with an existing foreign key constraint on table "${srcTable.name}"`,
              { table: srcTable.name, name: relationName },
            );
          }

          const cachedSrcTable = deps.getSchemaRegistry().tables.get(srcTable.name);
          if (cachedSrcTable?.relations.has(relationName)) {
            throw new AppError(
              'CONFLICT',
              `Relation "${relationName}" already exists on table "${srcTable.name}"`,
              { table: srcTable.name, name: relationName },
            );
          }

          const existingPolys = await listPolymorphicRelationsOnTable(
            trx,
            schemaName,
            liveRegistry,
            deps.polymorphicRelations,
            srcTable.name,
          );
          if (existingPolys.some((rel) => rel.name === relationName)) {
            throw new AppError(
              'CONFLICT',
              `Relation "${relationName}" already exists on table "${srcTable.name}"`,
              { table: srcTable.name, name: relationName },
            );
          }
          for (const rel of existingPolys) {
            const sharedColumn =
              rel.type_column === typeColumn || rel.key_column === typeColumn
                ? typeColumn
                : rel.type_column === keyColumn || rel.key_column === keyColumn
                  ? keyColumn
                  : null;
            if (sharedColumn !== null) {
              throw new AppError(
                'CONFLICT',
                `Column "${sharedColumn}" is already used by polymorphic relation "${rel.name}"`,
                {
                  table: srcTable.name,
                  column: sharedColumn,
                  existingRelation: rel.name,
                },
              );
            }
          }

          const allowedTables = validateAndDeduplicateAllowedTables(
            rawAllowedTables,
            liveRegistry,
            enableSystemTables,
          );

          const existingTypeCol = srcTable.columns.get(typeColumn);
          const existingKeyCol = srcTable.columns.get(keyColumn);

          if (existingTypeCol) {
            const udt = existingTypeCol.udtName.toLowerCase();
            if (udt !== 'text' && udt !== 'varchar' && udt !== 'bpchar') {
              throw new AppError(
                'BAD_REQUEST',
                `Existing column "${srcTable.name}.${typeColumn}" must be text or varchar (found "${existingTypeCol.udtName}")`,
                {
                  table: srcTable.name,
                  column: typeColumn,
                  udtName: existingTypeCol.udtName,
                },
              );
            }
          }

          if (existingKeyCol) {
            const udt = existingKeyCol.udtName.toLowerCase();
            if (udt !== 'text' && udt !== 'varchar' && udt !== 'bpchar') {
              throw new AppError(
                'BAD_REQUEST',
                `Existing column "${srcTable.name}.${keyColumn}" must be text or varchar (found "${existingKeyCol.udtName}")`,
                {
                  table: srcTable.name,
                  column: keyColumn,
                  udtName: existingKeyCol.udtName,
                },
              );
            }
          }

          if (srcTable.isSystem) {
            const typeDefaultExpr = existingTypeCol
              ? await queryColumnDefaultExpr(trx, schemaName, srcTable.name, typeColumn)
              : null;
            const keyDefaultExpr = existingKeyCol
              ? await queryColumnDefaultExpr(trx, schemaName, srcTable.name, keyColumn)
              : null;
            const typeHasNonNullDefault = isNonNullPgDefaultExpr(typeDefaultExpr);
            const keyHasNonNullDefault = isNonNullPgDefaultExpr(keyDefaultExpr);

            if (
              !nullable &&
              (!existingTypeCol ||
                !typeHasNonNullDefault ||
                !existingKeyCol ||
                !keyHasNonNullDefault)
            ) {
              throw new AppError(
                'BAD_REQUEST',
                `Custom polymorphic columns on system table "${srcTable.name}" must be nullable (or pre-exist with default values)`,
                { table: srcTable.name, typeColumn, keyColumn },
              );
            }

            if (typeHasNonNullDefault || keyHasNonNullDefault) {
              if (!typeHasNonNullDefault || !keyHasNonNullDefault) {
                throw new AppError(
                  'BAD_REQUEST',
                  `Polymorphic columns "${typeColumn}" and "${keyColumn}" on system table "${srcTable.name}" must either both have non-null defaults or both default to null`,
                  { table: srcTable.name, typeColumn, keyColumn },
                );
              }
              if (typeDefaultExpr !== null) {
                const literalTypeDefault = extractSqlTextLiteral(typeDefaultExpr);
                if (
                  literalTypeDefault !== null &&
                  !allowedTables.includes(literalTypeDefault)
                ) {
                  throw new AppError(
                    'BAD_REQUEST',
                    `Default value "${literalTypeDefault}" on column "${srcTable.name}.${typeColumn}" must be included in allowedTables`,
                    {
                      table: srcTable.name,
                      typeColumn,
                      defaultValue: literalTypeDefault,
                      allowedTables,
                    },
                  );
                }
              }
            }
          }

          if (existingTypeCol) {
            if (!nullable && existingTypeCol.isNullable) {
              await sql`
                ALTER TABLE ${sql.id(schemaName, srcTable.name)}
                ALTER COLUMN ${sql.id(typeColumn)} SET NOT NULL
              `.execute(trx);
            }
          } else {
            const nullabilitySql = nullable ? sql`NULL` : sql`NOT NULL`;
            await sql`
              ALTER TABLE ${sql.id(schemaName, srcTable.name)}
              ADD COLUMN ${sql.id(typeColumn)} TEXT ${nullabilitySql}
            `.execute(trx);
          }

          if (existingKeyCol) {
            if (!nullable && existingKeyCol.isNullable) {
              await sql`
                ALTER TABLE ${sql.id(schemaName, srcTable.name)}
                ALTER COLUMN ${sql.id(keyColumn)} SET NOT NULL
              `.execute(trx);
            }
          } else {
            const nullabilitySql = nullable ? sql`NULL` : sql`NOT NULL`;
            await sql`
              ALTER TABLE ${sql.id(schemaName, srcTable.name)}
              ADD COLUMN ${sql.id(keyColumn)} TEXT ${nullabilitySql}
            `.execute(trx);
          }

          const checkConName = await allocateSchemaObjectName(
            trx,
            schemaName,
            buildSafeIdentifierBase([srcTable.name, relationName, 'poly_check']),
          );

          await sql`
            ALTER TABLE ${sql.id(schemaName, srcTable.name)}
            ADD CONSTRAINT ${sql.id(checkConName)}
            CHECK (${buildPolymorphicCheckExprSql(typeColumn, keyColumn, allowedTables)})
          `.execute(trx);

          const compositeIdxCheck = await sql<{ found: number }>`
            SELECT 1 AS found
            FROM pg_catalog.pg_index i
            JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
            JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
            JOIN pg_catalog.pg_am am ON am.oid = ic.relam
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = ${schemaName}
              AND c.relname = ${srcTable.name}
              AND am.amname = 'btree'
              AND i.indisvalid
              AND i.indisready
              AND i.indpred IS NULL
              AND i.indnkeyatts >= 2
              AND ARRAY(
                SELECT COALESCE(a.attname::text, '')
                FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                LEFT JOIN pg_catalog.pg_attribute a
                  ON a.attrelid = i.indrelid AND a.attnum = k.attnum AND k.attnum > 0
                WHERE k.ord <= 2
                ORDER BY k.ord
              ) = ARRAY[${typeColumn}::text, ${keyColumn}::text]
            LIMIT 1
          `.execute(trx);

          if (compositeIdxCheck.rows.length === 0) {
            const indexName = await allocateSchemaObjectName(
              trx,
              schemaName,
              buildSafeIdentifierBase(['idx', srcTable.name, typeColumn, keyColumn]),
            );
            await sql`
              CREATE INDEX ${sql.id(indexName)}
              ON ${sql.id(schemaName, srcTable.name)} (${sql.id(typeColumn)}, ${sql.id(keyColumn)})
            `.execute(trx);
          }

          if (canUseSystemRelationsTable(liveRegistry)) {
            await sql`
              INSERT INTO ${sql.id(schemaName, 'system_relations')} (
                name,
                source_table,
                type_column,
                key_column,
                allowed_tables
              )
              VALUES (
                ${relationName},
                ${srcTable.name},
                ${typeColumn},
                ${keyColumn},
                ${allowedTables}
              )
              ON CONFLICT (source_table, name) DO UPDATE SET
                type_column = EXCLUDED.type_column,
                key_column = EXCLUDED.key_column,
                allowed_tables = EXCLUDED.allowed_tables
            `.execute(trx);
          }

          return {
            sourceTable: srcTable.name,
            allowedTables,
            constraintName: checkConName,
          };
        });

        if (deps.polymorphicRelations) {
          const existingIdx = deps.polymorphicRelations.findIndex(
            (entry) =>
              entry.sourceTable === polyOutcome.sourceTable &&
              entry.name === relationName,
          );
          const nextEntry: PolymorphicRelationConfig = {
            name: relationName,
            sourceTable: polyOutcome.sourceTable,
            typeColumn,
            keyColumn,
            allowedTables: [...polyOutcome.allowedTables],
          };
          if (existingIdx >= 0) {
            deps.polymorphicRelations[existingIdx] = nextEntry;
          } else {
            deps.polymorphicRelations.push(nextEntry);
          }
        }

        const refreshed = await deps.refreshSchema();
        const refreshedSrc = refreshed.tables.get(polyOutcome.sourceTable);
        const relations = refreshedSrc
          ? Array.from(refreshedSrc.relations.values()).filter(
              (rel) => rel.kind === 'polymorphic' && rel.name === relationName,
            )
          : [];

        return {
          kind: 'polymorphic',
          name: relationName,
          sourceTable: polyOutcome.sourceTable,
          typeColumn,
          keyColumn,
          allowedTables: polyOutcome.allowedTables,
          constraintName: polyOutcome.constraintName,
          relations,
        };
      }

      throw new AppError(
        'BAD_REQUEST',
        'Relationship kind must be "many-to-one", "many-to-many", or "polymorphic"',
        { kind: input.kind },
      );
    },

    async updateRelationship(
      rawTableName: string,
      rawConstraintName: string,
      rawInput: UpdateRelationshipRequest,
    ): Promise<UpdateRelationshipResult> {
      const input = assertPlainObject(rawInput);
      const schemaName = deps.getSchemaRegistry().schemaName;
      const validatedTableName = assertValidExtensibleOrUserTableName(
        rawTableName,
        'Table name',
      );
      const constraintName = assertValidIdentifier(rawConstraintName, 'Constraint name');

      const hasOnDelete = input.onDelete !== undefined;
      const hasAllowedTables = input.allowedTables !== undefined;

      if (!hasOnDelete && !hasAllowedTables) {
        throw new AppError(
          'BAD_REQUEST',
          'Update payload must specify "onDelete" (for foreign keys) or "allowedTables" (for polymorphic relationships)',
        );
      }
      if (hasOnDelete && hasAllowedTables) {
        throw new AppError(
          'BAD_REQUEST',
          'Specify either "onDelete" or "allowedTables", not both',
        );
      }

      type InternalUpdateOutcome =
        | {
            kind: 'many-to-one';
            sourceTable: string;
            sourceColumn: string;
            targetTable: string;
            targetColumn: string;
            constraintName: string;
            onDelete: MutableForeignKeyOnDelete;
          }
        | {
            kind: 'polymorphic';
            name: string;
            sourceTable: string;
            typeColumn: string;
            keyColumn: string;
            allowedTables: string[];
            constraintName: string;
          };

      const outcome = await deps.dbClient.withTimeout(
        async (trx): Promise<InternalUpdateOutcome> => {
          await acquireSchemaDdlLock(trx, schemaName);
          const { registry: liveRegistry } = await loadLiveSchemaState(trx, schemaName);

          const table = resolveExtensibleOrUserTable(
            liveRegistry,
            validatedTableName,
            enableSystemTables,
          );
          const fk = table.foreignKeys.find((f) => f.constraintName === constraintName);

          if (fk) {
            if (
              table.isSystem &&
              fk.columns.some((col) =>
                isReservedSystemColumnOrVirtualField(table.name, col),
              )
            ) {
              throw new AppError(
                'RESERVED_COLUMN',
                `Relationship "${constraintName}" on table "${table.name}" is a built-in system relationship and cannot be modified`,
                { table: table.name, constraintName },
              );
            }

            const lowerRefTable = fk.referencedTable.toLowerCase();
            if (
              INTERNAL_SYSTEM_TABLES.has(lowerRefTable) ||
              (!enableSystemTables && lowerRefTable.startsWith(SYSTEM_PREFIX))
            ) {
              throw new AppError(
                'NOT_FOUND',
                `Foreign key constraint or relation "${constraintName}" not found on table "${table.name}"`,
                { table: table.name, constraintName },
              );
            }

            const dstTable = resolveReferencableTargetTable(
              liveRegistry,
              fk.referencedTable,
              enableSystemTables,
            );

            if (!hasOnDelete) {
              throw new AppError(
                'BAD_REQUEST',
                `Foreign key "${constraintName}" only supports updating "onDelete"`,
                { table: table.name, constraintName },
              );
            }

            if (fk.columns.length !== 1 || fk.referencedColumns.length !== 1) {
              throw new AppError(
                'BAD_REQUEST',
                `Composite foreign key "${constraintName}" cannot be updated via Schema Builder`,
                { table: table.name, constraintName },
              );
            }

            const sourceCol = fk.columns[0] ?? '';
            const targetCol = fk.referencedColumns[0] ?? '';
            const isNullable = table.columns.get(sourceCol)?.isNullable === true;
            const onDelete = resolveForeignKeyOnDelete(
              input.onDelete,
              dstTable.name,
              isNullable,
              sourceCol,
            );
            const onDeleteSql = buildOnDeleteSql(onDelete);

            await sql`
              ALTER TABLE ${sql.id(schemaName, table.name)}
              DROP CONSTRAINT ${sql.id(fk.constraintName)},
              ADD CONSTRAINT ${sql.id(fk.constraintName)}
                FOREIGN KEY (${sql.id(sourceCol)})
                REFERENCES ${sql.id(schemaName, dstTable.name)}(${sql.id(targetCol)})
                ON DELETE ${onDeleteSql}
            `.execute(trx);

            return {
              kind: 'many-to-one',
              sourceTable: table.name,
              sourceColumn: sourceCol,
              targetTable: dstTable.name,
              targetColumn: targetCol,
              constraintName: fk.constraintName,
              onDelete,
            };
          }

          const matched = await findPolymorphicRelationOnTable(
            trx,
            schemaName,
            liveRegistry,
            deps.polymorphicRelations,
            table.name,
            constraintName,
          );

          if (!matched) {
            throw new AppError(
              'NOT_FOUND',
              `Foreign key constraint or relation "${constraintName}" not found on table "${table.name}"`,
              { table: table.name, constraintName },
            );
          }

          if (
            table.isSystem &&
            (isReservedSystemColumnOrVirtualField(table.name, matched.typeColumn) ||
              isReservedSystemColumnOrVirtualField(table.name, matched.keyColumn))
          ) {
            throw new AppError(
              'RESERVED_COLUMN',
              `Relationship "${matched.name}" on table "${table.name}" uses a built-in system column and cannot be modified`,
              { table: table.name, constraintName },
            );
          }

          if (!hasAllowedTables) {
            throw new AppError(
              'BAD_REQUEST',
              `Polymorphic relationship "${matched.name}" only supports updating "allowedTables"`,
              { table: table.name, name: matched.name },
            );
          }

          if (!Array.isArray(input.allowedTables) || input.allowedTables.length === 0) {
            throw new AppError(
              'BAD_REQUEST',
              'allowedTables must be a non-empty array of table names',
            );
          }

          const allowedTables = validateAndDeduplicateAllowedTables(
            input.allowedTables as unknown[],
            liveRegistry,
            enableSystemTables,
          );

          const newCheckConName = await rebuildPolymorphicCheckConstraint(
            trx,
            schemaName,
            table.name,
            [table.name],
            matched.name,
            matched.typeColumn,
            matched.keyColumn,
            allowedTables,
          );

          if (canUseSystemRelationsTable(liveRegistry)) {
            await sql`
              UPDATE ${sql.id(schemaName, 'system_relations')}
              SET allowed_tables = ${allowedTables}
              WHERE source_table = ${table.name}
                AND name = ${matched.name}
            `.execute(trx);
          }

          return {
            kind: 'polymorphic',
            name: matched.name,
            sourceTable: table.name,
            typeColumn: matched.typeColumn,
            keyColumn: matched.keyColumn,
            allowedTables,
            constraintName: newCheckConName ?? '',
          };
        },
      );

      if (outcome.kind === 'polymorphic' && deps.polymorphicRelations) {
        for (const entry of deps.polymorphicRelations) {
          if (entry.sourceTable === outcome.sourceTable && entry.name === outcome.name) {
            entry.allowedTables = [...outcome.allowedTables];
          }
        }
      }

      const refreshed = await deps.refreshSchema();
      const refreshedSrc = refreshed.tables.get(outcome.sourceTable);

      if (outcome.kind === 'many-to-one') {
        const relations = refreshedSrc
          ? Array.from(refreshedSrc.relations.values()).filter(
              (rel) =>
                rel.kind === 'many-to-one' &&
                rel.sourceColumn === outcome.sourceColumn &&
                rel.targetTable === outcome.targetTable,
            )
          : [];

        return {
          kind: 'many-to-one',
          sourceTable: outcome.sourceTable,
          sourceColumn: outcome.sourceColumn,
          targetTable: outcome.targetTable,
          targetColumn: outcome.targetColumn,
          constraintName: outcome.constraintName,
          onDelete: outcome.onDelete,
          relations,
        };
      }

      const relations = refreshedSrc
        ? Array.from(refreshedSrc.relations.values()).filter(
            (rel) => rel.kind === 'polymorphic' && rel.name === outcome.name,
          )
        : [];

      return {
        kind: 'polymorphic',
        name: outcome.name,
        sourceTable: outcome.sourceTable,
        typeColumn: outcome.typeColumn,
        keyColumn: outcome.keyColumn,
        allowedTables: outcome.allowedTables,
        constraintName: outcome.constraintName,
        relations,
      };
    },

    async deleteRelationship(
      rawTableName: string,
      rawConstraintName: string,
      options?: DeleteRelationshipOptions,
    ): Promise<DeleteRelationshipResult> {
      const schemaName = deps.getSchemaRegistry().schemaName;
      const validatedTableName = assertValidExtensibleOrUserTableName(
        rawTableName,
        'Table name',
      );
      const constraintName = assertValidIdentifier(rawConstraintName, 'Constraint name');

      interface InternalDeleteOutcome {
        sourceTable: string;
        deletedPolyName: string | null;
        droppedColumn: string | null;
        droppedColumns: string[];
      }

      const dropOutcome = await deps.dbClient.withTimeout(
        async (trx): Promise<InternalDeleteOutcome> => {
          await acquireSchemaDdlLock(trx, schemaName);
          const { registry: liveRegistry } = await loadLiveSchemaState(trx, schemaName);

          const table = resolveExtensibleOrUserTable(
            liveRegistry,
            validatedTableName,
            enableSystemTables,
          );
          const fk = table.foreignKeys.find((f) => f.constraintName === constraintName);
          if (!fk) {
            // Check if constraintName matches a polymorphic relation name or check constraint
            const matchedPoly = await findPolymorphicRelationOnTable(
              trx,
              schemaName,
              liveRegistry,
              deps.polymorphicRelations,
              table.name,
              constraintName,
            );

            if (!matchedPoly) {
              throw new AppError(
                'NOT_FOUND',
                `Foreign key constraint or relation "${constraintName}" not found on table "${table.name}"`,
                { table: table.name, constraintName },
              );
            }

            if (
              table.isSystem &&
              (isReservedSystemColumnOrVirtualField(table.name, matchedPoly.typeColumn) ||
                isReservedSystemColumnOrVirtualField(table.name, matchedPoly.keyColumn))
            ) {
              throw new AppError(
                'RESERVED_COLUMN',
                `Relationship "${matchedPoly.name}" on table "${table.name}" uses a built-in system column and cannot be deleted`,
                { table: table.name, constraintName },
              );
            }

            let colsToDrop =
              options?.dropColumn === true
                ? Array.from(
                    new Set(
                      [matchedPoly.typeColumn, matchedPoly.keyColumn].filter((c) =>
                        table.columns.has(c),
                      ),
                    ),
                  )
                : [];

            if (colsToDrop.length > 0) {
              const allPolysOnTable = await listPolymorphicRelationsOnTable(
                trx,
                schemaName,
                liveRegistry,
                deps.polymorphicRelations,
                table.name,
              );
              const sharedCols = new Set<string>();
              for (const rel of allPolysOnTable) {
                if (rel.name === matchedPoly.name) {
                  continue;
                }
                sharedCols.add(rel.type_column);
                sharedCols.add(rel.key_column);
              }
              colsToDrop = colsToDrop.filter((c) => !sharedCols.has(c));
            }

            for (const colName of colsToDrop) {
              if (table.primaryKey.includes(colName)) {
                throw new AppError(
                  'BAD_REQUEST',
                  `Cannot drop primary key column "${colName}"`,
                  { table: table.name, column: colName },
                );
              }
            }

            if (colsToDrop.length > 0) {
              await assertConfirmDeleteIfNonEmpty(
                trx,
                schemaName,
                table.name,
                options?.confirmDelete,
                (cnt, rowCount) =>
                  new AppError(
                    'CONFLICT',
                    `Table "${table.name}" contains ${cnt} row(s); pass confirmDelete: true to drop polymorphic columns`,
                    {
                      table: table.name,
                      constraintName,
                      columns: colsToDrop,
                      rowCount,
                    },
                  ),
              );
            }

            const managedCons = await findManagedPolymorphicCheckConstraints(
              trx,
              schemaName,
              table.name,
              [table.name],
              matchedPoly.name,
            );
            for (const conName of managedCons) {
              const validCon = assertValidIdentifier(conName);
              await sql`
              ALTER TABLE ${sql.id(schemaName, table.name)}
              DROP CONSTRAINT IF EXISTS ${sql.id(validCon)}
            `.execute(trx);
            }

            for (const colName of colsToDrop) {
              await sql`
              ALTER TABLE ${sql.id(schemaName, table.name)}
              DROP COLUMN ${sql.id(colName)}
            `.execute(trx);
            }

            if (canUseSystemRelationsTable(liveRegistry)) {
              await sql`
              DELETE FROM ${sql.id(schemaName, 'system_relations')}
              WHERE source_table = ${table.name}
                AND name = ${matchedPoly.name}
            `.execute(trx);
            }

            return {
              sourceTable: table.name,
              deletedPolyName: matchedPoly.name,
              droppedColumn: colsToDrop[0] ?? null,
              droppedColumns: colsToDrop,
            };
          }

          if (
            table.isSystem &&
            fk.columns.some((col) =>
              isReservedSystemColumnOrVirtualField(table.name, col),
            )
          ) {
            throw new AppError(
              'RESERVED_COLUMN',
              `Relationship "${constraintName}" on table "${table.name}" is a built-in system relationship and cannot be deleted`,
              { table: table.name, constraintName },
            );
          }

          const singleFkCol =
            options?.dropColumn === true && fk.columns.length === 1
              ? fk.columns[0]
              : undefined;

          if (singleFkCol && table.primaryKey.includes(singleFkCol)) {
            throw new AppError(
              'BAD_REQUEST',
              `Cannot drop primary key column "${singleFkCol}"`,
              { table: table.name, column: singleFkCol },
            );
          }

          if (singleFkCol) {
            await assertConfirmDeleteIfNonEmpty(
              trx,
              schemaName,
              table.name,
              options?.confirmDelete,
              (cnt, rowCount) =>
                new AppError(
                  'CONFLICT',
                  `Table "${table.name}" contains ${cnt} row(s); pass confirmDelete: true to drop column "${singleFkCol}"`,
                  {
                    table: table.name,
                    constraintName,
                    column: singleFkCol,
                    rowCount,
                  },
                ),
            );
          }

          const droppedColSchema = singleFkCol
            ? table.columns.get(singleFkCol)
            : undefined;

          await sql`
          ALTER TABLE ${sql.id(schemaName, table.name)}
          DROP CONSTRAINT ${sql.id(constraintName)}
        `.execute(trx);

          if (singleFkCol) {
            await sql`
            ALTER TABLE ${sql.id(schemaName, table.name)}
            DROP COLUMN ${sql.id(singleFkCol)}
          `.execute(trx);

            if (droppedColSchema?.isEnum) {
              await cleanupOrphanedEnumTypes(trx, schemaName, [droppedColSchema.udtName]);
            }
          }

          return {
            sourceTable: table.name,
            deletedPolyName: null,
            droppedColumn: singleFkCol ?? null,
            droppedColumns: singleFkCol ? [singleFkCol] : [],
          };
        },
      );

      if (dropOutcome.deletedPolyName !== null && deps.polymorphicRelations) {
        for (let i = deps.polymorphicRelations.length - 1; i >= 0; i -= 1) {
          const entry = deps.polymorphicRelations[i];
          if (
            entry &&
            entry.sourceTable === dropOutcome.sourceTable &&
            entry.name === dropOutcome.deletedPolyName
          ) {
            deps.polymorphicRelations.splice(i, 1);
          }
        }
      }

      await deps.refreshSchema();
      return {
        deleted: true,
        table: validatedTableName,
        constraintName,
        droppedColumn: dropOutcome.droppedColumn,
        ...(dropOutcome.droppedColumns.length > 0
          ? { droppedColumns: dropOutcome.droppedColumns }
          : {}),
      };
    },
  };
}
