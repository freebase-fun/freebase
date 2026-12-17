import { createHash } from 'node:crypto';
import {
  combineFiltersWithAnd,
  combineFiltersWithOr,
  FilterParseError,
  parseFilterInput,
  type FilterNode,
} from '@freebase-fun/filters';
import {
  sql,
  type Expression,
  type RawBuilder,
  type SqlBool,
  type Transaction,
} from 'kysely';
import {
  INTERNAL_SYSTEM_TABLES,
  isWriteOnlyColumn,
  type AccessDecision,
  type AccessGate,
  type NormalizedPolicyRule,
} from '../access/access-gate.js';
import type { FilterSqlCompiler } from '../access/filter-compiler-contract.js';
import type { RequestActor } from '../auth/request-actor.js';
import type { DatabaseClient, DynamicDatabase } from '../db/database-types.js';
import { AppError, mapDatabaseError } from '../errors/app-error.js';
import type { ServerPlugin, WriteLifecycleEvent } from '../plugins/server-plugin.js';
import type { ExtendedCompileFilterContext } from '../query-engine/filter-compiler.js';
import {
  validateTableUiConfigInput,
  type ColumnSchema,
  type ManyToManyRelation,
  type ManyToOneRelation,
  type OneToManyRelation,
  type SchemaRegistry,
  type TableSchema,
} from '../schema/schema-types.js';
import type { StorageAdapter } from '../storage/storage-types.js';
import { hashPassword } from '../system-access/password-hash.js';
import { isEnvRef, pickUniqueTriggerSlug } from '../triggers/trigger-env.js';

const DEFAULT_MAX_NESTING_DEPTH = 5;
const CTID_COLUMN_ALIAS = '__freebase_ctid';
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTE_LENGTH = 256;
const MIN_WEBHOOK_SECRET_BYTES = 8;
const MAX_WEBHOOK_SECRET_BYTES = 512;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGNED_INT_PATTERN = /^-?\d+$/;
const CANONICAL_SIGNED_INT_PATTERN = /^(?:0|-?[1-9]\d*)$/;
const NUMERIC_PATTERN = /^-?\d{1,200}(?:\.\d{1,200})?$/;
const SCRYPT_PASSWORD_HASH_PATTERN = /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/;
const ISO_8601_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;

function parseIso8601TimestampMs(raw: string): number | null {
  const trimmed = raw.trim();
  if (!ISO_8601_TIMESTAMP_PATTERN.test(trimmed)) {
    return null;
  }
  const parsedMs = Date.parse(trimmed);
  if (Number.isNaN(parsedMs) || !Number.isFinite(parsedMs)) {
    return null;
  }
  return parsedMs;
}

const INT2_MIN = -32_768n;
const INT2_MAX = 32_767n;
const INT4_MIN = -2_147_483_648n;
const INT4_MAX = 2_147_483_647n;
const INT8_MIN = -9_223_372_036_854_775_808n;
const INT8_MAX = 9_223_372_036_854_775_807n;

export const IMMUTABLE_SYSTEM_FILE_COLUMNS: ReadonlySet<string> = new Set([
  'id',
  'storage',
  'storage_key',
  'size_bytes',
  'checksum_sha256',
  'mime_type',
  'uploaded_by',
  'created_at',
  'updated_at',
]);

export const IMMUTABLE_SYSTEM_API_TOKEN_COLUMNS: ReadonlySet<string> = new Set([
  'id',
  'user_id',
  'token_prefix',
  'token_hash',
  'last_used_at',
  'created_at',
]);

export const IMMUTABLE_SYSTEM_SETTINGS_COLUMNS: ReadonlySet<string> = new Set(['id']);

export const IMMUTABLE_SYSTEM_TABLE_COLUMNS: ReadonlySet<string> = new Set([
  'id',
  'name',
]);

export const IMMUTABLE_SYSTEM_TRIGGER_COLUMNS: ReadonlySet<string> = new Set([
  'id',
  'consecutive_failures',
  'disabled_reason',
  'last_scheduled_at',
  'created_at',
  'updated_at',
]);

export interface WriteContext {
  schemaRegistry: SchemaRegistry;
  accessGate: AccessGate;
  actor: RequestActor;
  compileFilter: FilterSqlCompiler;
  maxNestingDepth?: number;
  storageAdapter?: StorageAdapter;
}

export type WriteOperationInput =
  | { action: 'create'; table: string; data: Record<string, unknown> }
  | {
      action: 'update';
      table: string;
      id: string;
      data: Record<string, unknown>;
    }
  | { action: 'delete'; table: string; id: string };

export interface WriteOperationResult {
  record: Record<string, unknown>;
  event: WriteLifecycleEvent;
  events: WriteLifecycleEvent[];
}

export interface FilterDeleteParams {
  table: string;
  filter: unknown;
}

export interface FilterDeleteInternalOptions {
  enforceFilterFieldVisibility?: boolean;
}

export interface FilterDeleteOutcome {
  records: Array<Record<string, unknown>>;
  deletedCount: number;
  events: WriteLifecycleEvent[];
}

export interface FilterDeleteOptions {
  plugins?: readonly ServerPlugin[];
}

export interface FilterDeleteResult {
  records: Array<Record<string, unknown>>;
  deletedCount: number;
}

export interface FilterUpdateParams {
  table: string;
  filter: unknown;
  data: unknown;
}

export interface FilterUpdateOutcome {
  records: Array<Record<string, unknown>>;
  updatedCount: number;
  events: WriteLifecycleEvent[];
}

export interface FilterUpdateOptions {
  plugins?: readonly ServerPlugin[];
}

export interface FilterUpdateResult {
  records: Array<Record<string, unknown>>;
  updatedCount: number;
}

interface InternalWriteOutcome {
  record: Record<string, unknown>;
  rawRow: Record<string, unknown>;
  event: WriteLifecycleEvent;
  events: WriteLifecycleEvent[];
  isReadable: boolean;
}

type NestedWritableRelation = ManyToOneRelation | OneToManyRelation | ManyToManyRelation;

/**
 * Executes a single create, update, or delete operation (plus any nested M2O, O2M, and M2M
 * relation payloads) inside an existing Kysely transaction.
 * Used directly by both single-record CRUD routes (via `executeSingleWrite`) and `POST /system/batch`.
 */
export async function executeWriteInTransaction(
  trx: Transaction<DynamicDatabase>,
  op: WriteOperationInput,
  ctx: WriteContext,
): Promise<WriteOperationResult> {
  const outcome = await executeWriteInternal(trx, op, ctx, op.table, 0);
  return {
    record: outcome.record,
    event: outcome.event,
    events: outcome.events,
  };
}

function mapNestedWriteError(err: unknown, path: string, tableName: string): AppError {
  if (err instanceof AppError && err.code === 'NOT_FOUND') {
    const existingPath = typeof err.details?.path === 'string' ? err.details.path : path;
    return new AppError('NOT_FOUND', undefined, { path: existingPath });
  }
  return mapDatabaseError(err, { path, table: tableName });
}

async function executeWriteInternal(
  trx: Transaction<DynamicDatabase>,
  op: WriteOperationInput,
  ctx: WriteContext,
  currentPath: string,
  currentDepth: number,
): Promise<InternalWriteOutcome> {
  if (currentDepth >= 1) {
    try {
      return await executeWriteStepCore(trx, op, ctx, currentPath, currentDepth);
    } catch (err) {
      throw mapNestedWriteError(err, currentPath, op.table);
    }
  }
  return executeWriteStepCore(trx, op, ctx, currentPath, currentDepth);
}

async function executeWriteStepCore(
  trx: Transaction<DynamicDatabase>,
  op: WriteOperationInput,
  ctx: WriteContext,
  currentPath: string,
  currentDepth: number,
): Promise<InternalWriteOutcome> {
  const maxDepth = ctx.maxNestingDepth ?? DEFAULT_MAX_NESTING_DEPTH;
  if (currentDepth > maxDepth) {
    throw new AppError(
      'LIMIT_EXCEEDED',
      `Nested write depth exceeds maximum of ${maxDepth}`,
      { maxNestingDepth: maxDepth, path: currentPath },
    );
  }

  if (typeof op.table !== 'string' || op.table.trim().length === 0) {
    throw new AppError('BAD_REQUEST', 'Table name is required');
  }

  const tableSchema = ctx.schemaRegistry.tables.get(op.table);
  if (
    !tableSchema ||
    tableSchema.isInternal ||
    INTERNAL_SYSTEM_TABLES.has(tableSchema.name)
  ) {
    throw new AppError('NOT_FOUND');
  }

  const decision = await ctx.accessGate.authorizeTableAction(
    ctx.actor,
    tableSchema.name,
    op.action,
    trx,
  );
  if (!decision.allowed) {
    throw new AppError('NOT_FOUND');
  }

  if (tableSchema.isView) {
    throw new AppError('READ_ONLY_VIEW', `View "${tableSchema.name}" is read-only`);
  }

  if (tableSchema.name === 'system_files' && op.action === 'create') {
    throw new AppError('BAD_REQUEST', 'Use POST /system/files/upload to create files', {
      table: 'system_files',
    });
  }

  if (tableSchema.name === 'system_api_tokens' && op.action === 'create') {
    throw new AppError('BAD_REQUEST', 'Use POST /system/api_tokens to mint API tokens', {
      table: 'system_api_tokens',
    });
  }

  if (
    tableSchema.name === 'system_settings' &&
    (op.action === 'create' || op.action === 'delete')
  ) {
    throw new AppError(
      'BAD_REQUEST',
      'system_settings singleton row is server-managed; use PATCH /system/settings',
      { table: 'system_settings' },
    );
  }

  if (
    tableSchema.name === 'system_tables' &&
    (op.action === 'create' || op.action === 'delete')
  ) {
    throw new AppError(
      'BAD_REQUEST',
      'system_tables rows are managed automatically through schema changes',
      { table: 'system_tables' },
    );
  }

  if (
    (tableSchema.name === 'system_jobs' ||
      tableSchema.name === 'system_job_attempts' ||
      tableSchema.name === 'system_trigger_stats_hourly') &&
    (op.action === 'create' || op.action === 'update')
  ) {
    throw new AppError(
      'BAD_REQUEST',
      `${tableSchema.name} rows are managed by the trigger engine and cannot be created or updated directly`,
      { table: tableSchema.name },
    );
  }

  if (
    tableSchema.name === 'system_emails' &&
    (op.action === 'create' || op.action === 'update')
  ) {
    throw new AppError(
      'BAD_REQUEST',
      'Use POST /system/emails/send to send emails; system_emails rows cannot be created or updated directly',
      { table: 'system_emails' },
    );
  }

  const tableIdent = sql.id(tableSchema.schemaName, tableSchema.name);

  if (op.action === 'delete') {
    const delResult = await executeDeleteInTransaction(
      trx,
      op.id,
      tableSchema,
      tableIdent,
      decision,
      ctx,
      maxDepth,
    );
    return {
      record: delResult.record,
      rawRow: delResult.event.record,
      event: delResult.event,
      events: [delResult.event],
      isReadable: Object.keys(delResult.record).length > 0,
    };
  }

  if (!isPlainObject(op.data)) {
    throw new AppError('BAD_REQUEST', 'Write payload must be a JSON object');
  }

  // Separate incoming keys into scalar columns vs nested writable relations
  const scalarData: Record<string, unknown> = {};
  const m2oEntries: Array<{ rel: ManyToOneRelation; rawValue: unknown }> = [];
  const afterSaveEntries: Array<{
    rel: OneToManyRelation | ManyToManyRelation;
    rawValue: unknown;
  }> = [];

  for (const [key, rawValue] of Object.entries(op.data)) {
    if (
      tableSchema.columns.has(key) ||
      (tableSchema.name === 'system_users' && key === 'password') ||
      (tableSchema.name === 'system_triggers' && key === 'webhook_secret')
    ) {
      setSafeProperty(scalarData, key, rawValue);
      continue;
    }

    const rel = tableSchema.relations.get(key);
    if (rel && isNestedWritableRelation(rel)) {
      if (rawValue === undefined) {
        continue;
      }
      if (rel.kind === 'many-to-one') {
        m2oEntries.push({ rel, rawValue });
      } else {
        afterSaveEntries.push({ rel, rawValue });
      }
      continue;
    }

    throw new AppError(
      'UNKNOWN_COLUMN',
      `Unknown column "${key}" on table "${tableSchema.name}"`,
      {
        table: tableSchema.name,
        column: key,
        ...(currentDepth >= 1 ? { path: currentPath } : {}),
      },
    );
  }

  const hasAnyNestedEntries = m2oEntries.length > 0 || afterSaveEntries.length > 0;
  const beforeEvents: WriteLifecycleEvent[] = [];
  const afterEvents: WriteLifecycleEvent[] = [];
  const attachedOutputs = new Map<string, unknown>();
  const deferredM2OConnectProjections: Array<{
    relName: string;
    targetTable: TableSchema;
    targetPkCol: string;
    targetPkVal: string;
  }> = [];
  const m2oPathBySourceColumn = new Map<string, { path: string; targetTable: string }>();

  // For updates, validate preliminary writability & lock the target parent row BEFORE running M2O steps
  // so missing/unpermitted parent rows return 404 immediately without touching M2O targets or leaking side-channels.
  let lockedUpdateState: {
    pkColumn: string;
    ctid: string;
    cleanedRow: Record<string, unknown>;
    effectiveCheckFilter: FilterNode | null;
  } | null = null;

  if (op.action === 'update') {
    const pkColumn = requireSinglePkColumn(tableSchema, 'update');
    validateRecordId(op.id);

    const pkColumnSchema = tableSchema.columns.get(pkColumn);
    if (pkColumnSchema && !isSyntacticallyValidPkValue(op.id, pkColumnSchema)) {
      throw new AppError('NOT_FOUND');
    }

    for (const { rel } of m2oEntries) {
      const nestedPath = `${currentPath}.${rel.name}`;
      if (currentDepth + 1 > maxDepth) {
        throw new AppError(
          'LIMIT_EXCEEDED',
          `Nested write depth exceeds maximum of ${maxDepth}`,
          { maxNestingDepth: maxDepth, path: nestedPath },
        );
      }
      if (
        Object.prototype.hasOwnProperty.call(scalarData, rel.sourceColumn) &&
        scalarData[rel.sourceColumn] !== undefined
      ) {
        throw new AppError(
          'BAD_REQUEST',
          `Cannot specify both foreign key "${rel.sourceColumn}" and nested relation "${rel.name}"`,
          { table: tableSchema.name, field: rel.name, path: nestedPath },
        );
      }
      assertForeignKeyColumnWritable(
        tableSchema.name,
        rel.sourceColumn,
        decision,
        ctx.actor.isAdmin,
        nestedPath,
      );
    }

    const previewScalarKeys = collectPreliminaryUpdatePermissionKeys(
      scalarData,
      tableSchema,
      decision.allowedFields,
      hasAnyNestedEntries,
    );
    const allUpdatePermissionKeys = [
      ...previewScalarKeys,
      ...m2oEntries.map(({ rel }) => rel.sourceColumn),
    ];

    lockedUpdateState = await lockAndAuthorizeUpdateTargetRow(
      trx,
      tableSchema,
      tableIdent,
      pkColumn,
      op.id,
      allUpdatePermissionKeys,
      decision,
      ctx,
      maxDepth,
    );
  }

  // 1. Execute Many-to-One (parent) nested writes BEFORE saving current row
  for (const { rel, rawValue } of m2oEntries) {
    const nestedPath = `${currentPath}.${rel.name}`;
    try {
      if (currentDepth + 1 > maxDepth) {
        throw new AppError(
          'LIMIT_EXCEEDED',
          `Nested write depth exceeds maximum of ${maxDepth}`,
          { maxNestingDepth: maxDepth, path: nestedPath },
        );
      }

      if (
        Object.prototype.hasOwnProperty.call(scalarData, rel.sourceColumn) &&
        scalarData[rel.sourceColumn] !== undefined
      ) {
        throw new AppError(
          'BAD_REQUEST',
          `Cannot specify both foreign key "${rel.sourceColumn}" and nested relation "${rel.name}"`,
          { table: tableSchema.name, field: rel.name, path: nestedPath },
        );
      }

      assertForeignKeyColumnWritable(
        tableSchema.name,
        rel.sourceColumn,
        decision,
        ctx.actor.isAdmin,
        nestedPath,
      );

      const m2oOutcome = await executeManyToOneNestedStep(
        trx,
        rel,
        rawValue,
        ctx,
        nestedPath,
        currentDepth + 1,
        maxDepth,
      );

      setSafeProperty(scalarData, rel.sourceColumn, m2oOutcome.fkValue);
      m2oPathBySourceColumn.set(rel.sourceColumn, {
        path: nestedPath,
        targetTable: rel.targetTable,
      });
      beforeEvents.push(...m2oOutcome.events);

      if (m2oOutcome.deferredConnectProjection) {
        deferredM2OConnectProjections.push({
          relName: rel.name,
          ...m2oOutcome.deferredConnectProjection,
        });
      } else {
        attachedOutputs.set(rel.name, m2oOutcome.outputValue);
      }
    } catch (err) {
      throw mapNestedWriteError(err, nestedPath, rel.targetTable);
    }
  }

  // 2. Save current row (`create` or `update`)
  let savedRow: Record<string, unknown>;
  let savedCtid: string;
  let effectiveCheckFilter: FilterNode | null = decision.checkFilter;
  let revokeSessionsForUserId: string | null = null;
  let revokeAuthCodesForUserId: string | null = null;

  try {
    if (op.action === 'create') {
      const { preparedData, permissionKeys } = await validateAndPrepareWriteData(
        scalarData,
        tableSchema,
        decision.allowedFields,
        'create',
        false,
        ctx.schemaRegistry,
        ctx.actor.isAdmin,
      );
      const scopedFilters = resolveRuleScopedWriteFilters(
        'create',
        permissionKeys,
        decision,
        tableSchema.name,
        ctx.actor.isAdmin,
      );
      effectiveCheckFilter = scopedFilters.checkFilter;

      if (tableSchema.name === 'system_triggers') {
        const rawSlug = preparedData.slug;
        const needsAutoSlug =
          rawSlug === undefined ||
          rawSlug === null ||
          (typeof rawSlug === 'string' && rawSlug.trim().length === 0);
        if (
          needsAutoSlug &&
          typeof preparedData.name === 'string' &&
          preparedData.name.trim().length > 0
        ) {
          const existingSlugsRes = await sql<{ slug: string }>`
            SELECT slug
            FROM ${tableIdent}
            WHERE slug IS NOT NULL
          `.execute(trx);
          const existingSlugs = new Set<string>(existingSlugsRes.rows.map((r) => r.slug));
          setSafeProperty(
            preparedData,
            'slug',
            pickUniqueTriggerSlug(preparedData.name, existingSlugs),
          );
        }
      }

      const entries = Object.entries(preparedData);
      const insertQuery =
        entries.length === 0
          ? sql<
              Record<string, unknown>
            >`INSERT INTO ${tableIdent} DEFAULT VALUES RETURNING ctid::text AS ${sql.id(
              CTID_COLUMN_ALIAS,
            )}, *`
          : sql<Record<string, unknown>>`INSERT INTO ${tableIdent} (${sql.join(
              entries.map(([col]) => sql.id(col)),
              sql`, `,
            )}) VALUES (${sql.join(
              entries.map(([, val]) => sql`${val}`),
              sql`, `,
            )}) RETURNING ctid::text AS ${sql.id(CTID_COLUMN_ALIAS)}, *`;

      const insertResult = await insertQuery.execute(trx);
      const inserted = insertResult.rows[0];
      if (!inserted) {
        throw new AppError('INTERNAL_ERROR', 'Insert did not return a row');
      }
      const extracted = extractCtidAndCleanRow(inserted);
      savedCtid = extracted.ctid;
      savedRow = extracted.cleanedRow;
      validatePolymorphicColumnsPostSave(
        savedRow,
        preparedData,
        tableSchema,
        ctx.schemaRegistry,
      );
    } else {
      if (!lockedUpdateState) {
        throw new AppError('INTERNAL_ERROR', 'Missing locked update state');
      }

      const { preparedData } = await validateAndPrepareWriteData(
        scalarData,
        tableSchema,
        decision.allowedFields,
        'update',
        hasAnyNestedEntries,
        ctx.schemaRegistry,
        ctx.actor.isAdmin,
      );
      const setAssignments = Object.entries(preparedData).map(
        ([col, val]) => sql`${sql.id(col)} = ${val}`,
      );

      effectiveCheckFilter = lockedUpdateState.effectiveCheckFilter;

      if (setAssignments.length === 0) {
        savedCtid = lockedUpdateState.ctid;
        savedRow = lockedUpdateState.cleanedRow;
      } else {
        const updateResult = await sql<
          Record<string, unknown>
        >`UPDATE ${tableIdent} AS ${sql.id(
          't',
        )} SET ${sql.join(setAssignments, sql`, `)} WHERE ${sql.id(
          't',
          lockedUpdateState.pkColumn,
        )} = ${op.id} RETURNING ctid::text AS ${sql.id(CTID_COLUMN_ALIAS)}, *`.execute(
          trx,
        );

        const updated = updateResult.rows[0];
        if (!updated) {
          throw new AppError('NOT_FOUND');
        }
        const extracted = extractCtidAndCleanRow(updated);
        savedCtid = extracted.ctid;
        savedRow = extracted.cleanedRow;
      }

      validatePolymorphicColumnsPostSave(
        savedRow,
        preparedData,
        tableSchema,
        ctx.schemaRegistry,
      );

      if (tableSchema.name === 'system_users') {
        const shouldRevokeSessions =
          Object.prototype.hasOwnProperty.call(preparedData, 'password_hash') ||
          preparedData.status === 'suspended' ||
          preparedData.kind === 'ai';
        const previousEmail =
          typeof lockedUpdateState.cleanedRow.email === 'string'
            ? lockedUpdateState.cleanedRow.email.trim().toLowerCase()
            : null;
        const updatedEmail =
          typeof preparedData.email === 'string'
            ? preparedData.email.trim().toLowerCase()
            : null;
        const emailChanged =
          Object.prototype.hasOwnProperty.call(preparedData, 'email') &&
          updatedEmail !== previousEmail;

        if (shouldRevokeSessions) {
          revokeSessionsForUserId = op.id;
        }
        if (shouldRevokeSessions || emailChanged) {
          revokeAuthCodesForUserId = op.id;
        }
      }
    }
  } catch (err) {
    const matchedM2O = matchForeignKeyErrorToM2OPath(
      err,
      tableSchema,
      m2oPathBySourceColumn,
    );
    if (matchedM2O) {
      throw mapDatabaseError(err, {
        path: matchedM2O.path,
        table: matchedM2O.targetTable,
      });
    }
    throw err;
  }

  if (effectiveCheckFilter !== null) {
    await verifyAfterSaveCheckFilter(
      trx,
      tableSchema,
      savedCtid,
      effectiveCheckFilter,
      ctx,
      maxDepth,
    );
  }

  if (revokeSessionsForUserId !== null) {
    await sql`DELETE FROM ${sql.id(
      tableSchema.schemaName,
      'system_sessions',
    )} WHERE user_id = ${revokeSessionsForUserId}::uuid`.execute(trx);
  }

  if (revokeAuthCodesForUserId !== null) {
    await sql`DELETE FROM ${sql.id(
      tableSchema.schemaName,
      'system_auth_codes',
    )} WHERE user_id = ${revokeAuthCodesForUserId}::uuid`.execute(trx);
  }

  for (const deferred of deferredM2OConnectProjections) {
    const projected = await projectExistingRowByPkForCaller(
      trx,
      deferred.targetTable,
      deferred.targetPkCol,
      deferred.targetPkVal,
      ctx,
      maxDepth,
    );
    attachedOutputs.set(deferred.relName, projected);
  }

  // 3 & 4. Execute One-to-Many and Many-to-Many nested writes AFTER saving current row
  for (const { rel, rawValue } of afterSaveEntries) {
    const relBasePath = `${currentPath}.${rel.name}`;
    try {
      if (currentDepth + 1 > maxDepth) {
        throw new AppError(
          'LIMIT_EXCEEDED',
          `Nested write depth exceeds maximum of ${maxDepth}`,
          { maxNestingDepth: maxDepth, path: relBasePath },
        );
      }

      if (rel.kind === 'one-to-many') {
        const o2mOutcome = await executeOneToManyNestedStep(
          trx,
          tableSchema,
          savedRow,
          rel,
          rawValue,
          ctx,
          relBasePath,
          currentDepth,
          maxDepth,
        );
        attachedOutputs.set(rel.name, o2mOutcome.records);
        afterEvents.push(...o2mOutcome.events);
      } else {
        const m2mOutcome = await executeManyToManyNestedStep(
          trx,
          tableSchema,
          savedRow,
          rel,
          rawValue,
          ctx,
          relBasePath,
          currentDepth,
          maxDepth,
        );
        attachedOutputs.set(rel.name, m2mOutcome.records);
        afterEvents.push(...m2mOutcome.events);
      }
    } catch (err) {
      throw mapNestedWriteError(err, relBasePath, rel.targetTable);
    }
  }

  const eventColumns = getNonWriteOnlyColumns(tableSchema);
  const sanitizedRow = normalizeReturnedRow(savedRow, eventColumns);
  const projection = await projectSavedRowWithVisibility(
    trx,
    tableSchema,
    savedRow,
    savedCtid,
    ctx,
    maxDepth,
  );

  const visibleRecord = projection.record;
  if (projection.isReadable) {
    for (const [relName, relOutput] of attachedOutputs.entries()) {
      setSafeProperty(visibleRecord, relName, relOutput);
    }
  }

  const selfEvent: WriteLifecycleEvent = {
    table: tableSchema.name,
    action: op.action,
    record: sanitizedRow,
    ...(op.action === 'update' && lockedUpdateState
      ? {
          previousRecord: normalizeReturnedRow(
            lockedUpdateState.cleanedRow,
            eventColumns,
          ),
        }
      : {}),
    actor: ctx.actor,
  };

  return {
    record: visibleRecord,
    rawRow: savedRow,
    event: selfEvent,
    events: [...beforeEvents, selfEvent, ...afterEvents],
    isReadable: projection.isReadable,
  };
}

