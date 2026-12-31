import { createHash, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import {
  combineFiltersWithOr,
  FilterParseError,
  parseFilterInput,
  type FilterNode,
} from '@freebase-fun/filters';
import { sql, type Expression, type RawBuilder, type SqlBool } from 'kysely';
import type { NormalizedPolicyRule } from '../access/access-gate.js';
import { createAnonymousActor, type RequestActor } from '../auth/request-actor.js';
import type { KyselyExecutor } from '../db/database-types.js';
import { AppError } from '../errors/app-error.js';
import type { ServerPlugin, WriteLifecycleEvent } from '../plugins/server-plugin.js';
import { compileFilterToSql } from '../query-engine/index.js';
import type { ColumnSchema, TableSchema } from '../schema/schema-types.js';
import { signAccessToken } from '../system-access/jwt.js';
import { evaluateScalarFilterNode } from '../websockets/in-memory-filter.js';
import {
  floorDateToUtcMinute,
  matchesCronUtc,
  parseCronExpression,
} from './cron-parser.js';
import {
  isConcealedTriggerColumn,
  projectRowForTrigger,
} from './row-policy-projector.js';
import {
  isEnvRef,
  MAX_TRIGGER_SLUG_LENGTH,
  resolveEnvRef,
  UUID_PATTERN,
} from './trigger-env.js';
import type {
  AuthTriggerEvent,
  EndpointAuthMode,
  EndpointExecutionMode,
  InvokeAutomationInput,
  InvokeAutomationResult,
  OutboundEventType,
  OutboundTriggerEnvelope,
  SystemJobRow,
  SystemTriggerRow,
  TriggerJobStatus,
  TriggerKind,
  TriggerRunAsMode,
  TriggerService,
  TriggerServiceConfig,
  TriggerServiceDependencies,
} from './trigger-types.js';
import { buildSignedWebhookHeaders, verifyWebhookSecret } from './webhook-signer.js';

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const BEARER_HEADER_PATTERN = /^Bearer\s+(\S+)$/i;

const MAX_SLUG_LENGTH = MAX_TRIGGER_SLUG_LENGTH;
const MAX_TARGET_URL_LENGTH = 2048;
const MIN_SECRET_BYTES = 8;
const MIN_TOKEN_TTL_SEC = 10;
const MAX_TOKEN_TTL_SEC = 86_400;
const DEFAULT_TOKEN_TTL_SEC = 600;
const MIN_MAX_ATTEMPTS = 1;
const MAX_MAX_ATTEMPTS = 20;
const DEFAULT_MAX_ATTEMPTS = 5;
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_SYNC_TIMEOUT_MS = 10_000;
const MAX_BACKOFF_SECONDS = 300;
const DEFAULT_MAX_NESTING_DEPTH = 5;
export const MAX_UPSTREAM_RESPONSE_BYTES = 262_144;
const MAX_TRUNCATED_PREVIEW_BYTES = 4_096;
const MAX_LAST_ERROR_LENGTH = 2_048;

const VALID_TRIGGER_KINDS: ReadonlySet<string> = new Set<TriggerKind>([
  'data',
  'auth',
  'schedule',
  'endpoint',
]);

const VALID_DATA_ACTIONS: ReadonlySet<string> = new Set(['create', 'update', 'delete']);

const VALID_AUTH_ACTIONS: ReadonlySet<string> = new Set([
  'login',
  'logout',
  'password_reset',
]);

const VALID_ENDPOINT_AUTH_MODES: ReadonlySet<string> = new Set<EndpointAuthMode>([
  'public',
  'authenticated',
  'policy',
  'secret',
]);

const VALID_ENDPOINT_MODES: ReadonlySet<string> = new Set<EndpointExecutionMode>([
  'async',
  'sync',
]);

const VALID_RUN_AS_MODES: ReadonlySet<string> = new Set<TriggerRunAsMode>([
  'actor',
  'user',
  'none',
]);

const VALIDATION_ADMIN_ACTOR: RequestActor = {
  userId: null,
  isAdmin: true,
  roleIds: [],
  userKind: null,
};

const SYSTEM_AUTOMATIONS_COLUMNS = new Map<string, ColumnSchema>([
  [
    'id',
    {
      name: 'id',
      dataType: 'uuid',
      udtName: 'uuid',
      jsonType: 'string',
      isNullable: false,
      hasDefault: true,
      isPrimaryKey: true,
      isEnum: false,
      isLargeInteger: false,
    },
  ],
  [
    'slug',
    {
      name: 'slug',
      dataType: 'text',
      udtName: 'text',
      jsonType: 'string',
      isNullable: true,
      hasDefault: false,
      isPrimaryKey: false,
      isEnum: false,
      isLargeInteger: false,
    },
  ],
  [
    'name',
    {
      name: 'name',
      dataType: 'text',
      udtName: 'text',
      jsonType: 'string',
      isNullable: false,
      hasDefault: false,
      isPrimaryKey: false,
      isEnum: false,
      isLargeInteger: false,
    },
  ],
]);

const SYSTEM_AUTOMATIONS_VIRTUAL_TABLE: TableSchema = {
  name: 'system_automations',
  schemaName: 'public',
  routePath: '/system/automations',
  routeSlug: 'automations',
  isSystem: true,
  isView: false,
  isInternal: false,
  primaryKey: ['id'],
  columns: SYSTEM_AUTOMATIONS_COLUMNS,
  foreignKeys: [],
  relations: new Map(),
};

interface ActiveUserRecord {
  id: string;
  is_admin: boolean;
  status: string;
  kind: 'human' | 'ai';
}

interface WorkerRuntimeState {
  isStarted: boolean;
  isStopping: boolean;
  pollTimer: ReturnType<typeof setTimeout> | null;
  isBackgroundTickRunning: boolean;
  hasPendingWake: boolean;
  pendingDataWakeSignals: number;
}

interface RawTriggerDbRow extends Omit<
  SystemTriggerRow,
  'filter' | 'token_ttl_seconds' | 'max_attempts' | 'timeout_ms'
> {
  filter: unknown;
  token_ttl_seconds: number | string;
  max_attempts: number | string;
  timeout_ms: number | string;
}

interface RawJobDbRow {
  id: string;
  trigger_id: string;
  status: string;
  event_type: OutboundEventType;
  actor_user_id: string | null;
  target_user_id: string | null;
  trigger_depth: number | string;
  trigger_chain: string[] | null;
  payload: unknown;
  response_body: unknown;
  attempts: number | string;
  max_attempts: number | string;
  next_run_at: Date | string;
  locked_at: Date | string | null;
  last_status_code: number | string | null;
  last_error: string | null;
  completed_at: Date | string | null;
  created_at: Date | string;
}

export function createTriggerService(deps: TriggerServiceDependencies): TriggerService {
  const schema = deps.config.databaseSchema;
  const fetchFn: typeof fetch =
    deps.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const lookupHost: (hostname: string) => Promise<string[]> =
    deps.lookupImpl ??
    (async (hostname: string) => {
      const results = await dnsLookup(hostname, { all: true });
      return results.map((entry) => entry.address);
    });
  const getNow = deps.now ?? (() => new Date());

  /**
   * Delivery-time SSRF guard: re-check the target just before the request goes
   * out. For a hostname, resolve it and block if any resolved IP is internal —
   * this closes DNS rebinding, where a name passes write-time validation but
   * later resolves to a private address. Skipped when private targets are allowed.
   */
  const assertTargetResolvesPublic = async (rawUrl: string): Promise<void> => {
    if (deps.config.triggersAllowPrivateTargets) {
      return;
    }
    let host: string;
    try {
      host = new URL(rawUrl).hostname.replace(/^\[/, '').replace(/\]$/, '');
    } catch {
      return; // validateTargetUrl already rejects malformed URLs
    }
    if (isIP(host) !== 0) {
      if (isBlockedIpAddress(host)) {
        throw new AppError(
          'UPSTREAM_ERROR',
          'Trigger target_url resolves to an internal address',
          { field: 'target_url' },
        );
      }
      return;
    }
    let addresses: string[];
    try {
      addresses = await lookupHost(host);
    } catch {
      throw new AppError(
        'UPSTREAM_ERROR',
        'Trigger target_url host could not be resolved',
        { field: 'target_url' },
      );
    }
    for (const address of addresses) {
      if (isBlockedIpAddress(address)) {
        throw new AppError(
          'UPSTREAM_ERROR',
          'Trigger target_url resolves to an internal address',
          { field: 'target_url' },
        );
      }
    }
  };

  const pollIntervalMs = Math.max(50, deps.config.triggersPollIntervalMs || 1000);
  const maxConcurrency = Math.max(1, deps.config.triggersConcurrency || 5);
  const staleLockMs = Math.max(1000, deps.config.triggersStaleLockMs || 60_000);
  const maxChainDepth = Math.max(0, deps.config.triggersMaxChainDepth);
  const maxNestingDepth = deps.config.maxNestingDepth ?? DEFAULT_MAX_NESTING_DEPTH;

  const workerState: WorkerRuntimeState = {
    isStarted: false,
    isStopping: false,
    pollTimer: null,
    isBackgroundTickRunning: false,
    hasPendingWake: false,
    pendingDataWakeSignals: 0,
  };

  const inFlightDeliveries = new Set<Promise<void>>();
  const activeTickPromises = new Set<Promise<void>>();

  const reportBackgroundError = (err: unknown): void => {
    if (deps.onError) {
      deps.onError(err);
    }
  };

  const validateTriggerWritePayload = async (
    trx: KyselyExecutor,
    mode: 'create' | 'update',
    payload: Record<string, unknown>,
    existingTrigger?: Partial<SystemTriggerRow> | Record<string, unknown> | null,
  ): Promise<void> => {
    const prev = existingTrigger ?? null;

    const rawName = payload.name !== undefined ? payload.name : prev?.name;
    if (typeof rawName !== 'string' || rawName.trim().length === 0) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Trigger "name" must be a non-empty string',
        { field: 'name' },
      );
    }

    const rawSlug = payload.slug !== undefined ? payload.slug : (prev?.slug ?? null);
    if (rawSlug !== null) {
      if (
        typeof rawSlug !== 'string' ||
        rawSlug.length < 1 ||
        rawSlug.length > MAX_SLUG_LENGTH ||
        !SLUG_PATTERN.test(rawSlug) ||
        UUID_PATTERN.test(rawSlug)
      ) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Trigger "slug" must be 1–64 lowercase alphanumeric characters or single hyphens, and cannot be a UUID',
          { field: 'slug' },
        );
      }
    }

    const rawTargetUrl =
      payload.target_url !== undefined ? payload.target_url : prev?.target_url;
    validateTargetUrl(rawTargetUrl, {
      allowEnvRef: true,
      allowPrivateTargets: deps.config.triggersAllowPrivateTargets,
    });

    if (mode === 'create') {
      validateSecretBytes(payload.signing_secret, 'signing_secret');
    } else if (payload.signing_secret !== undefined) {
      validateSecretBytes(payload.signing_secret, 'signing_secret');
    }

    if (payload.webhook_secret !== undefined && payload.webhook_secret !== null) {
      validateSecretBytes(payload.webhook_secret, 'webhook_secret');
    }

    if (
      payload.webhook_secret_env !== undefined &&
      payload.webhook_secret_env !== null &&
      (typeof payload.webhook_secret_env !== 'string' ||
        !isEnvRef(payload.webhook_secret_env))
    ) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Trigger "webhook_secret_env" must be a valid $ENV.VAR_NAME reference or null',
        { field: 'webhook_secret_env' },
      );
    }

    const rawKind = payload.kind !== undefined ? payload.kind : prev?.kind;
    if (typeof rawKind !== 'string' || !VALID_TRIGGER_KINDS.has(rawKind)) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Trigger "kind" must be one of "data", "auth", "schedule", or "endpoint"',
        { field: 'kind' },
      );
    }
    const effectiveKind = rawKind as TriggerKind;

    const rawRunAs =
      payload.run_as !== undefined ? payload.run_as : (prev?.run_as ?? 'actor');
    if (typeof rawRunAs !== 'string' || !VALID_RUN_AS_MODES.has(rawRunAs)) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Trigger "run_as" must be one of "actor", "user", or "none"',
        { field: 'run_as' },
      );
    }
    const effectiveRunAs = rawRunAs as TriggerRunAsMode;

    const rawRunAsUserId =
      payload.run_as_user_id !== undefined
        ? payload.run_as_user_id
        : (prev?.run_as_user_id ?? null);

    const rawRunAsUserEnv =
      payload.run_as_user_env !== undefined
        ? payload.run_as_user_env
        : (prev?.run_as_user_env ?? null);

    if (
      rawRunAsUserEnv !== null &&
      (typeof rawRunAsUserEnv !== 'string' || !isEnvRef(rawRunAsUserEnv))
    ) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Trigger "run_as_user_env" must be a valid $ENV.VAR_NAME reference or null',
        { field: 'run_as_user_env' },
      );
    }

    const rawEnabled =
      payload.enabled !== undefined ? payload.enabled : (prev?.enabled ?? true);
    if (typeof rawEnabled !== 'boolean') {
      throw new AppError('VALIDATION_ERROR', 'Trigger "enabled" must be a boolean', {
        field: 'enabled',
      });
    }

    const rawTokenTtl =
      payload.token_ttl_seconds !== undefined
        ? payload.token_ttl_seconds
        : (prev?.token_ttl_seconds ?? DEFAULT_TOKEN_TTL_SEC);
    assertBoundedInteger(
      rawTokenTtl,
      'token_ttl_seconds',
      MIN_TOKEN_TTL_SEC,
      MAX_TOKEN_TTL_SEC,
    );

    const rawMaxAttempts =
      payload.max_attempts !== undefined
        ? payload.max_attempts
        : (prev?.max_attempts ?? DEFAULT_MAX_ATTEMPTS);
    assertBoundedInteger(
      rawMaxAttempts,
      'max_attempts',
      MIN_MAX_ATTEMPTS,
      MAX_MAX_ATTEMPTS,
    );

    const rawTimeoutMs =
      payload.timeout_ms !== undefined
        ? payload.timeout_ms
        : (prev?.timeout_ms ?? DEFAULT_TIMEOUT_MS);
    assertBoundedInteger(rawTimeoutMs, 'timeout_ms', MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);

    const rawEndpointAuth =
      payload.endpoint_auth !== undefined
        ? payload.endpoint_auth
        : (prev?.endpoint_auth ?? 'policy');
    if (
      typeof rawEndpointAuth !== 'string' ||
      !VALID_ENDPOINT_AUTH_MODES.has(rawEndpointAuth)
    ) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Trigger "endpoint_auth" must be one of "public", "authenticated", "policy", or "secret"',
        { field: 'endpoint_auth' },
      );
    }
    const effectiveEndpointAuth = rawEndpointAuth as EndpointAuthMode;

    const rawEndpointMode =
      payload.endpoint_mode !== undefined
        ? payload.endpoint_mode
        : (prev?.endpoint_mode ?? 'async');
    if (
      typeof rawEndpointMode !== 'string' ||
      !VALID_ENDPOINT_MODES.has(rawEndpointMode)
    ) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Trigger "endpoint_mode" must be "async" or "sync"',
        { field: 'endpoint_mode' },
      );
    }

    if (effectiveRunAs === 'user') {
      const hasValidRunAsUserEnv =
        typeof rawRunAsUserEnv === 'string' && isEnvRef(rawRunAsUserEnv);

      if (!hasValidRunAsUserEnv) {
        if (typeof rawRunAsUserId !== 'string' || !UUID_PATTERN.test(rawRunAsUserId)) {
          throw new AppError(
            'VALIDATION_ERROR',
            'Trigger with run_as="user" requires a valid UUID in "run_as_user_id" or a valid $ENV.VAR_NAME in "run_as_user_env"',
            { field: 'run_as_user_id' },
          );
        }

        const isPureDisableOfUnchangedUser =
          mode === 'update' &&
          !rawEnabled &&
          prev !== null &&
          prev.enabled === true &&
          prev.run_as === 'user' &&
          prev.run_as_user_id === rawRunAsUserId;

        if (!isPureDisableOfUnchangedUser) {
          const activeUser = await lookupActiveUser(trx, schema, rawRunAsUserId);
          if (!activeUser) {
            throw new AppError(
              'VALIDATION_ERROR',
              'Trigger "run_as_user_id" must reference an existing active user in system_users',
              { field: 'run_as_user_id' },
            );
          }
        }
      }
    }

    if (effectiveKind === 'data') {
      const rawTableName =
        payload.table_name !== undefined
          ? payload.table_name
          : (prev?.table_name ?? null);
      if (typeof rawTableName !== 'string' || rawTableName.trim().length === 0) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Data triggers require a non-empty "table_name"',
          { field: 'table_name' },
        );
      }

      const rawActions =
        payload.actions !== undefined ? payload.actions : (prev?.actions ?? null);
      assertValidActionsArray(rawActions, VALID_DATA_ACTIONS, 'data');

      const rawFilter =
        payload.filter !== undefined ? payload.filter : (prev?.filter ?? null);
      const rawWatchColumns =
        payload.watch_columns !== undefined
          ? payload.watch_columns
          : (prev?.watch_columns ?? null);

      const isDisablingUnchangedDataTarget =
        mode === 'update' &&
        !rawEnabled &&
        prev !== null &&
        prev.kind === 'data' &&
        prev.table_name === rawTableName &&
        areJsonValuesEqual(prev.filter ?? null, rawFilter) &&
        areJsonValuesEqual(prev.watch_columns ?? null, rawWatchColumns);

      const schemaRegistry = deps.getSchemaRegistry();
      const targetTable = schemaRegistry.tables.get(rawTableName);
      const isValidWritableTarget =
        targetTable !== undefined &&
        !targetTable.isView &&
        !targetTable.isInternal &&
        targetTable.name !== 'system_jobs';

      if (!isValidWritableTarget) {
        if (!isDisablingUnchangedDataTarget) {
          throw new AppError(
            'VALIDATION_ERROR',
            `Trigger "table_name" "${rawTableName}" must reference an exposed writable table (views, internal tables, and system_jobs are not allowed)`,
            { field: 'table_name', table: rawTableName },
          );
        }
      } else {
        if (rawFilter !== null) {
          if (typeof rawFilter !== 'object' || Array.isArray(rawFilter)) {
            throw new AppError(
              'VALIDATION_ERROR',
              'Trigger "filter" must be a JSON filter object or null',
              { field: 'filter' },
            );
          }

          let parsedFilter;
          try {
            parsedFilter = parseFilterInput(rawFilter);
          } catch (err) {
            const reason =
              err instanceof FilterParseError ? err.message : 'Malformed filter object';
            throw new AppError(
              'VALIDATION_ERROR',
              `Invalid trigger "filter": ${reason}`,
              {
                field: 'filter',
              },
            );
          }

          if (parsedFilter !== null && !isDisablingUnchangedDataTarget) {
            try {
              await compileFilterToSql(parsedFilter, targetTable, {
                schemaRegistry,
                accessGate: deps.accessGate,
                actor: VALIDATION_ADMIN_ACTOR,
                executor: trx,
                alias: '__root',
                depth: 0,
                maxDepth: maxNestingDepth,
                enforceFieldVisibility: true,
                now: getNow(),
              });
            } catch (err) {
              const detail =
                err instanceof Error ? err.message : 'Filter failed table validation';
              throw new AppError(
                'VALIDATION_ERROR',
                `Invalid trigger "filter" for table "${targetTable.name}": ${detail}`,
                { field: 'filter', table: targetTable.name },
              );
            }
          }
        }

        if (rawWatchColumns !== null) {
          if (!Array.isArray(rawWatchColumns) || rawWatchColumns.length === 0) {
            throw new AppError(
              'VALIDATION_ERROR',
              'Trigger "watch_columns" must be a non-empty array of column names when provided',
              { field: 'watch_columns' },
            );
          }
          if (!isDisablingUnchangedDataTarget) {
            for (const colName of rawWatchColumns) {
              if (
                typeof colName !== 'string' ||
                colName.length === 0 ||
                !targetTable.columns.has(colName) ||
                isConcealedTriggerColumn(targetTable.name, colName)
              ) {
                throw new AppError(
                  'VALIDATION_ERROR',
                  `Invalid column "${String(colName)}" in "watch_columns" for table "${targetTable.name}"`,
                  { field: 'watch_columns', column: String(colName) },
                );
              }
            }
          }
        }
      }
    } else if (effectiveKind === 'auth') {
      const rawActions =
        payload.actions !== undefined ? payload.actions : (prev?.actions ?? null);
      assertValidActionsArray(rawActions, VALID_AUTH_ACTIONS, 'auth');
    } else if (effectiveKind === 'schedule') {
      if (effectiveRunAs === 'actor') {
        throw new AppError(
          'VALIDATION_ERROR',
          'Schedule triggers cannot use run_as="actor"; set run_as to "user" or "none"',
          { field: 'run_as' },
        );
      }

      const rawCron = payload.cron !== undefined ? payload.cron : (prev?.cron ?? null);
      if (typeof rawCron !== 'string' || rawCron.trim().length === 0) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Schedule triggers require a 5-field UTC "cron" expression',
          { field: 'cron' },
        );
      }
      try {
        parseCronExpression(rawCron);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Invalid cron expression';
        throw new AppError('VALIDATION_ERROR', message, { field: 'cron' });
      }
    } else {
      if (effectiveEndpointAuth === 'secret') {
        const hasProvidedPlainSecret =
          typeof payload.webhook_secret === 'string' &&
          (isEnvRef(payload.webhook_secret) ||
            (payload.webhook_secret.trim().length > 0 &&
              Buffer.byteLength(payload.webhook_secret, 'utf8') >= MIN_SECRET_BYTES));
        const hasPayloadSecretHash =
          typeof payload.webhook_secret_hash === 'string' &&
          payload.webhook_secret_hash.length > 0;
        const hasPayloadSecretEnv =
          typeof payload.webhook_secret_env === 'string' &&
          isEnvRef(payload.webhook_secret_env);
        const explicitlyClearedSecret =
          payload.webhook_secret === null ||
          payload.webhook_secret === '' ||
          ((payload.webhook_secret_hash === null || payload.webhook_secret_hash === '') &&
            (payload.webhook_secret_env === null ||
              payload.webhook_secret_env === '' ||
              payload.webhook_secret_env === undefined));
        const hasExistingSecretHash =
          mode === 'update' &&
          !explicitlyClearedSecret &&
          ((typeof prev?.webhook_secret_hash === 'string' &&
            prev.webhook_secret_hash.length > 0) ||
            (typeof prev?.webhook_secret_env === 'string' &&
              isEnvRef(prev.webhook_secret_env)));

        if (
          !hasProvidedPlainSecret &&
          !hasPayloadSecretHash &&
          !hasPayloadSecretEnv &&
          !hasExistingSecretHash
        ) {
          throw new AppError(
            'VALIDATION_ERROR',
            'Endpoint triggers with endpoint_auth="secret" require a "webhook_secret" of at least 8 bytes or an $ENV.VAR_NAME reference',
            { field: 'webhook_secret' },
          );
        }
      }
    }
  };

  // Authorization gate: a trigger that runs "as a user" mints a login token for
  // that user at delivery time. Only admins may point run_as at someone else —
  // otherwise anyone with trigger-edit could impersonate an admin. Non-admins may
  // still run a trigger as themselves (explicit own user id), or use actor/none.
  const assertRunAsImpersonationAllowed = (
    row: SystemTriggerRow,
    actor: RequestActor,
  ): void => {
    if (row.run_as !== 'user') {
      return;
    }
    if (actor.isAdmin) {
      return;
    }
    const usesEnvRef =
      typeof row.run_as_user_env === 'string' && row.run_as_user_env.length > 0;
    const selfId = actor.userId ?? null;
    const targetId = row.run_as_user_id ?? null;
    if (!usesEnvRef && selfId !== null && targetId === selfId) {
      return;
    }
    throw new AppError(
      'FORBIDDEN',
      'Only admins can set a trigger to run as another user; non-admins may only run a trigger as themselves',
      { table: 'system_triggers', field: 'run_as_user_id' },
    );
  };

  const handleBeforeCommit = async (
    trx: KyselyExecutor,
    events: WriteLifecycleEvent[],
  ): Promise<void> => {
    if (!deps.config.enableSystemTables || events.length === 0) {
      return;
    }

    const triggerValidations = new Map<
      string,
      {
        mode: 'create' | 'update';
        previousRecord: Record<string, unknown> | null;
        actor: RequestActor;
      }
    >();

    for (const event of events) {
      if (
        event.table === 'system_triggers' &&
        (event.action === 'create' || event.action === 'update')
      ) {
        const id = event.record.id;
        if (typeof id === 'string' && UUID_PATTERN.test(id)) {
          const existingEntry = triggerValidations.get(id);
          if (!existingEntry) {
            triggerValidations.set(id, {
              mode: event.action,
              previousRecord: event.previousRecord ?? null,
              actor: event.actor,
            });
          }
        }
      }
    }

    if (triggerValidations.size > 0) {
      const ids = Array.from(triggerValidations.keys());
      const rowsResult = await sql<RawTriggerDbRow>`
        SELECT *
        FROM ${sql.id(schema, 'system_triggers')}
        WHERE id IN (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
      `.execute(trx);

      const rowById = new Map<string, SystemTriggerRow>();
      for (const row of rowsResult.rows) {
        rowById.set(row.id, normalizeTriggerRow(row));
      }

      for (const [id, meta] of triggerValidations.entries()) {
        const savedRow = rowById.get(id);
        if (!savedRow) {
          continue;
        }
        assertRunAsImpersonationAllowed(savedRow, meta.actor);
        await validateTriggerWritePayload(
          trx,
          meta.mode,
          savedRow as unknown as Record<string, unknown>,
          meta.previousRecord ?? savedRow,
        );
      }
    }

    const candidateEvents: WriteLifecycleEvent[] = [];
    const touchedTableSet = new Set<string>();

    for (const event of events) {
      if (event.table === 'system_jobs') {
        continue;
      }
      const depth = event.actor.triggerDepth ?? 0;
      if (depth >= maxChainDepth) {
        continue;
      }
      candidateEvents.push(event);
      touchedTableSet.add(event.table);
    }

    if (touchedTableSet.size === 0) {
      return;
    }

    const touchedTables = Array.from(touchedTableSet);
    const triggersResult = await sql<RawTriggerDbRow>`
      SELECT *
      FROM ${sql.id(schema, 'system_triggers')}
      WHERE enabled = true
        AND kind = 'data'
        AND table_name IN (${sql.join(
          touchedTables.map((tableName) => sql`${tableName}`),
          sql`, `,
        )})
      ORDER BY created_at ASC, id ASC
    `.execute(trx);

    if (triggersResult.rows.length === 0) {
      return;
    }

    const triggersByTable = new Map<string, SystemTriggerRow[]>();
    for (const rawTrigger of triggersResult.rows) {
      const trigger = normalizeTriggerRow(rawTrigger);
      if (!trigger.table_name) {
        continue;
      }
      const list = triggersByTable.get(trigger.table_name);
      if (list) {
        list.push(trigger);
      } else {
        triggersByTable.set(trigger.table_name, [trigger]);
      }
    }

    const activeUserCache = new Map<string, ActiveUserRecord | null>();
    const getCachedActiveUser = async (
      userId: string,
    ): Promise<ActiveUserRecord | null> => {
      if (activeUserCache.has(userId)) {
        return activeUserCache.get(userId) ?? null;
      }
      const found = await lookupActiveUser(trx, schema, userId);
      activeUserCache.set(userId, found);
      return found;
    };

    const schemaRegistry = deps.getSchemaRegistry();
    const now = getNow();
    let enqueuedCount = 0;

    for (const event of candidateEvents) {
      const matchingTriggers = triggersByTable.get(event.table);
      if (!matchingTriggers || matchingTriggers.length === 0) {
        continue;
      }

      const tableSchema = schemaRegistry.tables.get(event.table);
      if (!tableSchema) {
        continue;
      }

      const currentDepth = event.actor.triggerDepth ?? 0;
      const currentChain = event.actor.triggerChainIds ?? [];
      if (currentDepth >= maxChainDepth) {
        continue;
      }

      for (const trigger of matchingTriggers) {
        if (!Array.isArray(trigger.actions) || !trigger.actions.includes(event.action)) {
          continue;
        }

        if (currentChain.includes(trigger.id)) {
          continue;
        }

        if (
          event.action === 'update' &&
          Array.isArray(trigger.watch_columns) &&
          trigger.watch_columns.length > 0 &&
          event.previousRecord
        ) {
          const prevRec = event.previousRecord;
          const hasChangedWatchedColumn = trigger.watch_columns.some(
            (colName) => !areJsonValuesEqual(prevRec[colName], event.record[colName]),
          );
          if (!hasChangedWatchedColumn) {
            continue;
          }
        }

        let targetActor: RequestActor;
        let targetUserId: string | null;

        if (trigger.run_as === 'actor') {
          targetActor = event.actor;
          targetUserId = event.actor.userId ?? null;
        } else if (trigger.run_as === 'user') {
          const runAsUserId = resolveTriggerRunAsUserId(trigger);
          if (!runAsUserId) {
            continue;
          }
          const botUser = await getCachedActiveUser(runAsUserId);
          if (!botUser) {
            continue;
          }
          targetActor = {
            userId: botUser.id,
            isAdmin: botUser.is_admin,
            roleIds: [],
            userKind: botUser.kind,
          };
          targetUserId = botUser.id;
        } else {
          targetActor = createAnonymousActor();
          targetUserId = null;
        }

        let parsedFilter = null;
        if (trigger.filter !== null) {
          try {
            parsedFilter = parseFilterInput(trigger.filter);
          } catch {
            continue;
          }
        }

        const projectedRecord = await projectRowForTrigger({
          tableSchema,
          row: event.record,
          runAs: trigger.run_as,
          targetActor,
          triggerFilter: parsedFilter,
          useSnapshot: event.action === 'delete',
          accessGate: deps.accessGate,
          schemaRegistry,
          dbClient: deps.dbClient,
          executor: trx,
          maxNestingDepth,
          now,
        });

        if (projectedRecord === null) {
          continue;
        }

        let projectedPreviousRecord: Record<string, unknown> | null = null;
        if (event.action === 'update' && event.previousRecord) {
          projectedPreviousRecord = await projectRowForTrigger({
            tableSchema,
            row: event.previousRecord,
            runAs: trigger.run_as,
            targetActor,
            triggerFilter: null,
            useSnapshot: true,
            accessGate: deps.accessGate,
            schemaRegistry,
            dbClient: deps.dbClient,
            executor: trx,
            maxNestingDepth,
            now,
          });
        }

        const eventType = `data.${event.action}` as OutboundEventType;
        const nextDepth = currentDepth + 1;
        const nextChain = [...currentChain, trigger.id];
        const jobPayload: Record<string, unknown> = {
          table: event.table,
          action: event.action,
          record: projectedRecord,
          previous_record: projectedPreviousRecord,
        };

        await insertPendingJobInTransaction(trx, schema, {
          triggerId: trigger.id,
          eventType,
          actorUserId: event.actor.userId ?? null,
          targetUserId,
          triggerDepth: nextDepth,
          triggerChain: nextChain,
          payload: jobPayload,
          maxAttempts: trigger.max_attempts,
          nowIso: now.toISOString(),
        });

        enqueuedCount += 1;
      }
    }

    if (enqueuedCount > 0) {
      workerState.pendingDataWakeSignals += 1;
    }
  };

  const handleAfterWrite = (events: WriteLifecycleEvent[]): void => {
    if (!deps.config.enableSystemTables || events.length === 0) {
      return;
    }
    if (workerState.pendingDataWakeSignals > 0) {
      workerState.pendingDataWakeSignals = Math.max(
        0,
        workerState.pendingDataWakeSignals - 1,
      );
      wake();
    }
  };

  const handleAuthEventInTransaction = async (
    trx: KyselyExecutor,
    event: AuthTriggerEvent,
  ): Promise<void> => {
    if (!deps.config.enableSystemTables) {
      return;
    }

    const triggersResult = await sql<RawTriggerDbRow>`
      SELECT *
      FROM ${sql.id(schema, 'system_triggers')}
      WHERE enabled = true
        AND kind = 'auth'
      ORDER BY created_at ASC, id ASC
    `.execute(trx);

    if (triggersResult.rows.length === 0) {
      return;
    }

    const activeUserCache = new Map<string, ActiveUserRecord | null>();
    const eventType = `auth.${event.action}` as OutboundEventType;
    const nowIso = getNow().toISOString();

    for (const rawTrigger of triggersResult.rows) {
      const trigger = normalizeTriggerRow(rawTrigger);
      if (!Array.isArray(trigger.actions) || !trigger.actions.includes(event.action)) {
        continue;
      }

      let targetUserId: string | null = null;
      if (trigger.run_as === 'actor') {
        targetUserId = event.userId;
      } else if (trigger.run_as === 'user') {
        const runAsUserId = resolveTriggerRunAsUserId(trigger);
        if (!runAsUserId) {
          continue;
        }
        let botUser = activeUserCache.get(runAsUserId);
        if (botUser === undefined) {
          botUser = await lookupActiveUser(trx, schema, runAsUserId);
          activeUserCache.set(runAsUserId, botUser);
        }
        if (!botUser) {
          continue;
        }
        targetUserId = botUser.id;
      }

      await insertPendingJobInTransaction(trx, schema, {
        triggerId: trigger.id,
        eventType,
        actorUserId: event.userId,
        targetUserId,
        triggerDepth: 1,
        triggerChain: [trigger.id],
        payload: {
          action: event.action,
          user_id: event.userId,
        },
        maxAttempts: trigger.max_attempts,
        nowIso,
      });
    }
  };

  const handleAfterAuthCommit = (_event?: AuthTriggerEvent): void => {
    wake();
  };

  const invokeAutomation = async (
    input: InvokeAutomationInput,
  ): Promise<InvokeAutomationResult> => {
    if (!deps.config.enableSystemTables) {
      throw new AppError('NOT_FOUND');
    }

    const idOrSlug = typeof input.idOrSlug === 'string' ? input.idOrSlug.trim() : '';
    if (idOrSlug.length === 0) {
      throw new AppError('NOT_FOUND');
    }

    const triggerLookup = await deps.dbClient.withTimeout(async (trx) => {
      if (UUID_PATTERN.test(idOrSlug)) {
        const byId = await sql<RawTriggerDbRow>`
          SELECT *
          FROM ${sql.id(schema, 'system_triggers')}
          WHERE kind = 'endpoint'
            AND enabled = true
            AND id = ${idOrSlug}::uuid
          LIMIT 1
        `.execute(trx);
        return byId.rows[0] ? normalizeTriggerRow(byId.rows[0]) : null;
      }

      const bySlug = await sql<RawTriggerDbRow>`
        SELECT *
        FROM ${sql.id(schema, 'system_triggers')}
        WHERE kind = 'endpoint'
          AND enabled = true
          AND slug = ${idOrSlug}
        LIMIT 1
      `.execute(trx);
      return bySlug.rows[0] ? normalizeTriggerRow(bySlug.rows[0]) : null;
    });

    if (!triggerLookup) {
      throw new AppError('NOT_FOUND');
    }

    const now = getNow();
    await authorizeEndpointTriggerCall(triggerLookup, input, deps, now);

    const currentDepth = input.actor.triggerDepth ?? 0;
    const currentChain = input.actor.triggerChainIds ?? [];

    if (currentDepth >= maxChainDepth) {
      throw new AppError(
        'CONFLICT',
        `Maximum trigger chain depth (${maxChainDepth}) reached; nested automation call blocked`,
        { maxChainDepth, currentDepth },
      );
    }

    if (currentChain.includes(triggerLookup.id)) {
      throw new AppError(
        'CONFLICT',
        `Automation "${triggerLookup.name}" is already in the active trigger chain`,
        { triggerId: triggerLookup.id },
      );
    }

    let resolvedTargetUserId: string | null = null;
    if (triggerLookup.run_as === 'actor') {
      resolvedTargetUserId = input.actor.userId ?? null;
    } else if (triggerLookup.run_as === 'user') {
      resolvedTargetUserId = resolveTriggerRunAsUserId(triggerLookup);
    }

    const nextDepth = currentDepth + 1;
    const nextChain = [...currentChain, triggerLookup.id];
    const normalizedPayload: Record<string, unknown> = {
      body: normalizeJsonPayloadValue(input.body ?? {}),
      query: normalizeJsonQueryObject(input.query),
    };

    if (triggerLookup.endpoint_mode === 'async') {
      const createdJob = await deps.dbClient.withTimeout(async (trx) => {
        if (triggerLookup.run_as === 'user') {
          if (!resolvedTargetUserId) {
            return insertFailedJobInTransaction(trx, schema, {
              triggerId: triggerLookup.id,
              eventType: 'endpoint.invoke',
              actorUserId: input.actor.userId ?? null,
              targetUserId: null,
              triggerDepth: nextDepth,
              triggerChain: nextChain,
              payload: normalizedPayload,
              maxAttempts: triggerLookup.max_attempts,
              lastError: 'Target user is missing or inactive',
              nowIso: now.toISOString(),
            });
          }
          const botUser = await lookupActiveUser(trx, schema, resolvedTargetUserId);
          if (!botUser) {
            return insertFailedJobInTransaction(trx, schema, {
              triggerId: triggerLookup.id,
              eventType: 'endpoint.invoke',
              actorUserId: input.actor.userId ?? null,
              targetUserId: null,
              triggerDepth: nextDepth,
              triggerChain: nextChain,
              payload: normalizedPayload,
              maxAttempts: triggerLookup.max_attempts,
              lastError: 'Target user is missing or inactive',
              nowIso: now.toISOString(),
            });
          }
        }

        const inserted = await insertPendingJobInTransaction(trx, schema, {
          triggerId: triggerLookup.id,
          eventType: 'endpoint.invoke',
          actorUserId: input.actor.userId ?? null,
          targetUserId: resolvedTargetUserId,
          triggerDepth: nextDepth,
          triggerChain: nextChain,
          payload: normalizedPayload,
          maxAttempts: triggerLookup.max_attempts,
          nowIso: now.toISOString(),
        });
        return { id: inserted.id, failedImmediately: false };
      });

      if (!createdJob.failedImmediately) {
        wake();
      }

      return {
        httpStatus: 202,
        data: {
          job_id: createdJob.id,
          status: 'pending',
        },
      };
    }

    // endpoint_mode === 'sync'
    const syncInit = await deps.dbClient.withTimeout(async (trx) => {
      let targetActive = true;
      if (triggerLookup.run_as === 'user') {
        if (!resolvedTargetUserId) {
          targetActive = false;
        } else {
          const activeBot = await lookupActiveUser(trx, schema, resolvedTargetUserId);
          targetActive = activeBot !== null;
        }
      } else if (triggerLookup.run_as === 'actor' && resolvedTargetUserId !== null) {
        const activeActor = await lookupActiveUser(trx, schema, resolvedTargetUserId);
        targetActive = activeActor !== null;
      }

      let actorKind: 'human' | 'ai' | null = input.actor.userKind ?? null;
      if (actorKind === null && input.actor.userId) {
        const actorLookup = await lookupActiveUser(trx, schema, input.actor.userId);
        actorKind = actorLookup?.kind ?? null;
      }

      const nowIso = now.toISOString();
      if (!targetActive) {
        const failed = await insertFailedJobInTransaction(trx, schema, {
          triggerId: triggerLookup.id,
          eventType: 'endpoint.invoke',
          actorUserId: input.actor.userId ?? null,
          targetUserId: null,
          triggerDepth: nextDepth,
          triggerChain: nextChain,
          payload: normalizedPayload,
          maxAttempts: triggerLookup.max_attempts,
          lastError: 'Target user is missing or inactive',
          nowIso,
        });
        return {
          jobId: failed.id,
          createdAtIso: nowIso,
          actorKind,
          targetActive: false,
        };
      }

      const res = await sql<{ id: string; created_at: string }>`
        INSERT INTO ${sql.id(schema, 'system_jobs')} (
          trigger_id,
          status,
          event_type,
          actor_user_id,
          target_user_id,
          trigger_depth,
          trigger_chain,
          payload,
          attempts,
          max_attempts,
          next_run_at,
          locked_at
        )
        VALUES (
          ${triggerLookup.id}::uuid,
          'running',
          'endpoint.invoke',
          ${input.actor.userId ?? null},
          ${resolvedTargetUserId},
          ${nextDepth},
          ${buildTextArraySql(nextChain)},
          ${JSON.stringify(normalizedPayload)}::jsonb,
          0,
          ${triggerLookup.max_attempts},
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
        RETURNING id, created_at
      `.execute(trx);

      const insertedRow = res.rows[0];
      if (!insertedRow) {
        throw new AppError('INTERNAL_ERROR', 'Failed to create sync automation job');
      }

      return {
        jobId: insertedRow.id,
        createdAtIso: normalizeTimestampString(insertedRow.created_at, now),
        actorKind,
        targetActive: true,
      };
    });

    if (!syncInit.targetActive) {
      throw new AppError(
        'UPSTREAM_ERROR',
        'Target user for automation is missing or inactive',
        { job_id: syncInit.jobId },
      );
    }

    const nowSeconds = Math.floor(now.getTime() / 1000);
    const authBlock = buildCallbackAuthBlock({
      config: deps.config,
      targetUserId: triggerLookup.run_as === 'none' ? null : resolvedTargetUserId,
      tokenTtlSec: triggerLookup.token_ttl_seconds,
      nowSeconds,
      triggerDepth: nextDepth,
      triggerChain: nextChain,
    });

    const envelope: OutboundTriggerEnvelope = {
      id: syncInit.jobId,
      event: 'endpoint.invoke',
      occurred_at: syncInit.createdAtIso,
      trigger: {
        id: triggerLookup.id,
        name: triggerLookup.name,
        slug: triggerLookup.slug,
        kind: triggerLookup.kind,
      },
      actor: {
        id: input.actor.userId ?? null,
        kind: input.actor.userId ? syncInit.actorKind : null,
      },
      auth: authBlock,
      data: normalizedPayload,
    };

    const rawBody = JSON.stringify(envelope);

    let resolvedTargetUrl: string;
    let resolvedSigningSecret: string;
    try {
      resolvedTargetUrl = resolveEnvRef(triggerLookup.target_url).resolved;
      validateTargetUrl(resolvedTargetUrl, {
        allowEnvRef: false,
        allowPrivateTargets: deps.config.triggersAllowPrivateTargets,
      });
      await assertTargetResolvesPublic(resolvedTargetUrl);
      resolvedSigningSecret = resolveEnvRef(triggerLookup.signing_secret).resolved;
    } catch (err) {
      const configMsg = truncateErrorMessage(
        err instanceof Error && err.message.length > 0
          ? err.message
          : 'Failed to resolve trigger environment configuration',
      );
      await finalizeSyncJobOutcome(deps, schema, {
        jobId: syncInit.jobId,
        status: 'failed',
        statusCode: null,
        lastError: configMsg,
        responseBody: null,
        completedIso: getNow().toISOString(),
      });
      throw new AppError('UPSTREAM_ERROR', configMsg, { job_id: syncInit.jobId });
    }

    const signedHeaders = buildSignedWebhookHeaders({
      jobId: syncInit.jobId,
      eventType: 'endpoint.invoke',
      rawBody,
      signingSecret: resolvedSigningSecret,
      timestampSeconds: nowSeconds,
    });

    const effectiveTimeoutMs = Math.min(triggerLookup.timeout_ms, MAX_SYNC_TIMEOUT_MS);

    let response: Response;
    let boundedResponse: BoundedResponseReadResult;
    try {
      response = await fetchFn(resolvedTargetUrl, {
        method: 'POST',
        headers: signedHeaders,
        body: rawBody,
        signal: AbortSignal.timeout(effectiveTimeoutMs),
      });
      boundedResponse = await readBoundedResponseText(
        response,
        MAX_UPSTREAM_RESPONSE_BYTES,
      );
    } catch (err) {
      const completedIso = getNow().toISOString();
      if (isAbortOrTimeoutError(err)) {
        const timeoutMsg = 'Upstream automation endpoint timed out';
        await finalizeSyncJobOutcome(deps, schema, {
          jobId: syncInit.jobId,
          status: 'failed',
          statusCode: null,
          lastError: timeoutMsg,
          responseBody: null,
          completedIso,
        });
        throw new AppError('QUERY_TIMEOUT', timeoutMsg, {
          job_id: syncInit.jobId,
        });
      }

      const networkMsg = truncateErrorMessage(
        err instanceof Error && err.message.length > 0
          ? err.message
          : 'Upstream automation request failed',
      );
      await finalizeSyncJobOutcome(deps, schema, {
        jobId: syncInit.jobId,
        status: 'failed',
        statusCode: null,
        lastError: networkMsg,
        responseBody: null,
        completedIso,
      });
      throw new AppError(
        'UPSTREAM_ERROR',
        `Upstream automation endpoint failed: ${networkMsg}`,
        { job_id: syncInit.jobId },
      );
    }

    const completedIso = getNow().toISOString();

    if (boundedResponse.exceededLimit) {
      const sizeMsg = `Upstream automation response exceeded maximum size of ${MAX_UPSTREAM_RESPONSE_BYTES} bytes`;
      await finalizeSyncJobOutcome(deps, schema, {
        jobId: syncInit.jobId,
        status: 'failed',
        statusCode: response.status,
        lastError: sizeMsg,
        responseBody: {
          truncated: true,
          max_bytes: MAX_UPSTREAM_RESPONSE_BYTES,
          preview: boundedResponse.text,
        },
        completedIso,
      });
      throw new AppError('UPSTREAM_ERROR', sizeMsg, {
        job_id: syncInit.jobId,
        max_bytes: MAX_UPSTREAM_RESPONSE_BYTES,
      });
    }

    const parsedResult = parseWebhookResponseBody(boundedResponse.text);

    if (!response.ok) {
      const statusMsg = `Upstream automation endpoint returned HTTP ${response.status}`;
      await finalizeSyncJobOutcome(deps, schema, {
        jobId: syncInit.jobId,
        status: 'failed',
        statusCode: response.status,
        lastError: statusMsg,
        responseBody: parsedResult,
        completedIso,
      });
      throw new AppError('UPSTREAM_ERROR', statusMsg, {
        job_id: syncInit.jobId,
        status_code: response.status,
      });
    }

    await finalizeSyncJobOutcome(deps, schema, {
      jobId: syncInit.jobId,
      status: 'completed',
      statusCode: response.status,
      lastError: null,
      responseBody: parsedResult,
      completedIso,
    });

    return {
      httpStatus: 200,
      data: {
        job_id: syncInit.jobId,
        status: 'completed',
        result: parsedResult,
      },
    };
  };

  const retryJob = async (actor: RequestActor, jobId: string): Promise<SystemJobRow> => {
    if (!deps.config.enableSystemTables) {
      throw new AppError('NOT_FOUND');
    }

    const trimmedId = typeof jobId === 'string' ? jobId.trim() : '';
    if (!UUID_PATTERN.test(trimmedId)) {
      throw new AppError('NOT_FOUND');
    }

    const schemaRegistry = deps.getSchemaRegistry();
    const jobsTable = schemaRegistry.tables.get('system_jobs');
    if (!jobsTable || jobsTable.isInternal) {
      throw new AppError('NOT_FOUND');
    }

    const now = getNow();

    const updatedJob = await deps.dbClient.withTimeout(async (trx) => {
      const decision = await deps.accessGate.authorizeTableAction(
        actor,
        'system_jobs',
        'update',
        trx,
      );
      if (!decision.allowed) {
        throw new AppError('NOT_FOUND');
      }

      const predicates: Expression<SqlBool>[] = [
        sql<SqlBool>`${sql.id('__root', 'id')} = ${trimmedId}::uuid`,
      ];

      if (decision.rowFilter !== null) {
        const rowFilterSql = await compileFilterToSql(decision.rowFilter, jobsTable, {
          schemaRegistry,
          accessGate: deps.accessGate,
          actor,
          executor: trx,
          alias: '__root',
          depth: 0,
          maxDepth: maxNestingDepth,
          enforceFieldVisibility: false,
          now,
        });
        predicates.push(rowFilterSql);
      }

      const rules = !actor.isAdmin && decision.rules ? decision.rules : null;
      const selectCols: RawBuilder<unknown>[] = [sql`${sql.id('__root')}.*`];

      if (rules && rules.length > 0) {
        for (let i = 0; i < rules.length; i += 1) {
          const rule = rules[i];
          if (!rule || rule.rowFilter === null) {
            selectCols.push(sql`true AS ${sql.id(`__r${i}`)}`);
          } else {
            const ruleRowSql = await compileFilterToSql(rule.rowFilter, jobsTable, {
              schemaRegistry,
              accessGate: deps.accessGate,
              actor,
              executor: trx,
              alias: '__root',
              depth: 0,
              maxDepth: maxNestingDepth,
              enforceFieldVisibility: false,
              now,
            });
            selectCols.push(
              sql`(CASE WHEN (${ruleRowSql}) THEN true ELSE false END) AS ${sql.id(`__r${i}`)}`,
            );
          }
        }
      }

      const existingRes = await sql<RawJobDbRow & Record<string, unknown>>`
        SELECT ${sql.join(selectCols, sql`, `)}
        FROM ${sql.id(schema, 'system_jobs')} AS ${sql.id('__root')}
        WHERE ${sql.join(predicates, sql` AND `)}
        FOR UPDATE
      `.execute(trx);

      const existingRow = existingRes.rows[0];
      if (!existingRow) {
        throw new AppError('NOT_FOUND');
      }

      let effectiveCheckFilter: FilterNode | null = decision.checkFilter;
      if (rules && rules.length > 0) {
        const matchedRules = rules.filter(
          (rule, idx) => rule.rowFilter === null || existingRow[`__r${idx}`] === true,
        );
        if (matchedRules.length === 0) {
          throw new AppError('NOT_FOUND');
        }
        effectiveCheckFilter = matchedRules.some((r) => r.checkFilter === null)
          ? null
          : combineFiltersWithOr(matchedRules.map((r) => r.checkFilter));
      }

      if (existingRow.status !== 'failed') {
        throw new AppError('CONFLICT', 'Only failed jobs can be retried', {
          id: trimmedId,
          status: existingRow.status,
        });
      }

      const nowIso = now.toISOString();
      const resetRes = await sql<RawJobDbRow>`
        UPDATE ${sql.id(schema, 'system_jobs')}
        SET
          status = 'pending',
          attempts = 0,
          next_run_at = ${nowIso}::timestamptz,
          locked_at = NULL,
          last_error = NULL,
          last_status_code = NULL,
          response_body = NULL,
          completed_at = NULL
        WHERE id = ${trimmedId}::uuid
        RETURNING *
      `.execute(trx);

      const resetRow = resetRes.rows[0];
      if (!resetRow) {
        throw new AppError('NOT_FOUND');
      }

      if (effectiveCheckFilter !== null) {
        const checkSql = await compileFilterToSql(effectiveCheckFilter, jobsTable, {
          schemaRegistry,
          accessGate: deps.accessGate,
          actor,
          executor: trx,
          alias: '__root',
          depth: 0,
          maxDepth: maxNestingDepth,
          enforceFieldVisibility: false,
          now,
        });
        const verifyRes = await sql<{ ok: number }>`
          SELECT 1 AS ok
          FROM ${sql.id(schema, 'system_jobs')} AS ${sql.id('__root')}
          WHERE ${sql.id('__root', 'id')} = ${trimmedId}::uuid
            AND (${checkSql})
          LIMIT 1
        `.execute(trx);

        if (verifyRes.rows.length === 0) {
          throw new AppError(
            'VALIDATION_ERROR',
            'Updated job does not satisfy policy check constraints',
          );
        }
      }

      const normalizedJob = normalizeJobRow(resetRow, now);
      if (actor.isAdmin) {
        return normalizedJob;
      }

      const projected = await projectRowForTrigger({
        tableSchema: jobsTable,
        row: normalizedJob as unknown as Record<string, unknown>,
        runAs: 'actor',
        targetActor: actor,
        triggerFilter: null,
        useSnapshot: false,
        accessGate: deps.accessGate,
        schemaRegistry,
        dbClient: deps.dbClient,
        executor: trx,
        maxNestingDepth,
        now,
      });

      if (projected === null) {
        return {} as unknown as SystemJobRow;
      }

      const typedOutput: Record<string, unknown> = {};
      const normalizedRecord = normalizedJob as unknown as Record<string, unknown>;
      for (const [key, val] of Object.entries(projected)) {
        typedOutput[key] =
          val === null
            ? null
            : normalizedRecord[key] !== undefined
              ? normalizedRecord[key]
              : val;
      }
      return typedOutput as unknown as SystemJobRow;
    });

    wake();
    return updatedJob;
  };

  const runCronTick = async (now: Date): Promise<number> => {
    if (!deps.config.enableSystemTables) {
      return 0;
    }

    const minuteStart = floorDateToUtcMinute(now);
    const minuteStartIso = minuteStart.toISOString();

    return deps.dbClient.withTimeout(async (trx) => {
      const dueSchedules = await sql<RawTriggerDbRow>`
        SELECT *
        FROM ${sql.id(schema, 'system_triggers')}
        WHERE enabled = true
          AND kind = 'schedule'
          AND (
            last_scheduled_at IS NULL
            OR (date_trunc('minute', last_scheduled_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') < ${minuteStartIso}::timestamptz
          )
        ORDER BY created_at ASC, id ASC
        FOR UPDATE SKIP LOCKED
      `.execute(trx);

      let enqueued = 0;

      for (const rawRow of dueSchedules.rows) {
        const trigger = normalizeTriggerRow(rawRow);

        await sql`
          UPDATE ${sql.id(schema, 'system_triggers')}
          SET last_scheduled_at = ${minuteStartIso}::timestamptz
          WHERE id = ${trigger.id}::uuid
        `.execute(trx);

        if (!trigger.cron) {
          continue;
        }

        let parsedCron;
        try {
          parsedCron = parseCronExpression(trigger.cron);
        } catch {
          continue;
        }

        if (!matchesCronUtc(parsedCron, minuteStart)) {
          continue;
        }

        const targetUserId =
          trigger.run_as === 'user' ? resolveTriggerRunAsUserId(trigger) : null;

        await insertPendingJobInTransaction(trx, schema, {
          triggerId: trigger.id,
          eventType: 'schedule.tick',
          actorUserId: null,
          targetUserId,
          triggerDepth: 1,
          triggerChain: [trigger.id],
          payload: {
            cron: trigger.cron,
            scheduled_for: minuteStartIso,
          },
          maxAttempts: trigger.max_attempts,
          nowIso: now.toISOString(),
        });

        enqueued += 1;
      }

      return enqueued;
    });
  };

  const claimDueJobsBatch = async (now: Date, limit: number): Promise<SystemJobRow[]> => {
    if (!deps.config.enableSystemTables || limit <= 0) {
      return [];
    }

    const nowIso = now.toISOString();
    const staleThresholdIso = new Date(now.getTime() - staleLockMs).toISOString();

    return deps.dbClient.withTimeout(async (trx) => {
      const res = await sql<RawJobDbRow>`
        WITH due AS (
          SELECT id
          FROM ${sql.id(schema, 'system_jobs')}
          WHERE (
            status = 'pending'
            AND next_run_at <= ${nowIso}::timestamptz
          ) OR (
            status = 'running'
            AND locked_at <= ${staleThresholdIso}::timestamptz
          )
          ORDER BY next_run_at ASC, created_at ASC, id ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE ${sql.id(schema, 'system_jobs')} AS j
        SET
          status = 'running',
          locked_at = ${nowIso}::timestamptz
        FROM due
        WHERE j.id = due.id
        RETURNING j.*
      `.execute(trx);

      return res.rows.map((row) => normalizeJobRow(row, now));
    });
  };

  const deliverClaimedJob = async (
    job: SystemJobRow,
    referenceNow?: Date,
  ): Promise<void> => {
    const deliveryStart = referenceNow ?? getNow();

    const context = await deps.dbClient.withTimeout(async (trx) => {
      const trigRes = await sql<RawTriggerDbRow>`
        SELECT *
        FROM ${sql.id(schema, 'system_triggers')}
        WHERE id = ${job.trigger_id}::uuid
        LIMIT 1
      `.execute(trx);

      const rawTrigger = trigRes.rows[0];
      if (!rawTrigger) {
        return null;
      }
      const trigger = normalizeTriggerRow(rawTrigger);

      const targetUser = job.target_user_id
        ? await lookupUserById(trx, schema, job.target_user_id)
        : null;

      const actorUser =
        job.actor_user_id && job.actor_user_id === job.target_user_id
          ? targetUser
          : job.actor_user_id
            ? await lookupUserById(trx, schema, job.actor_user_id)
            : null;

      return { trigger, targetUser, actorUser };
    });

    if (!context) {
      return;
    }

    const { trigger, targetUser, actorUser } = context;
    const nextAttempt = job.attempts + 1;

    const requiresUserButMissing =
      (trigger.run_as === 'user' &&
        (job.target_user_id === null || !targetUser || targetUser.status !== 'active')) ||
      (trigger.run_as === 'actor' &&
        job.target_user_id !== null &&
        (!targetUser || targetUser.status !== 'active')) ||
      (trigger.run_as === 'actor' &&
        job.target_user_id === null &&
        (job.event_type.startsWith('auth.') ||
          trigger.endpoint_auth === 'authenticated'));

    if (requiresUserButMissing) {
      const completedIso = (referenceNow ?? getNow()).toISOString();
      await deps.dbClient.withTimeout(async (trx) => {
        await sql`
          UPDATE ${sql.id(schema, 'system_jobs')}
          SET
            status = 'failed',
            attempts = ${nextAttempt},
            locked_at = NULL,
            last_status_code = NULL,
            last_error = 'Target user is missing or inactive',
            completed_at = ${completedIso}::timestamptz
          WHERE id = ${job.id}::uuid
        `.execute(trx);
      });
      return;
    }

    const nowSeconds = Math.floor(deliveryStart.getTime() / 1000);
    const authBlock = buildCallbackAuthBlock({
      config: deps.config,
      targetUserId: trigger.run_as === 'none' ? null : job.target_user_id,
      tokenTtlSec: trigger.token_ttl_seconds,
      nowSeconds,
      triggerDepth: job.trigger_depth,
      triggerChain: job.trigger_chain,
    });

    const envelope: OutboundTriggerEnvelope = {
      id: job.id,
      event: job.event_type,
      occurred_at: job.created_at,
      trigger: {
        id: trigger.id,
        name: trigger.name,
        slug: trigger.slug,
        kind: trigger.kind,
      },
      actor: {
        id: actorUser ? actorUser.id : job.actor_user_id,
        kind: actorUser ? actorUser.kind : null,
      },
      auth: authBlock,
      data: ensurePlainObject(job.payload),
    };

    const rawBody = JSON.stringify(envelope);

    let statusCode: number | null = null;
    let parsedResponseBody: unknown = null;
    let failureReason: string | null = null;

    try {
      const resolvedTargetUrl = resolveEnvRef(trigger.target_url).resolved;
      validateTargetUrl(resolvedTargetUrl, {
        allowEnvRef: false,
        allowPrivateTargets: deps.config.triggersAllowPrivateTargets,
      });
      await assertTargetResolvesPublic(resolvedTargetUrl);
      const resolvedSigningSecret = resolveEnvRef(trigger.signing_secret).resolved;

      const headers = buildSignedWebhookHeaders({
        jobId: job.id,
        eventType: job.event_type,
        rawBody,
        signingSecret: resolvedSigningSecret,
        timestampSeconds: nowSeconds,
      });

      const response = await fetchFn(resolvedTargetUrl, {
        method: 'POST',
        headers,
        body: rawBody,
        signal: AbortSignal.timeout(trigger.timeout_ms),
      });
      statusCode = response.status;
      const boundedResponse = await readBoundedResponseText(
        response,
        MAX_UPSTREAM_RESPONSE_BYTES,
      );
      parsedResponseBody = boundedResponse.exceededLimit
        ? {
            truncated: true,
            max_bytes: MAX_UPSTREAM_RESPONSE_BYTES,
            preview: boundedResponse.text,
          }
        : parseWebhookResponseBody(boundedResponse.text);

      if (!response.ok) {
        failureReason = `Upstream endpoint returned HTTP ${response.status}`;
      }
    } catch (err) {
      if (isAbortOrTimeoutError(err)) {
        failureReason = 'Upstream webhook delivery timed out';
      } else {
        failureReason = truncateErrorMessage(
          err instanceof Error && err.message.length > 0
            ? err.message
            : 'Upstream webhook delivery failed',
        );
      }
    }

    const finishBaseDate = referenceNow ?? getNow();
    const finishIso = finishBaseDate.toISOString();

    if (failureReason === null) {
      await deps.dbClient.withTimeout(async (trx) => {
        await sql`
          UPDATE ${sql.id(schema, 'system_jobs')}
          SET
            status = 'completed',
            attempts = ${nextAttempt},
            locked_at = NULL,
            last_status_code = ${statusCode},
            last_error = NULL,
            response_body = ${serializeNullableJsonb(parsedResponseBody)},
            completed_at = ${finishIso}::timestamptz
          WHERE id = ${job.id}::uuid
        `.execute(trx);
      });
      return;
    }

    const maxAttempts = Math.max(1, job.max_attempts);
    if (nextAttempt < maxAttempts) {
      const backoffSeconds = computeRetryBackoffSeconds(nextAttempt);
      const nextRunAtIso = new Date(
        finishBaseDate.getTime() + backoffSeconds * 1000,
      ).toISOString();

      await deps.dbClient.withTimeout(async (trx) => {
        await sql`
          UPDATE ${sql.id(schema, 'system_jobs')}
          SET
            status = 'pending',
            attempts = ${nextAttempt},
            next_run_at = ${nextRunAtIso}::timestamptz,
            locked_at = NULL,
            last_status_code = ${statusCode},
            last_error = ${failureReason},
            response_body = ${serializeNullableJsonb(parsedResponseBody)},
            completed_at = NULL
          WHERE id = ${job.id}::uuid
        `.execute(trx);
      });
      return;
    }

    await deps.dbClient.withTimeout(async (trx) => {
      await sql`
        UPDATE ${sql.id(schema, 'system_jobs')}
        SET
          status = 'failed',
          attempts = ${nextAttempt},
          locked_at = NULL,
          last_status_code = ${statusCode},
          last_error = ${failureReason},
          response_body = ${serializeNullableJsonb(parsedResponseBody)},
          completed_at = ${finishIso}::timestamptz
        WHERE id = ${job.id}::uuid
      `.execute(trx);
    });
  };

  const launchTrackedDelivery = (
    job: SystemJobRow,
    referenceNow?: Date,
    triggerFollowUpDrain = false,
  ): Promise<void> => {
    const runDelivery = async (): Promise<void> => {
      try {
        await deliverClaimedJob(job, referenceNow);
      } catch (err) {
        reportBackgroundError(err);
      }
    };

    const deliveryPromise = runDelivery().finally(() => {
      inFlightDeliveries.delete(deliveryPromise);
      if (triggerFollowUpDrain && workerState.isStarted && !workerState.isStopping) {
        scheduleImmediateBackgroundCycle();
      }
    });

    inFlightDeliveries.add(deliveryPromise);
    return deliveryPromise;
  };

  const drainBackgroundDueJobs = async (now: Date): Promise<void> => {
    if (workerState.isStopping || !deps.config.enableSystemTables) {
      return;
    }

    const availableSlots = maxConcurrency - inFlightDeliveries.size;
    if (availableSlots <= 0) {
      return;
    }

    const claimed = await claimDueJobsBatch(now, availableSlots);
    const filledCapacity = claimed.length >= availableSlots;

    for (const job of claimed) {
      void launchTrackedDelivery(job, undefined, filledCapacity);
    }
  };

  const isWorkerActive = (): boolean =>
    workerState.isStarted && !workerState.isStopping && deps.config.enableSystemTables;

  const consumePendingWake = (): boolean => {
    if (!workerState.hasPendingWake) {
      return false;
    }
    workerState.hasPendingWake = false;
    return true;
  };

  const executeBackgroundCycle = async (): Promise<void> => {
    if (!isWorkerActive()) {
      return;
    }

    if (workerState.isBackgroundTickRunning) {
      workerState.hasPendingWake = true;
      return;
    }

    workerState.isBackgroundTickRunning = true;
    try {
      do {
        workerState.hasPendingWake = false;
        if (!isWorkerActive()) {
          break;
        }
        const cycleNow = getNow();
        await runCronTick(cycleNow);
        if (!isWorkerActive()) {
          break;
        }
        await drainBackgroundDueJobs(cycleNow);
      } while (consumePendingWake() && isWorkerActive());
    } catch (err) {
      reportBackgroundError(err);
    } finally {
      workerState.isBackgroundTickRunning = false;
      if (isWorkerActive()) {
        armNextPollTimer();
      }
    }
  };

  const trackTickPromise = (promise: Promise<void>): Promise<void> => {
    activeTickPromises.add(promise);
    return promise.finally(() => {
      activeTickPromises.delete(promise);
    });
  };

  const armNextPollTimer = (): void => {
    if (!workerState.isStarted || workerState.isStopping) {
      return;
    }
    if (workerState.pollTimer !== null) {
      clearTimeout(workerState.pollTimer);
    }
    const timer = setTimeout(() => {
      workerState.pollTimer = null;
      void trackTickPromise(executeBackgroundCycle());
    }, pollIntervalMs);
    timer.unref();
    workerState.pollTimer = timer;
  };

  const scheduleImmediateBackgroundCycle = (): void => {
    if (!workerState.isStarted || workerState.isStopping) {
      return;
    }
    if (workerState.pollTimer !== null) {
      clearTimeout(workerState.pollTimer);
      workerState.pollTimer = null;
    }
    void trackTickPromise(executeBackgroundCycle());
  };

  const start = (): void => {
    if (
      workerState.isStarted ||
      workerState.isStopping ||
      !deps.config.enableSystemTables ||
      !deps.config.triggersWorkerEnabled
    ) {
      return;
    }

    workerState.isStarted = true;
    scheduleImmediateBackgroundCycle();
  };

  const stop = async (): Promise<void> => {
    workerState.isStarted = false;
    workerState.isStopping = true;
    workerState.hasPendingWake = false;

    if (workerState.pollTimer !== null) {
      clearTimeout(workerState.pollTimer);
      workerState.pollTimer = null;
    }

    while (activeTickPromises.size > 0 || inFlightDeliveries.size > 0) {
      const pending = [
        ...Array.from(activeTickPromises),
        ...Array.from(inFlightDeliveries),
      ];
      await Promise.allSettled(pending);
    }

    workerState.isStopping = false;
  };

  const wake = (): void => {
    if (!workerState.isStarted || workerState.isStopping) {
      return;
    }
    scheduleImmediateBackgroundCycle();
  };

  const runTickNow = async (explicitNow?: Date): Promise<void> => {
    if (workerState.isStopping || !deps.config.enableSystemTables) {
      return;
    }

    const runManualTick = async (): Promise<void> => {
      const effectiveNow = explicitNow ?? getNow();
      await runCronTick(effectiveNow);

      const seenJobAttempts = new Set<string>();
      for (let round = 0; round < 100; round += 1) {
        if (workerState.isStopping) {
          break;
        }
        const batch = await claimDueJobsBatch(effectiveNow, maxConcurrency);
        if (batch.length === 0) {
          break;
        }

        const freshJobs: SystemJobRow[] = [];
        for (const job of batch) {
          const attemptKey = `${job.id}:${job.attempts}`;
          if (!seenJobAttempts.has(attemptKey)) {
            seenJobAttempts.add(attemptKey);
            freshJobs.push(job);
          }
        }

        if (freshJobs.length === 0) {
          break;
        }

        await Promise.all(
          freshJobs.map((job) => launchTrackedDelivery(job, effectiveNow, false)),
        );
      }
    };

    await trackTickPromise(runManualTick());
  };

  const plugin: ServerPlugin = {
    name: 'triggers',
    onServerStart: () => {
      start();
    },
    onBeforeCommit: async (trx, events) => {
      await handleBeforeCommit(trx, events);
    },
    onAfterWrite: (events) => {
      handleAfterWrite(events);
    },
    onServerStop: async () => {
      await stop();
    },
  };

  return {
    plugin,
    start,
    stop,
    wake,
    runTickNow,
    validateTriggerWritePayload,
    handleAuthEventInTransaction,
    handleAfterAuthCommit,
    invokeAutomation,
    retryJob,
  };
}

