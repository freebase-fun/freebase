import {
  INTERNAL_SYSTEM_TABLES,
  isWriteOnlyColumn,
  type AccessDecision,
  type TableAction,
} from '../access/access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import type { KyselyExecutor } from '../db/database-types.js';
import { AppError, mapDatabaseError } from '../errors/app-error.js';
import {
  compileFilterToSql,
  executeAggregateQuery,
  executeGetByIdQuery,
  executeListQuery,
} from '../query-engine/index.js';
import {
  applyReleaseSnapshot,
  computeReleasePlan,
  exportReleaseSnapshot,
  ReleaseError,
  validateReleaseSnapshot,
} from '../releases/index.js';
import {
  createSchemaManager,
  MANAGED_FIELD_TYPES,
  type CreateFieldInput,
  type CreateFieldReferenceInput,
  type CreateRelationshipRequest,
  type CreateTableRequest,
  type FieldDefaultValueInput,
  type ManagedFieldType,
  type MutableForeignKeyOnDelete,
  type SchemaManager,
  type UpdateFieldRequest,
  type UpdateRelationshipRequest,
} from '../schema-manager/index.js';
import type {
  RelationSchema,
  SchemaRegistry,
  TableSchema,
} from '../schema/schema-types.js';
import { isPlainObject, isVirtualSystemField } from '../system-access/index.js';
import {
  executeBatchWrites,
  executeFilterDelete,
  executeSingleWrite,
  IMMUTABLE_SYSTEM_API_TOKEN_COLUMNS,
  IMMUTABLE_SYSTEM_FILE_COLUMNS,
  IMMUTABLE_SYSTEM_SETTINGS_COLUMNS,
  IMMUTABLE_SYSTEM_TABLE_COLUMNS,
  IMMUTABLE_SYSTEM_TRIGGER_COLUMNS,
  type BatchOperationInput,
  type WriteContext,
} from '../write-engine/index.js';
import {
  DEFAULT_MCP_PROTOCOL_VERSION,
  MAX_MCP_BATCH_SIZE,
  MCP_JSONRPC_ERROR_CODES,
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
  type McpAccessibleColumnInfo,
  type McpAccessibleTableInfo,
  type McpHandlePayloadResult,
  type McpJsonRpcErrorResponse,
  type McpJsonRpcId,
  type McpJsonRpcResponse,
  type McpJsonRpcSuccessResponse,
  type McpProtocolVersion,
  type McpServer,
  type McpServerDependencies,
  type McpToolCallResult,
  type McpToolDefinition,
} from './mcp-types.js';

const MCP_SERVER_NAME = 'freebase-mcp';
const MCP_SERVER_VERSION = '0.1.0';
const MAX_NESTED_DELETE_SCAN_DEPTH = 10;

const MCP_SERVER_INSTRUCTIONS = [
  'Call list_tables first to discover which tables, columns, primary keys, and relations your AI user policy permits.',
  'Filter expressions use full-word camelCase operators (_equals, _notEquals, _in, _notIn, _lessThan, _lessThanOrEquals, _greaterThan, _greaterThanOrEquals, _isNull, _isNotNull, _contains, _notContains, _containsInsensitive, _startsWith, _endsWith, _and, _or, _not) plus $USER_ID and $NOW.',
  'Destructive record deletes (delete_record, delete_records_by_filter, and run_batch / nested payloads that delete rows) require confirmDelete: true.',
].join(' ');

interface CallerCapabilitiesSnapshot {
  tables: McpAccessibleTableInfo[];
  canReadAny: boolean;
  canCreateAny: boolean;
  canUpdateAny: boolean;
  canDeleteAny: boolean;
  canBatch: boolean;
  canManageSchema: boolean;
  canManageReleases: boolean;
  canInvokeAutomations: boolean;
  canRetryJob: boolean;
  canSendEmail: boolean;
}

interface RawTableAccessInfo {
  table: TableSchema;
  permittedActions: TableAction[];
  readableColumns: McpAccessibleColumnInfo[];
  readableColumnNames: Set<string>;
  writableColumns: string[];
  writableColumnNames: Set<string>;
  canRead: boolean;
  canCreate: boolean;
  canUpdate: boolean;
  canDelete: boolean;
}

type ValidatedInboundMessage =
  | {
      kind: 'invalid';
      id: McpJsonRpcId;
    }
  | {
      kind: 'notification';
      method: string;
    }
  | {
      kind: 'request';
      id: McpJsonRpcId;
      method: string;
      params: unknown;
    };