/**
 * Runs a single write operation inside a timeout-bounded transaction, maps database errors,
 * and triggers `onBeforeCommit` (in-transaction) and `onAfterWrite` (post-commit) plugin hooks.
 */
export async function executeSingleWrite(
  dbClient: DatabaseClient,
  op: WriteOperationInput,
  ctx: WriteContext,
  plugins: readonly ServerPlugin[] = [],
): Promise<Record<string, unknown>> {
  let result: WriteOperationResult;
  try {
    result = await dbClient.withTimeout(async (trx) => {
      const writeRes = await executeWriteInTransaction(trx, op, ctx);
      if (writeRes.events.length > 0) {
        for (const plugin of plugins) {
          if (plugin.onBeforeCommit) {
            await plugin.onBeforeCommit(trx, writeRes.events);
          }
        }
      }
      return writeRes;
    });
  } catch (err) {
    throw mapDatabaseError(err);
  }

  await cleanupDeletedStorageObjects(result.events, ctx.storageAdapter);

  if (result.events.length > 0) {
    for (const plugin of plugins) {
      if (plugin.onAfterWrite) {
        try {
          await plugin.onAfterWrite(result.events);
        } catch (err) {
          console.error(
            JSON.stringify({
              level: 'error',
              event: 'plugin.after_write_failed',
              plugin: plugin.name,
              message: err instanceof Error ? err.message : 'Unknown plugin error',
            }),
          );
        }
      }
    }
  }

  return result.record;
}

export interface InsertUploadedSystemFileInput {
  id: string;
  storage: 'local' | 's3';
  storageKey: string;
  filenameDownload: string;
  title: string | null;
  hasTitle: boolean;
  mimeType: string;
  sizeBytes: number;
  checksumSha256: string;
  metadata: Record<string, unknown>;
  hasMetadata: boolean;
}

export async function insertUploadedSystemFileInTransaction(
  trx: Transaction<DynamicDatabase>,
  input: InsertUploadedSystemFileInput,
  ctx: WriteContext,
): Promise<{ record: Record<string, unknown>; event: WriteLifecycleEvent }> {
  const maxDepth = ctx.maxNestingDepth ?? DEFAULT_MAX_NESTING_DEPTH;
  const tableSchema = ctx.schemaRegistry.tables.get('system_files');
  if (!tableSchema || tableSchema.isInternal) {
    throw new AppError('NOT_FOUND');
  }

  const createDecision = await ctx.accessGate.authorizeTableAction(
    ctx.actor,
    'system_files',
    'create',
    trx,
  );
  if (!createDecision.allowed) {
    throw new AppError('NOT_FOUND');
  }

  const passedFields: string[] = [];
  if (input.hasTitle) {
    if (!isFieldAllowedInSet(createDecision.allowedFields, 'system_files', 'title')) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Field "title" is not writable on table "system_files"',
        { table: 'system_files', field: 'title' },
      );
    }
    passedFields.push('title');
  }
  if (input.hasMetadata) {
    if (!isFieldAllowedInSet(createDecision.allowedFields, 'system_files', 'metadata')) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Field "metadata" is not writable on table "system_files"',
        { table: 'system_files', field: 'metadata' },
      );
    }
    passedFields.push('metadata');
  }

  const scopedFilters = resolveRuleScopedWriteFilters(
    'create',
    passedFields,
    createDecision,
    'system_files',
    ctx.actor.isAdmin,
  );

  const tableIdent = sql.id(tableSchema.schemaName, tableSchema.name);
  const metadataJson = JSON.stringify(input.metadata);
  const insertResult = await sql<Record<string, unknown>>`
    INSERT INTO ${tableIdent} (
      id,
      storage,
      storage_key,
      original_filename,
      title,
      mime_type,
      size_bytes,
      checksum_sha256,
      uploaded_by,
      metadata
    )
    VALUES (
      ${input.id}::uuid,
      ${input.storage},
      ${input.storageKey},
      ${input.filenameDownload},
      ${input.title},
      ${input.mimeType},
      ${input.sizeBytes},
      ${input.checksumSha256},
      ${ctx.actor.userId},
      ${metadataJson}::jsonb
    )
    RETURNING ctid::text AS ${sql.id(CTID_COLUMN_ALIAS)}, *
  `.execute(trx);

  const inserted = insertResult.rows[0];
  if (!inserted) {
    throw new AppError('INTERNAL_ERROR', 'Insert did not return a system_files row');
  }

  const { ctid, cleanedRow } = extractCtidAndCleanRow(inserted);

  if (scopedFilters.checkFilter !== null) {
    await verifyAfterSaveCheckFilter(
      trx,
      tableSchema,
      ctid,
      scopedFilters.checkFilter,
      ctx,
      maxDepth,
    );
  }

  const sanitizedRow = normalizeReturnedRow(
    cleanedRow,
    getNonWriteOnlyColumns(tableSchema),
  );
  const projection = await projectSavedRowWithVisibility(
    trx,
    tableSchema,
    cleanedRow,
    ctid,
    ctx,
    maxDepth,
  );

  return {
    record: projection.record,
    event: {
      table: 'system_files',
      action: 'create',
      record: sanitizedRow,
      actor: ctx.actor,
    },
  };
}

export interface GeneratedApiTokenMaterial {
  tokenPrefix: string;
  tokenHash: string;
}

const ALLOWED_MINT_API_TOKEN_KEYS: ReadonlySet<string> = new Set([
  'user_id',
  'name',
  'expires_at',
  'expires_in_seconds',
]);

const MAX_API_TOKEN_NAME_LENGTH = 128;
const MAX_API_TOKEN_TTL_SECONDS = 3_153_600_000;

export async function insertMintedApiTokenInTransaction(
  trx: Transaction<DynamicDatabase>,
  rawBody: unknown,
  generated: GeneratedApiTokenMaterial,
  ctx: WriteContext,
): Promise<{ record: Record<string, unknown>; event: WriteLifecycleEvent }> {
  const maxDepth = ctx.maxNestingDepth ?? DEFAULT_MAX_NESTING_DEPTH;
  const tableSchema = ctx.schemaRegistry.tables.get('system_api_tokens');
  if (!tableSchema || tableSchema.isInternal) {
    throw new AppError('NOT_FOUND');
  }

  const createDecision = await ctx.accessGate.authorizeTableAction(
    ctx.actor,
    'system_api_tokens',
    'create',
    trx,
  );
  if (!createDecision.allowed) {
    throw new AppError('NOT_FOUND');
  }

  if (!isPlainObject(rawBody)) {
    throw new AppError('BAD_REQUEST', 'Request body must be a JSON object');
  }

  for (const key of Object.keys(rawBody)) {
    if (!ALLOWED_MINT_API_TOKEN_KEYS.has(key)) {
      throw new AppError(
        'BAD_REQUEST',
        `Unknown field "${key}" in API token mint request`,
      );
    }
  }

  if (typeof rawBody.name !== 'string' || rawBody.name.trim().length === 0) {
    throw new AppError('BAD_REQUEST', 'name is required and must be a non-empty string');
  }
  const trimmedName = rawBody.name.trim();
  if (
    trimmedName.length > MAX_API_TOKEN_NAME_LENGTH ||
    containsControlCharacter(trimmedName)
  ) {
    throw new AppError(
      'VALIDATION_ERROR',
      `name must be a valid label up to ${MAX_API_TOKEN_NAME_LENGTH} characters without control characters`,
      { table: 'system_api_tokens', field: 'name' },
    );
  }

  const hasExpiresAt = rawBody.expires_at !== undefined;
  const hasExpiresInSeconds = rawBody.expires_in_seconds !== undefined;
  if (hasExpiresAt && hasExpiresInSeconds) {
    throw new AppError(
      'BAD_REQUEST',
      'Cannot specify both "expires_at" and "expires_in_seconds"',
    );
  }

  const hasExplicitExpiration = hasExpiresAt || hasExpiresInSeconds;
  let resolvedExpiresAt: string | null = null;

  if (hasExpiresAt) {
    if (rawBody.expires_at === null) {
      resolvedExpiresAt = null;
    } else if (typeof rawBody.expires_at === 'string') {
      const parsedMs = parseIso8601TimestampMs(rawBody.expires_at);
      if (parsedMs === null) {
        throw new AppError(
          'BAD_REQUEST',
          'expires_at must be a valid ISO-8601 timestamp or null',
        );
      }
      if (parsedMs <= Date.now()) {
        throw new AppError('VALIDATION_ERROR', 'expires_at must be in the future', {
          table: 'system_api_tokens',
          field: 'expires_at',
        });
      }
      resolvedExpiresAt = new Date(parsedMs).toISOString();
    } else {
      throw new AppError(
        'BAD_REQUEST',
        'expires_at must be a valid ISO-8601 timestamp or null',
      );
    }
  } else if (hasExpiresInSeconds) {
    const ttl = rawBody.expires_in_seconds;
    if (
      typeof ttl !== 'number' ||
      !Number.isInteger(ttl) ||
      ttl <= 0 ||
      ttl > MAX_API_TOKEN_TTL_SECONDS
    ) {
      throw new AppError('BAD_REQUEST', 'expires_in_seconds must be a positive integer');
    }
    resolvedExpiresAt = new Date(Date.now() + ttl * 1000).toISOString();
  }

  const hasExplicitUserId = rawBody.user_id !== undefined;
  const candidateUserId = hasExplicitUserId ? rawBody.user_id : ctx.actor.userId;
  if (typeof candidateUserId !== 'string' || candidateUserId.trim().length === 0) {
    throw new AppError('BAD_REQUEST', 'user_id is required');
  }
  const targetUserId = candidateUserId.trim();
  if (!UUID_PATTERN.test(targetUserId)) {
    throw new AppError('VALIDATION_ERROR', 'user_id must be a valid UUID', {
      table: 'system_api_tokens',
      field: 'user_id',
    });
  }

  if (!ctx.actor.isAdmin && (!ctx.actor.userId || targetUserId !== ctx.actor.userId)) {
    throw new AppError(
      'FORBIDDEN',
      'Only administrators can mint API tokens for another user',
      { table: 'system_api_tokens', field: 'user_id' },
    );
  }

  const passedFields: string[] = [];
  if (!isFieldAllowedInSet(createDecision.allowedFields, 'system_api_tokens', 'name')) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Field "name" is not writable on table "system_api_tokens"',
      { table: 'system_api_tokens', field: 'name' },
    );
  }
  passedFields.push('name');

  if (hasExplicitUserId) {
    const userIdWritable = isFieldAllowedInSet(
      createDecision.allowedFields,
      'system_api_tokens',
      'user_id',
    );
    if (userIdWritable) {
      passedFields.push('user_id');
    } else if (targetUserId !== ctx.actor.userId) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Field "user_id" is not writable on table "system_api_tokens"',
        { table: 'system_api_tokens', field: 'user_id' },
      );
    }
  }

  if (hasExplicitExpiration) {
    if (
      !isFieldAllowedInSet(
        createDecision.allowedFields,
        'system_api_tokens',
        'expires_at',
      )
    ) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Field "expires_at" is not writable on table "system_api_tokens"',
        { table: 'system_api_tokens', field: 'expires_at' },
      );
    }
    passedFields.push('expires_at');
  }

  const scopedFilters = resolveRuleScopedWriteFilters(
    'create',
    passedFields,
    createDecision,
    'system_api_tokens',
    ctx.actor.isAdmin,
  );

  const userLookup = await sql<{ id: string; status: string }>`
    SELECT id, status
    FROM ${sql.id(tableSchema.schemaName, 'system_users')}
    WHERE id = ${targetUserId}::uuid
    LIMIT 1
    FOR KEY SHARE
  `.execute(trx);

  const targetUser = userLookup.rows[0];
  if (!targetUser || targetUser.status !== 'active') {
    throw new AppError('VALIDATION_ERROR', 'Target user does not exist or is suspended', {
      table: 'system_api_tokens',
      field: 'user_id',
    });
  }

  const tableIdent = sql.id(tableSchema.schemaName, tableSchema.name);
  const insertResult = await sql<Record<string, unknown>>`
    INSERT INTO ${tableIdent} (
      user_id,
      name,
      token_prefix,
      token_hash,
      expires_at
    )
    VALUES (
      ${targetUserId}::uuid,
      ${trimmedName},
      ${generated.tokenPrefix},
      ${generated.tokenHash},
      ${resolvedExpiresAt}::timestamptz
    )
    RETURNING ctid::text AS ${sql.id(CTID_COLUMN_ALIAS)}, *
  `.execute(trx);

  const inserted = insertResult.rows[0];
  if (!inserted) {
    throw new AppError('INTERNAL_ERROR', 'Insert did not return a system_api_tokens row');
  }

  const { ctid, cleanedRow } = extractCtidAndCleanRow(inserted);

  if (scopedFilters.checkFilter !== null) {
    await verifyAfterSaveCheckFilter(
      trx,
      tableSchema,
      ctid,
      scopedFilters.checkFilter,
      ctx,
      maxDepth,
    );
  }

  const sanitizedRow = normalizeReturnedRow(
    cleanedRow,
    getNonWriteOnlyColumns(tableSchema),
  );

  return {
    record: sanitizedRow,
    event: {
      table: 'system_api_tokens',
      action: 'create',
      record: sanitizedRow,
      actor: ctx.actor,
    },
  };
}