export function computeRetryBackoffSeconds(attemptNumber: number): number {
  const exponent = Math.max(0, attemptNumber - 1);
  return Math.min(MAX_BACKOFF_SECONDS, 2 ** exponent * 2);
}

export function areJsonValuesEqual(left: unknown, right: unknown): boolean {
  const normLeft = normalizeValueForComparison(left);
  const normRight = normalizeValueForComparison(right);

  if (normLeft === normRight) {
    return true;
  }
  if (normLeft === null || normRight === null) {
    return false;
  }
  if (typeof normLeft !== typeof normRight) {
    return false;
  }

  if (Array.isArray(normLeft) || Array.isArray(normRight)) {
    if (
      !Array.isArray(normLeft) ||
      !Array.isArray(normRight) ||
      normLeft.length !== normRight.length
    ) {
      return false;
    }
    for (let i = 0; i < normLeft.length; i += 1) {
      if (!areJsonValuesEqual(normLeft[i], normRight[i])) {
        return false;
      }
    }
    return true;
  }

  if (typeof normLeft === 'object' && typeof normRight === 'object') {
    const recLeft = normLeft as Record<string, unknown>;
    const recRight = normRight as Record<string, unknown>;
    const keysLeft = Object.keys(recLeft)
      .filter((k) => recLeft[k] !== undefined)
      .sort();
    const keysRight = Object.keys(recRight)
      .filter((k) => recRight[k] !== undefined)
      .sort();

    if (keysLeft.length !== keysRight.length) {
      return false;
    }

    for (let i = 0; i < keysLeft.length; i += 1) {
      const key = keysLeft[i];
      if (!key || key !== keysRight[i]) {
        return false;
      }
      if (!areJsonValuesEqual(recLeft[key], recRight[key])) {
        return false;
      }
    }
    return true;
  }

  return false;
}

