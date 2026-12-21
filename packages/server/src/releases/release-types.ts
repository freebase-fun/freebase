import {
  FilterParseError,
  parseFilterInput,
  type FilterNode,
} from '@freebase-fun/filters';
import { INTERNAL_SYSTEM_TABLES } from '../access/access-gate.js';
import { AppError } from '../errors/app-error.js';
import {
  normalizeTableUiConfig,
  validateTableUiConfigInput,
  type TableUiConfig,
} from '../schema/schema-types.js';
import { IDENTIFIER_PATTERN } from '../schema-manager/ddl-helpers.js';
import {
  isBuiltInSystemColumn,
  type PolicyRuleDefinition,
} from '../system-access/system-tables.js';
import { isValidCronExpression } from '../triggers/cron-parser.js';
import {
  validateCustomHeaders,
  validatePayloadTemplate,
} from '../triggers/payload-template.js';
import { isConcealedTriggerColumn } from '../triggers/row-policy-projector.js';
import {
  ENV_REF_PATTERN,
  extractEnvVarName,
  isEnvRef,
  UUID_PATTERN,
} from '../triggers/trigger-env.js';
import type {
  EndpointAuthMode,
  EndpointExecutionMode,
  TriggerKind,
  TriggerRunAsMode,
} from '../triggers/trigger-types.js';
import {
  parseSafePgType,
  validateSafeColumnDefault,
  validateSafeIndexWhere,
} from './ddl-sql-validator.js';

export { ENV_REF_PATTERN, extractEnvVarName };

export const RELEASE_SNAPSHOT_VERSION = 1 as const;

export const EXTENSIBLE_SYSTEM_TABLE_NAMES = [
  'system_users',
  'system_files',
  'system_roles',
] as const;

export type ExtensibleSystemTableName = (typeof EXTENSIBLE_SYSTEM_TABLE_NAMES)[number];

const EXTENSIBLE_SYSTEM_TABLE_SET: ReadonlySet<string> = new Set(
  EXTENSIBLE_SYSTEM_TABLE_NAMES,
);

export const TRIGGER_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const VALID_DATA_TRIGGER_ACTIONS: ReadonlySet<string> = new Set([
  'create',
  'update',
  'delete',
]);

const VALID_AUTH_TRIGGER_ACTIONS: ReadonlySet<string> = new Set([
  'login',
  'logout',
  'password_reset',
]);

const FORBIDDEN_IDENTIFIERS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '_and',
  '_or',
  '_not',
]);

const FK_ACTIONS: ReadonlySet<SnapshotForeignKeyAction> = new Set([
  'no_action',
  'restrict',
  'cascade',
  'set_null',
  'set_default',
]);

const POLICY_ACTIONS: ReadonlySet<PolicyRuleDefinition['action']> = new Set([
  'read',
  'create',
  'update',
  'delete',
  '*',
]);

const TRIGGER_KINDS: ReadonlySet<TriggerKind> = new Set([
  'data',
  'auth',
  'schedule',
  'endpoint',
]);

const ENDPOINT_AUTH_MODES: ReadonlySet<EndpointAuthMode> = new Set([
  'public',
  'authenticated',
  'policy',
  'secret',
]);

const ENDPOINT_EXECUTION_MODES: ReadonlySet<EndpointExecutionMode> = new Set([
  'async',
  'sync',
]);

const TRIGGER_RUN_AS_MODES: ReadonlySet<TriggerRunAsMode> = new Set([
  'actor',
  'user',
  'none',
]);

export type ReleaseErrorCode =
  | 'INVALID_SNAPSHOT'
  | 'DESTRUCTIVE_CONFIRMATION_REQUIRED'
  | 'MISSING_ENV_VARS'
  | 'DEPLOY_IN_PROGRESS'
  | 'PLAN_STALE';

/**
 * Domain error for Release endpoints that integrates seamlessly with the
 * existing Express `errorHandler` (`instanceof AppError`) while exposing
 * release-specific HTTP status codes and error codes.
 */
export class ReleaseError extends AppError {
  constructor(
    status: number,
    code: ReleaseErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(status === 409 ? 'CONFLICT' : 'BAD_REQUEST', message, details);
    this.name = 'ReleaseError';
    Object.defineProperty(this, 'code', {
      value: code,
      enumerable: true,
      configurable: false,
      writable: false,
    });
    Object.defineProperty(this, 'status', {
      value: status,
      enumerable: true,
      configurable: false,
      writable: false,
    });
  }
}

export type SnapshotForeignKeyAction =
  'no_action' | 'restrict' | 'cascade' | 'set_null' | 'set_default';

export interface SnapshotEnum {
  name: string;
  values: string[];
}

export interface SnapshotColumn {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey?: boolean;
  identity?: boolean;
  unique?: boolean;
  default?: string | null;
}

export interface SnapshotForeignKey {
  columns: string[];
  referencedTable: string;
  referencedColumns: string[];
  onDelete: SnapshotForeignKeyAction;
  onUpdate: SnapshotForeignKeyAction;
}

export interface SnapshotIndex {
  columns: string[];
  unique: boolean;
  where?: string | null;
}

export interface SnapshotTable {
  name: string;
  columns: SnapshotColumn[];
  foreignKeys: SnapshotForeignKey[];
  indexes: SnapshotIndex[];
}

export interface SnapshotSystemTableExtension {
  columns: SnapshotColumn[];
  foreignKeys: SnapshotForeignKey[];
  indexes?: SnapshotIndex[];
}

export interface SnapshotPolymorphicRelation {
  name: string;
  sourceTable: string;
  typeColumn: string;
  keyColumn: string;
  allowedTables: string[];
}

export interface SnapshotPolicy {
  name: string;
  description: string | null;
  rules: PolicyRuleDefinition[];
}

export interface SnapshotRole {
  name: string;
  description: string | null;
  policies: string[];
}

export interface SnapshotRealtimeConfig {
  enabled: boolean;
  tables: Record<string, boolean>;
}

export interface SnapshotTrigger {
  slug: string;
  name: string;
  enabled: boolean;
  kind: TriggerKind;
  table_name: string | null;
  actions: string[] | null;
  filter: Record<string, unknown> | null;
  watch_columns: string[] | null;
  cron: string | null;
  endpoint_auth: EndpointAuthMode;
  endpoint_mode: EndpointExecutionMode;
  run_as: TriggerRunAsMode;
  run_as_user_env?: string | null;
  token_ttl_seconds: number;
  target_url: string;
  signing_secret?: string | null;
  webhook_secret?: string | null;
  custom_headers?: Record<string, string> | null;
  payload_template?: Record<string, unknown> | null;
  max_attempts: number;
  timeout_ms: number;
}

export interface SnapshotTriggerPreset {
  slug: string;
  name: string;
  description: string;
  kind: TriggerKind;
  default_trigger_name: string | null;
  target_url_placeholder: string | null;
  custom_headers?: Record<string, string> | null;
  payload_template?: Record<string, unknown> | null;
  helper_note: string | null;
  sort_order: number;
}

export interface ReleaseSnapshotV1 {
  version: 1;
  generatedAt?: string;
  enums: SnapshotEnum[];
  tables: SnapshotTable[];
  systemTableExtensions: Record<string, SnapshotSystemTableExtension>;
  polymorphicRelations: SnapshotPolymorphicRelation[];
  policies: SnapshotPolicy[];
  roles: SnapshotRole[];
  realtime: SnapshotRealtimeConfig;
  tableUiConfigs?: Record<string, TableUiConfig>;
  triggers: SnapshotTrigger[];
  triggerPresets?: SnapshotTriggerPreset[];
}