export async function cleanupDeletedStorageObjects(
  events: readonly WriteLifecycleEvent[],
  storageAdapter?: StorageAdapter,
): Promise<void> {
  if (!storageAdapter || events.length === 0) {
    return;
  }

  const storageKeys = new Set<string>();
  for (const event of events) {
    if (
      event.action === 'delete' &&
      event.table === 'system_files' &&
      typeof event.record.storage_key === 'string' &&
      event.record.storage_key.length > 0
    ) {
      storageKeys.add(event.record.storage_key);
    }
  }

  for (const storageKey of storageKeys) {
    try {
      await storageAdapter.deleteObject(storageKey);
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'storage.delete_cleanup_failed',
          storageKey,
          message: err instanceof Error ? err.message : 'Unknown storage cleanup error',
        }),
      );
    }
  }
}

/**
 * Executes a filter-based multi-row delete inside an existing Kysely transaction.
 */
export async function executeFilterDeleteInTransaction(
  trx: Transaction<DynamicDatabase>,
  params: FilterDeleteParams,
  ctx: WriteContext,
  internalOptions?: FilterDeleteInternalOptions,
): Promise<FilterDeleteOutcome> {
  if (typeof params.table !== 'string' || params.table.trim().length === 0) {
    throw new AppError('BAD_REQUEST', 'Table name is required');
  }

  const tableSchema = ctx.schemaRegistry.tables.get(params.table);
  if (
    !tableSchema ||
    tableSchema.isInternal ||
    INTERNAL_SYSTEM_TABLES.has(tableSchema.name)
  ) {
    throw new AppError('NOT_FOUND');
  }

  const decision = await ctx.accessGate.authorizeTableAction(
    ctx.actor,
    tableSchema.name,
    'delete',
    trx,
  );
  if (!decision.allowed) {
    throw new AppError('NOT_FOUND');
  }

  if (tableSchema.isView) {
    throw new AppError('READ_ONLY_VIEW', `View "${tableSchema.name}" is read-only`);
  }

  if (tableSchema.name === 'system_settings') {
    throw new AppError(
      'BAD_REQUEST',
      'system_settings singleton row is server-managed; use PATCH /system/settings',
      { table: 'system_settings' },
    );
  }

  if (tableSchema.name === 'system_tables') {
    throw new AppError(
      'BAD_REQUEST',
      'system_tables rows are managed automatically through schema changes',
      { table: 'system_tables' },
    );
  }

  if (
    params.filter === undefined ||
    params.filter === null ||
    (typeof params.filter === 'string' && params.filter.trim() === '')
  ) {
    throw new AppError(
      'BAD_REQUEST',
      'Filter delete requires a non-empty "filter" expression',
    );
  }

  const maxDepth = ctx.maxNestingDepth ?? DEFAULT_MAX_NESTING_DEPTH;

  let parsedAst: FilterNode | null;
  try {
    parsedAst = parseFilterInput(params.filter, { maxDepth });
  } catch (err) {
    if (err instanceof FilterParseError) {
      if (err.message.includes('exceeds maximum')) {
        throw new AppError('LIMIT_EXCEEDED', err.message, { path: err.path });
      }
      throw new AppError('INVALID_FILTER', err.message, { path: err.path });
    }
    throw err;
  }

  if (parsedAst === null) {
    throw new AppError(
      'BAD_REQUEST',
      'Filter delete requires a non-empty "filter" expression',
    );
  }

  const enforceVisibility = internalOptions?.enforceFilterFieldVisibility !== false;
  const clientWhereSql = enforceVisibility
    ? await compileClientDeleteFilter(parsedAst, tableSchema, ctx, trx, maxDepth)
    : await compilePolicyFilter(parsedAst, tableSchema, ctx, trx, maxDepth);

  const wherePredicates: Expression<SqlBool>[] = [sql<SqlBool>`(${clientWhereSql})`];
  if (tableSchema.name === 'system_users' && !ctx.actor.isAdmin) {
    wherePredicates.push(sql<SqlBool>`${sql.id('t', 'is_admin')} = false`);
  }
  if (decision.rowFilter !== null) {
    const deleteRowExpr = await compilePolicyFilter(
      decision.rowFilter,
      tableSchema,
      ctx,
      trx,
      maxDepth,
    );
    wherePredicates.push(sql<SqlBool>`(${deleteRowExpr})`);
  }

  const tableIdent = sql.id(tableSchema.schemaName, tableSchema.name);
  return executeWhereDeleteInTransaction(
    trx,
    tableSchema,
    tableIdent,
    wherePredicates,
    ctx,
    maxDepth,
  );
}

/**
 * Runs a filter-based delete operation inside a timeout-bounded transaction, maps database errors,
 * and triggers `onAfterWrite` plugin hooks once the transaction commits when at least one row was deleted.
 */
export async function executeFilterDelete(
  dbClient: DatabaseClient,
  params: FilterDeleteParams,
  ctx: WriteContext,
  pluginsOrOptions?: readonly ServerPlugin[] | FilterDeleteOptions,
): Promise<FilterDeleteResult> {
  const plugins = resolveFilterPlugins(pluginsOrOptions);
  let outcome: FilterDeleteOutcome;
  try {
    outcome = await dbClient.withTimeout(async (trx) => {
      const delOutcome = await executeFilterDeleteInTransaction(trx, params, ctx);
      if (delOutcome.events.length > 0) {
        for (const plugin of plugins) {
          if (plugin.onBeforeCommit) {
            await plugin.onBeforeCommit(trx, delOutcome.events);
          }
        }
      }
      return delOutcome;
    });
  } catch (err) {
    throw mapDatabaseError(err);
  }

  await cleanupDeletedStorageObjects(outcome.events, ctx.storageAdapter);

  if (outcome.events.length > 0) {
    for (const plugin of plugins) {
      if (plugin.onAfterWrite) {
        try {
          await plugin.onAfterWrite(outcome.events);
        } catch (err) {
          console.error(
            JSON.stringify({
              level: 'error',
              event: 'plugin.after_write_failed',
              plugin: plugin.name,
              message: err instanceof Error ? err.message : 'Unknown plugin error',
            }),
          );
        }
      }
    }
  }

  return {
    records: outcome.records,
    deletedCount: outcome.deletedCount,
  };
}

/**
 * Executes a filter-based multi-row update inside an existing Kysely transaction.
 */
export async function executeFilterUpdateInTransaction(
  trx: Transaction<DynamicDatabase>,
  params: FilterUpdateParams,
  ctx: WriteContext,
): Promise<FilterUpdateOutcome> {
  if (typeof params.table !== 'string' || params.table.trim().length === 0) {
    throw new AppError('BAD_REQUEST', 'Table name is required');
  }

  const tableSchema = ctx.schemaRegistry.tables.get(params.table);
  if (
    !tableSchema ||
    tableSchema.isInternal ||
    INTERNAL_SYSTEM_TABLES.has(tableSchema.name)
  ) {
    throw new AppError('NOT_FOUND');
  }

  const decision = await ctx.accessGate.authorizeTableAction(
    ctx.actor,
    tableSchema.name,
    'update',
    trx,
  );
  if (!decision.allowed) {
    throw new AppError('NOT_FOUND');
  }

  if (tableSchema.isView) {
    throw new AppError('READ_ONLY_VIEW', `View "${tableSchema.name}" is read-only`);
  }

  if (
    tableSchema.name === 'system_jobs' ||
    tableSchema.name === 'system_job_attempts' ||
    tableSchema.name === 'system_trigger_stats_hourly'
  ) {
    throw new AppError(
      'BAD_REQUEST',
      `${tableSchema.name} rows are managed by the trigger engine and cannot be created or updated directly`,
      { table: tableSchema.name },
    );
  }

  if (tableSchema.name === 'system_emails') {
    throw new AppError(
      'BAD_REQUEST',
      'Use POST /system/emails/send to send emails; system_emails rows cannot be created or updated directly',
      { table: 'system_emails' },
    );
  }

  if (
    params.filter === undefined ||
    params.filter === null ||
    (typeof params.filter === 'string' && params.filter.trim() === '')
  ) {
    throw new AppError(
      'BAD_REQUEST',
      'Filter update requires a non-empty "filter" expression',
    );
  }

  const maxDepth = ctx.maxNestingDepth ?? DEFAULT_MAX_NESTING_DEPTH;

  let parsedAst: FilterNode | null;
  try {
    parsedAst = parseFilterInput(params.filter, { maxDepth });
  } catch (err) {
    if (err instanceof FilterParseError) {
      if (err.message.includes('exceeds maximum')) {
        throw new AppError('LIMIT_EXCEEDED', err.message, { path: err.path });
      }
      throw new AppError('INVALID_FILTER', err.message, { path: err.path });
    }
    throw err;
  }

  if (parsedAst === null) {
    throw new AppError(
      'BAD_REQUEST',
      'Filter update requires a non-empty "filter" expression',
    );
  }

  const { preparedData, permissionKeys } = await validateAndPrepareWriteData(
    params.data,
    tableSchema,
    decision.allowedFields,
    'update',
    false,
    ctx.schemaRegistry,
    ctx.actor.isAdmin,
  );

  const clientWhereSql = await compileClientDeleteFilter(
    parsedAst,
    tableSchema,
    ctx,
    trx,
    maxDepth,
  );

  const scopedFilters = resolveRuleScopedWriteFilters(
    'update',
    permissionKeys,
    decision,
    tableSchema.name,
    ctx.actor.isAdmin,
  );

  const wherePredicates: Expression<SqlBool>[] = [sql<SqlBool>`(${clientWhereSql})`];
  if (tableSchema.name === 'system_users' && !ctx.actor.isAdmin) {
    wherePredicates.push(sql<SqlBool>`${sql.id('t', 'is_admin')} = false`);
  }
  if (scopedFilters.rowFilter !== null) {
    const rowExpr = await compilePolicyFilter(
      scopedFilters.rowFilter,
      tableSchema,
      ctx,
      trx,
      maxDepth,
    );
    wherePredicates.push(sql<SqlBool>`(${rowExpr})`);
  }

  const tableIdent = sql.id(tableSchema.schemaName, tableSchema.name);
  const rules = !ctx.actor.isAdmin && decision.rules ? decision.rules : null;

  const lockSelectCols: RawBuilder<unknown>[] = [
    sql`ctid::text AS ${sql.id(CTID_COLUMN_ALIAS)}`,
    sql`${sql.id('t')}.*`,
  ];
  if (rules && rules.length > 0) {
    for (let i = 0; i < rules.length; i += 1) {
      const rule = rules[i];
      if (!rule || rule.rowFilter === null) {
        lockSelectCols.push(sql`true AS ${sql.id(`__r${i}`)}`);
      } else {
        const ruleRowExpr = await compilePolicyFilter(
          rule.rowFilter,
          tableSchema,
          ctx,
          trx,
          maxDepth,
        );
        lockSelectCols.push(
          sql`(CASE WHEN (${ruleRowExpr}) THEN true ELSE false END) AS ${sql.id(`__r${i}`)}`,
        );
      }
    }
  }

  const deterministicOrderSql =
    tableSchema.name === 'system_tables' && tableSchema.columns.has('name')
      ? sql` ORDER BY ${sql.id('t', 'name')} ASC`
      : tableSchema.primaryKey.length > 0
        ? sql` ORDER BY ${sql.join(
            tableSchema.primaryKey.map((pk) => sql`${sql.id('t', pk)} ASC`),
            sql`, `,
          )}`
        : sql``;

  const lockRes = await sql<Record<string, unknown>>`
    SELECT ${sql.join(lockSelectCols, sql`, `)}
    FROM ${tableIdent} AS ${sql.id('t')}
    WHERE ${sql.join(wherePredicates, sql` AND `)}${deterministicOrderSql}
    FOR UPDATE
  `.execute(trx);

  if (lockRes.rows.length === 0) {
    return {
      records: [],
      updatedCount: 0,
      events: [],
    };
  }

  const targetCtids: string[] = [];
  const perRowCheckFilters: Array<FilterNode | null> = [];
  const perRowPreviousCleanedRows: Array<Record<string, unknown>> = [];

  for (const lockRow of lockRes.rows) {
    const rawCtid = lockRow[CTID_COLUMN_ALIAS];
    if (typeof rawCtid !== 'string' || rawCtid.length === 0) {
      continue;
    }

    const extractLockCleanedRow = (): Record<string, unknown> => {
      const cleanedLockCopy: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(lockRow)) {
        if (/^__r\d+$/.test(k) || k === CTID_COLUMN_ALIAS) {
          continue;
        }
        setSafeProperty(cleanedLockCopy, k, v);
      }
      return cleanedLockCopy;
    };

    if (rules && rules.length > 0) {
      const matchedRules = rules.filter(
        (rule, idx) => rule.rowFilter === null || lockRow[`__r${idx}`] === true,
      );
      if (matchedRules.length === 0) {
        continue;
      }

      const perKeyCheckFilters: FilterNode[] = [];
      let allKeysPermittedOnRow = true;

      for (const key of permissionKeys) {
        const matchedRulesForKey = matchedRules.filter((r) =>
          isFieldAllowedInSet(r.columns, tableSchema.name, key),
        );
        if (matchedRulesForKey.length === 0) {
          allKeysPermittedOnRow = false;
          break;
        }
        if (!matchedRulesForKey.some((r) => r.checkFilter === null)) {
          const combinedKeyCheck = combineFiltersWithOr(
            matchedRulesForKey.map((r) => r.checkFilter),
          );
          if (combinedKeyCheck) {
            perKeyCheckFilters.push(combinedKeyCheck);
          }
        }
      }

      if (!allKeysPermittedOnRow) {
        continue;
      }

      const rowCheckFilter = combineFiltersWithAnd(perKeyCheckFilters);
      targetCtids.push(rawCtid);
      perRowCheckFilters.push(rowCheckFilter);
      perRowPreviousCleanedRows.push(extractLockCleanedRow());
    } else {
      targetCtids.push(rawCtid);
      perRowCheckFilters.push(scopedFilters.checkFilter);
      perRowPreviousCleanedRows.push(extractLockCleanedRow());
    }
  }

  if (targetCtids.length === 0) {
    return {
      records: [],
      updatedCount: 0,
      events: [],
    };
  }

  const setAssignments = Object.entries(preparedData).map(
    ([col, val]) => sql`${sql.id(col)} = ${val}`,
  );

  const records: Array<Record<string, unknown>> = [];
  const events: WriteLifecycleEvent[] = [];
  const eventColumns = getNonWriteOnlyColumns(tableSchema);

  for (let idx = 0; idx < targetCtids.length; idx += 1) {
    const targetCtid = targetCtids[idx];
    if (!targetCtid) {
      continue;
    }

    const updateRes = await sql<Record<string, unknown>>`
      UPDATE ${tableIdent} AS ${sql.id('t')}
      SET ${sql.join(setAssignments, sql`, `)}
      WHERE ${sql.id('t', 'ctid')} = ${targetCtid}::tid
      RETURNING ctid::text AS ${sql.id(CTID_COLUMN_ALIAS)}, *
    `.execute(trx);

    const updatedRow = updateRes.rows[0];
    if (!updatedRow) {
      continue;
    }

    const extracted = extractCtidAndCleanRow(updatedRow);
    const checkFilter = perRowCheckFilters[idx] ?? null;
    if (checkFilter !== null) {
      await verifyAfterSaveCheckFilter(
        trx,
        tableSchema,
        extracted.ctid,
        checkFilter,
        ctx,
        maxDepth,
      );
    }

    const sanitizedRow = normalizeReturnedRow(extracted.cleanedRow, eventColumns);
    const projection = await projectSavedRowWithVisibility(
      trx,
      tableSchema,
      extracted.cleanedRow,
      extracted.ctid,
      ctx,
      maxDepth,
    );

    const prevCleanedRow = perRowPreviousCleanedRows[idx];
    const previousRecord = prevCleanedRow
      ? normalizeReturnedRow(prevCleanedRow, eventColumns)
      : null;

    records.push(projection.record);
    events.push({
      table: tableSchema.name,
      action: 'update',
      record: sanitizedRow,
      previousRecord,
      actor: ctx.actor,
    });
  }

  return {
    records,
    updatedCount: events.length,
    events,
  };
}

/**
 * Runs a filter-based multi-row update inside a timeout-bounded transaction, maps database errors,
 * and triggers `onBeforeCommit` (in-transaction) and `onAfterWrite` (post-commit) plugin hooks.
 */
export async function executeFilterUpdate(
  dbClient: DatabaseClient,
  params: FilterUpdateParams,
  ctx: WriteContext,
  pluginsOrOptions?: readonly ServerPlugin[] | FilterUpdateOptions,
): Promise<FilterUpdateResult> {
  const plugins = resolveFilterPlugins(pluginsOrOptions);
  let outcome: FilterUpdateOutcome;
  try {
    outcome = await dbClient.withTimeout(async (trx) => {
      const updOutcome = await executeFilterUpdateInTransaction(trx, params, ctx);
      if (updOutcome.events.length > 0) {
        for (const plugin of plugins) {
          if (plugin.onBeforeCommit) {
            await plugin.onBeforeCommit(trx, updOutcome.events);
          }
        }
      }
      return updOutcome;
    });
  } catch (err) {
    throw mapDatabaseError(err);
  }

  if (outcome.events.length > 0) {
    for (const plugin of plugins) {
      if (plugin.onAfterWrite) {
        try {
          await plugin.onAfterWrite(outcome.events);
        } catch (err) {
          console.error(
            JSON.stringify({
              level: 'error',
              event: 'plugin.after_write_failed',
              plugin: plugin.name,
              message: err instanceof Error ? err.message : 'Unknown plugin error',
            }),
          );
        }
      }
    }
  }

  return {
    records: outcome.records,
    updatedCount: outcome.updatedCount,
  };
}

function resolveFilterPlugins(
  pluginsOrOptions?: readonly ServerPlugin[] | FilterDeleteOptions | FilterUpdateOptions,
): readonly ServerPlugin[] {
  if (!pluginsOrOptions) {
    return [];
  }
  if (isReadonlyPluginArray(pluginsOrOptions)) {
    return pluginsOrOptions;
  }
  return pluginsOrOptions.plugins ?? [];
}

function isReadonlyPluginArray(
  value: readonly ServerPlugin[] | FilterDeleteOptions | FilterUpdateOptions,
): value is readonly ServerPlugin[] {
  return Array.isArray(value);
}