function normalizeValueForComparison(value: unknown): unknown {
  if (value === undefined || value === null) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  return value;
}

function ipv4ToLong(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return null;
  }
  let value = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) {
      return null;
    }
    const octet = Number(part);
    if (octet < 0 || octet > 255) {
      return null;
    }
    value = value * 256 + octet;
  }
  return value >>> 0;
}

function isBlockedIpv4(ip: string): boolean {
  const long = ipv4ToLong(ip);
  if (long === null) {
    return false;
  }
  const inRange = (base: string, bits: number): boolean => {
    const baseLong = ipv4ToLong(base);
    if (baseLong === null) {
      return false;
    }
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (long & mask) === (baseLong & mask);
  };
  return (
    inRange('0.0.0.0', 8) || // "this host"
    inRange('10.0.0.0', 8) || // private
    inRange('100.64.0.0', 10) || // CGNAT
    inRange('127.0.0.0', 8) || // loopback
    inRange('169.254.0.0', 16) || // link-local (incl. 169.254.169.254 metadata)
    inRange('172.16.0.0', 12) || // private
    inRange('192.168.0.0', 16) // private
  );
}

/** True for loopback, private, link-local, CGNAT, and cloud-metadata IPs (v4 and v6). */
export function isBlockedIpAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) {
    return isBlockedIpv4(ip);
  }
  if (kind === 6) {
    const addr = ip.toLowerCase().split('%')[0] ?? ''; // drop any zone id
    if (addr === '::1' || addr === '::') {
      return true;
    }
    // IPv4-mapped / embedded forms such as ::ffff:169.254.169.254
    const dottedV4 = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(addr);
    if (dottedV4?.[1] && isBlockedIpv4(dottedV4[1])) {
      return true;
    }
    const firstHextet = addr.split(':')[0] ?? '';
    if (firstHextet.length > 0) {
      const value = Number.parseInt(firstHextet, 16);
      if (!Number.isNaN(value)) {
        const highByte = value >> 8;
        if (highByte === 0xfc || highByte === 0xfd) {
          return true; // fc00::/7 unique-local
        }
        if ((value & 0xffc0) === 0xfe80) {
          return true; // fe80::/10 link-local
        }
      }
    }
    return false;
  }
  return false;
}