export function createMcpServer(deps: McpServerDependencies): McpServer {
  const schemaManager: SchemaManager = createSchemaManager({
    dbClient: deps.dbClient,
    getSchemaRegistry: deps.getSchemaRegistry,
    refreshSchema: deps.refreshSchema,
    enableSystemTables: deps.config.enableSystemTables,
    polymorphicRelations: deps.polymorphicRelations,
  });

  const runWithOptionalExecutor = async <T>(
    fn: (executor?: KyselyExecutor) => Promise<T>,
  ): Promise<T> => {
    if (typeof deps.dbClient.withTimeout === 'function') {
      return deps.dbClient.withTimeout((trx) => fn(trx));
    }
    return fn(undefined);
  };

  const resolveCallerCapabilities = async (
    actor: RequestActor,
    includeSystemTablesOverride?: boolean,
  ): Promise<CallerCapabilitiesSnapshot> => {
    const schemaRegistry = deps.getSchemaRegistry();
    const allowSystemTables =
      deps.config.enableSystemTables && includeSystemTablesOverride !== false;

    return runWithOptionalExecutor(async (executor) => {
      const candidateTables = Array.from(schemaRegistry.tables.values())
        .filter(
          (table) =>
            !table.isInternal &&
            !INTERNAL_SYSTEM_TABLES.has(table.name.toLowerCase()) &&
            (allowSystemTables || !table.isSystem),
        )
        .sort((a, b) => a.name.localeCompare(b.name));

      const rawAccessMap = new Map<string, RawTableAccessInfo>();
      let canReadAny = false;
      let canCreateAny = false;
      let canUpdateAny = false;
      let canDeleteAny = false;
      let canRetryJob = false;
      let canSendEmail = false;

      for (const table of candidateTables) {
        const readDecision = await deps.accessGate.authorizeTableAction(
          actor,
          table.name,
          'read',
          executor,
        );

        const disallowDirectCreate =
          table.isView ||
          table.name === 'system_files' ||
          table.name === 'system_api_tokens' ||
          table.name === 'system_settings' ||
          table.name === 'system_tables' ||
          table.name === 'system_jobs' ||
          table.name === 'system_emails';

        const disallowDirectUpdate =
          table.isView || table.name === 'system_jobs' || table.name === 'system_emails';

        const disallowDirectDelete =
          table.isView ||
          table.name === 'system_settings' ||
          table.name === 'system_tables';

        const createDecision: AccessDecision | undefined = disallowDirectCreate
          ? undefined
          : await deps.accessGate.authorizeTableAction(
              actor,
              table.name,
              'create',
              executor,
            );

        const updateDecision: AccessDecision | undefined = disallowDirectUpdate
          ? undefined
          : await deps.accessGate.authorizeTableAction(
              actor,
              table.name,
              'update',
              executor,
            );

        if (table.name === 'system_jobs') {
          const jobsUpdateDecision = await deps.accessGate.authorizeTableAction(
            actor,
            'system_jobs',
            'update',
            executor,
          );
          if (jobsUpdateDecision.allowed) {
            canRetryJob = true;
          }
        }

        if (
          allowSystemTables &&
          Boolean(deps.emailService) &&
          table.name === 'system_emails'
        ) {
          if (
            actor.isAdmin ||
            (
              await deps.accessGate.authorizeTableAction(
                actor,
                'system_emails',
                'create',
                executor,
              )
            ).allowed
          ) {
            canSendEmail = true;
          }
        }

        const deleteDecision: AccessDecision | undefined = disallowDirectDelete
          ? undefined
          : await deps.accessGate.authorizeTableAction(
              actor,
              table.name,
              'delete',
              executor,
            );

        const canRead = readDecision.allowed;
        const canCreate = createDecision?.allowed === true;
        const canUpdate = updateDecision?.allowed === true;
        const canDelete = deleteDecision?.allowed === true;

        const permittedActions: TableAction[] = [];
        if (canRead) {
          permittedActions.push('read');
          canReadAny = true;
        }
        if (canCreate) {
          permittedActions.push('create');
          canCreateAny = true;
        }
        if (canUpdate) {
          permittedActions.push('update');
          canUpdateAny = true;
        }
        if (canDelete) {
          permittedActions.push('delete');
          canDeleteAny = true;
        }

        if (permittedActions.length === 0) {
          continue;
        }

        const readableColumns: McpAccessibleColumnInfo[] = [];
        const readableColumnNames = new Set<string>();
        const writableColumns: string[] = [];
        const writableColumnNames = new Set<string>();

        for (const col of table.columns.values()) {
          if (
            isWriteOnlyColumn(table.name, col.name) ||
            (table.name === 'system_settings' && col.name === 'id')
          ) {
            continue;
          }

          if (
            canRead &&
            (readDecision.allowedFields === '*' ||
              readDecision.allowedFields.has(col.name))
          ) {
            readableColumns.push({
              name: col.name,
              type: col.udtName,
              jsonType: col.isLargeInteger ? 'string' : col.jsonType,
              nullable: col.isNullable,
              hasDefault: col.hasDefault,
              isPrimaryKey: col.isPrimaryKey,
              ...(col.isEnum && col.enumValues
                ? { enumValues: [...col.enumValues] }
                : {}),
            });
            readableColumnNames.add(col.name);
          }

          const isAdminOnlySystemUsersColumn =
            table.name === 'system_users' &&
            !actor.isAdmin &&
            (col.name === 'is_admin' || col.name === 'kind');

          const isImmutableSystemTriggerCol =
            table.name === 'system_triggers' &&
            IMMUTABLE_SYSTEM_TRIGGER_COLUMNS.has(col.name);

          const creatableField =
            canCreate &&
            !isAdminOnlySystemUsersColumn &&
            !isImmutableSystemTriggerCol &&
            (createDecision.allowedFields === '*' ||
              createDecision.allowedFields.has(col.name));

          const isImmutableOnUpdate =
            isAdminOnlySystemUsersColumn ||
            isImmutableSystemTriggerCol ||
            (table.name === 'system_files' &&
              IMMUTABLE_SYSTEM_FILE_COLUMNS.has(col.name)) ||
            (table.name === 'system_api_tokens' &&
              IMMUTABLE_SYSTEM_API_TOKEN_COLUMNS.has(col.name)) ||
            (table.name === 'system_settings' &&
              IMMUTABLE_SYSTEM_SETTINGS_COLUMNS.has(col.name)) ||
            (table.name === 'system_tables' &&
              IMMUTABLE_SYSTEM_TABLE_COLUMNS.has(col.name));

          const updatableField =
            canUpdate &&
            !isImmutableOnUpdate &&
            (updateDecision.allowedFields === '*' ||
              updateDecision.allowedFields.has(col.name));

          if (creatableField || updatableField) {
            writableColumns.push(col.name);
            writableColumnNames.add(col.name);
          }
        }

        if (table.name === 'system_users') {
          const canWritePassword =
            (canCreate &&
              (createDecision.allowedFields === '*' ||
                createDecision.allowedFields.has('password') ||
                createDecision.allowedFields.has('password_hash'))) ||
            (canUpdate &&
              (updateDecision.allowedFields === '*' ||
                updateDecision.allowedFields.has('password') ||
                updateDecision.allowedFields.has('password_hash')));
          if (canWritePassword && !writableColumnNames.has('password')) {
            writableColumns.push('password');
            writableColumnNames.add('password');
          }
        }

        if (table.name === 'system_triggers') {
          const canWriteSigningSecret =
            (canCreate &&
              (createDecision.allowedFields === '*' ||
                createDecision.allowedFields.has('signing_secret'))) ||
            (canUpdate &&
              (updateDecision.allowedFields === '*' ||
                updateDecision.allowedFields.has('signing_secret')));
          if (canWriteSigningSecret && !writableColumnNames.has('signing_secret')) {
            writableColumns.push('signing_secret');
            writableColumnNames.add('signing_secret');
          }

          const canWriteWebhookSecret =
            (canCreate &&
              (createDecision.allowedFields === '*' ||
                createDecision.allowedFields.has('webhook_secret') ||
                createDecision.allowedFields.has('webhook_secret_hash') ||
                createDecision.allowedFields.has('webhook_secret_env'))) ||
            (canUpdate &&
              (updateDecision.allowedFields === '*' ||
                updateDecision.allowedFields.has('webhook_secret') ||
                updateDecision.allowedFields.has('webhook_secret_hash') ||
                updateDecision.allowedFields.has('webhook_secret_env')));
          if (canWriteWebhookSecret && !writableColumnNames.has('webhook_secret')) {
            writableColumns.push('webhook_secret');
            writableColumnNames.add('webhook_secret');
          }
        }

        rawAccessMap.set(table.name, {
          table,
          permittedActions,
          readableColumns,
          readableColumnNames,
          writableColumns,
          writableColumnNames,
          canRead,
          canCreate,
          canUpdate,
          canDelete,
        });
      }

      const tables: McpAccessibleTableInfo[] = [];
      for (const info of rawAccessMap.values()) {
        const permittedRelations: RelationSchema[] = [];

        for (const rel of info.table.relations.values()) {
          if (rel.kind === 'many-to-one') {
            if (
              rawAccessMap.has(rel.targetTable) &&
              (info.readableColumnNames.has(rel.sourceColumn) ||
                info.writableColumnNames.has(rel.sourceColumn))
            ) {
              permittedRelations.push({ ...rel });
            }
            continue;
          }

          if (rel.kind === 'one-to-many') {
            if (rawAccessMap.has(rel.targetTable)) {
              permittedRelations.push({ ...rel });
            }
            continue;
          }

          if (rel.kind === 'many-to-many') {
            if (
              rawAccessMap.has(rel.junctionTable) &&
              rawAccessMap.has(rel.targetTable)
            ) {
              permittedRelations.push({ ...rel });
            }
            continue;
          }

          const permittedAllowedTables = rel.allowedTables.filter((targetName) =>
            rawAccessMap.has(targetName),
          );
          const canReadPolymorphicPair =
            info.readableColumnNames.has(rel.typeColumn) &&
            info.readableColumnNames.has(rel.keyColumn);
          const canWritePolymorphicPair =
            info.writableColumnNames.has(rel.typeColumn) &&
            info.writableColumnNames.has(rel.keyColumn);
          if (
            permittedAllowedTables.length > 0 &&
            (canReadPolymorphicPair || canWritePolymorphicPair)
          ) {
            permittedRelations.push({
              ...rel,
              allowedTables: permittedAllowedTables,
            });
          }
        }

        tables.push({
          name: info.table.name,
          isView: info.table.isView,
          isSystem: info.table.isSystem,
          primaryKey: [...info.table.primaryKey],
          permittedActions: info.permittedActions,
          readableColumns: info.readableColumns,
          writableColumns: info.writableColumns,
          relations: permittedRelations,
        });
      }

      const canBatch = await deps.accessGate.authorizeSystemAction(
        actor,
        'batch',
        executor,
      );
      const canManageSchema = await deps.accessGate.authorizeSystemAction(
        actor,
        'schema:manage',
        executor,
      );
      const canInvokeAutomations = allowSystemTables
        ? actor.isAdmin ||
          (
            await deps.accessGate.authorizeTableAction(
              actor,
              'system_automations',
              'create',
              executor,
            )
          ).allowed
        : false;

      return {
        tables,
        canReadAny,
        canCreateAny,
        canUpdateAny,
        canDeleteAny,
        canBatch,
        canManageSchema,
        canManageReleases: actor.isAdmin,
        canInvokeAutomations,
        canRetryJob: allowSystemTables && canRetryJob,
        canSendEmail: allowSystemTables && Boolean(deps.emailService) && canSendEmail,
      };
    });
  };

  const ensureAiActor = (actor: RequestActor): void => {
    if (!actor.userId) {
      throw new AppError('UNAUTHORIZED', 'Authentication is required for /system/mcp');
    }
    if (actor.userKind !== 'ai') {
      throw new AppError(
        'FORBIDDEN',
        'Only "ai" users are permitted to access /system/mcp',
      );
    }
  };

  const listToolsForActor = async (actor: RequestActor): Promise<McpToolDefinition[]> => {
    ensureAiActor(actor);
    const capabilities = await resolveCallerCapabilities(actor);
    return buildPermittedToolDefinitions(capabilities);
  };

  const buildWriteContext = (
    actor: RequestActor,
    schemaRegistry: SchemaRegistry,
  ): WriteContext => ({
    schemaRegistry,
    accessGate: deps.accessGate,
    actor,
    compileFilter: compileFilterToSql,
    maxNestingDepth: deps.config.maxNestingDepth,
    storageAdapter: deps.storageAdapter,
  });

  const resolveExposedTableOrThrow = (
    schemaRegistry: SchemaRegistry,
    tableName: string,
  ): TableSchema => {
    const table = schemaRegistry.tables.get(tableName);
    if (
      !table ||
      table.isInternal ||
      INTERNAL_SYSTEM_TABLES.has(table.name.toLowerCase()) ||
      (!deps.config.enableSystemTables && table.isSystem)
    ) {
      throw new AppError('NOT_FOUND');
    }
    return table;
  };

  const requireSchemaManage = async (actor: RequestActor): Promise<void> => {
    const allowed = await deps.accessGate.authorizeSystemAction(actor, 'schema:manage');
    if (!allowed) {
      throw new AppError('NOT_FOUND');
    }
  };

  const executeToolDispatch = async (
    toolName: string,
    args: Record<string, unknown>,
    actor: RequestActor,
  ): Promise<unknown> => {
    switch (toolName) {
      case 'list_tables': {
        const includeSystemTables = readOptionalBooleanArg(args, 'includeSystemTables');
        const snapshot = await resolveCallerCapabilities(actor, includeSystemTables);
        return {
          tables: snapshot.tables,
        };
      }

      case 'query_records': {
        rejectLegacyArgs(args, {
          fields: 'use "select" instead',
          deep: 'use "include" instead',
          meta: 'meta.next_cursor is returned automatically; use "count": true for total count',
        });
        const tableName = requireNonEmptyStringArg(args, 'table');
        const schemaRegistry = deps.getSchemaRegistry();
        const table = resolveExposedTableOrThrow(schemaRegistry, tableName);

        const select = readOptionalStringOrArrayArg(args, 'select');
        const filter = readOptionalFilterArg(args, 'filter');
        const sort = readOptionalSortArg(args, 'sort');
        const include = readOptionalIncludeArg(args, 'include');
        const limit = readOptionalNonNegativeIntArg(args, 'limit');
        const offset = readOptionalNonNegativeIntArg(args, 'offset');
        const after = readOptionalStringArg(args, 'after');
        const count = readOptionalBooleanArg(args, 'count');
        const aggregate = readOptionalAggregateArg(args, 'aggregate');
        const groupBy = readOptionalStringOrArrayArg(args, 'groupBy');

        return deps.dbClient.withTimeout(async (trx) => {
          const accessDecision = await deps.accessGate.authorizeTableAction(
            actor,
            table.name,
            'read',
            trx,
          );
          if (!accessDecision.allowed) {
            throw new AppError('NOT_FOUND');
          }

          if (aggregate !== undefined) {
            return executeAggregateQuery({
              db: trx,
              schemaRegistry,
              accessGate: deps.accessGate,
              config: deps.config,
              actor,
              table,
              accessDecision,
              aggregate,
              groupBy,
              filter,
              limit,
              offset,
            });
          }

          return executeListQuery({
            db: trx,
            schemaRegistry,
            accessGate: deps.accessGate,
            config: deps.config,
            actor,
            table,
            accessDecision,
            select,
            filter,
            sort,
            limit,
            offset,
            after,
            include,
            count,
          });
        });
      }

      case 'get_record': {
        rejectLegacyArgs(args, {
          fields: 'use "select" instead',
          deep: 'use "include" instead',
        });
        const tableName = requireNonEmptyStringArg(args, 'table');
        const id = requireRecordIdArg(args, 'id');
        const select = readOptionalStringOrArrayArg(args, 'select');
        const include = readOptionalIncludeArg(args, 'include');

        const schemaRegistry = deps.getSchemaRegistry();
        const table = resolveExposedTableOrThrow(schemaRegistry, tableName);

        const record = await deps.dbClient.withTimeout(async (trx) => {
          const accessDecision = await deps.accessGate.authorizeTableAction(
            actor,
            table.name,
            'read',
            trx,
          );
          if (!accessDecision.allowed) {
            throw new AppError('NOT_FOUND');
          }

          return executeGetByIdQuery({
            db: trx,
            schemaRegistry,
            accessGate: deps.accessGate,
            config: deps.config,
            actor,
            table,
            accessDecision,
            id,
            select,
            include,
          });
        });

        return { data: record };
      }

      case 'create_record': {
        const tableName = requireNonEmptyStringArg(args, 'table');
        const data = requirePlainObjectArg(args, 'data');
        const confirmDelete = readOptionalBooleanArg(args, 'confirmDelete');

        const schemaRegistry = deps.getSchemaRegistry();
        const table = resolveExposedTableOrThrow(schemaRegistry, tableName);
        const maxScanDepth = Math.max(
          MAX_NESTED_DELETE_SCAN_DEPTH,
          deps.config.maxNestingDepth + 2,
        );

        if (
          containsNestedRelationDelete(table, data, schemaRegistry, 0, maxScanDepth) &&
          confirmDelete !== true
        ) {
          const decision = await deps.accessGate.authorizeTableAction(
            actor,
            table.name,
            'create',
          );
          if (!decision.allowed) {
            throw new AppError('NOT_FOUND');
          }
          if (table.isView) {
            throw new AppError('READ_ONLY_VIEW', `View "${table.name}" is read-only`);
          }
          if (table.name === 'system_files') {
            throw new AppError(
              'BAD_REQUEST',
              'Use POST /system/files/upload to create files',
              { table: 'system_files' },
            );
          }
          if (table.name === 'system_api_tokens') {
            throw new AppError(
              'BAD_REQUEST',
              'Use POST /system/api_tokens to mint API tokens',
              { table: 'system_api_tokens' },
            );
          }
          if (table.name === 'system_settings') {
            throw new AppError(
              'BAD_REQUEST',
              'system_settings singleton row is server-managed; use PATCH /system/settings',
              { table: 'system_settings' },
            );
          }
          if (table.name === 'system_tables') {
            throw new AppError(
              'BAD_REQUEST',
              'system_tables rows are managed automatically through schema changes',
              { table: 'system_tables' },
            );
          }
          if (table.name === 'system_jobs') {
            throw new AppError(
              'BAD_REQUEST',
              'system_jobs rows are managed by the trigger engine and cannot be created or updated directly',
              { table: 'system_jobs' },
            );
          }
          if (table.name === 'system_emails') {
            throw new AppError(
              'BAD_REQUEST',
              'Use POST /system/emails/send to send emails; system_emails rows cannot be created or updated directly',
              { table: 'system_emails' },
            );
          }
          throw new AppError(
            'BAD_REQUEST',
            'Nested delete operations via MCP require confirmDelete: true',
            { tool: 'create_record', confirmDeleteRequired: true },
          );
        }

        const record = await executeSingleWrite(
          deps.dbClient,
          {
            action: 'create',
            table: table.name,
            data,
          },
          buildWriteContext(actor, schemaRegistry),
          deps.plugins,
        );

        return { data: record };
      }

      case 'update_record': {
        const tableName = requireNonEmptyStringArg(args, 'table');
        const id = requireRecordIdArg(args, 'id');
        const data = requirePlainObjectArg(args, 'data');
        const confirmDelete = readOptionalBooleanArg(args, 'confirmDelete');

        const schemaRegistry = deps.getSchemaRegistry();
        const table = resolveExposedTableOrThrow(schemaRegistry, tableName);
        const maxScanDepth = Math.max(
          MAX_NESTED_DELETE_SCAN_DEPTH,
          deps.config.maxNestingDepth + 2,
        );

        if (
          containsNestedRelationDelete(table, data, schemaRegistry, 0, maxScanDepth) &&
          confirmDelete !== true
        ) {
          const decision = await deps.accessGate.authorizeTableAction(
            actor,
            table.name,
            'update',
          );
          if (!decision.allowed) {
            throw new AppError('NOT_FOUND');
          }
          if (table.isView) {
            throw new AppError('READ_ONLY_VIEW', `View "${table.name}" is read-only`);
          }
          if (table.name === 'system_jobs') {
            throw new AppError(
              'BAD_REQUEST',
              'system_jobs rows are managed by the trigger engine and cannot be created or updated directly',
              { table: 'system_jobs' },
            );
          }
          if (table.name === 'system_emails') {
            throw new AppError(
              'BAD_REQUEST',
              'Use POST /system/emails/send to send emails; system_emails rows cannot be created or updated directly',
              { table: 'system_emails' },
            );
          }
          throw new AppError(
            'BAD_REQUEST',
            'Nested delete operations via MCP require confirmDelete: true',
            { tool: 'update_record', confirmDeleteRequired: true },
          );
        }

        const record = await executeSingleWrite(
          deps.dbClient,
          {
            action: 'update',
            table: table.name,
            id,
            data,
          },
          buildWriteContext(actor, schemaRegistry),
          deps.plugins,
        );

        return { data: record };
      }

      case 'delete_record': {
        const tableName = requireNonEmptyStringArg(args, 'table');
        const id = requireRecordIdArg(args, 'id');
        const confirmDelete = readOptionalBooleanArg(args, 'confirmDelete');

        const schemaRegistry = deps.getSchemaRegistry();
        const table = resolveExposedTableOrThrow(schemaRegistry, tableName);

        const deleteDecision = await deps.accessGate.authorizeTableAction(
          actor,
          table.name,
          'delete',
        );
        if (!deleteDecision.allowed) {
          throw new AppError('NOT_FOUND');
        }
        if (table.isView) {
          throw new AppError('READ_ONLY_VIEW', `View "${table.name}" is read-only`);
        }
        if (table.name === 'system_settings') {
          throw new AppError(
            'BAD_REQUEST',
            'system_settings singleton row is server-managed; use PATCH /system/settings',
            { table: 'system_settings' },
          );
        }
        if (table.name === 'system_tables') {
          throw new AppError(
            'BAD_REQUEST',
            'system_tables rows are managed automatically through schema changes',
            { table: 'system_tables' },
          );
        }

        if (confirmDelete !== true) {
          throw new AppError(
            'BAD_REQUEST',
            'Deleting a record via MCP requires confirmDelete: true',
            { tool: 'delete_record', confirmDeleteRequired: true },
          );
        }

        const record = await executeSingleWrite(
          deps.dbClient,
          {
            action: 'delete',
            table: table.name,
            id,
          },
          buildWriteContext(actor, schemaRegistry),
          deps.plugins,
        );

        return { data: record };
      }

      case 'delete_records_by_filter': {
        const tableName = requireNonEmptyStringArg(args, 'table');
        const rawFilter = args.filter;
        const confirmDelete = readOptionalBooleanArg(args, 'confirmDelete');

        const schemaRegistry = deps.getSchemaRegistry();
        const table = resolveExposedTableOrThrow(schemaRegistry, tableName);

        const deleteDecision = await deps.accessGate.authorizeTableAction(
          actor,
          table.name,
          'delete',
        );
        if (!deleteDecision.allowed) {
          throw new AppError('NOT_FOUND');
        }
        if (table.isView) {
          throw new AppError('READ_ONLY_VIEW', `View "${table.name}" is read-only`);
        }
        if (table.name === 'system_settings') {
          throw new AppError(
            'BAD_REQUEST',
            'system_settings singleton row is server-managed; use PATCH /system/settings',
            { table: 'system_settings' },
          );
        }
        if (table.name === 'system_tables') {
          throw new AppError(
            'BAD_REQUEST',
            'system_tables rows are managed automatically through schema changes',
            { table: 'system_tables' },
          );
        }

        if (
          rawFilter === undefined ||
          rawFilter === null ||
          (typeof rawFilter === 'string' && rawFilter.trim().length === 0) ||
          (typeof rawFilter !== 'string' && !isPlainObject(rawFilter)) ||
          (isPlainObject(rawFilter) && Object.keys(rawFilter).length === 0)
        ) {
          throw new AppError(
            'BAD_REQUEST',
            'Argument "filter" is required and must be a non-empty filter object',
          );
        }

        if (confirmDelete !== true) {
          throw new AppError(
            'BAD_REQUEST',
            'Deleting records by filter via MCP requires confirmDelete: true',
            { tool: 'delete_records_by_filter', confirmDeleteRequired: true },
          );
        }

        const outcome = await executeFilterDelete(
          deps.dbClient,
          {
            table: table.name,
            filter: rawFilter,
          },
          buildWriteContext(actor, schemaRegistry),
          { plugins: deps.plugins },
        );

        return {
          data: outcome.records,
          meta: { deleted_count: outcome.deletedCount },
        };
      }

      case 'run_batch': {
        const schemaRegistry = deps.getSchemaRegistry();
        const maxScanDepth = Math.max(
          MAX_NESTED_DELETE_SCAN_DEPTH,
          deps.config.maxNestingDepth + 2,
        );

        const { rawOps, confirmDelete } = await runWithOptionalExecutor(async (trx) => {
          const canBatch = await deps.accessGate.authorizeSystemAction(
            actor,
            'batch',
            trx,
          );
          if (!canBatch) {
            throw new AppError('NOT_FOUND');
          }

          const operations = args.operations;
          if (!Array.isArray(operations) || operations.length === 0) {
            throw new AppError(
              'BAD_REQUEST',
              'Argument "operations" must be a non-empty array',
            );
          }

          const parsedConfirmDelete = readOptionalBooleanArg(args, 'confirmDelete');

          for (let i = 0; i < operations.length; i += 1) {
            const step: unknown = operations[i];
            if (!isPlainObject(step) || typeof step.table !== 'string') {
              continue;
            }
            if (step.table.trim().length === 0) {
              continue;
            }
            const stepAction = step.action;
            if (
              stepAction !== 'create' &&
              stepAction !== 'update' &&
              stepAction !== 'delete'
            ) {
              continue;
            }
            const target = schemaRegistry.tables.get(step.table);
            if (
              !target ||
              target.isInternal ||
              INTERNAL_SYSTEM_TABLES.has(target.name.toLowerCase()) ||
              (!deps.config.enableSystemTables && target.isSystem)
            ) {
              throw new AppError('NOT_FOUND', undefined, {
                stepIndex: i,
                table: step.table,
                action: stepAction,
              });
            }
            const stepDecision = await deps.accessGate.authorizeTableAction(
              actor,
              target.name,
              stepAction,
              trx,
            );
            if (!stepDecision.allowed) {
              throw new AppError('NOT_FOUND', undefined, {
                stepIndex: i,
                table: step.table,
                action: stepAction,
              });
            }
            if (
              target.name === 'system_jobs' &&
              (stepAction === 'create' || stepAction === 'update')
            ) {
              throw new AppError(
                'BAD_REQUEST',
                'system_jobs rows are managed by the trigger engine and cannot be created or updated directly',
                { stepIndex: i, table: 'system_jobs', action: stepAction },
              );
            }
            if (
              target.name === 'system_emails' &&
              (stepAction === 'create' || stepAction === 'update')
            ) {
              throw new AppError(
                'BAD_REQUEST',
                'Use POST /system/emails/send to send emails; system_emails rows cannot be created or updated directly',
                { stepIndex: i, table: 'system_emails', action: stepAction },
              );
            }
          }

          return { rawOps: operations, confirmDelete: parsedConfirmDelete };
        });

        if (
          batchContainsDestructiveOperation(rawOps, schemaRegistry, maxScanDepth) &&
          confirmDelete !== true
        ) {
          throw new AppError(
            'BAD_REQUEST',
            'Batch operations containing deletes require confirmDelete: true',
            { tool: 'run_batch', confirmDeleteRequired: true },
          );
        }

        const results = await executeBatchWrites(
          deps.dbClient,
          { operations: rawOps as BatchOperationInput[] },
          buildWriteContext(actor, schemaRegistry),
          { plugins: deps.plugins },
        );

        return { data: results };
      }

      case 'inspect_schema': {
        await requireSchemaManage(actor);
        const snapshot = await schemaManager.inspectSchema();
        return { data: snapshot };
      }

      case 'inspect_table': {
        await requireSchemaManage(actor);
        const table = requireNonEmptyStringArg(args, 'table');
        const tableMeta = await schemaManager.inspectTable(table);
        return { data: tableMeta };
      }

      case 'create_table': {
        await requireSchemaManage(actor);
        rejectLegacyArgs(args, {
          fields: 'use "columns" instead',
        });
        const input = parseCreateTableArgs(args);
        const created = await schemaManager.createTable(input);
        return { data: created };
      }

      case 'rename_table': {
        await requireSchemaManage(actor);
        const table = requireNonEmptyStringArg(args, 'table');
        const newName = requireNonEmptyStringArg(args, 'newName');
        const renamed = await schemaManager.renameTable(table, { newName });
        return { data: renamed };
      }

      case 'delete_table': {
        await requireSchemaManage(actor);
        const table = requireNonEmptyStringArg(args, 'table');
        const confirmDelete = readOptionalBooleanArg(args, 'confirmDelete');
        const cascade = readOptionalBooleanArg(args, 'cascade');
        const deleted = await schemaManager.deleteTable(table, {
          confirmDelete,
          cascade,
        });
        return { data: deleted };
      }

      case 'add_column': {
        await requireSchemaManage(actor);
        rejectLegacyArgs(args, {
          field: 'use "column" (or "name" on add_column) instead',
        });
        const table = requireNonEmptyStringArg(args, 'table');
        const columnInput = parseCreateFieldArgs(args);
        const created = await schemaManager.createField(table, columnInput);
        return { data: created };
      }

      case 'update_column': {
        await requireSchemaManage(actor);
        rejectLegacyArgs(args, {
          field: 'use "column" instead',
        });
        const table = requireNonEmptyStringArg(args, 'table');
        const column = requireNonEmptyStringArg(args, 'column');
        const updateInput = parseUpdateFieldArgs(args);
        const updated = await schemaManager.updateField(table, column, updateInput);
        return { data: updated };
      }

      case 'delete_column': {
        await requireSchemaManage(actor);
        rejectLegacyArgs(args, {
          field: 'use "column" instead',
        });
        const table = requireNonEmptyStringArg(args, 'table');
        const column = requireNonEmptyStringArg(args, 'column');
        const confirmDelete = readOptionalBooleanArg(args, 'confirmDelete');
        const deleted = await schemaManager.deleteField(table, column, {
          confirmDelete,
        });
        return { data: deleted };
      }

      case 'create_relationship': {
        await requireSchemaManage(actor);
        const relInput = parseCreateRelationshipArgs(args);
        const created = await schemaManager.createRelationship(relInput);
        return { data: created };
      }

      case 'update_relationship': {
        await requireSchemaManage(actor);
        const table = requireNonEmptyStringArg(args, 'table');
        const constraintName = requireNonEmptyStringArg(args, 'constraintName');
        const updateInput = parseUpdateRelationshipArgs(args);
        const updated = await schemaManager.updateRelationship(
          table,
          constraintName,
          updateInput,
        );
        return { data: updated };
      }

      case 'delete_relationship': {
        await requireSchemaManage(actor);
        const table = requireNonEmptyStringArg(args, 'table');
        const constraintName = requireNonEmptyStringArg(args, 'constraintName');
        const dropColumn = readOptionalBooleanArg(args, 'dropColumn');
        const confirmDelete = readOptionalBooleanArg(args, 'confirmDelete');
        const deleted = await schemaManager.deleteRelationship(table, constraintName, {
          dropColumn,
          confirmDelete,
        });
        return { data: deleted };
      }

      case 'invoke_automation': {
        if (!deps.config.enableSystemTables || !deps.triggerService) {
          throw new AppError('NOT_FOUND');
        }
        if (!actor.isAdmin) {
          const autoDecision = await deps.accessGate.authorizeTableAction(
            actor,
            'system_automations',
            'create',
          );
          if (!autoDecision.allowed) {
            throw new AppError('NOT_FOUND');
          }
        }
        const idOrSlug = requireNonEmptyStringArg(args, 'idOrSlug');
        const payload =
          args.payload === undefined || args.payload === null
            ? undefined
            : requirePlainObjectArg(args, 'payload');
        const result = await deps.triggerService.invokeAutomation({
          idOrSlug,
          actor,
          body: payload,
          enforceAutomationPolicy: true,
        });
        return { data: result.data };
      }

      case 'retry_job': {
        if (!deps.config.enableSystemTables || !deps.triggerService) {
          throw new AppError('NOT_FOUND');
        }
        if (!actor.isAdmin) {
          const jobsDecision = await deps.accessGate.authorizeTableAction(
            actor,
            'system_jobs',
            'update',
          );
          if (!jobsDecision.allowed) {
            throw new AppError('NOT_FOUND');
          }
        }
        const id = requireNonEmptyStringArg(args, 'id');
        const retried = await deps.triggerService.retryJob(actor, id);
        return { data: retried };
      }

      case 'send_email': {
        if (!deps.config.enableSystemTables || !deps.emailService) {
          throw new AppError('NOT_FOUND');
        }
        if (!actor.isAdmin) {
          const emailDecision = await deps.accessGate.authorizeTableAction(
            actor,
            'system_emails',
            'create',
          );
          if (!emailDecision.allowed) {
            throw new AppError('NOT_FOUND');
          }
        }
        const queued = await deps.emailService.sendEmail(actor, args);
        return { data: queued };
      }

      case 'export_release_snapshot': {
        if (!actor.isAdmin) {
          throw new AppError('NOT_FOUND');
        }
        const { snapshot, warnings } = await exportReleaseSnapshot(
          deps.dbClient.db,
          deps.config.databaseSchema,
        );
        return { data: snapshot, warnings };
      }

      case 'plan_release': {
        if (!actor.isAdmin) {
          throw new AppError('NOT_FOUND');
        }
        if (!Object.prototype.hasOwnProperty.call(args, 'snapshot')) {
          throw new ReleaseError(
            400,
            'INVALID_SNAPSHOT',
            'Argument "snapshot" is required',
          );
        }
        const desired = validateReleaseSnapshot(args.snapshot);
        const { snapshot: current } = await exportReleaseSnapshot(
          deps.dbClient.db,
          deps.config.databaseSchema,
        );
        const plan = computeReleasePlan(current, desired, deps.env ?? process.env);
        return { data: plan };
      }

      case 'apply_release': {
        if (!actor.isAdmin) {
          throw new AppError('NOT_FOUND');
        }
        if (!Object.prototype.hasOwnProperty.call(args, 'snapshot')) {
          throw new ReleaseError(
            400,
            'INVALID_SNAPSHOT',
            'Argument "snapshot" is required',
          );
        }
        const expectedPlanHash = readOptionalStringArg(args, 'expectedPlanHash');
        const allowDestructive = readOptionalBooleanArg(args, 'allowDestructive');
        const result = await applyReleaseSnapshot({
          dbClient: deps.dbClient,
          schemaName: deps.config.databaseSchema,
          desiredSnapshot: args.snapshot,
          expectedPlanHash,
          allowDestructive,
          env: deps.env ?? process.env,
          refreshSchema: deps.refreshSchema,
          reloadWebsocketsState: deps.reloadWebsocketsState,
        });
        return { data: result };
      }

      default:
        throw new AppError('NOT_FOUND', `Unknown or unpermitted MCP tool "${toolName}"`);
    }
  };

  const callToolForActor = async (
    toolName: string,
    rawArgs: Record<string, unknown> | undefined,
    actor: RequestActor,
  ): Promise<McpToolCallResult> => {
    ensureAiActor(actor);
    try {
      const payload = await executeToolDispatch(toolName, rawArgs ?? {}, actor);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    } catch (err) {
      const mapped = mapDatabaseError(err);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(mapped.toResponseBody(), null, 2),
          },
        ],
        isError: true,
      };
    }
  };

  const handleRequestMessage = async (
    id: McpJsonRpcId,
    method: string,
    rawParams: unknown,
    actor: RequestActor,
  ): Promise<McpJsonRpcResponse> => {
    if (method === 'initialize') {
      const negotiatedVersion = negotiateProtocolVersion(rawParams);
      return makeJsonRpcSuccess(id, {
        protocolVersion: negotiatedVersion,
        capabilities: {
          tools: {
            listChanged: false,
          },
        },
        serverInfo: {
          name: MCP_SERVER_NAME,
          version: MCP_SERVER_VERSION,
        },
        instructions: MCP_SERVER_INSTRUCTIONS,
      });
    }

    if (method === 'ping') {
      return makeJsonRpcSuccess(id, {});
    }

    if (method === 'tools/list') {
      const tools = await listToolsForActor(actor);
      return makeJsonRpcSuccess(id, { tools });
    }

    if (method === 'tools/call') {
      if (!isPlainObject(rawParams)) {
        return makeJsonRpcError(
          id,
          MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS,
          'Invalid params: tools/call requires an object with "name"',
        );
      }

      const rawName = rawParams.name;
      if (typeof rawName !== 'string' || rawName.trim().length === 0) {
        return makeJsonRpcError(
          id,
          MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS,
          'Invalid params: tool "name" must be a non-empty string',
        );
      }

      const rawToolArgs = rawParams.arguments;
      if (rawToolArgs !== undefined && !isPlainObject(rawToolArgs)) {
        return makeJsonRpcError(
          id,
          MCP_JSONRPC_ERROR_CODES.INVALID_PARAMS,
          'Invalid params: tool "arguments" must be a JSON object when provided',
        );
      }

      const callResult = await callToolForActor(rawName.trim(), rawToolArgs, actor);
      return makeJsonRpcSuccess(id, {
        content: callResult.content,
        ...(callResult.isError === true ? { isError: true } : {}),
      });
    }

    return makeJsonRpcError(
      id,
      MCP_JSONRPC_ERROR_CODES.METHOD_NOT_FOUND,
      `Method not found: ${method}`,
    );
  };

  const handlePayload = async (
    body: unknown,
    actor: RequestActor,
  ): Promise<McpHandlePayloadResult> => {
    ensureAiActor(actor);
    if (Array.isArray(body)) {
      if (body.length === 0) {
        return {
          kind: 'json',
          statusCode: 400,
          payload: makeJsonRpcError(
            null,
            MCP_JSONRPC_ERROR_CODES.INVALID_REQUEST,
            'Invalid Request: batch array must not be empty',
          ),
        };
      }

      if (body.length > MAX_MCP_BATCH_SIZE) {
        return {
          kind: 'json',
          statusCode: 400,
          payload: makeJsonRpcError(
            null,
            MCP_JSONRPC_ERROR_CODES.INVALID_REQUEST,
            `Invalid Request: batch array exceeds maximum size of ${MAX_MCP_BATCH_SIZE}`,
          ),
        };
      }

      const batchResponses: McpJsonRpcResponse[] = [];
      for (const item of body) {
        const validated = validateSingleMessage(item);
        if (validated.kind === 'invalid') {
          batchResponses.push(
            makeJsonRpcError(
              validated.id,
              MCP_JSONRPC_ERROR_CODES.INVALID_REQUEST,
              'Invalid Request',
            ),
          );
          continue;
        }

        if (validated.kind === 'notification') {
          continue;
        }

        const response = await handleRequestMessage(
          validated.id,
          validated.method,
          validated.params,
          actor,
        );
        batchResponses.push(response);
      }

      if (batchResponses.length === 0) {
        return { kind: 'accepted' };
      }

      return {
        kind: 'json',
        statusCode: 200,
        payload: batchResponses,
      };
    }

    const validated = validateSingleMessage(body);
    if (validated.kind === 'invalid') {
      return {
        kind: 'json',
        statusCode: 400,
        payload: makeJsonRpcError(
          validated.id,
          MCP_JSONRPC_ERROR_CODES.INVALID_REQUEST,
          'Invalid Request',
        ),
      };
    }

    if (validated.kind === 'notification') {
      return { kind: 'accepted' };
    }

    const response = await handleRequestMessage(
      validated.id,
      validated.method,
      validated.params,
      actor,
    );
    return {
      kind: 'json',
      statusCode: 200,
      payload: response,
    };
  };

  return {
    handlePayload,
    listToolsForActor,
    callToolForActor,
  };
}