async function executeDeleteInTransaction(
  trx: Transaction<DynamicDatabase>,
  id: string,
  tableSchema: TableSchema,
  tableIdent: ReturnType<typeof sql.id>,
  decision: AccessDecision,
  ctx: WriteContext,
  maxDepth: number,
): Promise<WriteOperationResult> {
  const pkColumn = requireSinglePkColumn(tableSchema, 'delete');
  validateRecordId(id);

  const pkColumnSchema = tableSchema.columns.get(pkColumn);
  if (pkColumnSchema && !isSyntacticallyValidPkValue(id, pkColumnSchema)) {
    throw new AppError('NOT_FOUND');
  }

  const wherePredicates: Expression<SqlBool>[] = [
    sql<SqlBool>`${sql.id('t', pkColumn)} = ${id}`,
  ];
  if (tableSchema.name === 'system_users' && !ctx.actor.isAdmin) {
    wherePredicates.push(sql<SqlBool>`${sql.id('t', 'is_admin')} = false`);
  }
  if (decision.rowFilter !== null) {
    const deleteRowExpr = await compilePolicyFilter(
      decision.rowFilter,
      tableSchema,
      ctx,
      trx,
      maxDepth,
    );
    wherePredicates.push(sql<SqlBool>`(${deleteRowExpr})`);
  }

  const outcome = await executeWhereDeleteInTransaction(
    trx,
    tableSchema,
    tableIdent,
    wherePredicates,
    ctx,
    maxDepth,
  );

  const visibleRecord = outcome.records[0];
  const event = outcome.events[0];
  if (!visibleRecord || !event) {
    throw new AppError('NOT_FOUND');
  }

  return {
    record: visibleRecord,
    event,
    events: [event],
  };
}

async function executeWhereDeleteInTransaction(
  trx: Transaction<DynamicDatabase>,
  tableSchema: TableSchema,
  tableIdent: ReturnType<typeof sql.id>,
  wherePredicates: readonly Expression<SqlBool>[],
  ctx: WriteContext,
  maxDepth: number,
): Promise<FilterDeleteOutcome> {
  if (tableSchema.name === 'system_jobs') {
    const lockedJobs = await sql<{ status: unknown }>`
      SELECT ${sql.id('t', 'status')} AS ${sql.id('status')}
      FROM ${tableIdent} AS ${sql.id('t')}
      WHERE ${sql.join(wherePredicates, sql` AND `)}
      ORDER BY ${sql.id('t', 'id')} ASC
      FOR UPDATE
    `.execute(trx);

    if (lockedJobs.rows.some((row) => row.status === 'running')) {
      throw new AppError('CONFLICT', 'Cannot delete a running job');
    }
  }

  if (tableSchema.name === 'system_emails') {
    const lockedEmails = await sql<{ status: unknown }>`
      SELECT ${sql.id('t', 'status')} AS ${sql.id('status')}
      FROM ${tableIdent} AS ${sql.id('t')}
      WHERE ${sql.join(wherePredicates, sql` AND `)}
      ORDER BY ${sql.id('t', 'id')} ASC
      FOR UPDATE
    `.execute(trx);

    if (lockedEmails.rows.some((row) => row.status === 'sending')) {
      throw new AppError('CONFLICT', 'Cannot delete an email that is currently sending');
    }
  }

  const readDecision = await ctx.accessGate.authorizeTableAction(
    ctx.actor,
    tableSchema.name,
    'read',
    trx,
  );
  const readableColumns = getReadableColumns(tableSchema, readDecision);
  const eventColumns = getNonWriteOnlyColumns(tableSchema);

  const returningItems: RawBuilder<unknown>[] = [sql`true AS ${sql.id('__deleted')}`];

  for (let i = 0; i < eventColumns.length; i += 1) {
    const col = eventColumns[i];
    if (col) {
      returningItems.push(sql`${sql.id('t', col.name)} AS ${sql.id(`__e${i}`)}`);
    }
  }

  if (readDecision.allowed && readableColumns.length > 0) {
    if (readDecision.rowFilter === null) {
      returningItems.push(sql`true AS ${sql.id('__readable')}`);
    } else {
      const readRowExpr = await compilePolicyFilter(
        readDecision.rowFilter,
        tableSchema,
        ctx,
        trx,
        maxDepth,
      );
      returningItems.push(
        sql`(CASE WHEN (${readRowExpr}) THEN true ELSE false END) AS ${sql.id(
          '__readable',
        )}`,
      );
    }

    const visibleSelects = await buildReadableColumnSelectExpressions(
      readableColumns,
      readDecision,
      tableSchema,
      ctx,
      trx,
      maxDepth,
    );
    returningItems.push(...visibleSelects);
  }

  const deleteResult = await sql<
    Record<string, unknown>
  >`DELETE FROM ${tableIdent} AS ${sql.id(
    't',
  )} WHERE ${sql.join(wherePredicates, sql` AND `)} RETURNING ${sql.join(
    returningItems,
    sql`, `,
  )}`.execute(trx);

  const records: Array<Record<string, unknown>> = [];
  const events: WriteLifecycleEvent[] = [];

  for (const deletedRow of deleteResult.rows) {
    const sanitizedRow = normalizeIndexedRow(deletedRow, eventColumns, '__e');
    const visibleRecord =
      readDecision.allowed && readableColumns.length > 0 && deletedRow.__readable === true
        ? normalizeIndexedRow(deletedRow, readableColumns, '__v')
        : {};
    records.push(visibleRecord);
    events.push({
      table: tableSchema.name,
      action: 'delete',
      record: sanitizedRow,
      actor: ctx.actor,
    });
  }

  return {
    records,
    deletedCount: deleteResult.rows.length,
    events,
  };
}

function requireSinglePkColumn(
  tableSchema: TableSchema,
  actionName: 'update' | 'delete',
): string {
  const pkColumn = tableSchema.primaryKey[0];
  if (tableSchema.primaryKey.length !== 1 || !pkColumn) {
    throw new AppError(
      'BAD_REQUEST',
      `Single-record ${actionName} requires a single-column primary key`,
    );
  }
  return pkColumn;
}

function extractCtidAndCleanRow(row: Record<string, unknown>): {
  ctid: string;
  cleanedRow: Record<string, unknown>;
} {
  const rawCtid = row[CTID_COLUMN_ALIAS];
  if (typeof rawCtid !== 'string' || rawCtid.length === 0) {
    throw new AppError('INTERNAL_ERROR', 'Write operation did not return row ctid');
  }
  const cleanedRow: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === CTID_COLUMN_ALIAS) {
      continue;
    }
    setSafeProperty(cleanedRow, key, value);
  }
  return { ctid: rawCtid, cleanedRow };
}

function compilePolicyFilter(
  filter: FilterNode,
  tableSchema: TableSchema,
  ctx: WriteContext,
  trx: Transaction<DynamicDatabase>,
  maxDepth: number,
): Promise<Expression<SqlBool>> {
  const compileContext: ExtendedCompileFilterContext = {
    schemaRegistry: ctx.schemaRegistry,
    accessGate: ctx.accessGate,
    actor: ctx.actor,
    alias: 't',
    executor: trx,
    maxDepth,
    enforceFieldVisibility: false,
  };
  return ctx.compileFilter(filter, tableSchema, compileContext);
}

function compileClientDeleteFilter(
  filter: FilterNode,
  tableSchema: TableSchema,
  ctx: WriteContext,
  trx: Transaction<DynamicDatabase>,
  maxDepth: number,
): Promise<Expression<SqlBool>> {
  const compileContext: ExtendedCompileFilterContext = {
    schemaRegistry: ctx.schemaRegistry,
    accessGate: ctx.accessGate,
    actor: ctx.actor,
    alias: 't',
    executor: trx,
    maxDepth,
    enforceFieldVisibility: true,
  };
  return ctx.compileFilter(filter, tableSchema, compileContext);
}

function validateRecordId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || id.length === 0) {
    throw new AppError('BAD_REQUEST', 'Record id is required');
  }
}

function isSyntacticallyValidPkValue(id: string, pkColumn: ColumnSchema): boolean {
  if (id.includes('\0')) {
    return false;
  }

  const udt = pkColumn.udtName.toLowerCase();
  const dataType = pkColumn.dataType.toLowerCase();

  if (udt === 'uuid' || dataType === 'uuid') {
    return UUID_PATTERN.test(id);
  }

  if (udt === 'int2' || dataType === 'smallint') {
    return isSignedIntegerWithinBounds(id, INT2_MIN, INT2_MAX);
  }

  if (udt === 'int4' || dataType === 'integer') {
    return isSignedIntegerWithinBounds(id, INT4_MIN, INT4_MAX);
  }

  if (udt === 'int8' || dataType === 'bigint') {
    return isSignedIntegerWithinBounds(id, INT8_MIN, INT8_MAX);
  }

  if (udt === 'numeric' || dataType === 'numeric' || dataType === 'decimal') {
    return NUMERIC_PATTERN.test(id);
  }

  if (pkColumn.isEnum && pkColumn.enumValues && pkColumn.enumValues.length > 0) {
    return pkColumn.enumValues.includes(id);
  }

  return true;
}

function isSignedIntegerWithinBounds(raw: string, min: bigint, max: bigint): boolean {
  if (!SIGNED_INT_PATTERN.test(raw)) {
    return false;
  }
  try {
    const parsed = BigInt(raw);
    return parsed >= min && parsed <= max;
  } catch {
    return false;
  }
}

function resolveRuleScopedWriteFilters(
  action: 'create' | 'update',
  writtenKeys: readonly string[],
  decision: AccessDecision,
  tableName: string,
  isAdmin: boolean,
): { rowFilter: FilterNode | null; checkFilter: FilterNode | null } {
  if (isAdmin || !decision.rules || decision.rules.length === 0) {
    return {
      rowFilter: decision.rowFilter,
      checkFilter: decision.checkFilter,
    };
  }

  const rules = decision.rules;

  if (writtenKeys.length === 0) {
    const hasUnrestrictedCheck = rules.some((r) => r.checkFilter === null);
    return {
      rowFilter: decision.rowFilter,
      checkFilter: hasUnrestrictedCheck
        ? null
        : combineFiltersWithOr(rules.map((r) => r.checkFilter)),
    };
  }

  const perKeyRowFilters: FilterNode[] = [];
  const perKeyCheckFilters: FilterNode[] = [];

  for (const key of writtenKeys) {
    const rulesForKey = rules.filter((r) =>
      isFieldAllowedInSet(r.columns, tableName, key),
    );
    if (rulesForKey.length === 0) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Field "${key}" is not writable on table "${tableName}"`,
        { table: tableName, field: key },
      );
    }

    if (action === 'update' && !rulesForKey.some((r) => r.rowFilter === null)) {
      const combinedKeyRowFilter = combineFiltersWithOr(
        rulesForKey.map((r) => r.rowFilter),
      );
      if (combinedKeyRowFilter) {
        perKeyRowFilters.push(combinedKeyRowFilter);
      }
    }

    if (!rulesForKey.some((r) => r.checkFilter === null)) {
      const combinedKeyCheckFilter = combineFiltersWithOr(
        rulesForKey.map((r) => r.checkFilter),
      );
      if (combinedKeyCheckFilter) {
        perKeyCheckFilters.push(combinedKeyCheckFilter);
      }
    }
  }

  return {
    rowFilter:
      action === 'update' ? combineFiltersWithAnd(perKeyRowFilters) : decision.rowFilter,
    checkFilter: combineFiltersWithAnd(perKeyCheckFilters),
  };
}

interface PreparedWritePayload {
  preparedData: Record<string, unknown>;
  permissionKeys: string[];
}

function isFieldAllowedInSet(
  fieldSet: ReadonlySet<string> | '*',
  tableName: string,
  fieldKey: string,
): boolean {
  if (fieldSet === '*') {
    return true;
  }
  if (tableName === 'system_users' && fieldKey === 'password') {
    return fieldSet.has('password') || fieldSet.has('password_hash');
  }
  if (tableName === 'system_triggers' && fieldKey === 'webhook_secret') {
    return (
      fieldSet.has('webhook_secret') ||
      fieldSet.has('webhook_secret_hash') ||
      fieldSet.has('webhook_secret_env')
    );
  }
  return fieldSet.has(fieldKey);
}

async function validateAndPrepareWriteData(
  data: unknown,
  tableSchema: TableSchema,
  allowedFields: ReadonlySet<string> | '*',
  action: 'create' | 'update',
  allowEmptyScalarUpdate = false,
  schemaRegistry?: SchemaRegistry,
  isAdmin = false,
): Promise<PreparedWritePayload> {
  if (!isPlainObject(data)) {
    throw new AppError('BAD_REQUEST', 'Write payload must be a JSON object');
  }

  const isSystemUsers = tableSchema.name === 'system_users';
  const isSystemFiles = tableSchema.name === 'system_files';
  const isSystemApiTokens = tableSchema.name === 'system_api_tokens';
  const isSystemSettings = tableSchema.name === 'system_settings';
  const isSystemTables = tableSchema.name === 'system_tables';
  const isSystemTriggers = tableSchema.name === 'system_triggers';
  if (isSystemUsers) {
    const rawPassword = Object.prototype.hasOwnProperty.call(data, 'password')
      ? data.password
      : undefined;
    const rawPasswordHash = Object.prototype.hasOwnProperty.call(data, 'password_hash')
      ? data.password_hash
      : undefined;
    if (rawPassword !== undefined && rawPasswordHash !== undefined) {
      throw new AppError(
        'BAD_REQUEST',
        'Cannot specify both "password" and "password_hash"',
      );
    }
  }

  if (isSystemTriggers) {
    const rawRunAsUserId = Object.prototype.hasOwnProperty.call(data, 'run_as_user_id')
      ? data.run_as_user_id
      : undefined;
    const rawRunAsUserEnv = Object.prototype.hasOwnProperty.call(data, 'run_as_user_env')
      ? data.run_as_user_env
      : undefined;
    if (
      rawRunAsUserId !== undefined &&
      rawRunAsUserId !== null &&
      rawRunAsUserEnv !== undefined &&
      rawRunAsUserEnv !== null
    ) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Cannot specify both "run_as_user_id" and "run_as_user_env"',
        { table: 'system_triggers', field: 'run_as_user_env' },
      );
    }
  }

  const preparedData: Record<string, unknown> = {};
  const permissionKeys: string[] = [];
  let pendingPlaintextPassword: string | undefined;

  for (const [key, rawValue] of Object.entries(data)) {
    if (isSystemUsers && key === 'password') {
      if (!isFieldAllowedInSet(allowedFields, tableSchema.name, 'password')) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Field "password" is not writable on table "${tableSchema.name}"`,
          { table: tableSchema.name, field: 'password' },
        );
      }

      if (rawValue === undefined) {
        continue;
      }

      if (rawValue === null) {
        setSafeProperty(preparedData, 'password_hash', null);
        permissionKeys.push('password');
        continue;
      }

      if (typeof rawValue !== 'string') {
        throw new AppError('VALIDATION_ERROR', 'Password must be a string or null');
      }

      if (
        rawValue.length < MIN_PASSWORD_LENGTH ||
        Buffer.byteLength(rawValue, 'utf8') > MAX_PASSWORD_BYTE_LENGTH
      ) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Password must be between 8 and 256 bytes',
        );
      }

      pendingPlaintextPassword = rawValue;
      permissionKeys.push('password');
      continue;
    }

    if (isSystemTriggers && key === 'webhook_secret') {
      if (!isFieldAllowedInSet(allowedFields, tableSchema.name, 'webhook_secret')) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Field "webhook_secret" is not writable on table "${tableSchema.name}"`,
          { table: tableSchema.name, field: 'webhook_secret' },
        );
      }

      if (rawValue === undefined) {
        continue;
      }

      if (rawValue === null) {
        setSafeProperty(preparedData, 'webhook_secret_hash', null);
        setSafeProperty(preparedData, 'webhook_secret_env', null);
        permissionKeys.push('webhook_secret');
        continue;
      }

      if (typeof rawValue !== 'string') {
        throw new AppError(
          'VALIDATION_ERROR',
          'webhook_secret must be a string between 8 and 512 bytes, an $ENV.VAR_NAME reference, or null',
          { table: 'system_triggers', field: 'webhook_secret' },
        );
      }

      if (isEnvRef(rawValue)) {
        setSafeProperty(preparedData, 'webhook_secret_env', rawValue);
        setSafeProperty(preparedData, 'webhook_secret_hash', null);
        permissionKeys.push('webhook_secret');
        continue;
      }

      const secretBytes = Buffer.byteLength(rawValue, 'utf8');
      if (
        secretBytes < MIN_WEBHOOK_SECRET_BYTES ||
        secretBytes > MAX_WEBHOOK_SECRET_BYTES
      ) {
        throw new AppError(
          'VALIDATION_ERROR',
          'webhook_secret must be between 8 and 512 bytes',
          { table: 'system_triggers', field: 'webhook_secret' },
        );
      }

      const hashedSecret = createHash('sha256').update(rawValue, 'utf8').digest('hex');
      setSafeProperty(preparedData, 'webhook_secret_hash', hashedSecret);
      setSafeProperty(preparedData, 'webhook_secret_env', null);
      permissionKeys.push('webhook_secret');
      continue;
    }

    const column = tableSchema.columns.get(key);
    if (!column) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${key}" on table "${tableSchema.name}"`,
        { table: tableSchema.name, column: key },
      );
    }

    const isWritable = isFieldAllowedInSet(allowedFields, tableSchema.name, key);
    if (!isWritable) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Field "${key}" is not writable on table "${tableSchema.name}"`,
        { table: tableSchema.name, field: key },
      );
    }

    if (rawValue === undefined) {
      continue;
    }

    if (isSystemUsers && !isAdmin) {
      if (key === 'is_admin' && (action === 'update' || rawValue !== false)) {
        throw new AppError(
          'FORBIDDEN',
          'Only administrators can grant or modify "is_admin" on table "system_users"',
          { table: 'system_users', field: 'is_admin' },
        );
      }
      if (key === 'kind' && (action === 'update' || rawValue !== 'human')) {
        throw new AppError(
          'FORBIDDEN',
          'Only administrators can create "ai" users or modify "kind" on table "system_users"',
          { table: 'system_users', field: 'kind' },
        );
      }
    }

    if (isSystemUsers && key === 'password_hash' && rawValue !== null) {
      if (typeof rawValue !== 'string' || !SCRYPT_PASSWORD_HASH_PATTERN.test(rawValue)) {
        throw new AppError(
          'VALIDATION_ERROR',
          'password_hash must be a valid scrypt hash; use "password" to hash automatically',
        );
      }
    }

    if (isSystemFiles && action === 'update') {
      if (IMMUTABLE_SYSTEM_FILE_COLUMNS.has(key)) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Column "${key}" on table "system_files" is immutable and cannot be modified`,
          { table: 'system_files', field: key },
        );
      }
      if (key === 'original_filename') {
        if (
          typeof rawValue !== 'string' ||
          rawValue.trim().length === 0 ||
          rawValue.length > 255 ||
          rawValue.trim() === '.' ||
          rawValue.trim() === '..' ||
          rawValue.includes('/') ||
          rawValue.includes('\\') ||
          containsControlCharacter(rawValue)
        ) {
          throw new AppError(
            'VALIDATION_ERROR',
            'original_filename must be a valid basename (1-255 characters) without path separators or control characters',
            { table: 'system_files', column: 'original_filename' },
          );
        }
      }
      if (key === 'metadata' && !isPlainObject(rawValue)) {
        throw new AppError(
          'VALIDATION_ERROR',
          'metadata on table "system_files" must be a JSON object',
          { table: 'system_files', field: 'metadata' },
        );
      }
    }

    if (isSystemApiTokens && action === 'update') {
      if (IMMUTABLE_SYSTEM_API_TOKEN_COLUMNS.has(key)) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Column "${key}" on table "system_api_tokens" is immutable and cannot be modified`,
          { table: 'system_api_tokens', field: key },
        );
      }
      if (key === 'name') {
        if (
          typeof rawValue !== 'string' ||
          rawValue.trim().length === 0 ||
          rawValue.trim().length > MAX_API_TOKEN_NAME_LENGTH ||
          containsControlCharacter(rawValue.trim())
        ) {
          throw new AppError(
            'VALIDATION_ERROR',
            `name on table "system_api_tokens" must be a non-empty string up to ${MAX_API_TOKEN_NAME_LENGTH} characters without control characters`,
            { table: 'system_api_tokens', field: 'name' },
          );
        }
        setSafeProperty(preparedData, 'name', rawValue.trim());
        permissionKeys.push('name');
        continue;
      }
      if (key === 'expires_at') {
        if (rawValue === null) {
          setSafeProperty(preparedData, 'expires_at', null);
          permissionKeys.push('expires_at');
          continue;
        }
        if (typeof rawValue !== 'string') {
          throw new AppError(
            'VALIDATION_ERROR',
            'expires_at on table "system_api_tokens" must be a valid ISO-8601 timestamp or null',
            { table: 'system_api_tokens', field: 'expires_at' },
          );
        }
        const parsedMs = parseIso8601TimestampMs(rawValue);
        if (parsedMs === null) {
          throw new AppError(
            'VALIDATION_ERROR',
            'expires_at on table "system_api_tokens" must be a valid ISO-8601 timestamp or null',
            { table: 'system_api_tokens', field: 'expires_at' },
          );
        }
        setSafeProperty(preparedData, 'expires_at', new Date(parsedMs).toISOString());
        permissionKeys.push('expires_at');
        continue;
      }
    }

    if (isSystemSettings && action === 'update') {
      if (IMMUTABLE_SYSTEM_SETTINGS_COLUMNS.has(key)) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Column "${key}" on table "system_settings" is read-only and cannot be modified`,
          { table: 'system_settings', field: key },
        );
      }
      if (key === 'websockets_enabled' && typeof rawValue !== 'boolean') {
        throw new AppError(
          'VALIDATION_ERROR',
          'Column "websockets_enabled" on table "system_settings" must be a boolean',
          { table: 'system_settings', field: 'websockets_enabled' },
        );
      }
    }

    if (isSystemTables && action === 'update') {
      if (IMMUTABLE_SYSTEM_TABLE_COLUMNS.has(key)) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Column "${key}" on table "system_tables" is read-only and cannot be modified`,
          { table: 'system_tables', field: key },
        );
      }
      if (key === 'websockets_enabled' && typeof rawValue !== 'boolean') {
        throw new AppError(
          'VALIDATION_ERROR',
          'Column "websockets_enabled" on table "system_tables" must be a boolean',
          { table: 'system_tables', field: 'websockets_enabled' },
        );
      }
      if (key === 'ui_config') {
        const uiCheck = validateTableUiConfigInput(rawValue);
        if (!uiCheck.ok) {
          throw new AppError('VALIDATION_ERROR', uiCheck.message, {
            table: 'system_tables',
            field: 'ui_config',
          });
        }
        setSafeProperty(
          preparedData,
          key,
          prepareColumnValue(column, uiCheck.value, tableSchema.name),
        );
        permissionKeys.push(key);
        continue;
      }
    }

    if (isSystemTriggers) {
      if (key === 'webhook_secret_hash') {
        throw new AppError(
          'VALIDATION_ERROR',
          'Column "webhook_secret_hash" cannot be written directly; use "webhook_secret" instead',
          { table: 'system_triggers', field: 'webhook_secret_hash' },
        );
      }
      if (key === 'webhook_secret_env') {
        throw new AppError(
          'VALIDATION_ERROR',
          'Column "webhook_secret_env" cannot be written directly; use "webhook_secret" instead',
          { table: 'system_triggers', field: 'webhook_secret_env' },
        );
      }
      if (IMMUTABLE_SYSTEM_TRIGGER_COLUMNS.has(key)) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Column "${key}" on table "system_triggers" is immutable and cannot be modified`,
          { table: 'system_triggers', field: key },
        );
      }
      if (key === 'run_as_user_id') {
        if (typeof rawValue === 'string' && isEnvRef(rawValue)) {
          setSafeProperty(preparedData, 'run_as_user_env', rawValue);
          setSafeProperty(preparedData, 'run_as_user_id', null);
          permissionKeys.push('run_as_user_id');
          continue;
        }
        if (
          rawValue !== null &&
          !Object.prototype.hasOwnProperty.call(data, 'run_as_user_env')
        ) {
          setSafeProperty(preparedData, 'run_as_user_env', null);
        }
      }
      if (key === 'run_as_user_env' && rawValue !== null) {
        if (typeof rawValue !== 'string' || !isEnvRef(rawValue)) {
          throw new AppError(
            'VALIDATION_ERROR',
            'Trigger "run_as_user_env" must be a valid $ENV.VAR_NAME reference or null',
            { table: 'system_triggers', field: 'run_as_user_env' },
          );
        }
        if (!Object.prototype.hasOwnProperty.call(data, 'run_as_user_id')) {
          setSafeProperty(preparedData, 'run_as_user_id', null);
        }
      }
      if (key === 'paused_at' && rawValue === null) {
        setSafeProperty(preparedData, 'paused_at', null);
        setSafeProperty(preparedData, 'consecutive_failures', 0);
        setSafeProperty(preparedData, 'disabled_reason', null);
        permissionKeys.push('paused_at');
        continue;
      }
    }

    setSafeProperty(
      preparedData,
      key,
      prepareColumnValue(column, rawValue, tableSchema.name),
    );
    permissionKeys.push(key);
  }

  if (
    action === 'update' &&
    !allowEmptyScalarUpdate &&
    Object.keys(preparedData).length === 0 &&
    pendingPlaintextPassword === undefined
  ) {
    throw new AppError('BAD_REQUEST', 'Update payload cannot be empty');
  }

  if (schemaRegistry) {
    validatePolymorphicColumnsPreSave(preparedData, tableSchema, schemaRegistry);
  }

  if (pendingPlaintextPassword !== undefined) {
    const hashed = await hashPassword(pendingPlaintextPassword);
    setSafeProperty(preparedData, 'password_hash', hashed);
  }

  if (
    (isSystemUsers || isSystemFiles || isSystemTriggers) &&
    action === 'update' &&
    (Object.keys(preparedData).length > 0 || !allowEmptyScalarUpdate) &&
    !Object.prototype.hasOwnProperty.call(preparedData, 'updated_at')
  ) {
    setSafeProperty(preparedData, 'updated_at', new Date().toISOString());
  }

  return {
    preparedData,
    permissionKeys,
  };
}