/** Normalize a URL hostname: lowercase and strip IPv6 brackets. */
function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
}

/**
 * True if a target host must be blocked without resolving DNS: `localhost`,
 * `*.localhost`, or a literal IP in a private/internal range. Other hostnames
 * return false here and are re-checked against their resolved IP at delivery.
 */
function isBlockedTargetHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return true;
  }
  if (isIP(host) !== 0) {
    return isBlockedIpAddress(host);
  }
  return false;
}

export function validateTargetUrl(
  rawUrl: unknown,
  options?: { allowEnvRef?: boolean; allowPrivateTargets?: boolean },
): void {
  if (options?.allowEnvRef === true && typeof rawUrl === 'string' && isEnvRef(rawUrl)) {
    return;
  }

  if (
    typeof rawUrl !== 'string' ||
    rawUrl.trim().length === 0 ||
    rawUrl.length > MAX_TARGET_URL_LENGTH
  ) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Trigger "target_url" must be a valid http:// or https:// URL up to ${MAX_TARGET_URL_LENGTH} characters`,
      { field: 'target_url' },
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError(
      'VALIDATION_ERROR',
      'Trigger "target_url" must be a valid http:// or https:// URL',
      { field: 'target_url' },
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError(
      'VALIDATION_ERROR',
      'Trigger "target_url" must use http:// or https:// protocol',
      { field: 'target_url' },
    );
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Trigger "target_url" must not contain embedded credentials',
      { field: 'target_url' },
    );
  }

  if (options?.allowPrivateTargets !== true && isBlockedTargetHost(parsed.hostname)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Trigger "target_url" may not point at an internal, private, or loopback address',
      { field: 'target_url' },
    );
  }
}

