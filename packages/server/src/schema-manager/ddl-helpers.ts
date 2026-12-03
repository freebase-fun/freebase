import { sql, type RawBuilder, type Transaction } from 'kysely';
import pg from 'pg';
import type { DynamicDatabase } from '../db/database-types.js';
import { AppError } from '../errors/app-error.js';
import { assertUserCreatableTableName } from '../schema/introspect-schema.js';
import type { ColumnSchema } from '../schema/schema-types.js';
import { isExtensibleSystemTable } from '../system-access/system-tables.js';

export const IDENTIFIER_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;

const FORBIDDEN_IDENTIFIERS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '_and',
  '_or',
  '_not',
]);

const UUID_DEFAULT_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INTEGER_LITERAL_PATTERN = /^-?\d+$/;
const NUMERIC_LITERAL_PATTERN = /^-?\d+(?:\.\d+)?$/;
const DATE_LITERAL_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;

const INT32_MIN = -2_147_483_648n;
const INT32_MAX = 2_147_483_647n;
const INT64_MIN = -9_223_372_036_854_775_808n;
const INT64_MAX = 9_223_372_036_854_775_807n;

export type ManagedFieldType =
  | 'text'
  | 'integer'
  | 'bigint'
  | 'numeric'
  | 'boolean'
  | 'uuid'
  | 'timestamptz'
  | 'date'
  | 'jsonb'
  | 'enum';

export const MANAGED_FIELD_TYPES: ReadonlySet<ManagedFieldType> = new Set([
  'text',
  'integer',
  'bigint',
  'numeric',
  'boolean',
  'uuid',
  'timestamptz',
  'date',
  'jsonb',
  'enum',
]);

export type ManagedPrimaryKeyKind = 'bigint' | 'uuid';

export type MutableForeignKeyOnDelete = 'restrict' | 'cascade' | 'set_null';

export type ForeignKeyDeleteAction =
  'restrict' | 'cascade' | 'set_null' | 'no_action' | 'set_default';

export interface ManagedFieldTypeSpec {
  readonly type: ManagedFieldType;
  readonly postgresType: string;
  readonly jsonType: string;
  readonly specialDefaults: readonly string[];
  readonly description: string;
}

export const MANAGED_FIELD_TYPE_SPECS: Readonly<
  Record<ManagedFieldType, ManagedFieldTypeSpec>
> = {
  text: {
    type: 'text',
    postgresType: 'TEXT',
    jsonType: 'string',
    specialDefaults: [],
    description: 'Variable-length UTF-8 text string.',
  },
  integer: {
    type: 'integer',
    postgresType: 'INTEGER',
    jsonType: 'integer',
    specialDefaults: [],
    description: 'Signed 32-bit integer (-2,147,483,648 to 2,147,483,647).',
  },
  bigint: {
    type: 'bigint',
    postgresType: 'BIGINT',
    jsonType: 'string (int8)',
    specialDefaults: [],
    description:
      'Signed 64-bit integer serialized as a JSON string so JavaScript clients never lose precision.',
  },
  numeric: {
    type: 'numeric',
    postgresType: 'NUMERIC',
    jsonType: 'number',
    specialDefaults: [],
    description:
      'Arbitrary-precision exact decimal; accepts finite numbers or numeric strings in defaults and writes.',
  },
  boolean: {
    type: 'boolean',
    postgresType: 'BOOLEAN',
    jsonType: 'boolean',
    specialDefaults: [],
    description: 'Logical true or false value.',
  },
  uuid: {
    type: 'uuid',
    postgresType: 'UUID',
    jsonType: 'string (uuid)',
    specialDefaults: ['$UUID'],
    description:
      'UUID identifier; setting defaultValue to "$UUID" compiles to PostgreSQL gen_random_uuid().',
  },
  timestamptz: {
    type: 'timestamptz',
    postgresType: 'TIMESTAMPTZ',
    jsonType: 'string (date-time)',
    specialDefaults: ['$NOW'],
    description:
      'UTC ISO-8601 timestamp with time zone; setting defaultValue to "$NOW" compiles to PostgreSQL now().',
  },
  date: {
    type: 'date',
    postgresType: 'DATE',
    jsonType: 'string (date)',
    specialDefaults: ['$NOW'],
    description:
      'Calendar date (YYYY-MM-DD); setting defaultValue to "$NOW" compiles to PostgreSQL CURRENT_DATE.',
  },
  jsonb: {
    type: 'jsonb',
    postgresType: 'JSONB',
    jsonType: 'object',
    specialDefaults: [],
    description:
      'Structured binary JSON value (object, array, string, number, boolean, or null).',
  },
  enum: {
    type: 'enum',
    postgresType: 'ENUM (<table_column_enum>)',
    jsonType: 'string (enum)',
    specialDefaults: [],
    description:
      'Managed PostgreSQL ENUM type created from a required non-empty enumValues string array.',
  },
};