function prepareColumnValue(
  column: ColumnSchema,
  value: unknown,
  tableName: string,
): unknown {
  if (value === null) {
    return null;
  }

  if (
    column.isEnum &&
    column.enumValues &&
    column.enumValues.length > 0 &&
    (typeof value !== 'string' || !column.enumValues.includes(value))
  ) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Invalid enum value for column "${column.name}" on table "${tableName}"`,
      {
        table: tableName,
        field: column.name,
        allowedValues: column.enumValues,
      },
    );
  }

  const isJsonColumn =
    column.udtName === 'json' ||
    column.udtName === 'jsonb' ||
    column.dataType === 'json' ||
    column.dataType === 'jsonb';

  if (isJsonColumn) {
    return JSON.stringify(value);
  }

  return value;
}

async function verifyAfterSaveCheckFilter(
  trx: Transaction<DynamicDatabase>,
  tableSchema: TableSchema,
  savedCtid: string,
  checkFilter: FilterNode,
  ctx: WriteContext,
  maxDepth: number,
): Promise<void> {
  const checkExpr = await compilePolicyFilter(
    checkFilter,
    tableSchema,
    ctx,
    trx,
    maxDepth,
  );

  const tableIdent = sql.id(tableSchema.schemaName, tableSchema.name);
  const verifiedResult = await sql<{ matched: number }>`SELECT 1 AS ${sql.id(
    'matched',
  )} FROM ${tableIdent} AS ${sql.id('t')} WHERE ${sql.id(
    't',
    'ctid',
  )} = ${savedCtid}::tid AND (${checkExpr}) LIMIT 1`.execute(trx);

  if (verifiedResult.rows.length === 0) {
    throw new AppError('VALIDATION_ERROR', 'Saved record violates policy check rules');
  }
}

function isRedactedOutputColumn(tableName: string, columnName: string): boolean {
  if (isWriteOnlyColumn(tableName, columnName)) {
    return true;
  }
  if (tableName === 'system_settings' && columnName === 'id') {
    return true;
  }
  if (tableName === 'system_triggers' && columnName === 'webhook_secret') {
    return true;
  }
  return tableName === 'system_users' && columnName === 'password';
}

function getNonWriteOnlyColumns(tableSchema: TableSchema): ColumnSchema[] {
  const cols: ColumnSchema[] = [];
  for (const col of tableSchema.columns.values()) {
    if (!isRedactedOutputColumn(tableSchema.name, col.name)) {
      cols.push(col);
    }
  }
  return cols;
}

function getReadableColumns(
  tableSchema: TableSchema,
  readDecision: AccessDecision,
): ColumnSchema[] {
  if (!readDecision.allowed) {
    return [];
  }
  const cols: ColumnSchema[] = [];
  for (const col of tableSchema.columns.values()) {
    if (isRedactedOutputColumn(tableSchema.name, col.name)) {
      continue;
    }
    if (readDecision.allowedFields === '*' || readDecision.allowedFields.has(col.name)) {
      cols.push(col);
    }
  }
  return cols;
}

type ColumnMaskRequirement =
  | { kind: 'unmasked' }
  | { kind: 'always_null' }
  | { kind: 'conditional'; subsetKey: string; filter: FilterNode };

function resolveColumnMaskRequirement(
  colName: string,
  rules: readonly NormalizedPolicyRule[],
): ColumnMaskRequirement {
  const grantingIndices: number[] = [];
  const grantingRowFilters: Array<FilterNode | null> = [];

  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i];
    if (rule && (rule.columns === '*' || rule.columns.has(colName))) {
      if (rule.rowFilter === null) {
        return { kind: 'unmasked' };
      }
      grantingIndices.push(i);
      grantingRowFilters.push(rule.rowFilter);
    }
  }

  if (grantingIndices.length === 0) {
    return { kind: 'always_null' };
  }

  if (grantingIndices.length === rules.length) {
    return { kind: 'unmasked' };
  }

  const combined = combineFiltersWithOr(grantingRowFilters);
  if (!combined) {
    return { kind: 'unmasked' };
  }

  return {
    kind: 'conditional',
    subsetKey: grantingIndices.join(','),
    filter: combined,
  };
}

function hasAnyRuleMaskedColumn(
  readableColumns: readonly ColumnSchema[],
  readDecision: AccessDecision,
  isAdmin: boolean,
): boolean {
  const rules = readDecision.rules;
  if (isAdmin || !rules || rules.length <= 1) {
    return false;
  }
  for (const col of readableColumns) {
    const req = resolveColumnMaskRequirement(col.name, rules);
    if (req.kind !== 'unmasked') {
      return true;
    }
  }
  return false;
}

async function buildReadableColumnSelectExpressions(
  readableColumns: readonly ColumnSchema[],
  readDecision: AccessDecision,
  tableSchema: TableSchema,
  ctx: WriteContext,
  trx: Transaction<DynamicDatabase>,
  maxDepth: number,
): Promise<RawBuilder<unknown>[]> {
  const rules = readDecision.rules;
  const maskingRules =
    !ctx.actor.isAdmin && rules !== undefined && rules.length > 1 ? rules : null;
  const compiledSubsetCache = new Map<string, Expression<SqlBool>>();
  const selects: RawBuilder<unknown>[] = [];

  for (let i = 0; i < readableColumns.length; i += 1) {
    const col = readableColumns[i];
    if (!col) {
      continue;
    }
    const aliasIdent = sql.id(`__v${i}`);
    const colRef = sql.id('t', col.name);

    if (!maskingRules) {
      selects.push(sql`${colRef} AS ${aliasIdent}`);
      continue;
    }

    const maskReq = resolveColumnMaskRequirement(col.name, maskingRules);
    if (maskReq.kind === 'unmasked') {
      selects.push(sql`${colRef} AS ${aliasIdent}`);
      continue;
    }

    if (maskReq.kind === 'always_null') {
      selects.push(sql`NULL AS ${aliasIdent}`);
      continue;
    }

    let conditionExpr = compiledSubsetCache.get(maskReq.subsetKey);
    if (!conditionExpr) {
      conditionExpr = await compilePolicyFilter(
        maskReq.filter,
        tableSchema,
        ctx,
        trx,
        maxDepth,
      );
      compiledSubsetCache.set(maskReq.subsetKey, conditionExpr);
    }

    selects.push(
      sql`CASE WHEN (${conditionExpr}) THEN ${colRef} ELSE NULL END AS ${aliasIdent}`,
    );
  }

  return selects;
}

async function projectSavedRowWithVisibility(
  trx: Transaction<DynamicDatabase>,
  tableSchema: TableSchema,
  savedRow: Record<string, unknown>,
  savedCtid: string,
  ctx: WriteContext,
  maxDepth: number,
): Promise<{ record: Record<string, unknown>; isReadable: boolean }> {
  const readDecision = await ctx.accessGate.authorizeTableAction(
    ctx.actor,
    tableSchema.name,
    'read',
    trx,
  );

  if (!readDecision.allowed) {
    return { record: {}, isReadable: false };
  }

  const readableColumns = getReadableColumns(tableSchema, readDecision);
  if (readableColumns.length === 0) {
    return { record: {}, isReadable: false };
  }

  const needsRuleMasking = hasAnyRuleMaskedColumn(
    readableColumns,
    readDecision,
    ctx.actor.isAdmin,
  );

  if (readDecision.rowFilter === null && !needsRuleMasking) {
    return {
      record: normalizeReturnedRow(savedRow, readableColumns),
      isReadable: true,
    };
  }

  const selectItems = await buildReadableColumnSelectExpressions(
    readableColumns,
    readDecision,
    tableSchema,
    ctx,
    trx,
    maxDepth,
  );

  const wherePredicates: Expression<SqlBool>[] = [
    sql<SqlBool>`${sql.id('t', 'ctid')} = ${savedCtid}::tid`,
  ];

  if (readDecision.rowFilter !== null) {
    const readRowExpr = await compilePolicyFilter(
      readDecision.rowFilter,
      tableSchema,
      ctx,
      trx,
      maxDepth,
    );
    wherePredicates.push(sql<SqlBool>`(${readRowExpr})`);
  }

  const tableIdent = sql.id(tableSchema.schemaName, tableSchema.name);
  const projResult = await sql<Record<string, unknown>>`SELECT ${sql.join(
    selectItems,
    sql`, `,
  )} FROM ${tableIdent} AS ${sql.id('t')} WHERE ${sql.join(
    wherePredicates,
    sql` AND `,
  )} LIMIT 1`.execute(trx);

  const projRow = projResult.rows[0];
  if (!projRow) {
    return { record: {}, isReadable: false };
  }

  return {
    record: normalizeIndexedRow(projRow, readableColumns, '__v'),
    isReadable: true,
  };
}

function isNestedWritableRelation(rel: { kind: string }): rel is NestedWritableRelation {
  return (
    rel.kind === 'many-to-one' ||
    rel.kind === 'one-to-many' ||
    rel.kind === 'many-to-many'
  );
}

function assertForeignKeyColumnWritable(
  tableName: string,
  fkColumn: string,
  decision: AccessDecision,
  isAdmin: boolean,
  nestedPath: string,
): void {
  if (isAdmin) {
    return;
  }
  if (!isFieldAllowedInSet(decision.allowedFields, tableName, fkColumn)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Field "${fkColumn}" is not writable on table "${tableName}"`,
      { table: tableName, field: fkColumn, path: nestedPath },
    );
  }
  if (decision.rules && decision.rules.length > 0) {
    const anyRuleAllows = decision.rules.some((r) =>
      isFieldAllowedInSet(r.columns, tableName, fkColumn),
    );
    if (!anyRuleAllows) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Field "${fkColumn}" is not writable on table "${tableName}"`,
        { table: tableName, field: fkColumn, path: nestedPath },
      );
    }
  }
}

function validatePolymorphicColumnsPreSave(
  preparedData: Record<string, unknown>,
  tableSchema: TableSchema,
  schemaRegistry: SchemaRegistry,
): void {
  for (const rel of tableSchema.relations.values()) {
    if (rel.kind !== 'polymorphic') {
      continue;
    }

    const hasType = Object.prototype.hasOwnProperty.call(preparedData, rel.typeColumn);
    const hasKey = Object.prototype.hasOwnProperty.call(preparedData, rel.keyColumn);
    if (!hasType && !hasKey) {
      continue;
    }

    const rawType = preparedData[rel.typeColumn];
    const rawKey = preparedData[rel.keyColumn];

    if (hasType && rawType !== null && rawType !== undefined) {
      if (typeof rawType !== 'string' || !rel.allowedTables.includes(rawType)) {
        const typeDesc = typeof rawType === 'string' ? rawType : typeof rawType;
        throw new AppError(
          'VALIDATION_ERROR',
          `Invalid target table "${typeDesc}" for polymorphic relation "${rel.name}"`,
          {
            table: tableSchema.name,
            field: rel.typeColumn,
            allowedTables: rel.allowedTables,
          },
        );
      }
    }

    if (
      hasType &&
      typeof rawType === 'string' &&
      hasKey &&
      rawKey !== null &&
      rawKey !== undefined
    ) {
      const keyStr = coercePolymorphicKeyString(rawKey, tableSchema.name, rel.keyColumn);
      validatePolymorphicTargetKeySyntax(
        keyStr,
        rawType,
        tableSchema.name,
        rel.keyColumn,
        rel.name,
        schemaRegistry,
      );
      setSafeProperty(preparedData, rel.keyColumn, keyStr);
    } else if (hasKey && rawKey !== null && rawKey !== undefined) {
      const keyStr = coercePolymorphicKeyString(rawKey, tableSchema.name, rel.keyColumn);
      setSafeProperty(preparedData, rel.keyColumn, keyStr);
    }
  }
}

function validatePolymorphicColumnsPostSave(
  savedRow: Record<string, unknown>,
  preparedData: Record<string, unknown>,
  tableSchema: TableSchema,
  schemaRegistry: SchemaRegistry,
): void {
  for (const rel of tableSchema.relations.values()) {
    if (rel.kind !== 'polymorphic') {
      continue;
    }

    const hasType = Object.prototype.hasOwnProperty.call(preparedData, rel.typeColumn);
    const hasKey = Object.prototype.hasOwnProperty.call(preparedData, rel.keyColumn);
    if (!hasType && !hasKey) {
      continue;
    }

    const savedType = savedRow[rel.typeColumn];
    const savedKey = savedRow[rel.keyColumn];
    const typeIsNull = savedType === null || savedType === undefined;
    const keyIsNull = savedKey === null || savedKey === undefined;

    if (typeIsNull !== keyIsNull) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Polymorphic relation "${rel.name}" requires both "${rel.typeColumn}" and "${rel.keyColumn}" to be set together or both null`,
        { table: tableSchema.name, relation: rel.name },
      );
    }

    if (!typeIsNull && !keyIsNull) {
      if (typeof savedType !== 'string' || !rel.allowedTables.includes(savedType)) {
        const typeDesc = typeof savedType === 'string' ? savedType : typeof savedType;
        throw new AppError(
          'VALIDATION_ERROR',
          `Invalid target table "${typeDesc}" for polymorphic relation "${rel.name}"`,
          {
            table: tableSchema.name,
            field: rel.typeColumn,
            allowedTables: rel.allowedTables,
          },
        );
      }

      const keyStr = coercePolymorphicKeyString(
        savedKey,
        tableSchema.name,
        rel.keyColumn,
      );
      validatePolymorphicTargetKeySyntax(
        keyStr,
        savedType,
        tableSchema.name,
        rel.keyColumn,
        rel.name,
        schemaRegistry,
      );
    }
  }
}