function validateSecretBytes(rawSecret: unknown, fieldName: string): void {
  if (typeof rawSecret === 'string' && isEnvRef(rawSecret)) {
    return;
  }

  if (
    typeof rawSecret !== 'string' ||
    rawSecret.trim().length === 0 ||
    Buffer.byteLength(rawSecret, 'utf8') < MIN_SECRET_BYTES
  ) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Trigger "${fieldName}" must be a non-empty string of at least ${MIN_SECRET_BYTES} bytes or an $ENV.VAR_NAME reference`,
      { field: fieldName },
    );
  }
}

function resolveTriggerRunAsUserId(trigger: SystemTriggerRow): string | null {
  if (trigger.run_as_user_env) {
    try {
      const { resolved } = resolveEnvRef(trigger.run_as_user_env);
      const trimmed = resolved.trim();
      return UUID_PATTERN.test(trimmed) ? trimmed : null;
    } catch {
      return null;
    }
  }
  return trigger.run_as_user_id;
}

function timingSafeCompareStrings(a: string, b: string): boolean {
  const digestA = createHash('sha256').update(a, 'utf8').digest();
  const digestB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(digestA, digestB);
}

function assertBoundedInteger(
  value: unknown,
  fieldName: string,
  min: number,
  max: number,
): void {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Trigger "${fieldName}" must be an integer between ${min} and ${max}`,
      { field: fieldName, min, max },
    );
  }
}