export interface ForeignKeyDeleteActionSpec {
  readonly action: ForeignKeyDeleteAction;
  readonly postgresSql: string;
  readonly creatableViaApi: boolean;
  readonly description: string;
}

const FOREIGN_KEY_DELETE_ACTION_SPEC_MAP: Readonly<
  Record<ForeignKeyDeleteAction, ForeignKeyDeleteActionSpec>
> = {
  restrict: {
    action: 'restrict',
    postgresSql: 'RESTRICT',
    creatableViaApi: true,
    description:
      'Default for user-table relationships; prevents deleting a referenced row while child rows point to it (links to system_users, system_files, and system_roles default to set_null or cascade instead).',
  },
  cascade: {
    action: 'cascade',
    postgresSql: 'CASCADE',
    creatableViaApi: true,
    description:
      'Automatically deletes referencing child rows when the parent row is deleted.',
  },
  set_null: {
    action: 'set_null',
    postgresSql: 'SET NULL',
    creatableViaApi: true,
    description:
      'Sets the referencing foreign key column to NULL when the parent row is deleted (requires nullable: true).',
  },
  no_action: {
    action: 'no_action',
    postgresSql: 'NO ACTION',
    creatableViaApi: false,
    description:
      'Reported during schema introspection for existing PostgreSQL constraints using NO ACTION.',
  },
  set_default: {
    action: 'set_default',
    postgresSql: 'SET DEFAULT',
    creatableViaApi: false,
    description:
      'Reported during schema introspection for existing PostgreSQL constraints using SET DEFAULT.',
  },
};

export const FOREIGN_KEY_DELETE_ACTIONS: readonly ForeignKeyDeleteActionSpec[] =
  Object.values(FOREIGN_KEY_DELETE_ACTION_SPEC_MAP);

const pgEscapeLiteral = pg.Client.prototype.escapeLiteral.bind(pg.Client.prototype);

/**
 * Single audited helper for emitting validated string literals inside PostgreSQL DDL
 * (`DEFAULT ...` and `CREATE TYPE ... AS ENUM (...)`), where `$1` bind parameters
 * are rejected by the PostgreSQL grammar.
 */
export function buildEscapedStringLiteralSql(value: string): RawBuilder<unknown> {
  if (value.includes('\0')) {
    throw new AppError('VALIDATION_ERROR', 'String value cannot contain null bytes');
  }
  return sql.raw(pgEscapeLiteral(value));
}

export function assertValidIdentifier(value: unknown, label = 'Identifier'): string {
  if (typeof value !== 'string' || !IDENTIFIER_PATTERN.test(value)) {
    throw new AppError(
      'BAD_REQUEST',
      `${label} must match /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/`,
      { identifier: value },
    );
  }
  if (FORBIDDEN_IDENTIFIERS.has(value)) {
    throw new AppError(
      'BAD_REQUEST',
      `${label} "${value}" is reserved and cannot be used as an identifier`,
      { identifier: value },
    );
  }
  return value;
}

export function assertValidUserTableName(value: unknown, label = 'Table name'): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError(
      'BAD_REQUEST',
      `${label} must match /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/`,
      { identifier: value },
    );
  }
  assertUserCreatableTableName(value);
  const lower = value.toLowerCase();
  if (lower === 'system' || lower === 'admin') {
    throw new AppError(
      'RESERVED_TABLE',
      `Table name "${value}" is reserved by the platform`,
      { table: value },
    );
  }
  return assertValidIdentifier(value, label);
}

export function assertValidExtensibleOrUserTableName(
  value: unknown,
  label = 'Table name',
): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError(
      'BAD_REQUEST',
      `${label} must match /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/`,
      { identifier: value },
    );
  }
  const lower = value.toLowerCase();
  if (lower === 'system' || lower === 'admin') {
    throw new AppError(
      'RESERVED_TABLE',
      `Table name "${value}" is reserved by the platform`,
      { table: value },
    );
  }
  if (lower.startsWith('system_') && !isExtensibleSystemTable(value)) {
    throw new AppError(
      'RESERVED_TABLE',
      `Cannot modify reserved system table "${value}"; only "system_users", "system_files", and "system_roles" allow custom columns and relationships`,
      { table: value },
    );
  }
  return assertValidIdentifier(value, label);
}