function coercePolymorphicKeyString(
  rawKey: unknown,
  tableName: string,
  keyColumn: string,
): string {
  if (typeof rawKey === 'string') {
    if (rawKey.length === 0) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Polymorphic key "${keyColumn}" on table "${tableName}" cannot be empty`,
        { table: tableName, field: keyColumn },
      );
    }
    return rawKey;
  }
  if (
    (typeof rawKey === 'number' && Number.isFinite(rawKey)) ||
    typeof rawKey === 'bigint'
  ) {
    return String(rawKey);
  }
  throw new AppError(
    'VALIDATION_ERROR',
    `Polymorphic key "${keyColumn}" on table "${tableName}" must be a string or number`,
    { table: tableName, field: keyColumn },
  );
}

function validatePolymorphicTargetKeySyntax(
  keyStr: string,
  targetTableName: string,
  sourceTableName: string,
  keyColumn: string,
  relationName: string,
  schemaRegistry: SchemaRegistry,
): void {
  const targetTable = schemaRegistry.tables.get(targetTableName);
  const pkName = targetTable?.primaryKey[0];
  const pkCol = pkName !== undefined ? targetTable?.columns.get(pkName) : undefined;
  if (!targetTable || targetTable.primaryKey.length !== 1 || !pkCol) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Invalid target table "${targetTableName}" for polymorphic relation "${relationName}"`,
      { table: sourceTableName, field: keyColumn, targetTable: targetTableName },
    );
  }

  const udt = pkCol.udtName.toLowerCase();
  const dataType = pkCol.dataType.toLowerCase();
  const isIntegerPk =
    udt === 'int2' ||
    udt === 'int4' ||
    udt === 'int8' ||
    dataType === 'smallint' ||
    dataType === 'integer' ||
    dataType === 'bigint';

  if (
    !isSyntacticallyValidPkValue(keyStr, pkCol) ||
    (isIntegerPk && !CANONICAL_SIGNED_INT_PATTERN.test(keyStr))
  ) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Invalid target id "${keyStr}" for table "${targetTableName}" on polymorphic relation "${relationName}"`,
      { table: sourceTableName, field: keyColumn, targetTable: targetTableName },
    );
  }
}

function collectPreliminaryUpdatePermissionKeys(
  scalarData: Record<string, unknown>,
  tableSchema: TableSchema,
  allowedFields: ReadonlySet<string> | '*',
  allowEmptyScalarUpdate: boolean,
): string[] {
  const isSystemUsers = tableSchema.name === 'system_users';
  const isSystemTriggers = tableSchema.name === 'system_triggers';
  if (isSystemUsers) {
    const rawPassword = Object.prototype.hasOwnProperty.call(scalarData, 'password')
      ? scalarData.password
      : undefined;
    const rawPasswordHash = Object.prototype.hasOwnProperty.call(
      scalarData,
      'password_hash',
    )
      ? scalarData.password_hash
      : undefined;
    if (rawPassword !== undefined && rawPasswordHash !== undefined) {
      throw new AppError(
        'BAD_REQUEST',
        'Cannot specify both "password" and "password_hash"',
      );
    }
  }

  const permissionKeys: string[] = [];
  for (const [key, rawValue] of Object.entries(scalarData)) {
    if (isSystemUsers && key === 'password') {
      if (!isFieldAllowedInSet(allowedFields, tableSchema.name, 'password')) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Field "password" is not writable on table "${tableSchema.name}"`,
          { table: tableSchema.name, field: 'password' },
        );
      }
      if (rawValue !== undefined) {
        permissionKeys.push('password');
      }
      continue;
    }

    if (isSystemTriggers && key === 'webhook_secret') {
      if (!isFieldAllowedInSet(allowedFields, tableSchema.name, 'webhook_secret')) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Field "webhook_secret" is not writable on table "${tableSchema.name}"`,
          { table: tableSchema.name, field: 'webhook_secret' },
        );
      }
      if (rawValue !== undefined) {
        permissionKeys.push('webhook_secret');
      }
      continue;
    }

    const column = tableSchema.columns.get(key);
    if (!column) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        `Unknown column "${key}" on table "${tableSchema.name}"`,
        { table: tableSchema.name, column: key },
      );
    }

    if (!isFieldAllowedInSet(allowedFields, tableSchema.name, key)) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Field "${key}" is not writable on table "${tableSchema.name}"`,
        { table: tableSchema.name, field: key },
      );
    }

    if (rawValue !== undefined) {
      permissionKeys.push(key);
    }
  }

  if (!allowEmptyScalarUpdate && permissionKeys.length === 0) {
    throw new AppError('BAD_REQUEST', 'Update payload cannot be empty');
  }

  return permissionKeys;
}

async function lockAndAuthorizeUpdateTargetRow(
  trx: Transaction<DynamicDatabase>,
  tableSchema: TableSchema,
  tableIdent: ReturnType<typeof sql.id>,
  pkColumn: string,
  id: string,
  permissionKeys: readonly string[],
  decision: AccessDecision,
  ctx: WriteContext,
  maxDepth: number,
): Promise<{
  pkColumn: string;
  ctid: string;
  cleanedRow: Record<string, unknown>;
  effectiveCheckFilter: FilterNode | null;
}> {
  if (!ctx.actor.isAdmin && decision.rules && decision.rules.length > 0) {
    const rules = decision.rules;
    const preUpdateFilters = resolveRuleScopedWriteFilters(
      'update',
      permissionKeys,
      decision,
      tableSchema.name,
      false,
    );

    const ruleCaseSelects: RawBuilder<unknown>[] = [];
    for (let i = 0; i < rules.length; i += 1) {
      const rule = rules[i];
      if (!rule || rule.rowFilter === null) {
        ruleCaseSelects.push(sql`true AS ${sql.id(`__r${i}`)}`);
      } else {
        const ruleRowExpr = await compilePolicyFilter(
          rule.rowFilter,
          tableSchema,
          ctx,
          trx,
          maxDepth,
        );
        ruleCaseSelects.push(
          sql`(CASE WHEN (${ruleRowExpr}) THEN true ELSE false END) AS ${sql.id(
            `__r${i}`,
          )}`,
        );
      }
    }

    const lockPredicates: Expression<SqlBool>[] = [
      sql<SqlBool>`${sql.id('t', pkColumn)} = ${id}`,
    ];
    if (tableSchema.name === 'system_users') {
      lockPredicates.push(sql<SqlBool>`${sql.id('t', 'is_admin')} = false`);
    }
    if (preUpdateFilters.rowFilter !== null) {
      const combinedRowExpr = await compilePolicyFilter(
        preUpdateFilters.rowFilter,
        tableSchema,
        ctx,
        trx,
        maxDepth,
      );
      lockPredicates.push(sql<SqlBool>`(${combinedRowExpr})`);
    }

    const lockSelectCols = [
      ...ruleCaseSelects,
      sql`ctid::text AS ${sql.id(CTID_COLUMN_ALIAS)}`,
      sql`${sql.id('t')}.*`,
    ];

    const lockResult = await sql<Record<string, unknown>>`SELECT ${sql.join(
      lockSelectCols,
      sql`, `,
    )} FROM ${tableIdent} AS ${sql.id('t')} WHERE ${sql.join(
      lockPredicates,
      sql` AND `,
    )} FOR UPDATE`.execute(trx);

    const lockRow = lockResult.rows[0];
    if (!lockRow) {
      throw new AppError('NOT_FOUND');
    }

    const matchedRules = rules.filter(
      (rule, idx) => rule.rowFilter === null || lockRow[`__r${idx}`] === true,
    );
    if (matchedRules.length === 0) {
      throw new AppError('NOT_FOUND');
    }

    let effectiveCheckFilter: FilterNode | null;
    if (permissionKeys.length === 0) {
      effectiveCheckFilter = matchedRules.some((r) => r.checkFilter === null)
        ? null
        : combineFiltersWithOr(matchedRules.map((r) => r.checkFilter));
    } else {
      const perKeyCheckFilters: FilterNode[] = [];
      for (const key of permissionKeys) {
        const matchedRulesForKey = matchedRules.filter((r) =>
          isFieldAllowedInSet(r.columns, tableSchema.name, key),
        );
        if (matchedRulesForKey.length === 0) {
          throw new AppError('NOT_FOUND');
        }
        if (!matchedRulesForKey.some((r) => r.checkFilter === null)) {
          const combinedKeyCheck = combineFiltersWithOr(
            matchedRulesForKey.map((r) => r.checkFilter),
          );
          if (combinedKeyCheck) {
            perKeyCheckFilters.push(combinedKeyCheck);
          }
        }
      }
      effectiveCheckFilter = combineFiltersWithAnd(perKeyCheckFilters);
    }

    const cleanedLockCopy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(lockRow)) {
      if (/^__r\d+$/.test(k)) {
        continue;
      }
      setSafeProperty(cleanedLockCopy, k, v);
    }
    const extracted = extractCtidAndCleanRow(cleanedLockCopy);
    return {
      pkColumn,
      ctid: extracted.ctid,
      cleanedRow: extracted.cleanedRow,
      effectiveCheckFilter,
    };
  }

  const wherePredicates: Expression<SqlBool>[] = [
    sql<SqlBool>`${sql.id('t', pkColumn)} = ${id}`,
  ];
  if (tableSchema.name === 'system_users' && !ctx.actor.isAdmin) {
    wherePredicates.push(sql<SqlBool>`${sql.id('t', 'is_admin')} = false`);
  }
  if (decision.rowFilter !== null) {
    const rowExpr = await compilePolicyFilter(
      decision.rowFilter,
      tableSchema,
      ctx,
      trx,
      maxDepth,
    );
    wherePredicates.push(sql<SqlBool>`(${rowExpr})`);
  }

  const lockOnlyResult = await sql<
    Record<string, unknown>
  >`SELECT ctid::text AS ${sql.id(CTID_COLUMN_ALIAS)}, * FROM ${tableIdent} AS ${sql.id(
    't',
  )} WHERE ${sql.join(wherePredicates, sql` AND `)} FOR UPDATE`.execute(trx);

  const locked = lockOnlyResult.rows[0];
  if (!locked) {
    throw new AppError('NOT_FOUND');
  }
  const extracted = extractCtidAndCleanRow(locked);
  return {
    pkColumn,
    ctid: extracted.ctid,
    cleanedRow: extracted.cleanedRow,
    effectiveCheckFilter: decision.checkFilter,
  };
}

function matchForeignKeyErrorToM2OPath(
  err: unknown,
  tableSchema: TableSchema,
  m2oPathBySourceColumn: ReadonlyMap<string, { path: string; targetTable: string }>,
): { path: string; targetTable: string } | null {
  if (m2oPathBySourceColumn.size === 0 || typeof err !== 'object' || err === null) {
    return null;
  }
  const pgCode = (err as { code?: unknown }).code;
  const pgConstraint = (err as { constraint?: unknown }).constraint;
  if (pgCode !== '23503' || typeof pgConstraint !== 'string') {
    return null;
  }
  const matchedFk = tableSchema.foreignKeys.find(
    (fk) => fk.constraintName === pgConstraint && fk.columns.length === 1,
  );
  const col = matchedFk?.columns[0];
  if (!col) {
    return null;
  }
  return m2oPathBySourceColumn.get(col) ?? null;
}

function normalizeFkAssignmentValue(rawVal: unknown): unknown {
  if (typeof rawVal === 'bigint') {
    return String(rawVal);
  }
  if (rawVal instanceof Date) {
    return rawVal.toISOString();
  }
  return rawVal;
}

function coerceNestedRecordId(rawId: unknown, path: string): string {
  if (typeof rawId === 'string' && rawId.length > 0) {
    return rawId;
  }
  if (typeof rawId === 'number' && Number.isFinite(rawId)) {
    return String(rawId);
  }
  if (typeof rawId === 'bigint') {
    return String(rawId);
  }
  throw new AppError('BAD_REQUEST', 'Nested relation operation requires a valid id', {
    path,
  });
}

function extractIdFromScalarOrObject(
  item: unknown,
  pkColumnName: string,
  path: string,
): string {
  if (isPlainObject(item)) {
    const keys = Object.keys(item);
    if (keys.length !== 1 || !Object.prototype.hasOwnProperty.call(item, pkColumnName)) {
      throw new AppError(
        'BAD_REQUEST',
        `Expected an id or { "${pkColumnName}": ... } at "${path}"`,
        { path },
      );
    }
    return coerceNestedRecordId(item[pkColumnName], path);
  }
  return coerceNestedRecordId(item, path);
}

interface M2OStepOutcome {
  fkValue: unknown;
  outputValue: unknown;
  events: WriteLifecycleEvent[];
  deferredConnectProjection?: {
    targetTable: TableSchema;
    targetPkCol: string;
    targetPkVal: string;
  };
}

async function executeManyToOneNestedStep(
  trx: Transaction<DynamicDatabase>,
  rel: ManyToOneRelation,
  rawValue: unknown,
  ctx: WriteContext,
  nestedPath: string,
  nestedDepth: number,
  maxDepth: number,
): Promise<M2OStepOutcome> {
  if (rawValue === null) {
    return { fkValue: null, outputValue: null, events: [] };
  }

  const targetTable = ctx.schemaRegistry.tables.get(rel.targetTable);
  if (
    !targetTable ||
    targetTable.isInternal ||
    INTERNAL_SYSTEM_TABLES.has(targetTable.name)
  ) {
    throw new AppError('NOT_FOUND', undefined, {
      path: nestedPath,
    });
  }

  if (!isPlainObject(rawValue)) {
    throw new AppError(
      'BAD_REQUEST',
      `Nested many-to-one relation "${rel.name}" must be a JSON object or null`,
      { path: nestedPath, table: rel.targetTable },
    );
  }

  const targetPk = targetTable.primaryKey[0] ?? 'id';
  const rawKeys = Object.keys(rawValue);

  // Check explicit action wrappers: { create: {...} }, { update: {...} }, { link: ... }, { unlink: true }
  if (rawKeys.length === 1) {
    if (
      Object.prototype.hasOwnProperty.call(rawValue, 'unlink') &&
      !targetTable.columns.has('unlink')
    ) {
      if (rawValue.unlink !== true) {
        throw new AppError('BAD_REQUEST', `Nested "${rel.name}.unlink" must be true`, {
          path: nestedPath,
          table: rel.targetTable,
        });
      }
      return { fkValue: null, outputValue: null, events: [] };
    }

    if (
      Object.prototype.hasOwnProperty.call(rawValue, 'create') &&
      !targetTable.columns.has('create')
    ) {
      if (!isPlainObject(rawValue.create)) {
        throw new AppError(
          'BAD_REQUEST',
          `Nested "${rel.name}.create" must be a JSON object`,
          { path: nestedPath, table: rel.targetTable },
        );
      }
      const created = await executeWriteInternal(
        trx,
        { action: 'create', table: rel.targetTable, data: rawValue.create },
        ctx,
        nestedPath,
        nestedDepth,
      );
      return {
        fkValue: normalizeFkAssignmentValue(created.rawRow[rel.targetColumn]),
        outputValue: created.record,
        events: created.events,
      };
    }

    if (
      Object.prototype.hasOwnProperty.call(rawValue, 'link') &&
      !targetTable.columns.has('link')
    ) {
      const linkId = extractIdFromScalarOrObject(rawValue.link, targetPk, nestedPath);
      return buildM2OConnectOutcome(
        trx,
        targetTable,
        targetPk,
        rel.targetColumn,
        linkId,
        nestedPath,
        ctx,
        maxDepth,
      );
    }

    if (
      Object.prototype.hasOwnProperty.call(rawValue, 'update') &&
      !targetTable.columns.has('update')
    ) {
      if (!isPlainObject(rawValue.update)) {
        throw new AppError(
          'BAD_REQUEST',
          `Nested "${rel.name}.update" must be a JSON object`,
          { path: nestedPath, table: rel.targetTable },
        );
      }
      const updObj = rawValue.update;
      const targetId = coerceNestedRecordId(updObj[targetPk], nestedPath);
      const patchData = omitUndefinedAndKeys(updObj, [targetPk]);
      if (Object.keys(patchData).length === 0) {
        return buildM2OConnectOutcome(
          trx,
          targetTable,
          targetPk,
          rel.targetColumn,
          targetId,
          nestedPath,
          ctx,
          maxDepth,
        );
      }
      const updated = await executeWriteInternal(
        trx,
        { action: 'update', table: rel.targetTable, id: targetId, data: patchData },
        ctx,
        nestedPath,
        nestedDepth,
      );
      return {
        fkValue: normalizeFkAssignmentValue(updated.rawRow[rel.targetColumn]),
        outputValue: updated.record,
        events: updated.events,
      };
    }
  }

  // Shorthand object: if `targetPk` is present -> link or update; otherwise -> create
  if (
    Object.prototype.hasOwnProperty.call(rawValue, targetPk) &&
    rawValue[targetPk] !== undefined
  ) {
    const targetId = coerceNestedRecordId(rawValue[targetPk], nestedPath);
    const patchData = omitUndefinedAndKeys(rawValue, [targetPk]);

    if (Object.keys(patchData).length === 0) {
      return buildM2OConnectOutcome(
        trx,
        targetTable,
        targetPk,
        rel.targetColumn,
        targetId,
        nestedPath,
        ctx,
        maxDepth,
      );
    }

    const updated = await executeWriteInternal(
      trx,
      { action: 'update', table: rel.targetTable, id: targetId, data: patchData },
      ctx,
      nestedPath,
      nestedDepth,
    );
    return {
      fkValue: normalizeFkAssignmentValue(updated.rawRow[rel.targetColumn]),
      outputValue: updated.record,
      events: updated.events,
    };
  }

  const created = await executeWriteInternal(
    trx,
    { action: 'create', table: rel.targetTable, data: rawValue },
    ctx,
    nestedPath,
    nestedDepth,
  );
  return {
    fkValue: normalizeFkAssignmentValue(created.rawRow[rel.targetColumn]),
    outputValue: created.record,
    events: created.events,
  };
}