function assertValidActionsArray(
  rawActions: unknown,
  allowedSet: ReadonlySet<string>,
  kindLabel: string,
): void {
  if (!Array.isArray(rawActions) || rawActions.length === 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Trigger of kind "${kindLabel}" requires a non-empty "actions" array`,
      { field: 'actions' },
    );
  }

  for (const item of rawActions) {
    if (typeof item !== 'string' || !allowedSet.has(item)) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Invalid action "${String(item)}" for "${kindLabel}" trigger; allowed values: ${Array.from(allowedSet).join(', ')}`,
        { field: 'actions', action: String(item) },
      );
    }
  }
}

async function lookupUserById(
  executor: KyselyExecutor,
  schema: string,
  userId: string,
): Promise<ActiveUserRecord | null> {
  if (!UUID_PATTERN.test(userId)) {
    return null;
  }
  const res = await sql<ActiveUserRecord>`
    SELECT id, is_admin, status, kind
    FROM ${sql.id(schema, 'system_users')}
    WHERE id = ${userId}::uuid
    LIMIT 1
  `.execute(executor);

  return res.rows[0] ?? null;
}

async function lookupActiveUser(
  executor: KyselyExecutor,
  schema: string,
  userId: string,
): Promise<ActiveUserRecord | null> {
  const user = await lookupUserById(executor, schema, userId);
  if (!user || user.status !== 'active') {
    return null;
  }
  return user;
}