export interface ReleaseWarning {
  code: string;
  target?: string;
  slug?: string;
  message: string;
}

export type ReleaseChangeKind =
  | 'enum'
  | 'table'
  | 'column'
  | 'foreign_key'
  | 'index'
  | 'system_column'
  | 'system_foreign_key'
  | 'polymorphic_relation'
  | 'policy'
  | 'role'
  | 'realtime'
  | 'table_ui_config'
  | 'trigger'
  | 'trigger_preset';

export type ReleaseChangeAction = 'create' | 'update' | 'delete';

export interface ReleaseChange {
  kind: ReleaseChangeKind;
  action: ReleaseChangeAction;
  target: string;
  destructive: boolean;
  details?: Record<string, unknown>;
}

export interface ReleasePlan {
  planHash: string;
  hasChanges: boolean;
  hasDestructiveChanges: boolean;
  missingEnvVars: string[];
  warnings: ReleaseWarning[];
  changes: ReleaseChange[];
}

export interface ReleaseApplyResult {
  applied: boolean;
  planHash: string;
  changes: ReleaseChange[];
  refreshedAt: string;
}

export function isEnvVarReference(value: string): boolean {
  return isEnvRef(value);
}

export function foreignKeyCanonicalKey(fk: SnapshotForeignKey): string {
  return `(${fk.columns.join(',')})->${fk.referencedTable}(${fk.referencedColumns.join(',')})`;
}

export function indexCanonicalKey(idx: SnapshotIndex): string {
  const uniquePart = idx.unique ? 'unique' : 'index';
  const wherePart = idx.where ? ` where ${idx.where.trim()}` : '';
  return `${uniquePart}(${idx.columns.join(',')})${wherePart}`;
}

export function validateReleaseSnapshot(input: unknown): ReleaseSnapshotV1 {
  if (!isPlainObject(input)) {
    throw invalidSnapshot('Snapshot must be a JSON object');
  }

  if (input.version !== RELEASE_SNAPSHOT_VERSION) {
    throw invalidSnapshot(
      `Unsupported snapshot version "${String(input.version)}"; expected ${RELEASE_SNAPSHOT_VERSION}`,
      { version: input.version },
    );
  }

  let generatedAt: string | undefined;
  if (input.generatedAt !== undefined) {
    if (typeof input.generatedAt !== 'string' || input.generatedAt.trim().length === 0) {
      throw invalidSnapshot('generatedAt must be a non-empty string when provided');
    }
    generatedAt = input.generatedAt;
  }

  const enums = validateEnums(input.enums);
  const enumNames = new Set(enums.map((e) => e.name));
  const tables = validateTables(input.tables, enumNames);
  const systemTableExtensions = validateSystemTableExtensions(
    input.systemTableExtensions,
    enumNames,
  );
  const polymorphicRelations = validatePolymorphicRelations(input.polymorphicRelations);
  const policies = validatePolicies(input.policies);
  const policyNames = new Set(policies.map((p) => p.name));
  const roles = validateRoles(input.roles, policyNames);
  const realtime = validateRealtime(input.realtime);
  const tableUiConfigs = validateTableUiConfigs(input.tableUiConfigs);
  const triggers = validateTriggers(input.triggers, tables);
  const triggerPresets = validateTriggerPresets(input.triggerPresets);

  return {
    version: 1,
    ...(generatedAt !== undefined ? { generatedAt } : {}),
    enums,
    tables,
    systemTableExtensions,
    polymorphicRelations,
    policies,
    roles,
    realtime,
    ...(tableUiConfigs !== undefined ? { tableUiConfigs } : {}),
    triggers,
    ...(triggerPresets !== undefined ? { triggerPresets } : {}),
  };
}

export function canonicalizeSnapshot(snapshot: ReleaseSnapshotV1): ReleaseSnapshotV1 {
  const enums = [...snapshot.enums]
    .map((e) => ({
      name: e.name,
      values: [...e.values],
    }))
    .sort((a, b) => compareLex(a.name, b.name));

  const tables = [...snapshot.tables]
    .map((t) => ({
      name: t.name,
      columns: [...t.columns]
        .map(canonicalizeColumn)
        .sort((a, b) => compareLex(a.name, b.name)),
      foreignKeys: [...t.foreignKeys]
        .map(canonicalizeForeignKey)
        .sort((a, b) => compareLex(foreignKeyCanonicalKey(a), foreignKeyCanonicalKey(b))),
      indexes: [...t.indexes]
        .map(canonicalizeIndex)
        .sort((a, b) => compareLex(indexCanonicalKey(a), indexCanonicalKey(b))),
    }))
    .sort((a, b) => compareLex(a.name, b.name));

  const systemTableExtensions: Record<string, SnapshotSystemTableExtension> = {};
  for (const sysTable of Object.keys(snapshot.systemTableExtensions).sort(compareLex)) {
    const ext = snapshot.systemTableExtensions[sysTable];
    if (!ext) {
      continue;
    }
    const cols = [...ext.columns]
      .map(canonicalizeColumn)
      .sort((a, b) => compareLex(a.name, b.name));
    const fks = [...ext.foreignKeys]
      .map(canonicalizeForeignKey)
      .sort((a, b) => compareLex(foreignKeyCanonicalKey(a), foreignKeyCanonicalKey(b)));
    const idxs = [...(ext.indexes ?? [])]
      .map(canonicalizeIndex)
      .sort((a, b) => compareLex(indexCanonicalKey(a), indexCanonicalKey(b)));

    if (cols.length === 0 && fks.length === 0 && idxs.length === 0) {
      continue;
    }

    systemTableExtensions[sysTable] = {
      columns: cols,
      foreignKeys: fks,
      ...(idxs.length > 0 ? { indexes: idxs } : {}),
    };
  }

  const polymorphicRelations = [...snapshot.polymorphicRelations]
    .map((r) => ({
      name: r.name,
      sourceTable: r.sourceTable,
      typeColumn: r.typeColumn,
      keyColumn: r.keyColumn,
      allowedTables: Array.from(new Set(r.allowedTables)).sort(compareLex),
    }))
    .sort((a, b) =>
      compareLex(`${a.sourceTable}.${a.name}`, `${b.sourceTable}.${b.name}`),
    );

  const policies = [...snapshot.policies]
    .map((p) => ({
      name: p.name,
      description: p.description ?? null,
      rules: p.rules.map(canonicalizePolicyRule),
    }))
    .sort((a, b) => compareLex(a.name, b.name));

  const roles = [...snapshot.roles]
    .map((r) => ({
      name: r.name,
      description: r.description ?? null,
      policies: Array.from(new Set(r.policies)).sort(compareLex),
    }))
    .sort((a, b) => compareLex(a.name, b.name));

  const realtimeTables: Record<string, boolean> = {};
  for (const tableName of Object.keys(snapshot.realtime.tables).sort(compareLex)) {
    realtimeTables[tableName] = Boolean(snapshot.realtime.tables[tableName]);
  }

  let tableUiConfigs: Record<string, TableUiConfig> | undefined;
  if (snapshot.tableUiConfigs) {
    const normalizedMap: Record<string, TableUiConfig> = {};
    for (const tableName of Object.keys(snapshot.tableUiConfigs).sort(compareLex)) {
      const normalized = normalizeTableUiConfig(snapshot.tableUiConfigs[tableName]);
      if (normalized.readonlyColumns) {
        normalized.readonlyColumns = [...normalized.readonlyColumns].sort(compareLex);
      }
      if (Object.keys(normalized).length > 0) {
        normalizedMap[tableName] = sortJsonDeep(normalized);
      }
    }
    if (Object.keys(normalizedMap).length > 0) {
      tableUiConfigs = normalizedMap;
    }
  }

  const triggers = [...snapshot.triggers]
    .map(canonicalizeTrigger)
    .sort((a, b) => compareLex(a.slug, b.slug));

  const triggerPresets =
    snapshot.triggerPresets !== undefined
      ? [...snapshot.triggerPresets]
          .map(canonicalizeTriggerPreset)
          .sort((a, b) => compareLex(a.slug, b.slug))
      : undefined;

  return {
    version: 1,
    enums,
    tables,
    systemTableExtensions,
    polymorphicRelations,
    policies,
    roles,
    realtime: {
      enabled: snapshot.realtime.enabled,
      tables: realtimeTables,
    },
    ...(tableUiConfigs !== undefined ? { tableUiConfigs } : {}),
    triggers,
    ...(triggerPresets !== undefined ? { triggerPresets } : {}),
  };
}