async function buildM2OConnectOutcome(
  trx: Transaction<DynamicDatabase>,
  targetTable: TableSchema,
  targetPk: string,
  targetColumn: string,
  connectId: string,
  nestedPath: string,
  ctx: WriteContext,
  maxDepth: number,
): Promise<M2OStepOutcome> {
  const pkColSchema = targetTable.columns.get(targetPk);
  if (!pkColSchema || !isSyntacticallyValidPkValue(connectId, pkColSchema)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Invalid id "${connectId}" for table "${targetTable.name}"`,
      { path: nestedPath, table: targetTable.name, field: targetPk },
    );
  }

  let fkValue: unknown = connectId;
  if (targetColumn !== targetPk) {
    fkValue = await lookupColumnByPk(
      trx,
      targetTable,
      targetPk,
      connectId,
      targetColumn,
      nestedPath,
      ctx,
      maxDepth,
    );
  }

  return {
    fkValue,
    outputValue: {},
    events: [],
    deferredConnectProjection: {
      targetTable,
      targetPkCol: targetPk,
      targetPkVal: connectId,
    },
  };
}

async function lookupColumnByPk(
  trx: Transaction<DynamicDatabase>,
  table: TableSchema,
  pkColumn: string,
  pkVal: string,
  desiredColumn: string,
  path: string,
  ctx: WriteContext,
  maxDepth: number,
): Promise<unknown> {
  const readDecision = await ctx.accessGate.authorizeTableAction(
    ctx.actor,
    table.name,
    'read',
    trx,
  );
  if (
    !readDecision.allowed ||
    isRedactedOutputColumn(table.name, desiredColumn) ||
    (readDecision.allowedFields !== '*' && !readDecision.allowedFields.has(desiredColumn))
  ) {
    throw new AppError('NOT_FOUND', undefined, { path });
  }

  const desiredColSchema = table.columns.get(desiredColumn);
  if (!desiredColSchema) {
    throw new AppError('NOT_FOUND', undefined, { path });
  }

  const selectItems = await buildReadableColumnSelectExpressions(
    [desiredColSchema],
    readDecision,
    table,
    ctx,
    trx,
    maxDepth,
  );

  const wherePredicates: Expression<SqlBool>[] = [
    sql<SqlBool>`${sql.id('t', pkColumn)} = ${pkVal}`,
  ];
  if (readDecision.rowFilter !== null) {
    const readRowExpr = await compilePolicyFilter(
      readDecision.rowFilter,
      table,
      ctx,
      trx,
      maxDepth,
    );
    wherePredicates.push(sql<SqlBool>`(${readRowExpr})`);
  }

  const res = await sql<Record<string, unknown>>`
    SELECT ${sql.join(selectItems, sql`, `)}
    FROM ${sql.id(table.schemaName, table.name)} AS ${sql.id('t')}
    WHERE ${sql.join(wherePredicates, sql` AND `)}
    LIMIT 1
  `.execute(trx);

  const row = res.rows[0];
  if (!row || row.__v0 === null || row.__v0 === undefined) {
    throw new AppError('NOT_FOUND', undefined, { path });
  }
  return normalizeFkAssignmentValue(row.__v0);
}

async function verifyChildBelongsToParent(
  trx: Transaction<DynamicDatabase>,
  childTable: TableSchema,
  childFkColumn: string,
  parentKeyVal: unknown,
  childId: string,
  itemPath: string,
): Promise<void> {
  const childPk = requireSinglePkColumn(childTable, 'update');
  const childPkCol = childTable.columns.get(childPk);
  if (!childPkCol || !isSyntacticallyValidPkValue(childId, childPkCol)) {
    throw new AppError('NOT_FOUND', undefined, {
      path: itemPath,
    });
  }

  const normalizedParentVal = normalizeFkAssignmentValue(parentKeyVal);
  const res = await sql<{ matched: number }>`
    SELECT 1 AS ${sql.id('matched')}
    FROM ${sql.id(childTable.schemaName, childTable.name)}
    WHERE ${sql.id(childPk)} = ${childId}
      AND ${sql.id(childFkColumn)} = ${normalizedParentVal}
    FOR UPDATE
  `.execute(trx);

  if (res.rows.length === 0) {
    throw new AppError('NOT_FOUND', undefined, {
      path: itemPath,
    });
  }
}

function assertNoNestedParentFkReassignment(
  item: Record<string, unknown>,
  childTable: TableSchema,
  parentFkColumn: string,
  parentRelName: string,
  itemPath: string,
): void {
  for (const childRel of childTable.relations.values()) {
    if (childRel.kind === 'many-to-one' && childRel.sourceColumn === parentFkColumn) {
      if (
        Object.prototype.hasOwnProperty.call(item, childRel.name) &&
        item[childRel.name] !== undefined
      ) {
        throw new AppError(
          'BAD_REQUEST',
          `Cannot reassign parent foreign key "${parentFkColumn}" via nested relation "${childRel.name}" in nested "${parentRelName}"`,
          { path: itemPath, table: childTable.name, field: childRel.name },
        );
      }
    }
  }
}

async function assertAnyTableMutationAllowed(
  trx: Transaction<DynamicDatabase>,
  ctx: WriteContext,
  tableName: string,
  actions: readonly ('create' | 'update' | 'delete')[],
  path: string,
): Promise<void> {
  if (ctx.actor.isAdmin) {
    return;
  }
  for (const action of actions) {
    const decision = await ctx.accessGate.authorizeTableAction(
      ctx.actor,
      tableName,
      action,
      trx,
    );
    if (decision.allowed) {
      return;
    }
  }
  throw new AppError('NOT_FOUND', undefined, { path });
}

async function executeOneToManyNestedStep(
  trx: Transaction<DynamicDatabase>,
  parentTable: TableSchema,
  parentSavedRow: Record<string, unknown>,
  rel: OneToManyRelation,
  rawValue: unknown,
  ctx: WriteContext,
  relBasePath: string,
  currentDepth: number,
  _maxDepth: number,
): Promise<{ records: Array<Record<string, unknown>>; events: WriteLifecycleEvent[] }> {
  const parentKeyVal = parentSavedRow[rel.sourceColumn];
  if (parentKeyVal === undefined || parentKeyVal === null) {
    throw new AppError(
      'BAD_REQUEST',
      `Parent key "${rel.sourceColumn}" on "${parentTable.name}" is null`,
      { path: relBasePath, table: parentTable.name },
    );
  }

  const childTable = ctx.schemaRegistry.tables.get(rel.targetTable);
  if (
    !childTable ||
    childTable.isInternal ||
    INTERNAL_SYSTEM_TABLES.has(childTable.name)
  ) {
    throw new AppError('NOT_FOUND', undefined, {
      path: relBasePath,
    });
  }

  const childPk = childTable.primaryKey[0] ?? 'id';
  const normalizedParentKey = normalizeFkAssignmentValue(parentKeyVal);
  const childRecords: Array<Record<string, unknown>> = [];
  const events: WriteLifecycleEvent[] = [];
  const nextDepth = currentDepth + 1;

  const runO2MDeleteItem = async (
    rawDeleteItem: unknown,
    itemPath: string,
  ): Promise<void> => {
    try {
      const delDecision = await ctx.accessGate.authorizeTableAction(
        ctx.actor,
        childTable.name,
        'delete',
        trx,
      );
      if (!delDecision.allowed) {
        throw new AppError('NOT_FOUND', undefined, { path: itemPath });
      }

      let childId: string;
      if (isPlainObject(rawDeleteItem)) {
        const allowedKeys = new Set([childPk, '_delete']);
        for (const k of Object.keys(rawDeleteItem)) {
          if (!allowedKeys.has(k)) {
            throw new AppError(
              'BAD_REQUEST',
              `Unexpected column "${k}" in nested delete item`,
              { path: itemPath, table: childTable.name, column: k },
            );
          }
        }
        childId = coerceNestedRecordId(rawDeleteItem[childPk], itemPath);
      } else {
        childId = coerceNestedRecordId(rawDeleteItem, itemPath);
      }

      await verifyChildBelongsToParent(
        trx,
        childTable,
        rel.targetColumn,
        normalizedParentKey,
        childId,
        itemPath,
      );

      const deleted = await executeWriteInternal(
        trx,
        { action: 'delete', table: childTable.name, id: childId },
        ctx,
        itemPath,
        nextDepth,
      );
      events.push(...deleted.events);
    } catch (err) {
      throw mapNestedWriteError(err, itemPath, childTable.name);
    }
  };

  const runO2MUpdateItem = async (
    rawUpdateItem: unknown,
    itemPath: string,
  ): Promise<void> => {
    try {
      const updDecision = await ctx.accessGate.authorizeTableAction(
        ctx.actor,
        childTable.name,
        'update',
        trx,
      );
      if (!updDecision.allowed) {
        throw new AppError('NOT_FOUND', undefined, { path: itemPath });
      }

      if (!isPlainObject(rawUpdateItem)) {
        throw new AppError(
          'BAD_REQUEST',
          `Nested update item at "${itemPath}" must be a JSON object`,
          { path: itemPath, table: childTable.name },
        );
      }

      const childId = coerceNestedRecordId(rawUpdateItem[childPk], itemPath);

      await verifyChildBelongsToParent(
        trx,
        childTable,
        rel.targetColumn,
        normalizedParentKey,
        childId,
        itemPath,
      );

      if (
        Object.prototype.hasOwnProperty.call(rawUpdateItem, rel.targetColumn) &&
        rawUpdateItem[rel.targetColumn] !== undefined &&
        String(rawUpdateItem[rel.targetColumn]) !== String(normalizedParentKey)
      ) {
        throw new AppError(
          'BAD_REQUEST',
          `Cannot reassign parent foreign key "${rel.targetColumn}" in nested "${rel.name}" update`,
          { path: itemPath, table: childTable.name, field: rel.targetColumn },
        );
      }
      assertNoNestedParentFkReassignment(
        rawUpdateItem,
        childTable,
        rel.targetColumn,
        rel.name,
        itemPath,
      );

      const patchData = omitUndefinedAndKeys(rawUpdateItem, [childPk, '_delete']);
      const updated = await executeWriteInternal(
        trx,
        { action: 'update', table: childTable.name, id: childId, data: patchData },
        ctx,
        itemPath,
        nextDepth,
      );
      childRecords.push(updated.record);
      events.push(...updated.events);
    } catch (err) {
      throw mapNestedWriteError(err, itemPath, childTable.name);
    }
  };

  const runO2MCreateItem = async (
    rawCreateItem: unknown,
    itemPath: string,
  ): Promise<void> => {
    try {
      const crtDecision = await ctx.accessGate.authorizeTableAction(
        ctx.actor,
        childTable.name,
        'create',
        trx,
      );
      if (!crtDecision.allowed) {
        throw new AppError('NOT_FOUND', undefined, { path: itemPath });
      }

      if (!isPlainObject(rawCreateItem)) {
        throw new AppError(
          'BAD_REQUEST',
          `Nested create item at "${itemPath}" must be a JSON object`,
          { path: itemPath, table: childTable.name },
        );
      }

      if (
        Object.prototype.hasOwnProperty.call(rawCreateItem, rel.targetColumn) &&
        rawCreateItem[rel.targetColumn] !== undefined &&
        String(rawCreateItem[rel.targetColumn]) !== String(normalizedParentKey)
      ) {
        throw new AppError(
          'BAD_REQUEST',
          `Conflicting parent foreign key "${rel.targetColumn}" in nested "${rel.name}" create`,
          { path: itemPath, table: childTable.name, field: rel.targetColumn },
        );
      }
      assertNoNestedParentFkReassignment(
        rawCreateItem,
        childTable,
        rel.targetColumn,
        rel.name,
        itemPath,
      );

      const createData: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rawCreateItem)) {
        if (v !== undefined) {
          setSafeProperty(createData, k, v);
        }
      }
      setSafeProperty(createData, rel.targetColumn, normalizedParentKey);

      const created = await executeWriteInternal(
        trx,
        { action: 'create', table: childTable.name, data: createData },
        ctx,
        itemPath,
        nextDepth,
      );
      childRecords.push(created.record);
      events.push(...created.events);
    } catch (err) {
      throw mapNestedWriteError(err, itemPath, childTable.name);
    }
  };

  if (Array.isArray(rawValue)) {
    if (rawValue.length === 0) {
      await assertAnyTableMutationAllowed(
        trx,
        ctx,
        childTable.name,
        ['create', 'update', 'delete'],
        relBasePath,
      );
      return { records: childRecords, events };
    }

    for (let i = 0; i < rawValue.length; i += 1) {
      const item: unknown = rawValue[i];
      const itemPath = `${relBasePath}[${i}]`;
      if (!isPlainObject(item)) {
        await assertAnyTableMutationAllowed(
          trx,
          ctx,
          childTable.name,
          ['create', 'update', 'delete'],
          itemPath,
        );
        throw new AppError(
          'BAD_REQUEST',
          `Nested "${rel.name}" item at "${itemPath}" must be a JSON object`,
          { path: itemPath, table: childTable.name },
        );
      }

      if (item._delete !== undefined && typeof item._delete !== 'boolean') {
        await assertAnyTableMutationAllowed(
          trx,
          ctx,
          childTable.name,
          ['create', 'update', 'delete'],
          itemPath,
        );
        throw new AppError('BAD_REQUEST', '"_delete" must be a boolean', {
          path: itemPath,
          table: childTable.name,
        });
      }

      if (item._delete === true) {
        await runO2MDeleteItem(item, itemPath);
        continue;
      }

      if (
        Object.prototype.hasOwnProperty.call(item, childPk) &&
        item[childPk] !== undefined
      ) {
        await runO2MUpdateItem(item, itemPath);
      } else {
        await runO2MCreateItem(omitUndefinedAndKeys(item, ['_delete']), itemPath);
      }
    }

    return { records: childRecords, events };
  }

  if (isPlainObject(rawValue)) {
    await assertAnyTableMutationAllowed(
      trx,
      ctx,
      childTable.name,
      ['create', 'update', 'delete'],
      relBasePath,
    );

    const allowedActionKeys = new Set(['create', 'update', 'delete']);
    const providedKeys = Object.keys(rawValue).filter((k) => rawValue[k] !== undefined);
    if (providedKeys.length === 0) {
      throw new AppError(
        'BAD_REQUEST',
        `Nested "${rel.name}" action object cannot be empty`,
        { path: relBasePath, table: childTable.name },
      );
    }
    for (const k of providedKeys) {
      if (!allowedActionKeys.has(k)) {
        throw new AppError(
          'BAD_REQUEST',
          `Unsupported action "${k}" in nested one-to-many relation "${rel.name}"`,
          { path: relBasePath, table: childTable.name, action: k },
        );
      }
    }

    if (rawValue.delete !== undefined) {
      if (!Array.isArray(rawValue.delete)) {
        throw new AppError(
          'BAD_REQUEST',
          `Nested "${rel.name}.delete" must be an array`,
          { path: `${relBasePath}.delete`, table: childTable.name },
        );
      }
      for (let i = 0; i < rawValue.delete.length; i += 1) {
        await runO2MDeleteItem(rawValue.delete[i], `${relBasePath}.delete[${i}]`);
      }
    }

    if (rawValue.update !== undefined) {
      if (!Array.isArray(rawValue.update)) {
        throw new AppError(
          'BAD_REQUEST',
          `Nested "${rel.name}.update" must be an array`,
          { path: `${relBasePath}.update`, table: childTable.name },
        );
      }
      for (let i = 0; i < rawValue.update.length; i += 1) {
        await runO2MUpdateItem(rawValue.update[i], `${relBasePath}.update[${i}]`);
      }
    }

    if (rawValue.create !== undefined) {
      if (!Array.isArray(rawValue.create)) {
        throw new AppError(
          'BAD_REQUEST',
          `Nested "${rel.name}.create" must be an array`,
          { path: `${relBasePath}.create`, table: childTable.name },
        );
      }
      for (let i = 0; i < rawValue.create.length; i += 1) {
        await runO2MCreateItem(rawValue.create[i], `${relBasePath}.create[${i}]`);
      }
    }

    return { records: childRecords, events };
  }

  await assertAnyTableMutationAllowed(
    trx,
    ctx,
    childTable.name,
    ['create', 'update', 'delete'],
    relBasePath,
  );

  throw new AppError(
    'BAD_REQUEST',
    `Nested one-to-many relation "${rel.name}" must be an array or action object`,
    { path: relBasePath, table: childTable.name },
  );
}

async function executeManyToManyNestedStep(
  trx: Transaction<DynamicDatabase>,
  parentTable: TableSchema,
  parentSavedRow: Record<string, unknown>,
  rel: ManyToManyRelation,
  rawValue: unknown,
  ctx: WriteContext,
  relBasePath: string,
  currentDepth: number,
  maxDepth: number,
): Promise<{ records: Array<Record<string, unknown>>; events: WriteLifecycleEvent[] }> {
  const parentKeyVal = parentSavedRow[rel.sourceColumn];
  if (parentKeyVal === undefined || parentKeyVal === null) {
    throw new AppError(
      'BAD_REQUEST',
      `Parent key "${rel.sourceColumn}" on "${parentTable.name}" is null`,
      { path: relBasePath, table: parentTable.name },
    );
  }

  const targetTable = ctx.schemaRegistry.tables.get(rel.targetTable);
  const junctionTable = ctx.schemaRegistry.tables.get(rel.junctionTable);
  if (
    !targetTable ||
    targetTable.isInternal ||
    INTERNAL_SYSTEM_TABLES.has(targetTable.name) ||
    !junctionTable ||
    junctionTable.isInternal ||
    INTERNAL_SYSTEM_TABLES.has(junctionTable.name)
  ) {
    throw new AppError('NOT_FOUND', undefined, {
      path: relBasePath,
    });
  }

  const targetPk = targetTable.primaryKey[0] ?? 'id';
  const targetPkCol = targetTable.columns.get(targetPk);
  const normalizedParentKey = normalizeFkAssignmentValue(parentKeyVal);
  const records: Array<Record<string, unknown>> = [];
  const events: WriteLifecycleEvent[] = [];
  const nextDepth = currentDepth + 1;

  const ensureJunctionLink = async (
    targetKeyVal: unknown,
    itemPath: string,
  ): Promise<void> => {
    const normalizedTargetKey = normalizeFkAssignmentValue(targetKeyVal);
    const linkData: Record<string, unknown> = {};
    setSafeProperty(linkData, rel.junctionSourceColumn, normalizedParentKey);
    setSafeProperty(linkData, rel.junctionTargetColumn, normalizedTargetKey);

    // Always authorize junction `create` + field & check rules FIRST even if link already exists
    const junctionCreateDecision = await ctx.accessGate.authorizeTableAction(
      ctx.actor,
      junctionTable.name,
      'create',
      trx,
    );
    if (!junctionCreateDecision.allowed) {
      throw new AppError('NOT_FOUND', undefined, { path: itemPath });
    }
    if (junctionTable.isView) {
      throw new AppError('READ_ONLY_VIEW', `View "${junctionTable.name}" is read-only`, {
        path: itemPath,
        table: junctionTable.name,
      });
    }

    const { permissionKeys } = await validateAndPrepareWriteData(
      linkData,
      junctionTable,
      junctionCreateDecision.allowedFields,
      'create',
      false,
      ctx.schemaRegistry,
      ctx.actor.isAdmin,
    );
    const scopedJunctionFilters = resolveRuleScopedWriteFilters(
      'create',
      permissionKeys,
      junctionCreateDecision,
      junctionTable.name,
      ctx.actor.isAdmin,
    );

    const existsRes = await sql<Record<string, unknown>>`
      SELECT ctid::text AS ${sql.id(CTID_COLUMN_ALIAS)}
      FROM ${sql.id(junctionTable.schemaName, junctionTable.name)}
      WHERE ${sql.id(rel.junctionSourceColumn)} = ${normalizedParentKey}
        AND ${sql.id(rel.junctionTargetColumn)} = ${normalizedTargetKey}
      FOR UPDATE
    `.execute(trx);

    const existingJunctionRow = existsRes.rows[0];
    if (existingJunctionRow) {
      const existingCtid = existingJunctionRow[CTID_COLUMN_ALIAS];
      if (
        typeof existingCtid === 'string' &&
        scopedJunctionFilters.checkFilter !== null
      ) {
        await verifyAfterSaveCheckFilter(
          trx,
          junctionTable,
          existingCtid,
          scopedJunctionFilters.checkFilter,
          ctx,
          maxDepth,
        );
      }
      return;
    }

    const linked = await executeWriteInternal(
      trx,
      { action: 'create', table: junctionTable.name, data: linkData },
      ctx,
      itemPath,
      nextDepth,
    );
    events.push(...linked.events);
  };

  const removeJunctionLink = async (
    targetKeyVal: unknown,
    itemPath: string,
  ): Promise<void> => {
    const normalizedTargetKey = normalizeFkAssignmentValue(targetKeyVal);
    try {
      const delOutcome = await executeFilterDeleteInTransaction(
        trx,
        {
          table: junctionTable.name,
          filter: {
            _and: [
              { [rel.junctionSourceColumn]: { _equals: normalizedParentKey } },
              { [rel.junctionTargetColumn]: { _equals: normalizedTargetKey } },
            ],
          },
        },
        ctx,
        { enforceFilterFieldVisibility: false },
      );
      if (delOutcome.deletedCount === 0) {
        throw new AppError('NOT_FOUND', undefined, { path: itemPath });
      }
      events.push(...delOutcome.events);
    } catch (err) {
      throw mapNestedWriteError(err, itemPath, junctionTable.name);
    }
  };

  const validateAndResolveTargetKey = async (
    targetId: string,
    itemPath: string,
  ): Promise<unknown> => {
    if (!targetPkCol || !isSyntacticallyValidPkValue(targetId, targetPkCol)) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Invalid id "${targetId}" for table "${targetTable.name}"`,
        { path: itemPath, table: targetTable.name, field: targetPk },
      );
    }
    if (rel.targetColumn === targetPk) {
      return targetId;
    }
    return lookupColumnByPk(
      trx,
      targetTable,
      targetPk,
      targetId,
      rel.targetColumn,
      itemPath,
      ctx,
      maxDepth,
    );
  };

  const runM2MUnlinkItem = async (rawItem: unknown, itemPath: string): Promise<void> => {
    try {
      const juncDelDecision = await ctx.accessGate.authorizeTableAction(
        ctx.actor,
        junctionTable.name,
        'delete',
        trx,
      );
      if (!juncDelDecision.allowed) {
        throw new AppError('NOT_FOUND', undefined, { path: itemPath });
      }

      let targetId: string;
      if (isPlainObject(rawItem)) {
        const allowed = new Set([targetPk, '_unlink']);
        for (const k of Object.keys(rawItem)) {
          if (!allowed.has(k)) {
            throw new AppError(
              'BAD_REQUEST',
              `Unexpected column "${k}" in nested unlink item`,
              { path: itemPath, table: targetTable.name, column: k },
            );
          }
        }
        targetId = coerceNestedRecordId(rawItem[targetPk], itemPath);
      } else {
        targetId = coerceNestedRecordId(rawItem, itemPath);
      }

      if (!targetPkCol || !isSyntacticallyValidPkValue(targetId, targetPkCol)) {
        throw new AppError('NOT_FOUND', undefined, { path: itemPath });
      }

      const targetKeyVal =
        rel.targetColumn === targetPk
          ? targetId
          : await lookupColumnByPk(
              trx,
              targetTable,
              targetPk,
              targetId,
              rel.targetColumn,
              itemPath,
              ctx,
              maxDepth,
            );
      await removeJunctionLink(targetKeyVal, itemPath);
    } catch (err) {
      throw mapNestedWriteError(err, itemPath, targetTable.name);
    }
  };

  const runM2MDeleteItem = async (rawItem: unknown, itemPath: string): Promise<void> => {
    try {
      const juncDelDecision = await ctx.accessGate.authorizeTableAction(
        ctx.actor,
        junctionTable.name,
        'delete',
        trx,
      );
      const targetDelDecision = await ctx.accessGate.authorizeTableAction(
        ctx.actor,
        targetTable.name,
        'delete',
        trx,
      );
      if (!juncDelDecision.allowed || !targetDelDecision.allowed) {
        throw new AppError('NOT_FOUND', undefined, { path: itemPath });
      }

      let targetId: string;
      if (isPlainObject(rawItem)) {
        const allowed = new Set([targetPk, '_delete']);
        for (const k of Object.keys(rawItem)) {
          if (!allowed.has(k)) {
            throw new AppError(
              'BAD_REQUEST',
              `Unexpected column "${k}" in nested delete item`,
              { path: itemPath, table: targetTable.name, column: k },
            );
          }
        }
        targetId = coerceNestedRecordId(rawItem[targetPk], itemPath);
      } else {
        targetId = coerceNestedRecordId(rawItem, itemPath);
      }

      if (!targetPkCol || !isSyntacticallyValidPkValue(targetId, targetPkCol)) {
        throw new AppError('NOT_FOUND', undefined, {
          path: itemPath,
        });
      }

      const targetKeyVal =
        rel.targetColumn === targetPk
          ? targetId
          : await lookupColumnByPk(
              trx,
              targetTable,
              targetPk,
              targetId,
              rel.targetColumn,
              itemPath,
              ctx,
              maxDepth,
            );
      await removeJunctionLink(targetKeyVal, itemPath);

      const deleted = await executeWriteInternal(
        trx,
        { action: 'delete', table: targetTable.name, id: targetId },
        ctx,
        itemPath,
        nextDepth,
      );
      events.push(...deleted.events);
    } catch (err) {
      throw mapNestedWriteError(err, itemPath, targetTable.name);
    }
  };

  const runM2MConnectItem = async (rawItem: unknown, itemPath: string): Promise<void> => {
    try {
      const juncCreateDecision = await ctx.accessGate.authorizeTableAction(
        ctx.actor,
        junctionTable.name,
        'create',
        trx,
      );
      if (!juncCreateDecision.allowed) {
        throw new AppError('NOT_FOUND', undefined, { path: itemPath });
      }

      const targetId = extractIdFromScalarOrObject(rawItem, targetPk, itemPath);
      const targetKeyVal = await validateAndResolveTargetKey(targetId, itemPath);
      await ensureJunctionLink(targetKeyVal, itemPath);

      const projected = await projectExistingRowByPkForCaller(
        trx,
        targetTable,
        targetPk,
        targetId,
        ctx,
        maxDepth,
      );
      records.push(projected);
    } catch (err) {
      throw mapNestedWriteError(err, itemPath, targetTable.name);
    }
  };

  const runM2MUpdateItem = async (rawItem: unknown, itemPath: string): Promise<void> => {
    try {
      const juncCreateDecision = await ctx.accessGate.authorizeTableAction(
        ctx.actor,
        junctionTable.name,
        'create',
        trx,
      );
      const targetUpdDecision = await ctx.accessGate.authorizeTableAction(
        ctx.actor,
        targetTable.name,
        'update',
        trx,
      );
      if (!juncCreateDecision.allowed || !targetUpdDecision.allowed) {
        throw new AppError('NOT_FOUND', undefined, { path: itemPath });
      }

      if (!isPlainObject(rawItem)) {
        throw new AppError(
          'BAD_REQUEST',
          `Nested update item at "${itemPath}" must be a JSON object`,
          { path: itemPath, table: targetTable.name },
        );
      }
      const targetId = coerceNestedRecordId(rawItem[targetPk], itemPath);
      const patchData = omitUndefinedAndKeys(rawItem, [targetPk, '_unlink', '_delete']);
      const updated = await executeWriteInternal(
        trx,
        { action: 'update', table: targetTable.name, id: targetId, data: patchData },
        ctx,
        itemPath,
        nextDepth,
      );
      events.push(...updated.events);

      await ensureJunctionLink(updated.rawRow[rel.targetColumn], itemPath);
      records.push(updated.record);
    } catch (err) {
      throw mapNestedWriteError(err, itemPath, targetTable.name);
    }
  };

  const runM2MCreateItem = async (rawItem: unknown, itemPath: string): Promise<void> => {
    try {
      const juncCreateDecision = await ctx.accessGate.authorizeTableAction(
        ctx.actor,
        junctionTable.name,
        'create',
        trx,
      );
      const targetCreateDecision = await ctx.accessGate.authorizeTableAction(
        ctx.actor,
        targetTable.name,
        'create',
        trx,
      );
      if (!juncCreateDecision.allowed || !targetCreateDecision.allowed) {
        throw new AppError('NOT_FOUND', undefined, { path: itemPath });
      }

      if (!isPlainObject(rawItem)) {
        throw new AppError(
          'BAD_REQUEST',
          `Nested create item at "${itemPath}" must be a JSON object`,
          { path: itemPath, table: targetTable.name },
        );
      }
      const created = await executeWriteInternal(
        trx,
        { action: 'create', table: targetTable.name, data: rawItem },
        ctx,
        itemPath,
        nextDepth,
      );
      events.push(...created.events);

      await ensureJunctionLink(created.rawRow[rel.targetColumn], itemPath);
      records.push(created.record);
    } catch (err) {
      throw mapNestedWriteError(err, itemPath, targetTable.name);
    }
  };

  if (Array.isArray(rawValue)) {
    if (rawValue.length === 0) {
      await assertAnyTableMutationAllowed(
        trx,
        ctx,
        junctionTable.name,
        ['create', 'delete'],
        relBasePath,
      );
      return { records, events };
    }

    for (let i = 0; i < rawValue.length; i += 1) {
      const item: unknown = rawValue[i];
      const itemPath = `${relBasePath}[${i}]`;
      if (!isPlainObject(item)) {
        await assertAnyTableMutationAllowed(
          trx,
          ctx,
          junctionTable.name,
          ['create', 'delete'],
          itemPath,
        );
        throw new AppError(
          'BAD_REQUEST',
          `Nested "${rel.name}" item at "${itemPath}" must be a JSON object`,
          { path: itemPath, table: targetTable.name },
        );
      }

      if (item._unlink !== undefined && typeof item._unlink !== 'boolean') {
        await assertAnyTableMutationAllowed(
          trx,
          ctx,
          junctionTable.name,
          ['create', 'delete'],
          itemPath,
        );
        throw new AppError('BAD_REQUEST', '"_unlink" must be a boolean', {
          path: itemPath,
          table: targetTable.name,
        });
      }
      if (item._delete !== undefined && typeof item._delete !== 'boolean') {
        await assertAnyTableMutationAllowed(
          trx,
          ctx,
          junctionTable.name,
          ['create', 'delete'],
          itemPath,
        );
        throw new AppError('BAD_REQUEST', '"_delete" must be a boolean', {
          path: itemPath,
          table: targetTable.name,
        });
      }
      if (item._unlink === true && item._delete === true) {
        await assertAnyTableMutationAllowed(
          trx,
          ctx,
          junctionTable.name,
          ['create', 'delete'],
          itemPath,
        );
        throw new AppError(
          'BAD_REQUEST',
          'Cannot specify both "_unlink" and "_delete" on the same item',
          { path: itemPath, table: targetTable.name },
        );
      }

      if (item._unlink === true) {
        await runM2MUnlinkItem(item, itemPath);
        continue;
      }

      if (item._delete === true) {
        await runM2MDeleteItem(item, itemPath);
        continue;
      }

      if (
        Object.prototype.hasOwnProperty.call(item, targetPk) &&
        item[targetPk] !== undefined
      ) {
        const patchData = omitUndefinedAndKeys(item, [targetPk, '_unlink', '_delete']);
        if (Object.keys(patchData).length === 0) {
          await runM2MConnectItem({ [targetPk]: item[targetPk] }, itemPath);
        } else {
          await runM2MUpdateItem(item, itemPath);
        }
      } else {
        await runM2MCreateItem(
          omitUndefinedAndKeys(item, ['_unlink', '_delete']),
          itemPath,
        );
      }
    }

    return { records, events };
  }

  if (isPlainObject(rawValue)) {
    await assertAnyTableMutationAllowed(
      trx,
      ctx,
      junctionTable.name,
      ['create', 'delete'],
      relBasePath,
    );

    const allowedActionKeys = new Set(['create', 'link', 'update', 'unlink', 'delete']);
    const providedKeys = Object.keys(rawValue).filter((k) => rawValue[k] !== undefined);
    if (providedKeys.length === 0) {
      throw new AppError(
        'BAD_REQUEST',
        `Nested "${rel.name}" action object cannot be empty`,
        { path: relBasePath, table: targetTable.name },
      );
    }
    for (const k of providedKeys) {
      if (!allowedActionKeys.has(k)) {
        throw new AppError(
          'BAD_REQUEST',
          `Unsupported action "${k}" in nested many-to-many relation "${rel.name}"`,
          { path: relBasePath, table: targetTable.name, action: k },
        );
      }
    }

    if (rawValue.unlink !== undefined) {
      if (!Array.isArray(rawValue.unlink)) {
        throw new AppError(
          'BAD_REQUEST',
          `Nested "${rel.name}.unlink" must be an array`,
          { path: `${relBasePath}.unlink`, table: targetTable.name },
        );
      }
      for (let i = 0; i < rawValue.unlink.length; i += 1) {
        await runM2MUnlinkItem(rawValue.unlink[i], `${relBasePath}.unlink[${i}]`);
      }
    }

    if (rawValue.delete !== undefined) {
      if (!Array.isArray(rawValue.delete)) {
        throw new AppError(
          'BAD_REQUEST',
          `Nested "${rel.name}.delete" must be an array`,
          { path: `${relBasePath}.delete`, table: targetTable.name },
        );
      }
      for (let i = 0; i < rawValue.delete.length; i += 1) {
        await runM2MDeleteItem(rawValue.delete[i], `${relBasePath}.delete[${i}]`);
      }
    }

    if (rawValue.link !== undefined) {
      if (!Array.isArray(rawValue.link)) {
        throw new AppError('BAD_REQUEST', `Nested "${rel.name}.link" must be an array`, {
          path: `${relBasePath}.link`,
          table: targetTable.name,
        });
      }
      for (let i = 0; i < rawValue.link.length; i += 1) {
        await runM2MConnectItem(rawValue.link[i], `${relBasePath}.link[${i}]`);
      }
    }

    if (rawValue.update !== undefined) {
      if (!Array.isArray(rawValue.update)) {
        throw new AppError(
          'BAD_REQUEST',
          `Nested "${rel.name}.update" must be an array`,
          { path: `${relBasePath}.update`, table: targetTable.name },
        );
      }
      for (let i = 0; i < rawValue.update.length; i += 1) {
        await runM2MUpdateItem(rawValue.update[i], `${relBasePath}.update[${i}]`);
      }
    }

    if (rawValue.create !== undefined) {
      if (!Array.isArray(rawValue.create)) {
        throw new AppError(
          'BAD_REQUEST',
          `Nested "${rel.name}.create" must be an array`,
          { path: `${relBasePath}.create`, table: targetTable.name },
        );
      }
      for (let i = 0; i < rawValue.create.length; i += 1) {
        await runM2MCreateItem(rawValue.create[i], `${relBasePath}.create[${i}]`);
      }
    }

    return { records, events };
  }

  await assertAnyTableMutationAllowed(
    trx,
    ctx,
    junctionTable.name,
    ['create', 'delete'],
    relBasePath,
  );

  throw new AppError(
    'BAD_REQUEST',
    `Nested many-to-many relation "${rel.name}" must be an array or action object`,
    { path: relBasePath, table: targetTable.name },
  );
}