export function assertManagedFieldType(value: unknown): ManagedFieldType {
  if (typeof value !== 'string' || !MANAGED_FIELD_TYPES.has(value as ManagedFieldType)) {
    throw new AppError(
      'BAD_REQUEST',
      'Invalid field type; expected one of text, integer, bigint, numeric, boolean, uuid, timestamptz, date, jsonb, enum',
      { type: value },
    );
  }
  return value as ManagedFieldType;
}

export function assertPrimaryKeyKind(value: unknown): ManagedPrimaryKeyKind {
  if (value === undefined) {
    return 'bigint';
  }
  if (value === 'bigint' || value === 'uuid') {
    return value;
  }
  throw new AppError('BAD_REQUEST', 'primaryKey must be "bigint" or "uuid"', {
    primaryKey: value,
  });
}

export function assertMutableOnDelete(value: unknown): MutableForeignKeyOnDelete {
  if (value === undefined) {
    return 'restrict';
  }
  if (value === 'restrict' || value === 'cascade' || value === 'set_null') {
    return value;
  }
  throw new AppError(
    'BAD_REQUEST',
    'onDelete must be "restrict", "cascade", or "set_null"',
    { onDelete: value },
  );
}

export function buildOnDeleteSql(
  onDelete: MutableForeignKeyOnDelete,
): RawBuilder<unknown> {
  switch (onDelete) {
    case 'restrict':
      return sql`RESTRICT`;
    case 'cascade':
      return sql`CASCADE`;
    case 'set_null':
      return sql`SET NULL`;
  }
}

export function mapPgConfDelType(confDelType: string): ForeignKeyDeleteAction {
  switch (confDelType) {
    case 'r':
      return 'restrict';
    case 'c':
      return 'cascade';
    case 'n':
      return 'set_null';
    case 'd':
      return 'set_default';
    default:
      return 'no_action';
  }
}

export function buildPrimaryKeyColumnSql(
  pkKind: ManagedPrimaryKeyKind,
): RawBuilder<unknown> {
  switch (pkKind) {
    case 'bigint':
      return sql`${sql.id('id')} BIGSERIAL PRIMARY KEY`;
    case 'uuid':
      return sql`${sql.id('id')} UUID PRIMARY KEY DEFAULT gen_random_uuid()`;
  }
}

export interface EnumTypeReference {
  schemaName: string;
  enumTypeName: string;
}

export function buildManagedColumnTypeSql(
  fieldType: ManagedFieldType,
  enumRef?: EnumTypeReference,
): RawBuilder<unknown> {
  switch (fieldType) {
    case 'text':
      return sql`TEXT`;
    case 'integer':
      return sql`INTEGER`;
    case 'bigint':
      return sql`BIGINT`;
    case 'numeric':
      return sql`NUMERIC`;
    case 'boolean':
      return sql`BOOLEAN`;
    case 'uuid':
      return sql`UUID`;
    case 'timestamptz':
      return sql`TIMESTAMPTZ`;
    case 'date':
      return sql`DATE`;
    case 'jsonb':
      return sql`JSONB`;
    case 'enum': {
      if (!enumRef) {
        throw new AppError(
          'BAD_REQUEST',
          'Enum type reference is required for enum fields',
        );
      }
      return sql.id(enumRef.schemaName, enumRef.enumTypeName);
    }
  }
}

export function buildMatchingFkColumnTypeSql(
  schemaName: string,
  targetColumn: ColumnSchema,
): RawBuilder<unknown> {
  if (targetColumn.isEnum) {
    const enumType = assertValidIdentifier(targetColumn.udtName, 'Referenced enum type');
    return sql.id(schemaName, enumType);
  }

  switch (targetColumn.udtName.toLowerCase()) {
    case 'int8':
      return sql`BIGINT`;
    case 'int4':
      return sql`INTEGER`;
    case 'int2':
      return sql`SMALLINT`;
    case 'numeric':
      return sql`NUMERIC`;
    case 'bool':
      return sql`BOOLEAN`;
    case 'uuid':
      return sql`UUID`;
    case 'text':
    case 'bpchar':
      return sql`TEXT`;
    case 'varchar':
      return sql`VARCHAR`;
    case 'timestamptz':
      return sql`TIMESTAMPTZ`;
    case 'timestamp':
      return sql`TIMESTAMP`;
    case 'date':
      return sql`DATE`;
    default:
      throw new AppError(
        'BAD_REQUEST',
        `Unsupported target column type "${targetColumn.udtName}" for foreign key`,
        { column: targetColumn.name, udtName: targetColumn.udtName },
      );
  }
}