export function sortJsonDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    const sortedItems = (value as unknown[]).map((item) => sortJsonDeep(item));
    return sortedItems as unknown as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort(compareLex)) {
      const v = value[key];
      if (v !== undefined) {
        out[key] = sortJsonDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

export function compareLex(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function canonicalizeColumn(col: SnapshotColumn): SnapshotColumn {
  const out: SnapshotColumn = {
    name: col.name,
    type: col.type.trim(),
    nullable: col.nullable,
  };
  if (col.primaryKey) {
    out.primaryKey = true;
  }
  if (col.identity) {
    out.identity = true;
  }
  if (col.unique) {
    out.unique = true;
  }
  if (col.default !== undefined && col.default !== null) {
    out.default = col.default;
  }
  return out;
}

function canonicalizeForeignKey(fk: SnapshotForeignKey): SnapshotForeignKey {
  return {
    columns: [...fk.columns],
    referencedTable: fk.referencedTable,
    referencedColumns: [...fk.referencedColumns],
    onDelete: fk.onDelete,
    onUpdate: fk.onUpdate,
  };
}

function canonicalizeIndex(idx: SnapshotIndex): SnapshotIndex {
  const out: SnapshotIndex = {
    columns: [...idx.columns],
    unique: idx.unique,
  };
  const trimmedWhere = idx.where?.trim();
  if (trimmedWhere) {
    out.where = trimmedWhere;
  }
  return out;
}

function canonicalizePolicyRule(rule: PolicyRuleDefinition): PolicyRuleDefinition {
  const out: PolicyRuleDefinition = {
    table: rule.table,
    action: rule.action,
    columns:
      rule.columns === '*' ? '*' : Array.from(new Set(rule.columns)).sort(compareLex),
  };
  if (rule.rowFilter !== undefined && rule.rowFilter !== null) {
    out.rowFilter = sortJsonDeep(rule.rowFilter);
  }
  if (rule.checkFilter !== undefined && rule.checkFilter !== null) {
    out.checkFilter = sortJsonDeep(rule.checkFilter);
  }
  return out;
}

function canonicalizeTrigger(t: SnapshotTrigger): SnapshotTrigger {
  const out: SnapshotTrigger = {
    slug: t.slug,
    name: t.name,
    enabled: t.enabled,
    kind: t.kind,
    table_name: t.table_name ?? null,
    actions: t.actions ? Array.from(new Set(t.actions)).sort(compareLex) : null,
    filter: t.filter ? sortJsonDeep(t.filter) : null,
    watch_columns: t.watch_columns
      ? Array.from(new Set(t.watch_columns)).sort(compareLex)
      : null,
    cron: t.cron ?? null,
    endpoint_auth: t.endpoint_auth,
    endpoint_mode: t.endpoint_mode,
    run_as: t.run_as,
    token_ttl_seconds: t.token_ttl_seconds,
    target_url: t.target_url,
    max_attempts: t.max_attempts,
    timeout_ms: t.timeout_ms,
  };
  if (t.run_as_user_env) {
    out.run_as_user_env = t.run_as_user_env;
  }
  if (t.signing_secret) {
    out.signing_secret = t.signing_secret;
  }
  if (t.webhook_secret) {
    out.webhook_secret = t.webhook_secret;
  }
  if (t.custom_headers !== undefined && t.custom_headers !== null) {
    out.custom_headers = sortJsonDeep(t.custom_headers);
  }
  if (t.payload_template !== undefined && t.payload_template !== null) {
    out.payload_template = sortJsonDeep(t.payload_template);
  }
  return out;
}

function canonicalizeTriggerPreset(p: SnapshotTriggerPreset): SnapshotTriggerPreset {
  const out: SnapshotTriggerPreset = {
    slug: p.slug,
    name: p.name,
    description: p.description,
    kind: p.kind,
    default_trigger_name: p.default_trigger_name ?? null,
    target_url_placeholder: p.target_url_placeholder ?? null,
    helper_note: p.helper_note ?? null,
    sort_order: p.sort_order,
  };
  if (p.custom_headers !== undefined && p.custom_headers !== null) {
    out.custom_headers = sortJsonDeep(p.custom_headers);
  }
  if (p.payload_template !== undefined && p.payload_template !== null) {
    out.payload_template = sortJsonDeep(p.payload_template);
  }
  return out;
}

function validateEnums(raw: unknown): SnapshotEnum[] {
  if (!Array.isArray(raw)) {
    throw invalidSnapshot('enums must be an array');
  }
  const seenNames = new Set<string>();
  const result: SnapshotEnum[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item: unknown = raw[i];
    if (!isPlainObject(item)) {
      throw invalidSnapshot(`enums[${i}] must be an object`);
    }
    const name = assertValidPgIdentifier(item.name, `enums[${i}].name`);
    if (seenNames.has(name)) {
      throw invalidSnapshot(`Duplicate enum name "${name}"`);
    }
    seenNames.add(name);

    if (!Array.isArray(item.values) || item.values.length === 0) {
      throw invalidSnapshot(`enums[${i}].values must be a non-empty array of strings`);
    }
    const seenVals = new Set<string>();
    const values: string[] = [];
    for (let j = 0; j < item.values.length; j += 1) {
      const val: unknown = item.values[j];
      if (
        typeof val !== 'string' ||
        val.length === 0 ||
        val.includes('\0') ||
        Buffer.byteLength(val, 'utf8') > 63
      ) {
        throw invalidSnapshot(
          `enums[${i}].values[${j}] must be a non-empty string up to 63 UTF-8 bytes`,
        );
      }
      if (seenVals.has(val)) {
        throw invalidSnapshot(`Duplicate value "${val}" in enum "${name}"`);
      }
      seenVals.add(val);
      values.push(val);
    }

    result.push({ name, values });
  }
  return result;
}

function validateTables(
  raw: unknown,
  knownEnumNames: ReadonlySet<string>,
): SnapshotTable[] {
  if (!Array.isArray(raw)) {
    throw invalidSnapshot('tables must be an array');
  }
  const seenTables = new Set<string>();
  const result: SnapshotTable[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item: unknown = raw[i];
    if (!isPlainObject(item)) {
      throw invalidSnapshot(`tables[${i}] must be an object`);
    }
    const name = assertValidPgIdentifier(item.name, `tables[${i}].name`);
    const lower = name.toLowerCase();
    if (lower.startsWith('system_') || lower === 'system' || lower === 'admin') {
      throw invalidSnapshot(
        `Built-in or reserved table "${name}" is not allowed in tables; use systemTableExtensions for core system tables`,
        { table: name },
      );
    }
    if (seenTables.has(name)) {
      throw invalidSnapshot(`Duplicate table name "${name}"`);
    }
    seenTables.add(name);

    const columns = validateColumns(
      item.columns,
      `tables[${i}].columns`,
      true,
      knownEnumNames,
    );
    const colNames = new Set(columns.map((c) => c.name));
    const foreignKeys = validateForeignKeys(
      item.foreignKeys ?? [],
      `tables[${i}].foreignKeys`,
    );
    const indexes = validateIndexes(
      item.indexes ?? [],
      `tables[${i}].indexes`,
      knownEnumNames,
      colNames,
    );

    result.push({ name, columns, foreignKeys, indexes });
  }

  return result;
}

function validateSystemTableExtensions(
  raw: unknown,
  knownEnumNames: ReadonlySet<string>,
): Record<string, SnapshotSystemTableExtension> {
  if (!isPlainObject(raw)) {
    throw invalidSnapshot('systemTableExtensions must be an object');
  }

  const result: Record<string, SnapshotSystemTableExtension> = {};
  for (const [tableName, extRaw] of Object.entries(raw)) {
    if (!EXTENSIBLE_SYSTEM_TABLE_SET.has(tableName)) {
      throw invalidSnapshot(
        `Table "${tableName}" is not an extensible system table; allowed tables are ${EXTENSIBLE_SYSTEM_TABLE_NAMES.join(', ')}`,
        { table: tableName },
      );
    }
    if (!isPlainObject(extRaw)) {
      throw invalidSnapshot(`systemTableExtensions.${tableName} must be an object`);
    }

    const columns = validateColumns(
      extRaw.columns ?? [],
      `systemTableExtensions.${tableName}.columns`,
      false,
      knownEnumNames,
    );
    for (const col of columns) {
      if (isBuiltInSystemColumn(tableName, col.name)) {
        throw invalidSnapshot(
          `Built-in column "${col.name}" on "${tableName}" cannot be modified in systemTableExtensions`,
          { table: tableName, column: col.name },
        );
      }
      if (col.primaryKey) {
        throw invalidSnapshot(
          `Custom column "${col.name}" on system table "${tableName}" cannot be a primary key`,
          { table: tableName, column: col.name },
        );
      }
      if (
        !col.nullable &&
        (col.default === undefined || col.default === null) &&
        !col.identity
      ) {
        throw invalidSnapshot(
          `Custom column "${col.name}" on system table "${tableName}" must be nullable or define a default`,
          { table: tableName, column: col.name },
        );
      }
    }

    const foreignKeys = validateForeignKeys(
      extRaw.foreignKeys ?? [],
      `systemTableExtensions.${tableName}.foreignKeys`,
    );
    for (const fk of foreignKeys) {
      if (fk.columns.every((c) => isBuiltInSystemColumn(tableName, c))) {
        throw invalidSnapshot(
          `Foreign key on built-in columns (${fk.columns.join(', ')}) of "${tableName}" cannot be modified in systemTableExtensions`,
          { table: tableName, columns: fk.columns },
        );
      }
    }

    const indexes =
      extRaw.indexes !== undefined
        ? validateIndexes(
            extRaw.indexes,
            `systemTableExtensions.${tableName}.indexes`,
            knownEnumNames,
          )
        : undefined;

    result[tableName] = {
      columns,
      foreignKeys,
      ...(indexes !== undefined ? { indexes } : {}),
    };
  }

  return result;
}

function validateColumns(
  raw: unknown,
  path: string,
  requireNonEmpty: boolean,
  knownEnumNames: ReadonlySet<string>,
): SnapshotColumn[] {
  if (!Array.isArray(raw)) {
    throw invalidSnapshot(`${path} must be an array`);
  }
  if (requireNonEmpty && raw.length === 0) {
    throw invalidSnapshot(`${path} must contain at least one column`);
  }

  const seenCols = new Set<string>();
  const result: SnapshotColumn[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item: unknown = raw[i];
    if (!isPlainObject(item)) {
      throw invalidSnapshot(`${path}[${i}] must be an object`);
    }
    const name = assertValidPgIdentifier(item.name, `${path}[${i}].name`);
    if (seenCols.has(name)) {
      throw invalidSnapshot(`Duplicate column "${name}" in ${path}`);
    }
    seenCols.add(name);

    if (typeof item.type !== 'string' || item.type.trim().length === 0) {
      throw invalidSnapshot(`${path}[${i}].type must be a non-empty string`);
    }
    const parsedType = parseSafePgType(item.type, {
      knownEnumNames,
      allowBareEnumName: false,
      makeError: invalidSnapshot,
    });
    if (parsedType.kind === 'enum') {
      assertValidPgIdentifier(parsedType.enumName, `${path}[${i}].type`);
    }

    if (typeof item.nullable !== 'boolean') {
      throw invalidSnapshot(`${path}[${i}].nullable must be a boolean`);
    }
    if (item.primaryKey !== undefined && typeof item.primaryKey !== 'boolean') {
      throw invalidSnapshot(`${path}[${i}].primaryKey must be a boolean`);
    }
    if (item.identity !== undefined && typeof item.identity !== 'boolean') {
      throw invalidSnapshot(`${path}[${i}].identity must be a boolean`);
    }
    if (item.unique !== undefined && typeof item.unique !== 'boolean') {
      throw invalidSnapshot(`${path}[${i}].unique must be a boolean`);
    }
    if (
      item.default !== undefined &&
      item.default !== null &&
      typeof item.default !== 'string'
    ) {
      throw invalidSnapshot(`${path}[${i}].default must be a string or null`);
    }
    if (typeof item.default === 'string') {
      validateSafeColumnDefault(item.default, knownEnumNames, invalidSnapshot);
    }

    const col: SnapshotColumn = {
      name,
      type: item.type.trim(),
      nullable: item.nullable,
      ...(item.primaryKey ? { primaryKey: true } : {}),
      ...(item.identity ? { identity: true } : {}),
      ...(item.unique ? { unique: true } : {}),
      ...(item.default !== undefined && item.default !== null
        ? { default: item.default }
        : {}),
    };
    result.push(col);
  }

  return result;
}

function validateForeignKeys(raw: unknown, path: string): SnapshotForeignKey[] {
  if (!Array.isArray(raw)) {
    throw invalidSnapshot(`${path} must be an array`);
  }

  const result: SnapshotForeignKey[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item: unknown = raw[i];
    if (!isPlainObject(item)) {
      throw invalidSnapshot(`${path}[${i}] must be an object`);
    }
    const columns = assertIdentifierArray(item.columns, `${path}[${i}].columns`, true);
    const referencedTable = assertValidPgIdentifier(
      item.referencedTable,
      `${path}[${i}].referencedTable`,
    );
    const referencedColumns = assertIdentifierArray(
      item.referencedColumns,
      `${path}[${i}].referencedColumns`,
      true,
    );
    if (columns.length !== referencedColumns.length) {
      throw invalidSnapshot(
        `${path}[${i}] columns and referencedColumns must have the same length`,
      );
    }

    const onDelete = (item.onDelete ?? 'no_action') as SnapshotForeignKeyAction;
    if (!FK_ACTIONS.has(onDelete)) {
      throw invalidSnapshot(`${path}[${i}].onDelete "${onDelete}" is invalid`);
    }
    const onUpdate = (item.onUpdate ?? 'no_action') as SnapshotForeignKeyAction;
    if (!FK_ACTIONS.has(onUpdate)) {
      throw invalidSnapshot(`${path}[${i}].onUpdate "${onUpdate}" is invalid`);
    }

    result.push({
      columns,
      referencedTable,
      referencedColumns,
      onDelete,
      onUpdate,
    });
  }

  return result;
}

function validateIndexes(
  raw: unknown,
  path: string,
  knownEnumNames: ReadonlySet<string>,
  allowedColumns?: ReadonlySet<string>,
): SnapshotIndex[] {
  if (!Array.isArray(raw)) {
    throw invalidSnapshot(`${path} must be an array`);
  }

  const result: SnapshotIndex[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item: unknown = raw[i];
    if (!isPlainObject(item)) {
      throw invalidSnapshot(`${path}[${i}] must be an object`);
    }
    const columns = assertIdentifierArray(item.columns, `${path}[${i}].columns`, true);
    if (typeof item.unique !== 'boolean') {
      throw invalidSnapshot(`${path}[${i}].unique must be a boolean`);
    }
    if (
      item.where !== undefined &&
      item.where !== null &&
      typeof item.where !== 'string'
    ) {
      throw invalidSnapshot(`${path}[${i}].where must be a string or null`);
    }
    const trimmedWhere = typeof item.where === 'string' ? item.where.trim() : '';
    if (trimmedWhere.length > 0) {
      validateSafeIndexWhere(trimmedWhere, {
        knownEnumNames,
        allowedColumns,
        makeError: invalidSnapshot,
      });
    }

    result.push({
      columns,
      unique: item.unique,
      ...(trimmedWhere.length > 0 ? { where: trimmedWhere } : {}),
    });
  }

  return result;
}

function validatePolymorphicRelations(raw: unknown): SnapshotPolymorphicRelation[] {
  if (!Array.isArray(raw)) {
    throw invalidSnapshot('polymorphicRelations must be an array');
  }

  const seen = new Set<string>();
  const result: SnapshotPolymorphicRelation[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item: unknown = raw[i];
    if (!isPlainObject(item)) {
      throw invalidSnapshot(`polymorphicRelations[${i}] must be an object`);
    }
    const name = assertValidPgIdentifier(item.name, `polymorphicRelations[${i}].name`);
    const sourceTable = assertValidPgIdentifier(
      item.sourceTable,
      `polymorphicRelations[${i}].sourceTable`,
    );
    const typeColumn = assertValidPgIdentifier(
      item.typeColumn,
      `polymorphicRelations[${i}].typeColumn`,
    );
    const keyColumn = assertValidPgIdentifier(
      item.keyColumn,
      `polymorphicRelations[${i}].keyColumn`,
    );
    const allowedTables = assertIdentifierArray(
      item.allowedTables,
      `polymorphicRelations[${i}].allowedTables`,
      true,
    );

    const key = `${sourceTable}.${name}`;
    if (seen.has(key)) {
      throw invalidSnapshot(`Duplicate polymorphic relation "${key}"`);
    }
    seen.add(key);

    result.push({ name, sourceTable, typeColumn, keyColumn, allowedTables });
  }

  return result;
}

function validatePolicies(raw: unknown): SnapshotPolicy[] {
  if (!Array.isArray(raw)) {
    throw invalidSnapshot('policies must be an array');
  }

  const seen = new Set<string>();
  const result: SnapshotPolicy[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item: unknown = raw[i];
    if (!isPlainObject(item)) {
      throw invalidSnapshot(`policies[${i}] must be an object`);
    }
    if (typeof item.name !== 'string' || item.name.trim().length === 0) {
      throw invalidSnapshot(`policies[${i}].name must be a non-empty string`);
    }
    if (seen.has(item.name)) {
      throw invalidSnapshot(`Duplicate policy name "${item.name}"`);
    }
    seen.add(item.name);

    if (
      item.description !== undefined &&
      item.description !== null &&
      typeof item.description !== 'string'
    ) {
      throw invalidSnapshot(`policies[${i}].description must be a string or null`);
    }

    if (!Array.isArray(item.rules)) {
      throw invalidSnapshot(`policies[${i}].rules must be an array`);
    }

    const rules: PolicyRuleDefinition[] = [];
    for (let j = 0; j < item.rules.length; j += 1) {
      const r: unknown = item.rules[j];
      if (!isPlainObject(r)) {
        throw invalidSnapshot(`policies[${i}].rules[${j}] must be an object`);
      }
      if (typeof r.table !== 'string' || r.table.trim().length === 0) {
        throw invalidSnapshot(
          `policies[${i}].rules[${j}].table must be a non-empty string`,
        );
      }
      if (!POLICY_ACTIONS.has(r.action as PolicyRuleDefinition['action'])) {
        throw invalidSnapshot(
          `policies[${i}].rules[${j}].action "${String(r.action)}" is invalid`,
        );
      }
      let columns: '*' | string[];
      if (r.columns === '*') {
        columns = '*';
      } else if (
        Array.isArray(r.columns) &&
        r.columns.every((c): c is string => typeof c === 'string' && c.length > 0)
      ) {
        columns = [...r.columns];
      } else {
        throw invalidSnapshot(
          `policies[${i}].rules[${j}].columns must be "*" or an array of non-empty strings`,
        );
      }

      if (
        r.rowFilter !== undefined &&
        r.rowFilter !== null &&
        !isPlainObject(r.rowFilter)
      ) {
        throw invalidSnapshot(
          `policies[${i}].rules[${j}].rowFilter must be an object or null`,
        );
      }
      if (
        r.checkFilter !== undefined &&
        r.checkFilter !== null &&
        !isPlainObject(r.checkFilter)
      ) {
        throw invalidSnapshot(
          `policies[${i}].rules[${j}].checkFilter must be an object or null`,
        );
      }

      rules.push({
        table: r.table,
        action: r.action as PolicyRuleDefinition['action'],
        columns,
        ...(r.rowFilter !== undefined && r.rowFilter !== null
          ? { rowFilter: r.rowFilter }
          : {}),
        ...(r.checkFilter !== undefined && r.checkFilter !== null
          ? { checkFilter: r.checkFilter }
          : {}),
      });
    }

    result.push({
      name: item.name,
      description: item.description ?? null,
      rules,
    });
  }

  return result;
}

function validateRoles(raw: unknown, knownPolicies: ReadonlySet<string>): SnapshotRole[] {
  if (!Array.isArray(raw)) {
    throw invalidSnapshot('roles must be an array');
  }

  const seen = new Set<string>();
  const result: SnapshotRole[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item: unknown = raw[i];
    if (!isPlainObject(item)) {
      throw invalidSnapshot(`roles[${i}] must be an object`);
    }
    if (typeof item.name !== 'string' || item.name.trim().length === 0) {
      throw invalidSnapshot(`roles[${i}].name must be a non-empty string`);
    }
    if (seen.has(item.name)) {
      throw invalidSnapshot(`Duplicate role name "${item.name}"`);
    }
    seen.add(item.name);

    if (
      item.description !== undefined &&
      item.description !== null &&
      typeof item.description !== 'string'
    ) {
      throw invalidSnapshot(`roles[${i}].description must be a string or null`);
    }

    if (!Array.isArray(item.policies)) {
      throw invalidSnapshot(`roles[${i}].policies must be an array of policy names`);
    }

    const policies: string[] = [];
    for (let j = 0; j < item.policies.length; j += 1) {
      const policyName: unknown = item.policies[j];
      if (typeof policyName !== 'string' || policyName.trim().length === 0) {
        throw invalidSnapshot(
          `roles[${i}].policies[${j}] must be a non-empty policy name`,
        );
      }
      if (!knownPolicies.has(policyName)) {
        throw invalidSnapshot(
          `Role "${item.name}" references unknown policy "${policyName}"`,
          { role: item.name, policy: policyName },
        );
      }
      policies.push(policyName);
    }

    result.push({
      name: item.name,
      description: item.description ?? null,
      policies,
    });
  }

  return result;
}

function validateRealtime(raw: unknown): SnapshotRealtimeConfig {
  if (!isPlainObject(raw)) {
    throw invalidSnapshot('realtime must be an object');
  }
  if (typeof raw.enabled !== 'boolean') {
    throw invalidSnapshot('realtime.enabled must be a boolean');
  }
  if (!isPlainObject(raw.tables)) {
    throw invalidSnapshot(
      'realtime.tables must be an object mapping table names to booleans',
    );
  }

  const tables: Record<string, boolean> = {};
  for (const [tableName, enabled] of Object.entries(raw.tables)) {
    assertValidPgIdentifier(tableName, `realtime.tables.${tableName}`);
    if (typeof enabled !== 'boolean') {
      throw invalidSnapshot(`realtime.tables.${tableName} must be a boolean`);
    }
    tables[tableName] = enabled;
  }

  return {
    enabled: raw.enabled,
    tables,
  };
}

function validateTableUiConfigs(raw: unknown): Record<string, TableUiConfig> | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainObject(raw)) {
    throw invalidSnapshot(
      'tableUiConfigs must be an object mapping table names to UI config objects',
    );
  }
  const result: Record<string, TableUiConfig> = {};
  for (const [tableName, configVal] of Object.entries(raw)) {
    assertValidPgIdentifier(tableName, `tableUiConfigs.${tableName}`);
    const check = validateTableUiConfigInput(configVal);
    if (!check.ok) {
      throw invalidSnapshot(`tableUiConfigs.${tableName}: ${check.message}`);
    }
    if (Object.keys(check.value).length > 0) {
      result[tableName] = check.value;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function validateTriggers(
  raw: unknown,
  tables: readonly SnapshotTable[],
): SnapshotTrigger[] {
  if (!Array.isArray(raw)) {
    throw invalidSnapshot('triggers must be an array');
  }

  const tableColumnsByName = new Map<string, Set<string>>(
    tables.map((t) => [t.name, new Set(t.columns.map((c) => c.name))]),
  );

  const seenSlugs = new Set<string>();
  const result: SnapshotTrigger[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item: unknown = raw[i];
    if (!isPlainObject(item)) {
      throw invalidSnapshot(`triggers[${i}] must be an object`);
    }

    if (
      typeof item.slug !== 'string' ||
      item.slug.length === 0 ||
      item.slug.length > 64 ||
      !TRIGGER_SLUG_PATTERN.test(item.slug) ||
      UUID_PATTERN.test(item.slug)
    ) {
      throw invalidSnapshot(
        `triggers[${i}].slug must match /^[a-z0-9]+(?:-[a-z0-9]+)*$/, be <= 64 chars, and not be a UUID`,
        { slug: item.slug },
      );
    }
    if (seenSlugs.has(item.slug)) {
      throw invalidSnapshot(`Duplicate trigger slug "${item.slug}"`);
    }
    seenSlugs.add(item.slug);

    if (typeof item.name !== 'string' || item.name.trim().length === 0) {
      throw invalidSnapshot(`triggers[${i}].name must be a non-empty string`);
    }
    if (typeof item.enabled !== 'boolean') {
      throw invalidSnapshot(`triggers[${i}].enabled must be a boolean`);
    }
    if (!TRIGGER_KINDS.has(item.kind as TriggerKind)) {
      throw invalidSnapshot(`triggers[${i}].kind "${String(item.kind)}" is invalid`);
    }
    const kind = item.kind as TriggerKind;

    let tableName: string | null = null;
    if (item.table_name !== undefined && item.table_name !== null) {
      tableName = assertValidPgIdentifier(item.table_name, `triggers[${i}].table_name`);
    }

    let actions: string[] | null = null;
    if (item.actions !== undefined && item.actions !== null) {
      if (
        !Array.isArray(item.actions) ||
        !item.actions.every((a): a is string => typeof a === 'string' && a.length > 0)
      ) {
        throw invalidSnapshot(
          `triggers[${i}].actions must be an array of strings or null`,
        );
      }
      actions = [...item.actions];
    }

    let filter: Record<string, unknown> | null = null;
    if (item.filter !== undefined && item.filter !== null) {
      if (!isPlainObject(item.filter)) {
        throw invalidSnapshot(`triggers[${i}].filter must be an object or null`);
      }
      filter = item.filter;
    }

    let watchColumns: string[] | null = null;
    if (item.watch_columns !== undefined && item.watch_columns !== null) {
      watchColumns = assertIdentifierArray(
        item.watch_columns,
        `triggers[${i}].watch_columns`,
        false,
      );
    }

    let cron: string | null = null;
    if (item.cron !== undefined && item.cron !== null) {
      if (typeof item.cron !== 'string' || !isValidCronExpression(item.cron)) {
        throw invalidSnapshot(`triggers[${i}].cron is not a valid cron expression`);
      }
      cron = item.cron;
    }

    if (!ENDPOINT_AUTH_MODES.has(item.endpoint_auth as EndpointAuthMode)) {
      throw invalidSnapshot(
        `triggers[${i}].endpoint_auth "${String(item.endpoint_auth)}" is invalid`,
      );
    }
    if (!ENDPOINT_EXECUTION_MODES.has(item.endpoint_mode as EndpointExecutionMode)) {
      throw invalidSnapshot(
        `triggers[${i}].endpoint_mode "${String(item.endpoint_mode)}" is invalid`,
      );
    }
    if (!TRIGGER_RUN_AS_MODES.has(item.run_as as TriggerRunAsMode)) {
      throw invalidSnapshot(`triggers[${i}].run_as "${String(item.run_as)}" is invalid`);
    }

    // Kind-specific integrity & security validation (parity with trigger-service)
    if (kind === 'data') {
      if (!tableName) {
        throw invalidSnapshot(
          `Data trigger "${item.slug}" requires a non-empty table_name`,
          { slug: item.slug },
        );
      }
      const lowerTable = tableName.toLowerCase();
      if (
        INTERNAL_SYSTEM_TABLES.has(lowerTable) ||
        lowerTable === 'system_jobs' ||
        lowerTable === 'system_job_attempts' ||
        lowerTable === 'system_trigger_stats_hourly'
      ) {
        throw invalidSnapshot(
          `Data trigger "${item.slug}" cannot target internal table "${tableName}"`,
          { slug: item.slug, table: tableName },
        );
      }
      const userTableCols = tableColumnsByName.get(tableName);
      if (!lowerTable.startsWith('system_') && !userTableCols) {
        throw invalidSnapshot(
          `Data trigger "${item.slug}" references unknown table "${tableName}" not present in snapshot.tables`,
          { slug: item.slug, table: tableName },
        );
      }
      if (
        !actions ||
        actions.length === 0 ||
        !actions.every((a) => VALID_DATA_TRIGGER_ACTIONS.has(a))
      ) {
        throw invalidSnapshot(
          `Data trigger "${item.slug}" actions must be a non-empty subset of create, update, delete`,
          { slug: item.slug },
        );
      }
      if (watchColumns !== null) {
        if (watchColumns.length === 0) {
          throw invalidSnapshot(
            `Data trigger "${item.slug}" watch_columns must be a non-empty array when provided`,
            { slug: item.slug },
          );
        }
        for (const colName of watchColumns) {
          if (isConcealedTriggerColumn(tableName, colName)) {
            throw invalidSnapshot(
              `Data trigger "${item.slug}" cannot watch concealed column "${colName}" on "${tableName}"`,
              { slug: item.slug, table: tableName, column: colName },
            );
          }
          if (userTableCols && !userTableCols.has(colName)) {
            throw invalidSnapshot(
              `Data trigger "${item.slug}" watch_columns references unknown column "${colName}" on "${tableName}"`,
              { slug: item.slug, table: tableName, column: colName },
            );
          }
        }
      }
      if (filter !== null) {
        let parsedFilter: FilterNode | null;
        try {
          parsedFilter = parseFilterInput(filter);
        } catch (err) {
          const reason =
            err instanceof FilterParseError ? err.message : 'Malformed filter object';
          throw invalidSnapshot(
            `Data trigger "${item.slug}" has invalid filter: ${reason}`,
            { slug: item.slug },
          );
        }
        if (parsedFilter !== null) {
          assertSafeTriggerFilterNode(parsedFilter, tableName, item.slug, userTableCols);
        }
      }
    } else if (kind === 'auth') {
      if (
        !actions ||
        actions.length === 0 ||
        !actions.every((a) => VALID_AUTH_TRIGGER_ACTIONS.has(a))
      ) {
        throw invalidSnapshot(
          `Auth trigger "${item.slug}" actions must be a non-empty subset of login, logout, password_reset`,
          { slug: item.slug },
        );
      }
    } else if (kind === 'schedule') {
      if (!cron) {
        throw invalidSnapshot(
          `Schedule trigger "${item.slug}" requires a valid 5-field UTC cron expression`,
          { slug: item.slug },
        );
      }
      if (item.run_as === 'actor') {
        throw invalidSnapshot(
          `Schedule trigger "${item.slug}" cannot use run_as="actor"`,
          { slug: item.slug },
        );
      }
    }

    let runAsUserEnv: string | null | undefined;
    if (item.run_as_user_env !== undefined && item.run_as_user_env !== null) {
      if (
        typeof item.run_as_user_env !== 'string' ||
        !isEnvVarReference(item.run_as_user_env)
      ) {
        throw invalidSnapshot(
          `triggers[${i}].run_as_user_env must match $ENV.<VAR_NAME>`,
          { slug: item.slug },
        );
      }
      runAsUserEnv = item.run_as_user_env;
    }

    if (
      typeof item.token_ttl_seconds !== 'number' ||
      !Number.isInteger(item.token_ttl_seconds) ||
      item.token_ttl_seconds < 10 ||
      item.token_ttl_seconds > 86_400
    ) {
      throw invalidSnapshot(
        `triggers[${i}].token_ttl_seconds must be an integer between 10 and 86400`,
      );
    }

    if (typeof item.target_url !== 'string' || item.target_url.trim().length === 0) {
      throw invalidSnapshot(`triggers[${i}].target_url must be a non-empty string`);
    }
    assertValidTriggerUrlOrEnvRef(
      item.target_url,
      `triggers[${i}].target_url`,
      item.slug,
    );

    let signingSecret: string | null | undefined;
    if (item.signing_secret !== undefined && item.signing_secret !== null) {
      if (typeof item.signing_secret !== 'string' || item.signing_secret.length === 0) {
        throw invalidSnapshot(
          `triggers[${i}].signing_secret must be a non-empty string when provided`,
        );
      }
      if (
        item.signing_secret.startsWith('$ENV') &&
        !isEnvVarReference(item.signing_secret)
      ) {
        throw invalidSnapshot(
          `triggers[${i}].signing_secret has invalid $ENV reference syntax (expected $ENV.<VAR_NAME>)`,
          { slug: item.slug },
        );
      }
      signingSecret = item.signing_secret;
    }

    let webhookSecret: string | null | undefined;
    if (item.webhook_secret !== undefined && item.webhook_secret !== null) {
      if (typeof item.webhook_secret !== 'string' || item.webhook_secret.length === 0) {
        throw invalidSnapshot(
          `triggers[${i}].webhook_secret must be a non-empty string when provided`,
        );
      }
      if (
        item.webhook_secret.startsWith('$ENV') &&
        !isEnvVarReference(item.webhook_secret)
      ) {
        throw invalidSnapshot(
          `triggers[${i}].webhook_secret has invalid $ENV reference syntax (expected $ENV.<VAR_NAME>)`,
          { slug: item.slug },
        );
      }
      webhookSecret = item.webhook_secret;
    }

    if (
      typeof item.max_attempts !== 'number' ||
      !Number.isInteger(item.max_attempts) ||
      item.max_attempts < 1 ||
      item.max_attempts > 20
    ) {
      throw invalidSnapshot(
        `triggers[${i}].max_attempts must be an integer between 1 and 20`,
      );
    }

    if (
      typeof item.timeout_ms !== 'number' ||
      !Number.isInteger(item.timeout_ms) ||
      item.timeout_ms < 500 ||
      item.timeout_ms > 30_000
    ) {
      throw invalidSnapshot(
        `triggers[${i}].timeout_ms must be an integer between 500 and 30000`,
      );
    }

    let customHeaders: Record<string, string> | null | undefined;
    if (item.custom_headers !== undefined && item.custom_headers !== null) {
      try {
        customHeaders = validateCustomHeaders(item.custom_headers);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Invalid custom_headers object';
        throw invalidSnapshot(`triggers[${i}].custom_headers: ${message}`, {
          slug: item.slug,
        });
      }
    }

    let payloadTemplate: Record<string, unknown> | null | undefined;
    if (item.payload_template !== undefined && item.payload_template !== null) {
      try {
        payloadTemplate = validatePayloadTemplate(item.payload_template);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Invalid payload_template object';
        throw invalidSnapshot(`triggers[${i}].payload_template: ${message}`, {
          slug: item.slug,
        });
      }
    }

    result.push({
      slug: item.slug,
      name: item.name,
      enabled: item.enabled,
      kind: item.kind as TriggerKind,
      table_name: tableName,
      actions,
      filter,
      watch_columns: watchColumns,
      cron,
      endpoint_auth: item.endpoint_auth as EndpointAuthMode,
      endpoint_mode: item.endpoint_mode as EndpointExecutionMode,
      run_as: item.run_as as TriggerRunAsMode,
      ...(runAsUserEnv !== undefined ? { run_as_user_env: runAsUserEnv } : {}),
      token_ttl_seconds: item.token_ttl_seconds,
      target_url: item.target_url,
      ...(signingSecret !== undefined ? { signing_secret: signingSecret } : {}),
      ...(webhookSecret !== undefined ? { webhook_secret: webhookSecret } : {}),
      ...(customHeaders !== undefined && customHeaders !== null
        ? { custom_headers: customHeaders }
        : {}),
      ...(payloadTemplate !== undefined && payloadTemplate !== null
        ? { payload_template: payloadTemplate }
        : {}),
      max_attempts: item.max_attempts,
      timeout_ms: item.timeout_ms,
    });
  }

  return result;
}

function validateTriggerPresets(raw: unknown): SnapshotTriggerPreset[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    throw invalidSnapshot('triggerPresets must be an array');
  }

  const seenSlugs = new Set<string>();
  const result: SnapshotTriggerPreset[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item: unknown = raw[i];
    if (!isPlainObject(item)) {
      throw invalidSnapshot(`triggerPresets[${i}] must be an object`);
    }

    if (
      typeof item.slug !== 'string' ||
      item.slug.length === 0 ||
      item.slug.length > 64 ||
      !TRIGGER_SLUG_PATTERN.test(item.slug) ||
      UUID_PATTERN.test(item.slug)
    ) {
      throw invalidSnapshot(
        `triggerPresets[${i}].slug must match /^[a-z0-9]+(?:-[a-z0-9]+)*$/, be <= 64 chars, and not be a UUID`,
        { slug: item.slug },
      );
    }
    if (seenSlugs.has(item.slug)) {
      throw invalidSnapshot(`Duplicate trigger preset slug "${item.slug}"`);
    }
    seenSlugs.add(item.slug);

    if (typeof item.name !== 'string' || item.name.trim().length === 0) {
      throw invalidSnapshot(`triggerPresets[${i}].name must be a non-empty string`);
    }

    let description = '';
    if (item.description !== undefined && item.description !== null) {
      if (typeof item.description !== 'string') {
        throw invalidSnapshot(`triggerPresets[${i}].description must be a string`);
      }
      description = item.description;
    }

    if (!TRIGGER_KINDS.has(item.kind as TriggerKind)) {
      throw invalidSnapshot(
        `triggerPresets[${i}].kind "${String(item.kind)}" is invalid`,
      );
    }
    const kind = item.kind as TriggerKind;

    let defaultTriggerName: string | null = null;
    if (item.default_trigger_name !== undefined && item.default_trigger_name !== null) {
      if (typeof item.default_trigger_name !== 'string') {
        throw invalidSnapshot(
          `triggerPresets[${i}].default_trigger_name must be a string or null`,
        );
      }
      defaultTriggerName = item.default_trigger_name;
    }

    let targetUrlPlaceholder: string | null = null;
    if (
      item.target_url_placeholder !== undefined &&
      item.target_url_placeholder !== null
    ) {
      if (typeof item.target_url_placeholder !== 'string') {
        throw invalidSnapshot(
          `triggerPresets[${i}].target_url_placeholder must be a string or null`,
        );
      }
      targetUrlPlaceholder = item.target_url_placeholder;
    }

    let customHeaders: Record<string, string> | null | undefined;
    if (item.custom_headers !== undefined && item.custom_headers !== null) {
      try {
        customHeaders = validateCustomHeaders(item.custom_headers);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Invalid custom_headers object';
        throw invalidSnapshot(`triggerPresets[${i}].custom_headers: ${message}`, {
          slug: item.slug,
        });
      }
    }

    let payloadTemplate: Record<string, unknown> | null | undefined;
    if (item.payload_template !== undefined && item.payload_template !== null) {
      try {
        payloadTemplate = validatePayloadTemplate(item.payload_template);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Invalid payload_template object';
        throw invalidSnapshot(`triggerPresets[${i}].payload_template: ${message}`, {
          slug: item.slug,
        });
      }
    }

    let helperNote: string | null = null;
    if (item.helper_note !== undefined && item.helper_note !== null) {
      if (typeof item.helper_note !== 'string') {
        throw invalidSnapshot(
          `triggerPresets[${i}].helper_note must be a string or null`,
        );
      }
      helperNote = item.helper_note;
    }

    let sortOrder = 0;
    if (item.sort_order !== undefined) {
      if (typeof item.sort_order !== 'number' || !Number.isInteger(item.sort_order)) {
        throw invalidSnapshot(`triggerPresets[${i}].sort_order must be an integer`);
      }
      sortOrder = item.sort_order;
    }

    result.push({
      slug: item.slug,
      name: item.name,
      description,
      kind,
      default_trigger_name: defaultTriggerName,
      target_url_placeholder: targetUrlPlaceholder,
      ...(customHeaders !== undefined && customHeaders !== null
        ? { custom_headers: customHeaders }
        : {}),
      ...(payloadTemplate !== undefined && payloadTemplate !== null
        ? { payload_template: payloadTemplate }
        : {}),
      helper_note: helperNote,
      sort_order: sortOrder,
    });
  }

  return result;
}

function assertSafeTriggerFilterNode(
  node: FilterNode,
  tableName: string,
  slug: string,
  userTableCols: ReadonlySet<string> | undefined,
): void {
  switch (node.kind) {
    case 'comparison':
      if (isConcealedTriggerColumn(tableName, node.field)) {
        throw invalidSnapshot(
          `Data trigger "${slug}" filter cannot reference concealed column "${node.field}" on "${tableName}"`,
          { slug, table: tableName, column: node.field },
        );
      }
      if (userTableCols && !userTableCols.has(node.field)) {
        throw invalidSnapshot(
          `Data trigger "${slug}" filter references unknown column "${node.field}" on "${tableName}"`,
          { slug, table: tableName, column: node.field },
        );
      }
      return;
    case 'not':
      assertSafeTriggerFilterNode(node.child, tableName, slug, userTableCols);
      return;
    case 'logical':
      for (const child of node.children) {
        assertSafeTriggerFilterNode(child, tableName, slug, userTableCols);
      }
      return;
    case 'relation':
      return;
  }
}

function assertValidTriggerUrlOrEnvRef(value: string, path: string, slug: string): void {
  if (value.startsWith('$ENV')) {
    if (!isEnvVarReference(value)) {
      throw invalidSnapshot(
        `${path} has invalid $ENV reference syntax (expected $ENV.<VAR_NAME>)`,
        { slug, value },
      );
    }
    return;
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw invalidSnapshot(
      `${path} must be a valid HTTP(S) URL or $ENV.<VAR_NAME> reference`,
      { slug, value },
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw invalidSnapshot(`${path} must use http:// or https:// protocol`, {
      slug,
      value,
    });
  }
}

function assertValidPgIdentifier(value: unknown, path: string): string {
  if (typeof value !== 'string' || !IDENTIFIER_PATTERN.test(value)) {
    throw invalidSnapshot(
      `${path} must be a valid PostgreSQL identifier matching /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/`,
      { path, value },
    );
  }
  if (FORBIDDEN_IDENTIFIERS.has(value)) {
    throw invalidSnapshot(`${path} "${value}" is reserved and cannot be used`, {
      path,
      value,
    });
  }
  return value;
}

function assertIdentifierArray(
  raw: unknown,
  path: string,
  requireNonEmpty: boolean,
): string[] {
  if (!Array.isArray(raw)) {
    throw invalidSnapshot(`${path} must be an array of identifiers`);
  }
  if (requireNonEmpty && raw.length === 0) {
    throw invalidSnapshot(`${path} must be a non-empty array of identifiers`);
  }
  return raw.map((item, i) => assertValidPgIdentifier(item, `${path}[${i}]`));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function invalidSnapshot(
  message: string,
  details?: Record<string, unknown>,
): ReleaseError {
  return new ReleaseError(400, 'INVALID_SNAPSHOT', message, details);
}