function buildPermittedToolDefinitions(
  capabilities: CallerCapabilitiesSnapshot,
): McpToolDefinition[] {
  const tools: McpToolDefinition[] = [
    {
      name: 'list_tables',
      description:
        'List all tables and views your AI user is permitted to access, including permitted actions, readable/writable columns, primary keys, and permitted relations.',
      annotations: {
        title: 'List Accessible Tables',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        properties: {
          includeSystemTables: {
            type: 'boolean',
            description:
              'Include permitted system_* platform tables in the listing (default: true).',
          },
        },
        additionalProperties: false,
      },
    },
  ];

  if (capabilities.canReadAny) {
    tools.push(
      {
        name: 'query_records',
        description:
          'Query, filter, sort, paginate, join nested/polymorphic relations, or aggregate records from a permitted table or view.',
        annotations: {
          title: 'Query Records',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        inputSchema: {
          type: 'object',
          required: ['table'],
          properties: {
            table: {
              type: 'string',
              description: 'Target table or view name.',
            },
            select: {
              oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
              description:
                'Scalar columns and nested relation paths (e.g. ["id", "title", "author.name"]).',
            },
            filter: {
              type: 'object',
              description:
                'CamelCase filter object (e.g. { "status": { "_equals": "published" } }).',
              additionalProperties: true,
            },
            sort: {
              oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
              description:
                'Sort columns; prefix with "-" for descending order (e.g. "-created_at,id").',
            },
            include: {
              type: 'object',
              description:
                'Per-relation nested options (filter, sort, limit) keyed by relation name.',
              additionalProperties: true,
            },
            limit: {
              type: 'integer',
              minimum: 0,
              description: 'Maximum number of rows to return.',
            },
            offset: {
              type: 'integer',
              minimum: 0,
              description: 'Row offset for offset pagination.',
            },
            after: {
              type: 'string',
              description: 'Signed keyset pagination bookmark from meta.next_cursor.',
            },
            count: {
              type: 'boolean',
              description: 'Set to true to include meta.total_count in the response.',
            },
            aggregate: {
              type: 'object',
              description:
                'Aggregate specification (count, sum, avg, min, max), e.g. { "count": ["*"] }.',
              additionalProperties: true,
            },
            groupBy: {
              oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
              description: 'Columns for grouped aggregations.',
            },
          },
          additionalProperties: false,
        },
      },
      {
        name: 'get_record',
        description:
          'Fetch a single permitted record by its primary key ID, with optional nested relation columns.',
        annotations: {
          title: 'Get Record by ID',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        inputSchema: {
          type: 'object',
          required: ['table', 'id'],
          properties: {
            table: {
              type: 'string',
              description: 'Target table or view name.',
            },
            id: {
              oneOf: [{ type: 'string' }, { type: 'integer' }],
              description: 'Primary key value of the record.',
            },
            select: {
              oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
              description: 'Scalar columns and nested relation paths.',
            },
            include: {
              type: 'object',
              description: 'Per-relation nested options (filter, sort, limit).',
              additionalProperties: true,
            },
          },
          additionalProperties: false,
        },
      },
    );
  }

  if (capabilities.canCreateAny) {
    tools.push({
      name: 'create_record',
      description:
        'Create a new record in a permitted table (supports transactional nested M2O, O2M, and M2M payloads).',
      annotations: {
        title: 'Create Record',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['table', 'data'],
        properties: {
          table: {
            type: 'string',
            description: 'Target writable table name.',
          },
          data: {
            type: 'object',
            description: 'Column values and optional nested relation payloads.',
            additionalProperties: true,
          },
          confirmDelete: {
            type: 'boolean',
            description: 'Set to true only when data includes nested relation deletes.',
          },
        },
        additionalProperties: false,
      },
    });
  }

  if (capabilities.canUpdateAny) {
    tools.push({
      name: 'update_record',
      description:
        'Update an existing record by primary key ID in a permitted table (supports transactional nested relation payloads).',
      annotations: {
        title: 'Update Record',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['table', 'id', 'data'],
        properties: {
          table: {
            type: 'string',
            description: 'Target writable table name.',
          },
          id: {
            oneOf: [{ type: 'string' }, { type: 'integer' }],
            description: 'Primary key value of the record to update.',
          },
          data: {
            type: 'object',
            description: 'Column values and optional nested relation updates to apply.',
            additionalProperties: true,
          },
          confirmDelete: {
            type: 'boolean',
            description:
              'Set to true when data includes nested relation deletes (delete or _delete: true).',
          },
        },
        additionalProperties: false,
      },
    });
  }

  if (capabilities.canDeleteAny) {
    tools.push(
      {
        name: 'delete_record',
        description:
          'Delete a single permitted record by primary key ID. Requires confirmDelete: true.',
        annotations: {
          title: 'Delete Record',
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        inputSchema: {
          type: 'object',
          required: ['table', 'id', 'confirmDelete'],
          properties: {
            table: {
              type: 'string',
              description: 'Target table name.',
            },
            id: {
              oneOf: [{ type: 'string' }, { type: 'integer' }],
              description: 'Primary key value of the record to delete.',
            },
            confirmDelete: {
              type: 'boolean',
              description: 'Must be set to true to confirm permanent deletion.',
            },
          },
          additionalProperties: false,
        },
      },
      {
        name: 'delete_records_by_filter',
        description:
          'Delete permitted records matching a non-empty camelCase filter expression. Requires confirmDelete: true.',
        annotations: {
          title: 'Delete Records by Filter',
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
        inputSchema: {
          type: 'object',
          required: ['table', 'filter', 'confirmDelete'],
          properties: {
            table: {
              type: 'string',
              description: 'Target table name.',
            },
            filter: {
              type: 'object',
              description: 'Non-empty camelCase filter selecting records to delete.',
              additionalProperties: true,
            },
            confirmDelete: {
              type: 'boolean',
              description: 'Must be set to true to confirm bulk deletion.',
            },
          },
          additionalProperties: false,
        },
      },
    );
  }

  if (capabilities.canBatch) {
    tools.push({
      name: 'run_batch',
      description:
        'Execute multiple create, update, and delete steps atomically in one transaction with { "$ref": "steps[0].id" } references. Requires confirmDelete: true if any step or nested payload deletes rows.',
      annotations: {
        title: 'Run Atomic Batch Writes',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['operations'],
        properties: {
          operations: {
            type: 'array',
            minItems: 1,
            description: 'Ordered write steps executed in a single transaction.',
            items: {
              type: 'object',
              required: ['action', 'table'],
              properties: {
                action: {
                  type: 'string',
                  enum: ['create', 'update', 'delete'],
                },
                table: { type: 'string' },
                id: {},
                data: { type: 'object', additionalProperties: true },
                filter: { type: 'object', additionalProperties: true },
              },
              additionalProperties: false,
            },
          },
          confirmDelete: {
            type: 'boolean',
            description:
              'Required (must be true) when any step has action === "delete" or nested deletes.',
          },
        },
        additionalProperties: false,
      },
    });
  }

  if (capabilities.canInvokeAutomations) {
    tools.push({
      name: 'invoke_automation',
      description: 'Invoke an enabled endpoint automation trigger by its UUID or slug.',
      annotations: {
        title: 'Invoke Automation',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      inputSchema: {
        type: 'object',
        required: ['idOrSlug'],
        properties: {
          idOrSlug: {
            type: 'string',
            description: 'UUID or custom slug of the endpoint trigger to invoke.',
          },
          payload: {
            type: 'object',
            description: 'Optional JSON payload forwarded to the automation body.',
            additionalProperties: true,
          },
        },
        additionalProperties: false,
      },
    });
  }

  if (capabilities.canRetryJob) {
    tools.push({
      name: 'retry_job',
      description:
        'Replay a failed or completed trigger delivery job in system_jobs immediately.',
      annotations: {
        title: 'Retry or Replay Trigger Job',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: {
          id: {
            type: 'string',
            description: 'UUID of the failed or completed system_jobs record to replay.',
          },
        },
        additionalProperties: false,
      },
    });
  }

  if (capabilities.canSendEmail) {
    tools.push({
      name: 'send_email',
      description:
        'Queue an email for background delivery (requires create permission on system_emails).',
      annotations: {
        title: 'Send Email',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      inputSchema: {
        type: 'object',
        required: ['to'],
        properties: {
          to: {
            oneOf: [
              { type: 'string', description: 'Single recipient email address.' },
              {
                type: 'array',
                items: { type: 'string' },
                minItems: 1,
                maxItems: 50,
                description: 'Up to 50 recipient email addresses.',
              },
            ],
            description: 'Recipient email address or array of up to 50 addresses.',
          },
          from: {
            type: 'string',
            description: 'Optional sender override (email or "Display Name <email>").',
          },
          replyTo: {
            type: 'string',
            description: 'Optional Reply-To address (email or "Display Name <email>").',
          },
          cc: {
            oneOf: [
              { type: 'string' },
              {
                type: 'array',
                items: { type: 'string' },
                minItems: 1,
                maxItems: 50,
              },
            ],
            description: 'Optional CC email address or array of up to 50 addresses.',
          },
          bcc: {
            oneOf: [
              { type: 'string' },
              {
                type: 'array',
                items: { type: 'string' },
                minItems: 1,
                maxItems: 50,
              },
            ],
            description: 'Optional BCC email address or array of up to 50 addresses.',
          },
          subject: {
            type: 'string',
            description:
              'Single-line email subject (required unless templateId is set; newlines rejected).',
          },
          text: {
            type: 'string',
            description: 'Plain-text email body (provide text, html, or templateId).',
          },
          html: {
            type: 'string',
            description: 'HTML email body (provide text, html, or templateId).',
          },
          templateId: {
            type: 'string',
            description: 'Hosted provider template ID or alias.',
          },
          templateData: {
            type: 'object',
            additionalProperties: true,
            description:
              'JSON variables passed to the provider template (requires templateId).',
          },
          attachments: {
            type: 'array',
            items: { type: 'string', format: 'uuid' },
            maxItems: 10,
            description:
              'Up to 10 system_files UUIDs to attach (caller must have read access).',
          },
          idempotencyKey: {
            type: 'string',
            minLength: 1,
            maxLength: 255,
            description:
              'Optional per-sender dedup key (1-255 chars); retries return the existing queued email.',
          },
        },
        additionalProperties: false,
      },
    });
  }

  if (capabilities.canManageSchema) {
    tools.push(...buildAdminSchemaToolDefinitions());
  }

  if (capabilities.canManageReleases) {
    tools.push(...buildAdminReleaseToolDefinitions());
  }

  return tools;
}

function buildAdminReleaseToolDefinitions(): McpToolDefinition[] {
  return [
    {
      name: 'export_release_snapshot',
      description:
        'Export the live Postgres schema and platform configuration as a deterministic, ID-free ReleaseSnapshotV1 JSON blueprint (admin only).',
      annotations: {
        title: 'Export Release Snapshot',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
    {
      name: 'plan_release',
      description:
        'Dry-run diff a ReleaseSnapshotV1 against this environment and return ordered changes, destructive flags, missing $ENV vars, warnings, and planHash (admin only).',
      annotations: {
        title: 'Plan Release',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['snapshot'],
        properties: {
          snapshot: {
            type: 'object',
            description:
              'ReleaseSnapshotV1 JSON object exported from a source environment.',
            additionalProperties: true,
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'apply_release',
      description:
        'Apply a ReleaseSnapshotV1 atomically inside a locked Postgres transaction with stale-plan and destructive-change guards, then reload schema and WebSocket state (admin only).',
      annotations: {
        title: 'Apply Release',
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['snapshot'],
        properties: {
          snapshot: {
            type: 'object',
            description: 'ReleaseSnapshotV1 JSON object to apply.',
            additionalProperties: true,
          },
          expectedPlanHash: {
            type: 'string',
            description:
              'Optional planHash from plan_release to guard against concurrent environment drift.',
          },
          allowDestructive: {
            type: 'boolean',
            description:
              'Must be true to apply destructive drops (tables, columns, enums, roles, policies, or narrowing type changes).',
          },
        },
        additionalProperties: false,
      },
    },
  ];
}

function buildAdminSchemaToolDefinitions(): McpToolDefinition[] {
  const managedTypeEnum = Array.from(MANAGED_FIELD_TYPES);

  const createFieldProperties: Record<string, unknown> = {
    name: { type: 'string', description: 'Column identifier.' },
    type: {
      type: 'string',
      enum: managedTypeEnum,
      description: 'Managed column type.',
    },
    nullable: { type: 'boolean' },
    defaultValue: {},
    unique: { type: 'boolean' },
    indexed: { type: 'boolean' },
    enumValues: { type: 'array', items: { type: 'string' } },
    references: {
      type: 'object',
      required: ['table'],
      properties: {
        table: { type: 'string' },
        column: { type: 'string' },
        onDelete: { type: 'string', enum: ['restrict', 'cascade', 'set_null'] },
      },
      additionalProperties: false,
    },
  };

  return [
    {
      name: 'inspect_schema',
      description:
        'Inspect full database schema metadata including tables, columns, defaults, indexes, foreign keys, and relations (admin only).',
      annotations: {
        title: 'Inspect Full Schema',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
    {
      name: 'inspect_table',
      description:
        'Inspect full database schema metadata for a single table or view (admin only).',
      annotations: {
        title: 'Inspect Table Schema',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['table'],
        properties: {
          table: {
            type: 'string',
            description: 'Table or view name to inspect.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'create_table',
      description:
        'Create a new user table with primary key ("bigint" or "uuid"), optional created_at/updated_at timestamps, and initial columns (admin only).',
      annotations: {
        title: 'Create Table',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', description: 'New user table name.' },
          primaryKey: { type: 'string', enum: ['bigint', 'uuid'] },
          timestamps: { type: 'boolean' },
          columns: {
            type: 'array',
            items: {
              type: 'object',
              required: ['name', 'type'],
              properties: createFieldProperties,
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'rename_table',
      description: 'Rename an existing user table (admin only).',
      annotations: {
        title: 'Rename Table',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['table', 'newName'],
        properties: {
          table: { type: 'string', description: 'Existing user table name.' },
          newName: { type: 'string', description: 'New user table name.' },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'delete_table',
      description:
        'Drop a user table (enforces row-count brake requiring confirmDelete: true when table contains rows; admin only).',
      annotations: {
        title: 'Delete Table',
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['table'],
        properties: {
          table: { type: 'string', description: 'User table name to drop.' },
          confirmDelete: {
            type: 'boolean',
            description: 'Required when the table contains one or more rows.',
          },
          cascade: {
            type: 'boolean',
            description: 'Drop dependent foreign key constraints automatically.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'add_column',
      description:
        'Add a new custom column to a user table or extensible system table (system_users, system_files, system_roles; admin only).',
      annotations: {
        title: 'Add Column',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['table', 'name', 'type'],
        properties: {
          table: {
            type: 'string',
            description:
              'Target user table or extensible system table (system_users, system_files, system_roles).',
          },
          ...createFieldProperties,
        },
        additionalProperties: false,
      },
    },
    {
      name: 'update_column',
      description:
        'Rename, retype, or alter nullability/defaults/indexes on a non-primary-key custom column of a user table or extensible system table (system_users, system_files, system_roles; admin only).',
      annotations: {
        title: 'Update Column',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['table', 'column'],
        properties: {
          table: {
            type: 'string',
            description:
              'Target user table or extensible system table (system_users, system_files, system_roles).',
          },
          column: { type: 'string', description: 'Existing custom column name.' },
          newName: { type: 'string' },
          type: { type: 'string', enum: managedTypeEnum },
          nullable: { type: 'boolean' },
          defaultValue: {},
          unique: { type: 'boolean' },
          indexed: { type: 'boolean' },
          enumValues: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'delete_column',
      description:
        'Drop a non-primary-key custom column from a user table or extensible system table (system_users, system_files, system_roles; requires confirmDelete: true when table contains rows; admin only).',
      annotations: {
        title: 'Delete Column',
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['table', 'column'],
        properties: {
          table: {
            type: 'string',
            description:
              'Target user table or extensible system table (system_users, system_files, system_roles).',
          },
          column: { type: 'string', description: 'Custom column name to drop.' },
          confirmDelete: {
            type: 'boolean',
            description: 'Required when the table contains one or more rows.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'create_relationship',
      description:
        'Create a many-to-one, many-to-many, or polymorphic relationship on user tables or extensible system tables (system_users, system_files, system_roles) with automatic covering indexes (admin only).',
      annotations: {
        title: 'Create Relationship',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['kind', 'sourceTable'],
        properties: {
          kind: {
            type: 'string',
            enum: ['many-to-one', 'many-to-many', 'polymorphic'],
          },
          sourceTable: { type: 'string' },
          sourceColumn: { type: 'string' },
          targetTable: { type: 'string' },
          targetColumn: { type: 'string' },
          junctionTable: { type: 'string' },
          nullable: { type: 'boolean' },
          onDelete: { type: 'string', enum: ['restrict', 'cascade', 'set_null'] },
          name: { type: 'string' },
          typeColumn: { type: 'string' },
          keyColumn: { type: 'string' },
          allowedTables: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'update_relationship',
      description:
        'Update an existing foreign key onDelete rule or polymorphic allowedTables list in place (admin only).',
      annotations: {
        title: 'Update Relationship',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['table', 'constraintName'],
        properties: {
          table: {
            type: 'string',
            description: 'Source table name (user table or extensible system table).',
          },
          constraintName: {
            type: 'string',
            description: 'Foreign key constraint name or polymorphic relation name.',
          },
          onDelete: {
            type: 'string',
            enum: ['restrict', 'cascade', 'set_null'],
            description: 'Updated foreign key ON DELETE action.',
          },
          allowedTables: {
            type: 'array',
            minItems: 1,
            items: { type: 'string' },
            description: 'Updated allowed target tables for a polymorphic relationship.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'delete_relationship',
      description:
        'Delete a custom foreign key or polymorphic relationship on a user table or extensible system table (system_users, system_files, system_roles) and optionally drop its underlying column(s) (admin only).',
      annotations: {
        title: 'Delete Relationship',
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        type: 'object',
        required: ['table', 'constraintName'],
        properties: {
          table: {
            type: 'string',
            description: 'Source table name (user table or extensible system table).',
          },
          constraintName: { type: 'string' },
          dropColumn: { type: 'boolean' },
          confirmDelete: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    },
  ];
}

function negotiateProtocolVersion(rawParams: unknown): McpProtocolVersion {
  if (isPlainObject(rawParams) && typeof rawParams.protocolVersion === 'string') {
    for (const supported of SUPPORTED_MCP_PROTOCOL_VERSIONS) {
      if (rawParams.protocolVersion === supported) {
        return supported;
      }
    }
  }
  return DEFAULT_MCP_PROTOCOL_VERSION;
}

function validateSingleMessage(raw: unknown): ValidatedInboundMessage {
  if (!isPlainObject(raw)) {
    return { kind: 'invalid', id: null };
  }

  const hasId = Object.prototype.hasOwnProperty.call(raw, 'id') && raw.id !== undefined;
  const rawId = raw.id;

  const isValidIdType =
    typeof rawId === 'string' ||
    (typeof rawId === 'number' && Number.isFinite(rawId)) ||
    rawId === null;

  if (hasId && !isValidIdType) {
    return { kind: 'invalid', id: null };
  }

  const normalizedId: McpJsonRpcId = hasId ? (rawId as McpJsonRpcId) : null;

  if (raw.jsonrpc !== '2.0') {
    return { kind: 'invalid', id: normalizedId };
  }

  if (typeof raw.method !== 'string' || raw.method.trim().length === 0) {
    return { kind: 'invalid', id: normalizedId };
  }

  if (
    Object.prototype.hasOwnProperty.call(raw, 'params') &&
    raw.params !== undefined &&
    !isPlainObject(raw.params) &&
    !Array.isArray(raw.params)
  ) {
    return { kind: 'invalid', id: normalizedId };
  }

  if (!hasId) {
    return {
      kind: 'notification',
      method: raw.method,
    };
  }

  return {
    kind: 'request',
    id: normalizedId,
    method: raw.method,
    params: raw.params,
  };
}

function makeJsonRpcSuccess(
  id: McpJsonRpcId,
  result: Record<string, unknown>,
): McpJsonRpcSuccessResponse {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

function makeJsonRpcError(
  id: McpJsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): McpJsonRpcErrorResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function batchContainsDestructiveOperation(
  operations: readonly unknown[],
  schemaRegistry: SchemaRegistry,
  maxDepth: number,
): boolean {
  for (const rawOp of operations) {
    if (!isPlainObject(rawOp)) {
      continue;
    }
    if (rawOp.action === 'delete') {
      return true;
    }
    if (
      (rawOp.action === 'create' || rawOp.action === 'update') &&
      isPlainObject(rawOp.data)
    ) {
      const targetTable =
        typeof rawOp.table === 'string'
          ? schemaRegistry.tables.get(rawOp.table)
          : undefined;
      if (
        containsNestedRelationDelete(targetTable, rawOp.data, schemaRegistry, 0, maxDepth)
      ) {
        return true;
      }
    }
  }
  return false;
}

function containsNestedRelationDelete(
  table: TableSchema | undefined,
  data: Record<string, unknown>,
  schemaRegistry: SchemaRegistry,
  depth: number,
  maxDepth: number,
): boolean {
  if (depth > maxDepth) {
    return true;
  }

  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) {
      continue;
    }

    if (table && (table.columns.has(key) || isVirtualSystemField(table.name, key))) {
      continue;
    }

    const rel = table?.relations.get(key);
    if (rel) {
      if (rel.kind === 'polymorphic') {
        continue;
      }
      const targetTable = schemaRegistry.tables.get(rel.targetTable);
      if (rel.kind === 'many-to-one') {
        if (isPlainObject(value)) {
          const rawKeys = Object.keys(value);
          if (
            rawKeys.length === 1 &&
            Object.prototype.hasOwnProperty.call(value, 'create') &&
            !targetTable?.columns.has('create') &&
            isPlainObject(value.create)
          ) {
            if (
              containsNestedRelationDelete(
                targetTable,
                value.create,
                schemaRegistry,
                depth + 1,
                maxDepth,
              )
            ) {
              return true;
            }
            continue;
          }
          if (
            rawKeys.length === 1 &&
            Object.prototype.hasOwnProperty.call(value, 'update') &&
            !targetTable?.columns.has('update') &&
            isPlainObject(value.update)
          ) {
            if (
              containsNestedRelationDelete(
                targetTable,
                value.update,
                schemaRegistry,
                depth + 1,
                maxDepth,
              )
            ) {
              return true;
            }
            continue;
          }
          if (
            containsNestedRelationDelete(
              targetTable,
              value,
              schemaRegistry,
              depth + 1,
              maxDepth,
            )
          ) {
            return true;
          }
        }
        continue;
      }

      if (Array.isArray(value)) {
        for (const item of value) {
          if (isPlainObject(item)) {
            if (item._delete === true) {
              return true;
            }
            if (
              containsNestedRelationDelete(
                targetTable,
                item,
                schemaRegistry,
                depth + 1,
                maxDepth,
              )
            ) {
              return true;
            }
          }
        }
        continue;
      }

      if (isPlainObject(value)) {
        if (Array.isArray(value.delete) && value.delete.length > 0) {
          return true;
        }
        for (const subListKey of ['create', 'update'] as const) {
          const subList = value[subListKey];
          if (Array.isArray(subList)) {
            for (const subItem of subList) {
              if (isPlainObject(subItem)) {
                if (subItem._delete === true) {
                  return true;
                }
                if (
                  containsNestedRelationDelete(
                    targetTable,
                    subItem,
                    schemaRegistry,
                    depth + 1,
                    maxDepth,
                  )
                ) {
                  return true;
                }
              }
            }
          }
        }
      }
      continue;
    }

    if (containsUnscopedNestedDelete(value, depth + 1, maxDepth)) {
      return true;
    }
  }

  return false;
}

function containsUnscopedNestedDelete(
  value: unknown,
  depth: number,
  maxDepth: number,
): boolean {
  if (depth > maxDepth) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsUnscopedNestedDelete(item, depth + 1, maxDepth));
  }
  if (isPlainObject(value)) {
    if (value._delete === true) {
      return true;
    }
    if (Array.isArray(value.delete) && value.delete.length > 0) {
      return true;
    }
    return Object.values(value).some((child) =>
      containsUnscopedNestedDelete(child, depth + 1, maxDepth),
    );
  }
  return false;
}

function parseCreateTableArgs(args: Record<string, unknown>): CreateTableRequest {
  const name = requireNonEmptyStringArg(args, 'name');
  const primaryKeyRaw = readOptionalStringArg(args, 'primaryKey');
  let primaryKey: 'bigint' | 'uuid' | undefined;
  if (primaryKeyRaw !== undefined) {
    if (primaryKeyRaw !== 'bigint' && primaryKeyRaw !== 'uuid') {
      throw new AppError(
        'BAD_REQUEST',
        'Argument "primaryKey" must be "bigint" or "uuid"',
      );
    }
    primaryKey = primaryKeyRaw;
  }

  const timestamps = readOptionalBooleanArg(args, 'timestamps');

  let columns: CreateFieldInput[] | undefined;
  if (args.columns !== undefined) {
    if (!Array.isArray(args.columns)) {
      throw new AppError('BAD_REQUEST', 'Argument "columns" must be an array');
    }
    columns = args.columns.map((item, idx) => {
      if (!isPlainObject(item)) {
        throw new AppError(
          'BAD_REQUEST',
          `Column definition at index ${idx} must be an object`,
        );
      }
      return parseCreateFieldArgs(item);
    });
  }

  return {
    name,
    ...(primaryKey !== undefined ? { primaryKey } : {}),
    ...(timestamps !== undefined ? { timestamps } : {}),
    ...(columns !== undefined ? { columns } : {}),
  };
}

function parseCreateFieldArgs(args: Record<string, unknown>): CreateFieldInput {
  const name = requireNonEmptyStringArg(args, 'name');
  const rawType = requireNonEmptyStringArg(args, 'type');
  const nullable = readOptionalBooleanArg(args, 'nullable');
  const unique = readOptionalBooleanArg(args, 'unique');
  const indexed = readOptionalBooleanArg(args, 'indexed');
  const enumValues = readOptionalStringArrayArg(args, 'enumValues');
  const hasDefaultValue = Object.prototype.hasOwnProperty.call(args, 'defaultValue');

  let references: CreateFieldReferenceInput | undefined;
  if (args.references !== undefined) {
    const refObj = requirePlainObjectArg(args, 'references');
    const refTable = requireNonEmptyStringArg(refObj, 'table');
    const refColumn = readOptionalStringArg(refObj, 'column');
    const onDelete = readOptionalOnDeleteArg(refObj, 'onDelete');
    references = {
      table: refTable,
      ...(refColumn !== undefined ? { column: refColumn } : {}),
      ...(onDelete !== undefined ? { onDelete } : {}),
    };
  }

  return {
    name,
    type: rawType as ManagedFieldType,
    ...(nullable !== undefined ? { nullable } : {}),
    ...(hasDefaultValue
      ? { defaultValue: args.defaultValue as FieldDefaultValueInput }
      : {}),
    ...(unique !== undefined ? { unique } : {}),
    ...(indexed !== undefined ? { indexed } : {}),
    ...(enumValues !== undefined ? { enumValues } : {}),
    ...(references !== undefined ? { references } : {}),
  };
}

function parseUpdateFieldArgs(args: Record<string, unknown>): UpdateFieldRequest {
  const newName = readOptionalStringArg(args, 'newName');
  const rawType = readOptionalStringArg(args, 'type');
  const nullable = readOptionalBooleanArg(args, 'nullable');
  const unique = readOptionalBooleanArg(args, 'unique');
  const indexed = readOptionalBooleanArg(args, 'indexed');
  const enumValues = readOptionalStringArrayArg(args, 'enumValues');
  const hasDefaultValue = Object.prototype.hasOwnProperty.call(args, 'defaultValue');

  return {
    ...(newName !== undefined ? { newName } : {}),
    ...(rawType !== undefined ? { type: rawType as ManagedFieldType } : {}),
    ...(nullable !== undefined ? { nullable } : {}),
    ...(hasDefaultValue
      ? { defaultValue: args.defaultValue as FieldDefaultValueInput }
      : {}),
    ...(unique !== undefined ? { unique } : {}),
    ...(indexed !== undefined ? { indexed } : {}),
    ...(enumValues !== undefined ? { enumValues } : {}),
  };
}

function parseCreateRelationshipArgs(
  args: Record<string, unknown>,
): CreateRelationshipRequest {
  const kind = requireNonEmptyStringArg(args, 'kind');
  const sourceTable = requireNonEmptyStringArg(args, 'sourceTable');

  if (kind === 'many-to-one') {
    const sourceColumn = requireNonEmptyStringArg(args, 'sourceColumn');
    const targetTable = requireNonEmptyStringArg(args, 'targetTable');
    const targetColumn = readOptionalStringArg(args, 'targetColumn');
    const nullable = readOptionalBooleanArg(args, 'nullable');
    const onDelete = readOptionalOnDeleteArg(args, 'onDelete');
    return {
      kind: 'many-to-one',
      sourceTable,
      sourceColumn,
      targetTable,
      ...(targetColumn !== undefined ? { targetColumn } : {}),
      ...(nullable !== undefined ? { nullable } : {}),
      ...(onDelete !== undefined ? { onDelete } : {}),
    };
  }

  if (kind === 'many-to-many') {
    const targetTable = requireNonEmptyStringArg(args, 'targetTable');
    const junctionTable = readOptionalStringArg(args, 'junctionTable');
    const sourceColumn = readOptionalStringArg(args, 'sourceColumn');
    const targetColumn = readOptionalStringArg(args, 'targetColumn');
    return {
      kind: 'many-to-many',
      sourceTable,
      targetTable,
      ...(junctionTable !== undefined ? { junctionTable } : {}),
      ...(sourceColumn !== undefined ? { sourceColumn } : {}),
      ...(targetColumn !== undefined ? { targetColumn } : {}),
    };
  }

  if (kind === 'polymorphic') {
    const name = requireNonEmptyStringArg(args, 'name');
    const allowedTables = readOptionalStringArrayArg(args, 'allowedTables');
    if (!allowedTables || allowedTables.length === 0) {
      throw new AppError(
        'BAD_REQUEST',
        'Argument "allowedTables" must be a non-empty array of table names',
      );
    }
    const typeColumn = readOptionalStringArg(args, 'typeColumn');
    const keyColumn = readOptionalStringArg(args, 'keyColumn');
    const nullable = readOptionalBooleanArg(args, 'nullable');
    return {
      kind: 'polymorphic',
      name,
      sourceTable,
      allowedTables,
      ...(typeColumn !== undefined ? { typeColumn } : {}),
      ...(keyColumn !== undefined ? { keyColumn } : {}),
      ...(nullable !== undefined ? { nullable } : {}),
    };
  }

  throw new AppError(
    'BAD_REQUEST',
    `Unsupported relationship kind "${kind}" (expected "many-to-one", "many-to-many", or "polymorphic")`,
  );
}

function parseUpdateRelationshipArgs(
  args: Record<string, unknown>,
): UpdateRelationshipRequest {
  const onDelete = readOptionalOnDeleteArg(args, 'onDelete');
  const allowedTables = readOptionalStringArrayArg(args, 'allowedTables');

  if (onDelete === undefined && allowedTables === undefined) {
    throw new AppError('BAD_REQUEST', 'Provide either "onDelete" or "allowedTables"');
  }

  if (onDelete !== undefined && allowedTables !== undefined) {
    throw new AppError(
      'BAD_REQUEST',
      'Cannot specify both "onDelete" and "allowedTables" in the same update',
    );
  }

  if (allowedTables !== undefined && allowedTables.length === 0) {
    throw new AppError(
      'BAD_REQUEST',
      'Argument "allowedTables" must be a non-empty array of table names',
    );
  }

  return {
    ...(onDelete !== undefined ? { onDelete } : {}),
    ...(allowedTables !== undefined ? { allowedTables } : {}),
  };
}

function requireNonEmptyStringArg(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new AppError(
      'BAD_REQUEST',
      `Argument "${key}" is required and must be a non-empty string`,
    );
  }
  return val.trim();
}

function readOptionalStringArg(
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const val = args[key];
  if (val === undefined) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new AppError('BAD_REQUEST', `Argument "${key}" must be a string`);
  }
  return val;
}

function readOptionalBooleanArg(
  args: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const val = args[key];
  if (val === undefined) {
    return undefined;
  }
  if (typeof val !== 'boolean') {
    throw new AppError('BAD_REQUEST', `Argument "${key}" must be a boolean`);
  }
  return val;
}

function readOptionalNonNegativeIntArg(
  args: Record<string, unknown>,
  key: string,
): number | undefined {
  const val = args[key];
  if (val === undefined) {
    return undefined;
  }
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 0) {
    throw new AppError('BAD_REQUEST', `Argument "${key}" must be a non-negative integer`);
  }
  return val;
}

function readOptionalStringArrayArg(
  args: Record<string, unknown>,
  key: string,
): string[] | undefined {
  const val = args[key];
  if (val === undefined) {
    return undefined;
  }
  if (
    !Array.isArray(val) ||
    !val.every((item): item is string => typeof item === 'string')
  ) {
    throw new AppError('BAD_REQUEST', `Argument "${key}" must be an array of strings`);
  }
  return val;
}

function readOptionalStringOrArrayArg(
  args: Record<string, unknown>,
  key: string,
): string | string[] | undefined {
  const val = args[key];
  if (val === undefined) {
    return undefined;
  }
  if (typeof val === 'string') {
    return val;
  }
  if (
    Array.isArray(val) &&
    val.every((item): item is string => typeof item === 'string')
  ) {
    return val;
  }
  throw new AppError(
    'BAD_REQUEST',
    `Argument "${key}" must be a string or array of strings`,
  );
}

function readOptionalSortArg(
  args: Record<string, unknown>,
  key: string,
): string | null | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return val;
  }
  if (typeof val === 'string') {
    return val;
  }
  if (
    Array.isArray(val) &&
    val.every((item): item is string => typeof item === 'string')
  ) {
    return val.join(',');
  }
  throw new AppError(
    'BAD_REQUEST',
    `Argument "${key}" must be a comma-separated string or array of strings`,
  );
}

function readOptionalFilterArg(
  args: Record<string, unknown>,
  key: string,
): Record<string, unknown> | string | null | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return val;
  }
  if (typeof val === 'string' || isPlainObject(val)) {
    return val;
  }
  throw new AppError('BAD_REQUEST', `Argument "${key}" must be a filter JSON object`);
}

function rejectLegacyArgs(
  args: Record<string, unknown>,
  legacyMessages: Readonly<Record<string, string>>,
): void {
  for (const [legacyKey, guidance] of Object.entries(legacyMessages)) {
    if (
      Object.prototype.hasOwnProperty.call(args, legacyKey) &&
      args[legacyKey] !== undefined
    ) {
      throw new AppError(
        'BAD_REQUEST',
        `Argument "${legacyKey}" is not supported; ${guidance}`,
        { argument: legacyKey },
      );
    }
  }
}

function readOptionalIncludeArg(
  args: Record<string, unknown>,
  key: string,
): Record<string, unknown> | string | null | undefined {
  const val = args[key];
  if (val === undefined || val === null) {
    return val;
  }
  if (typeof val === 'string' || isPlainObject(val)) {
    return val;
  }
  throw new AppError('BAD_REQUEST', `Argument "${key}" must be a JSON object`);
}

function readOptionalAggregateArg(
  args: Record<string, unknown>,
  key: string,
): Record<string, unknown> | string | undefined {
  const val = args[key];
  if (val === undefined) {
    return undefined;
  }
  if (typeof val === 'string' || isPlainObject(val)) {
    return val;
  }
  throw new AppError('BAD_REQUEST', `Argument "${key}" must be an aggregate JSON object`);
}

function requirePlainObjectArg(
  args: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const val = args[key];
  if (!isPlainObject(val)) {
    throw new AppError('BAD_REQUEST', `Argument "${key}" must be a JSON object`);
  }
  return val;
}

function requireRecordIdArg(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val === 'string' && val.trim().length > 0) {
    return val;
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return String(val);
  }
  if (typeof val === 'boolean') {
    return String(val);
  }
  throw new AppError(
    'BAD_REQUEST',
    `Argument "${key}" is required and must be a non-empty string or integer`,
  );
}

function readOptionalOnDeleteArg(
  args: Record<string, unknown>,
  key: string,
): MutableForeignKeyOnDelete | undefined {
  const val = args[key];
  if (val === undefined) {
    return undefined;
  }
  if (val === 'restrict' || val === 'cascade' || val === 'set_null') {
    return val;
  }
  throw new AppError(
    'BAD_REQUEST',
    `Argument "${key}" must be "restrict", "cascade", or "set_null"`,
  );
}