export function inferManagedFieldType(column: ColumnSchema): ManagedFieldType | null {
  if (column.isEnum) {
    return 'enum';
  }

  switch (column.udtName.toLowerCase()) {
    case 'text':
    case 'varchar':
    case 'bpchar':
      return 'text';
    case 'int4':
    case 'int2':
      return 'integer';
    case 'int8':
      return 'bigint';
    case 'numeric':
    case 'float4':
    case 'float8':
      return 'numeric';
    case 'bool':
      return 'boolean';
    case 'uuid':
      return 'uuid';
    case 'timestamptz':
    case 'timestamp':
      return 'timestamptz';
    case 'date':
      return 'date';
    case 'jsonb':
    case 'json':
      return 'jsonb';
    default:
      return null;
  }
}

export function validateEnumValues(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new AppError(
      'BAD_REQUEST',
      'enumValues must be a non-empty array of strings when type is "enum"',
    );
  }

  const seen = new Set<string>();
  const validated: string[] = [];

  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new AppError('BAD_REQUEST', 'Every enum label must be a string');
    }
    if (item.includes('\0')) {
      throw new AppError('VALIDATION_ERROR', 'Enum label cannot contain null bytes');
    }
    if (item.length === 0 || Buffer.byteLength(item, 'utf8') > 63) {
      throw new AppError(
        'BAD_REQUEST',
        'Enum labels must be non-empty strings up to 63 UTF-8 bytes',
      );
    }
    if (seen.has(item)) {
      throw new AppError('BAD_REQUEST', `Duplicate enum label "${item}"`);
    }
    seen.add(item);
    validated.push(item);
  }

  return validated;
}

export interface DefaultValueBuildOptions {
  enumValues?: readonly string[];
  enumRef?: EnumTypeReference;
}