async function projectExistingRowByPkForCaller(
  trx: Transaction<DynamicDatabase>,
  tableSchema: TableSchema,
  pkColumn: string,
  pkVal: string,
  ctx: WriteContext,
  maxDepth: number,
): Promise<Record<string, unknown>> {
  const readDecision = await ctx.accessGate.authorizeTableAction(
    ctx.actor,
    tableSchema.name,
    'read',
    trx,
  );

  if (!readDecision.allowed) {
    return {};
  }

  const readableColumns = getReadableColumns(tableSchema, readDecision);
  if (readableColumns.length === 0) {
    return {};
  }

  const selectItems = await buildReadableColumnSelectExpressions(
    readableColumns,
    readDecision,
    tableSchema,
    ctx,
    trx,
    maxDepth,
  );

  const wherePredicates: Expression<SqlBool>[] = [
    sql<SqlBool>`${sql.id('t', pkColumn)} = ${pkVal}`,
  ];

  if (readDecision.rowFilter !== null) {
    const readRowExpr = await compilePolicyFilter(
      readDecision.rowFilter,
      tableSchema,
      ctx,
      trx,
      maxDepth,
    );
    wherePredicates.push(sql<SqlBool>`(${readRowExpr})`);
  }

  const tableIdent = sql.id(tableSchema.schemaName, tableSchema.name);
  const projResult = await sql<Record<string, unknown>>`SELECT ${sql.join(
    selectItems,
    sql`, `,
  )} FROM ${tableIdent} AS ${sql.id('t')} WHERE ${sql.join(
    wherePredicates,
    sql` AND `,
  )} LIMIT 1`.execute(trx);

  const projRow = projResult.rows[0];
  if (!projRow) {
    return {};
  }

  return normalizeIndexedRow(projRow, readableColumns, '__v');
}

function omitUndefinedAndKeys(
  source: Record<string, unknown>,
  excludedKeys: readonly string[],
): Record<string, unknown> {
  const excluded = new Set(excludedKeys);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(source)) {
    if (v === undefined || excluded.has(k)) {
      continue;
    }
    setSafeProperty(out, k, v);
  }
  return out;
}

function normalizeReturnedRow(
  row: Record<string, unknown>,
  columns: readonly ColumnSchema[],
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const col of columns) {
    setSafeProperty(normalized, col.name, normalizeSingleValue(row[col.name], col));
  }
  return normalized;
}

function normalizeIndexedRow(
  row: Record<string, unknown>,
  columns: readonly ColumnSchema[],
  aliasPrefix: string,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (let i = 0; i < columns.length; i += 1) {
    const col = columns[i];
    if (col) {
      setSafeProperty(
        normalized,
        col.name,
        normalizeSingleValue(row[`${aliasPrefix}${i}`], col),
      );
    }
  }
  return normalized;
}

function formatLargeIntegerScalar(val: unknown): string {
  if (
    typeof val === 'string' ||
    typeof val === 'number' ||
    typeof val === 'bigint' ||
    typeof val === 'boolean'
  ) {
    return String(val);
  }
  return JSON.stringify(val);
}

function normalizeSingleValue(value: unknown, column: ColumnSchema | undefined): unknown {
  if (value === null || value === undefined) {
    return null;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (typeof value === 'bigint') {
    return String(value);
  }

  if (column?.isLargeInteger) {
    if (Array.isArray(value)) {
      return (value as unknown[]).map((item) =>
        item === null || item === undefined ? null : formatLargeIntegerScalar(item),
      );
    }
    return formatLargeIntegerScalar(value);
  }

  if (Array.isArray(value)) {
    return (value as unknown[]).map((item) => normalizeSingleValue(item, undefined));
  }

  return value;
}

function setSafeProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  } else {
    target[key] = value;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function containsControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}