async function authorizeEndpointTriggerCall(
  trigger: SystemTriggerRow,
  input: InvokeAutomationInput,
  deps: TriggerServiceDependencies,
  now: Date,
): Promise<void> {
  switch (trigger.endpoint_auth) {
    case 'public':
      break;

    case 'authenticated':
      if (!input.actor.userId) {
        throw new AppError('NOT_FOUND');
      }
      break;

    case 'secret': {
      const providedSecret = extractAutomationSecretFromHeaders(input.headers);
      if (!providedSecret) {
        throw new AppError('NOT_FOUND');
      }
      if (trigger.webhook_secret_env) {
        let expectedSecret: string;
        try {
          expectedSecret = resolveEnvRef(trigger.webhook_secret_env).resolved;
        } catch {
          throw new AppError('NOT_FOUND');
        }
        if (!timingSafeCompareStrings(providedSecret, expectedSecret)) {
          throw new AppError('NOT_FOUND');
        }
      } else if (
        !trigger.webhook_secret_hash ||
        !verifyWebhookSecret(providedSecret, trigger.webhook_secret_hash)
      ) {
        throw new AppError('NOT_FOUND');
      }
      break;
    }

    case 'policy':
      await verifySystemAutomationsPolicy(trigger, input.actor, deps, now);
      return;
  }

  if (input.enforceAutomationPolicy === true && !input.actor.isAdmin) {
    await verifySystemAutomationsPolicy(trigger, input.actor, deps, now);
  }
}

async function verifySystemAutomationsPolicy(
  trigger: SystemTriggerRow,
  actor: RequestActor,
  deps: TriggerServiceDependencies,
  now: Date,
): Promise<void> {
  if (actor.isAdmin) {
    return;
  }

  const decision = await deps.accessGate.authorizeTableAction(
    actor,
    'system_automations',
    'create',
  );
  if (!decision.allowed) {
    throw new AppError('NOT_FOUND');
  }

  const candidateRow: Record<string, unknown> = {
    id: trigger.id,
    slug: trigger.slug,
    name: trigger.name,
  };

  const rules = decision.rules;
  if (rules && rules.length > 0) {
    const anyMatched = rules.some((rule) =>
      matchesAutomationPolicyRule(rule, candidateRow, actor, now),
    );
    if (!anyMatched) {
      throw new AppError('NOT_FOUND');
    }
    return;
  }

  if (
    decision.rowFilter !== null &&
    !evaluateScalarFilterNode(
      decision.rowFilter,
      SYSTEM_AUTOMATIONS_VIRTUAL_TABLE,
      (field) => candidateRow[field],
      () => false,
      actor,
      now,
    )
  ) {
    throw new AppError('NOT_FOUND');
  }

  if (
    decision.checkFilter !== null &&
    !evaluateScalarFilterNode(
      decision.checkFilter,
      SYSTEM_AUTOMATIONS_VIRTUAL_TABLE,
      (field) => candidateRow[field],
      () => false,
      actor,
      now,
    )
  ) {
    throw new AppError('NOT_FOUND');
  }
}

function matchesAutomationPolicyRule(
  rule: NormalizedPolicyRule,
  candidateRow: Record<string, unknown>,
  actor: RequestActor,
  now: Date,
): boolean {
  if (
    rule.rowFilter !== null &&
    !evaluateScalarFilterNode(
      rule.rowFilter,
      SYSTEM_AUTOMATIONS_VIRTUAL_TABLE,
      (field) => candidateRow[field],
      () => false,
      actor,
      now,
    )
  ) {
    return false;
  }

  if (
    rule.checkFilter !== null &&
    !evaluateScalarFilterNode(
      rule.checkFilter,
      SYSTEM_AUTOMATIONS_VIRTUAL_TABLE,
      (field) => candidateRow[field],
      () => false,
      actor,
      now,
    )
  ) {
    return false;
  }

  return true;
}

function extractAutomationSecretFromHeaders(
  headers: InvokeAutomationInput['headers'],
): string | null {
  if (!headers) {
    return null;
  }

  const directSecret = getCaseInsensitiveHeader(headers, 'x-automation-secret');
  if (directSecret && directSecret.length > 0) {
    return directSecret;
  }

  const authHeader = getCaseInsensitiveHeader(headers, 'authorization');
  if (authHeader) {
    const match = BEARER_HEADER_PATTERN.exec(authHeader.trim());
    if (match?.[1]) {
      return match[1];
    }
  }

  return null;
}

function getCaseInsensitiveHeader(
  headers: Record<string, string | string[] | undefined>,
  targetLowerName: string,
): string | null {
  const exact = headers[targetLowerName];
  if (typeof exact === 'string') {
    return exact;
  }
  if (Array.isArray(exact) && typeof exact[0] === 'string') {
    return exact[0];
  }

  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === targetLowerName) {
      if (typeof value === 'string') {
        return value;
      }
      if (Array.isArray(value) && typeof value[0] === 'string') {
        return value[0];
      }
    }
  }

  return null;
}

interface InsertPendingJobInput {
  triggerId: string;
  eventType: OutboundEventType;
  actorUserId: string | null;
  targetUserId: string | null;
  triggerDepth: number;
  triggerChain: readonly string[];
  payload: Record<string, unknown>;
  maxAttempts: number;
  nowIso: string;
}

async function insertPendingJobInTransaction(
  trx: KyselyExecutor,
  schema: string,
  input: InsertPendingJobInput,
): Promise<{ id: string }> {
  const res = await sql<{ id: string }>`
    INSERT INTO ${sql.id(schema, 'system_jobs')} (
      trigger_id,
      status,
      event_type,
      actor_user_id,
      target_user_id,
      trigger_depth,
      trigger_chain,
      payload,
      max_attempts,
      next_run_at
    )
    VALUES (
      ${input.triggerId}::uuid,
      'pending',
      ${input.eventType},
      ${input.actorUserId},
      ${input.targetUserId},
      ${input.triggerDepth},
      ${buildTextArraySql(input.triggerChain)},
      ${JSON.stringify(input.payload)}::jsonb,
      ${input.maxAttempts},
      ${input.nowIso}::timestamptz
    )
    RETURNING id
  `.execute(trx);

  const row = res.rows[0];
  if (!row) {
    throw new AppError('INTERNAL_ERROR', 'Failed to enqueue trigger job');
  }
  return row;
}