export function buildDefaultValueSql(
  value: unknown,
  targetType: ManagedFieldType,
  options?: DefaultValueBuildOptions,
): RawBuilder<unknown> {
  if (containsNullByte(value, new Set())) {
    throw new AppError('VALIDATION_ERROR', 'Default value cannot contain null bytes');
  }

  if (value === null) {
    return sql`NULL`;
  }

  switch (targetType) {
    case 'boolean': {
      if (typeof value !== 'boolean') {
        throw new AppError(
          'VALIDATION_ERROR',
          'Default value for boolean field must be a boolean',
        );
      }
      return value ? sql`TRUE` : sql`FALSE`;
    }

    case 'text': {
      if (typeof value !== 'string') {
        throw new AppError(
          'VALIDATION_ERROR',
          'Default value for text field must be a string',
        );
      }
      return buildEscapedStringLiteralSql(value);
    }

    case 'integer': {
      const str = toExactIntegerString(value, false);
      const parsed = BigInt(str);
      if (parsed < INT32_MIN || parsed > INT32_MAX) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Default value is out of 32-bit integer range',
        );
      }
      return sql.raw(parsed.toString(10));
    }

    case 'bigint': {
      const str = toExactIntegerString(value, true);
      const parsed = BigInt(str);
      if (parsed < INT64_MIN || parsed > INT64_MAX) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Default value is out of 64-bit bigint range',
        );
      }
      return sql`${buildEscapedStringLiteralSql(parsed.toString(10))}::bigint`;
    }

    case 'numeric': {
      let str: string;
      if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
          throw new AppError(
            'VALIDATION_ERROR',
            'Default value for numeric field must be finite',
          );
        }
        str = String(value);
      } else if (typeof value === 'string') {
        str = value;
      } else {
        throw new AppError(
          'VALIDATION_ERROR',
          'Default value for numeric field must be a number or numeric string',
        );
      }

      if (!NUMERIC_LITERAL_PATTERN.test(str)) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Default value for numeric field must match /^-?\\d+(?:\\.\\d+)?$/',
        );
      }
      return sql.raw(str);
    }

    case 'uuid': {
      if (value === '$UUID') {
        return sql`gen_random_uuid()`;
      }
      if (typeof value !== 'string' || !UUID_DEFAULT_PATTERN.test(value)) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Default value for uuid field must be a valid UUID or "$UUID"',
        );
      }
      return sql`${buildEscapedStringLiteralSql(value)}::uuid`;
    }

    case 'date': {
      if (value === '$NOW') {
        return sql`CURRENT_DATE`;
      }
      if (typeof value !== 'string' || !isValidCalendarDate(value)) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Default value for date field must be YYYY-MM-DD or "$NOW"',
        );
      }
      return sql`${buildEscapedStringLiteralSql(value)}::date`;
    }

    case 'timestamptz': {
      if (value === '$NOW') {
        return sql`now()`;
      }
      if (typeof value !== 'string' || !isValidIsoTimestamp(value)) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Default value for timestamptz field must be a valid ISO timestamp or "$NOW"',
        );
      }
      return sql`${buildEscapedStringLiteralSql(value)}::timestamptz`;
    }

    case 'jsonb': {
      assertJsonSerializable(value, new Set());
      const serialized = JSON.stringify(value);
      if (typeof serialized !== 'string') {
        throw new AppError(
          'VALIDATION_ERROR',
          'Default value for jsonb field must be JSON-serializable',
        );
      }
      return sql`${buildEscapedStringLiteralSql(serialized)}::jsonb`;
    }

    case 'enum': {
      const enumValues = options?.enumValues;
      if (!enumValues || enumValues.length === 0) {
        throw new AppError('BAD_REQUEST', 'Missing enumValues for enum default check');
      }
      if (typeof value !== 'string' || !enumValues.includes(value)) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Default value must be one of the allowed enum values: ${enumValues.join(', ')}`,
        );
      }
      if (options.enumRef) {
        return sql`${buildEscapedStringLiteralSql(value)}::${sql.id(
          options.enumRef.schemaName,
          options.enumRef.enumTypeName,
        )}`;
      }
      return buildEscapedStringLiteralSql(value);
    }
  }
}

export function singularizeIdentifier(tableName: string): string {
  const cleaned = tableName.toLowerCase().startsWith('system_')
    ? tableName.slice('system_'.length)
    : tableName;

  if (cleaned.length <= 2) {
    return cleaned;
  }

  const lower = cleaned.toLowerCase();
  if (lower.endsWith('ies') && cleaned.length > 3) {
    return `${cleaned.slice(0, -3)}y`;
  }
  if (
    (lower.endsWith('ses') ||
      lower.endsWith('xes') ||
      lower.endsWith('zes') ||
      lower.endsWith('ches') ||
      lower.endsWith('shes')) &&
    cleaned.length > 3
  ) {
    return cleaned.slice(0, -2);
  }
  if (lower.endsWith('ss') || lower.endsWith('us') || lower.endsWith('is')) {
    return cleaned;
  }
  if (lower.endsWith('s')) {
    return cleaned.slice(0, -1);
  }
  return cleaned;
}

export function buildSafeIdentifierBase(parts: string[], maxLen = 56): string {
  const joined = parts
    .map((p) => p.replace(/[^a-zA-Z0-9_]/g, '_'))
    .filter((p) => p.length > 0)
    .join('_');

  const normalized =
    joined.length === 0 ? 'obj' : /^[a-zA-Z_]/.test(joined) ? joined : `_${joined}`;

  return normalized.slice(0, maxLen);
}

export async function allocateSchemaObjectName(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  preferredBase: string,
  reservedInBatch?: Set<string>,
): Promise<string> {
  const base = buildSafeIdentifierBase([preferredBase], 56);
  let attempt = 1;

  for (;;) {
    const candidate = attempt === 1 ? base : `${base}_${attempt}`;
    if (FORBIDDEN_IDENTIFIERS.has(candidate) || reservedInBatch?.has(candidate)) {
      attempt += 1;
      continue;
    }

    const existsRes = await sql<{ found: number }>`
      SELECT 1 AS found
      FROM pg_catalog.pg_namespace n
      WHERE n.nspname = ${schemaName}
        AND (
          EXISTS (
            SELECT 1 FROM pg_catalog.pg_class c
            WHERE c.relnamespace = n.oid AND c.relname = ${candidate}
          )
          OR EXISTS (
            SELECT 1 FROM pg_catalog.pg_type t
            WHERE t.typnamespace = n.oid AND t.typname = ${candidate}
          )
          OR EXISTS (
            SELECT 1 FROM pg_catalog.pg_constraint con
            WHERE con.connamespace = n.oid AND con.conname = ${candidate}
          )
        )
      LIMIT 1
    `.execute(trx);

    if (existsRes.rows.length === 0) {
      const valid = assertValidIdentifier(candidate);
      reservedInBatch?.add(valid);
      return valid;
    }
    attempt += 1;
  }
}

export async function ensureManagedEnumType(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  tableName: string,
  fieldName: string,
  enumValues: readonly string[],
  reservedInBatch?: Set<string>,
): Promise<string> {
  const baseCandidate = buildSafeIdentifierBase([tableName, fieldName, 'enum'], 56);

  // Reclaim orphaned enum type of the same name if no database object depends on it
  if (!reservedInBatch?.has(baseCandidate)) {
    await cleanupOrphanedEnumTypes(trx, schemaName, [baseCandidate]);
  }

  const enumTypeName = await allocateSchemaObjectName(
    trx,
    schemaName,
    baseCandidate,
    reservedInBatch,
  );
  const labelFragments = enumValues.map((label) => buildEscapedStringLiteralSql(label));

  await sql`
    CREATE TYPE ${sql.id(schemaName, enumTypeName)} AS ENUM (${sql.join(
      labelFragments,
      sql`, `,
    )})
  `.execute(trx);

  return enumTypeName;
}

export async function cleanupOrphanedEnumTypes(
  trx: Transaction<DynamicDatabase>,
  schemaName: string,
  candidateTypeNames: readonly string[],
): Promise<void> {
  for (const rawName of candidateTypeNames) {
    if (!IDENTIFIER_PATTERN.test(rawName)) {
      continue;
    }

    const orphanRes = await sql<{ type_name: string }>`
      SELECT t.typname AS type_name
      FROM pg_catalog.pg_type t
      JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = ${schemaName}
        AND t.typname = ${rawName}
        AND t.typtype = 'e'
        AND NOT EXISTS (
          SELECT 1
          FROM pg_catalog.pg_attribute a
          JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
          WHERE a.attnum > 0
            AND NOT a.attisdropped
            AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
            AND (a.atttypid = t.oid OR a.atttypid = t.typarray)
        )
        AND NOT EXISTS (
          SELECT 1
          FROM pg_catalog.pg_depend dep
          WHERE (dep.refobjid = t.oid OR (t.typarray <> 0 AND dep.refobjid = t.typarray))
            AND dep.deptype IN ('n', 'a')
        )
      LIMIT 1
    `.execute(trx);

    if (orphanRes.rows.length > 0) {
      await sql`DROP TYPE IF EXISTS ${sql.id(schemaName, rawName)}`.execute(trx);
    }
  }
}

function toExactIntegerString(value: unknown, requireSafeNumber: boolean): string {
  if (typeof value === 'number') {
    const validNum = requireSafeNumber
      ? Number.isSafeInteger(value)
      : Number.isInteger(value);
    if (!validNum) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Default value must be an exact integer or integer string',
      );
    }
    return String(value);
  }

  if (typeof value === 'string' && INTEGER_LITERAL_PATTERN.test(value)) {
    return value;
  }

  throw new AppError(
    'VALIDATION_ERROR',
    'Default value must be an integer matching /^-?\\d+$/',
  );
}

function isValidCalendarDate(value: string): boolean {
  if (!DATE_LITERAL_PATTERN.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isValidIsoTimestamp(value: string): boolean {
  if (!ISO_TIMESTAMP_PATTERN.test(value)) {
    return false;
  }
  const datePortion = value.slice(0, 10);
  if (!isValidCalendarDate(datePortion)) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

function containsNullByte(value: unknown, seen: Set<object>): boolean {
  if (typeof value === 'string') {
    return value.includes('\0');
  }
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (seen.has(value)) {
    return false;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.some((item) => containsNullByte(item, seen));
  }

  for (const [k, v] of Object.entries(value)) {
    if (k.includes('\0') || containsNullByte(v, seen)) {
      return true;
    }
  }
  return false;
}

function assertJsonSerializable(value: unknown, seen: Set<object>): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new AppError(
        'VALIDATION_ERROR',
        'JSON default value cannot contain NaN or Infinity',
      );
    }
    return;
  }
  if (typeof value !== 'object') {
    throw new AppError(
      'VALIDATION_ERROR',
      'Default value for jsonb field must be JSON-serializable',
    );
  }
  if (seen.has(value)) {
    throw new AppError('VALIDATION_ERROR', 'Circular JSON value is not supported');
  }
  seen.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      assertJsonSerializable(item, seen);
    }
    seen.delete(value);
    return;
  }

  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Default value for jsonb field must be a plain JSON value',
    );
  }

  for (const entryVal of Object.values(value)) {
    assertJsonSerializable(entryVal, seen);
  }
  seen.delete(value);
}