interface InsertFailedJobInput extends InsertPendingJobInput {
  lastError: string;
}

async function insertFailedJobInTransaction(
  trx: KyselyExecutor,
  schema: string,
  input: InsertFailedJobInput,
): Promise<{ id: string; failedImmediately: true }> {
  const res = await sql<{ id: string }>`
    INSERT INTO ${sql.id(schema, 'system_jobs')} (
      trigger_id,
      status,
      event_type,
      actor_user_id,
      target_user_id,
      trigger_depth,
      trigger_chain,
      payload,
      attempts,
      max_attempts,
      last_error,
      completed_at
    )
    VALUES (
      ${input.triggerId}::uuid,
      'failed',
      ${input.eventType},
      ${input.actorUserId},
      ${input.targetUserId},
      ${input.triggerDepth},
      ${buildTextArraySql(input.triggerChain)},
      ${JSON.stringify(input.payload)}::jsonb,
      1,
      ${input.maxAttempts},
      ${input.lastError},
      ${input.nowIso}::timestamptz
    )
    RETURNING id
  `.execute(trx);

  const row = res.rows[0];
  if (!row) {
    throw new AppError('INTERNAL_ERROR', 'Failed to record failed trigger job');
  }
  return { id: row.id, failedImmediately: true };
}

interface FinalizeSyncJobOutcomeInput {
  jobId: string;
  status: 'completed' | 'failed';
  statusCode: number | null;
  lastError: string | null;
  responseBody: unknown;
  completedIso: string;
}

async function finalizeSyncJobOutcome(
  deps: TriggerServiceDependencies,
  schema: string,
  outcome: FinalizeSyncJobOutcomeInput,
): Promise<void> {
  await deps.dbClient.withTimeout(async (trx) => {
    await sql`
      UPDATE ${sql.id(schema, 'system_jobs')}
      SET
        status = ${outcome.status},
        attempts = 1,
        locked_at = NULL,
        last_status_code = ${outcome.statusCode},
        last_error = ${outcome.lastError},
        response_body = ${serializeNullableJsonb(outcome.responseBody)},
        completed_at = ${outcome.completedIso}::timestamptz
      WHERE id = ${outcome.jobId}::uuid
    `.execute(trx);
  });
}

interface BuildCallbackAuthParams {
  config: TriggerServiceConfig;
  targetUserId: string | null;
  tokenTtlSec: number;
  nowSeconds: number;
  triggerDepth: number;
  triggerChain: readonly string[];
}

function buildCallbackAuthBlock(
  params: BuildCallbackAuthParams,
): OutboundTriggerEnvelope['auth'] {
  if (!params.targetUserId) {
    return null;
  }

  const token = signAccessToken(
    params.targetUserId,
    params.config.jwtSecret,
    params.tokenTtlSec,
    params.nowSeconds,
    {
      triggerDepth: params.triggerDepth,
      triggerChainIds: params.triggerChain,
    },
  );

  const expiresAtIso = new Date(
    (params.nowSeconds + Math.floor(params.tokenTtlSec)) * 1000,
  ).toISOString();

  return {
    freebase_url: resolveFreebasePublicUrl(params.config),
    user_id: params.targetUserId,
    token,
    expires_at: expiresAtIso,
  };
}

function resolveFreebasePublicUrl(config: TriggerServiceConfig): string {
  const raw = config.freebasePublicUrl?.trim();
  if (raw && raw.length > 0) {
    return raw.replace(/\/+$/, '');
  }
  return `http://localhost:${config.port}`;
}

function buildTextArraySql(items: readonly string[]): RawBuilder<string[]> {
  if (items.length === 0) {
    return sql<string[]>`'{}'::text[]`;
  }
  return sql<string[]>`ARRAY[${sql.join(
    items.map((item) => sql`${item}::text`),
    sql`, `,
  )}]::text[]`;
}

function serializeNullableJsonb(value: unknown): RawBuilder<unknown> {
  if (value === null || value === undefined) {
    return sql`NULL`;
  }
  const sanitized = sanitizeJsonbValue(value);
  return sql`${JSON.stringify(sanitized)}::jsonb`;
}

interface BoundedResponseReadResult {
  text: string;
  exceededLimit: boolean;
}

async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
): Promise<BoundedResponseReadResult> {
  const bodyStream = response.body as ReadableStream<Uint8Array> | null;
  const rawContentLength = response.headers.get('content-length');
  if (rawContentLength) {
    const advertisedBytes = Number.parseInt(rawContentLength.trim(), 10);
    if (Number.isSafeInteger(advertisedBytes) && advertisedBytes > maxBytes) {
      if (!bodyStream) {
        return { text: '', exceededLimit: true };
      }
      const previewReader = bodyStream.getReader();
      const previewChunks: Buffer[] = [];
      let previewBytes = 0;
      try {
        while (previewBytes < MAX_TRUNCATED_PREVIEW_BYTES) {
          const { done, value } = await previewReader.read();
          if (done || value.byteLength === 0) {
            break;
          }
          const take = Math.min(
            value.byteLength,
            MAX_TRUNCATED_PREVIEW_BYTES - previewBytes,
          );
          previewChunks.push(Buffer.from(value.subarray(0, take)));
          previewBytes += take;
        }
        await previewReader.cancel().catch(() => undefined);
      } finally {
        previewReader.releaseLock();
      }
      return {
        text: decodeSafeUtf8(Buffer.concat(previewChunks)),
        exceededLimit: true,
      };
    }
  }

  if (!bodyStream) {
    const fallbackText = await response.text();
    const buf = Buffer.from(fallbackText, 'utf8');
    if (buf.byteLength > maxBytes) {
      return {
        text: decodeSafeUtf8(buf.subarray(0, MAX_TRUNCATED_PREVIEW_BYTES)),
        exceededLimit: true,
      };
    }
    return {
      text: stripNullCharacters(fallbackText),
      exceededLimit: false,
    };
  }

  const reader = bodyStream.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let exceededLimit = false;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value.byteLength === 0) {
        continue;
      }
      const nextTotal = totalBytes + value.byteLength;
      if (nextTotal > maxBytes) {
        exceededLimit = true;
        const remainingPreview = MAX_TRUNCATED_PREVIEW_BYTES - totalBytes;
        if (remainingPreview > 0) {
          chunks.push(Buffer.from(value.subarray(0, remainingPreview)));
        }
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(Buffer.from(value));
      totalBytes = nextTotal;
    }
  } finally {
    reader.releaseLock();
  }

  if (exceededLimit) {
    const previewBuffer = Buffer.concat(chunks).subarray(0, MAX_TRUNCATED_PREVIEW_BYTES);
    return {
      text: decodeSafeUtf8(previewBuffer),
      exceededLimit: true,
    };
  }

  return {
    text: decodeSafeUtf8(Buffer.concat(chunks)),
    exceededLimit: false,
  };
}

function decodeSafeUtf8(buffer: Buffer): string {
  const decoded = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  return stripNullCharacters(decoded);
}

function stripNullCharacters(input: string): string {
  return input.includes('\0') ? input.replace(/\0/g, '') : input;
}

function sanitizeJsonbValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return stripNullCharacters(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonbValue(item));
  }
  if (typeof value === 'object' && value !== null) {
    const cleaned: Record<string, unknown> = {};
    for (const [rawKey, rawVal] of Object.entries(value)) {
      const cleanKey = stripNullCharacters(rawKey);
      const cleanVal = sanitizeJsonbValue(rawVal);
      if (cleanKey === '__proto__') {
        Object.defineProperty(cleaned, cleanKey, {
          value: cleanVal,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      } else {
        cleaned[cleanKey] = cleanVal;
      }
    }
    return cleaned;
  }
  return value;
}

function truncateErrorMessage(message: string): string {
  const clean = stripNullCharacters(message);
  if (clean.length <= MAX_LAST_ERROR_LENGTH) {
    return clean;
  }
  return `${clean.slice(0, MAX_LAST_ERROR_LENGTH)}...`;
}

function parseWebhookResponseBody(rawText: string): unknown {
  const cleanText = stripNullCharacters(rawText);
  if (cleanText.trim().length === 0) {
    return null;
  }
  try {
    return sanitizeJsonbValue(JSON.parse(cleanText));
  } catch {
    return { text: cleanText };
  }
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  const name = (err as { name?: unknown }).name;
  if (name === 'TimeoutError' || name === 'AbortError') {
    return true;
  }
  const code = (err as { code?: unknown }).code;
  if (
    code === 'ABORT_ERR' ||
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    code === 'UND_ERR_BODY_TIMEOUT'
  ) {
    return true;
  }
  const cause = (err as { cause?: unknown }).cause;
  if (cause && cause !== err) {
    return isAbortOrTimeoutError(cause);
  }
  return false;
}

function normalizeJsonPayloadValue(value: unknown): unknown {
  if (value === undefined) {
    return {};
  }
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    return {};
  }
}

function normalizeJsonQueryObject(
  query: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!query || typeof query !== 'object' || Array.isArray(query)) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(JSON.stringify(query));
    return ensurePlainObject(parsed);
  } catch {
    return {};
  }
}

function ensurePlainObject(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function normalizeTriggerRow(row: RawTriggerDbRow): SystemTriggerRow {
  let parsedFilter: Record<string, unknown> | null = null;
  if (typeof row.filter === 'string') {
    try {
      const parsed: unknown = JSON.parse(row.filter);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        parsedFilter = parsed as Record<string, unknown>;
      }
    } catch {
      parsedFilter = null;
    }
  } else if (
    typeof row.filter === 'object' &&
    row.filter !== null &&
    !Array.isArray(row.filter)
  ) {
    parsedFilter = row.filter as Record<string, unknown>;
  }

  return {
    ...row,
    webhook_secret_env: row.webhook_secret_env ?? null,
    run_as_user_env: row.run_as_user_env ?? null,
    filter: parsedFilter,
    token_ttl_seconds: Number(row.token_ttl_seconds),
    max_attempts: Number(row.max_attempts),
    timeout_ms: Number(row.timeout_ms),
  };
}

function normalizeJobRow(row: RawJobDbRow, fallbackNow: Date): SystemJobRow {
  const parsedPayload = ensurePlainObject(row.payload);

  let parsedResponseBody: unknown = row.response_body ?? null;
  if (typeof row.response_body === 'string') {
    try {
      parsedResponseBody = JSON.parse(row.response_body) as unknown;
    } catch {
      parsedResponseBody = row.response_body;
    }
  }

  return {
    id: row.id,
    trigger_id: row.trigger_id,
    status: row.status as TriggerJobStatus,
    event_type: row.event_type,
    actor_user_id: row.actor_user_id ?? null,
    target_user_id: row.target_user_id ?? null,
    trigger_depth: Number(row.trigger_depth),
    trigger_chain: Array.isArray(row.trigger_chain) ? row.trigger_chain : [],
    payload: parsedPayload,
    response_body: parsedResponseBody,
    attempts: Number(row.attempts),
    max_attempts: Number(row.max_attempts),
    next_run_at: normalizeTimestampString(row.next_run_at, fallbackNow),
    locked_at: row.locked_at
      ? normalizeTimestampString(row.locked_at, fallbackNow)
      : null,
    last_status_code: row.last_status_code === null ? null : Number(row.last_status_code),
    last_error: row.last_error ?? null,
    completed_at: row.completed_at
      ? normalizeTimestampString(row.completed_at, fallbackNow)
      : null,
    created_at: normalizeTimestampString(row.created_at, fallbackNow),
  };
}

function normalizeTimestampString(raw: unknown, fallback: Date): string {
  if (raw instanceof Date) {
    return Number.isFinite(raw.getTime()) ? raw.toISOString() : fallback.toISOString();
  }
  if (typeof raw === 'string' && raw.length > 0) {
    const parsed = new Date(raw);
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : raw;
  }
  return fallback.toISOString();
}
