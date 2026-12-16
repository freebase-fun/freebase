import {
  INTERNAL_SYSTEM_TABLES,
  isWriteOnlyColumn,
  type AccessGate,
} from '../access/access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import type { KyselyExecutor } from '../db/database-types.js';
import { MAX_MCP_BATCH_SIZE } from '../mcp/mcp-types.js';
import { MANAGED_FIELD_TYPES } from '../schema-manager/ddl-helpers.js';
import type {
  ColumnSchema,
  SchemaRegistry,
  TableSchema,
} from '../schema/schema-types.js';
import {
  IMMUTABLE_SYSTEM_API_TOKEN_COLUMNS,
  IMMUTABLE_SYSTEM_FILE_COLUMNS,
  IMMUTABLE_SYSTEM_SETTINGS_COLUMNS,
  IMMUTABLE_SYSTEM_TABLE_COLUMNS,
  IMMUTABLE_SYSTEM_TRIGGER_COLUMNS,
} from '../write-engine/write-executor.js';

export type OpenApiDocument = Record<string, unknown>;

export interface OpenApiActionPermission {
  allowed: boolean;
  allowedFields: ReadonlySet<string> | '*';
}

export interface OpenApiTablePermissions {
  read: OpenApiActionPermission;
  create: OpenApiActionPermission;
  update: OpenApiActionPermission;
  delete: OpenApiActionPermission;
}

export interface OpenApiPermissionsSnapshot {
  canRefreshSchema: boolean;
  canManageSchema?: boolean;
  canManageReleases?: boolean;
  canBatch: boolean;
  canUseMcp?: boolean;
  canInvokeAutomations?: boolean;
  tables: ReadonlyMap<string, OpenApiTablePermissions>;
}

export interface OpenApiGeneratorOptions {
  title?: string;
  version?: string;
  description?: string;
  enableSystemTables?: boolean;
  permissions?: OpenApiPermissionsSnapshot;
}

export interface ScopedOpenApiOptions extends Omit<
  OpenApiGeneratorOptions,
  'permissions'
> {
  executor?: KyselyExecutor;
}

const EMPTY_FIELD_SET: ReadonlySet<string> = new Set<string>();

const DENIED_ACTION_PERMISSION: OpenApiActionPermission = {
  allowed: false,
  allowedFields: EMPTY_FIELD_SET,
};

const RESERVED_PLATFORM_PATHS: ReadonlySet<string> = new Set([
  '/system/health',
  '/system/openapi.json',
  '/system/docs',
  '/system/docs/scalar.js',
  '/system/schema',
  '/system/schema/refresh',
  '/system/schema/tables',
  '/system/schema/relationships',
  '/system/batch',
  '/system/auth/config',
  '/system/login',
  '/system/refresh',
  '/system/logout',
  '/system/password_reset',
  '/system/password_reset/request',
  '/system/password_reset/confirm',
  '/system/magic_link',
  '/system/magic_link/request',
  '/system/oauth',
  '/system/oauth/{provider}',
  '/system/oauth/{provider}/callback',
  '/system/files/upload',
  '/system/mcp',
  '/system/websockets',
  '/system/automations',
  '/system/automations/{idOrSlug}',
  '/system/triggers/stats',
  '/system/triggers/{id}/stats',
  '/system/triggers/{id}/ping',
  '/system/jobs/{id}/retry',
  '/system/jobs/{id}/attempts',
  '/system/emails/send',
  '/system/releases',
  '/system/releases/snapshot',
  '/system/releases/plan',
  '/system/releases/apply',
]);

function setSafeProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/**
 * Resolves caller-specific table, column, and system-action permissions from `AccessGate`
 * and produces a filtered OpenAPI 3.1.0 specification document for `actor`.
 */
export async function generateScopedOpenApiDocument(
  schemaRegistry: SchemaRegistry,
  accessGate: AccessGate,
  actor: RequestActor,
  options?: ScopedOpenApiOptions,
): Promise<OpenApiDocument> {
  const { executor, ...generatorOptions } = options ?? {};
  const includeSystemTables = generatorOptions.enableSystemTables !== false;
  const [canRefreshSchema, canManageSchema, canBatch, automationsCreateDecision] =
    await Promise.all([
      accessGate.authorizeSystemAction(actor, 'schema:refresh', executor),
      accessGate.authorizeSystemAction(actor, 'schema:manage', executor),
      accessGate.authorizeSystemAction(actor, 'batch', executor),
      includeSystemTables && !actor.isAdmin
        ? accessGate.authorizeTableAction(actor, 'system_automations', 'create', executor)
        : Promise.resolve(DENIED_ACTION_PERMISSION),
    ]);

  const tables = new Map<string, OpenApiTablePermissions>();

  for (const table of schemaRegistry.tables.values()) {
    if (
      table.isInternal ||
      INTERNAL_SYSTEM_TABLES.has(table.name.toLowerCase()) ||
      (!includeSystemTables && table.isSystem)
    ) {
      continue;
    }

    if (table.isView) {
      const read = await accessGate.authorizeTableAction(
        actor,
        table.name,
        'read',
        executor,
      );
      tables.set(table.name, {
        read,
        create: DENIED_ACTION_PERMISSION,
        update: DENIED_ACTION_PERMISSION,
        delete: DENIED_ACTION_PERMISSION,
      });
    } else {
      const [read, create, update, remove] = await Promise.all([
        accessGate.authorizeTableAction(actor, table.name, 'read', executor),
        accessGate.authorizeTableAction(actor, table.name, 'create', executor),
        accessGate.authorizeTableAction(actor, table.name, 'update', executor),
        accessGate.authorizeTableAction(actor, table.name, 'delete', executor),
      ]);
      tables.set(table.name, {
        read,
        create,
        update,
        delete: remove,
      });
    }
  }

  return generateOpenApiDocument(schemaRegistry, {
    ...generatorOptions,
    permissions: {
      canRefreshSchema,
      canManageSchema,
      canManageReleases: actor.isAdmin,
      canBatch,
      canUseMcp: actor.isAdmin || actor.userKind === 'ai',
      canInvokeAutomations:
        includeSystemTables && (actor.isAdmin || automationsCreateDecision.allowed),
      tables,
    },
  });
}

/**
 * Generates a live OpenAPI 3.1.0 specification document from the introspected `SchemaRegistry`.
 * When `options.permissions` is supplied, conceals tables, operations, columns, and system routes
 * that the caller is not permitted to access.
 */
export function generateOpenApiDocument(
  schemaRegistry: SchemaRegistry,
  options?: OpenApiGeneratorOptions,
): OpenApiDocument {
  const schemas: Record<string, unknown> = buildPlatformComponentSchemas();
  const includeSystemTables = options?.enableSystemTables !== false;
  const permissions = options?.permissions;
  const platformPaths = buildPlatformPaths(includeSystemTables, permissions);
  const paths: Record<string, unknown> = {};

  const exposedTables = Array.from(schemaRegistry.tables.values())
    .filter(
      (table) =>
        !table.isInternal &&
        !INTERNAL_SYSTEM_TABLES.has(table.name.toLowerCase()) &&
        (includeSystemTables || !table.isSystem),
    )
    .sort((a, b) => a.routePath.localeCompare(b.routePath));

  const usedNames = new Set<string>(Object.keys(schemas));

  for (const table of exposedTables) {
    if (RESERVED_PLATFORM_PATHS.has(table.routePath.toLowerCase())) {
      continue;
    }

    const tablePerms = permissions?.tables.get(table.name);
    const isSystemFiles = table.name === 'system_files';
    const isSystemApiTokens = table.name === 'system_api_tokens';
    const isSystemSettings = table.name === 'system_settings';
    const isSystemTables = table.name === 'system_tables';
    const isSystemTriggers = table.name === 'system_triggers';
    const isSystemJobs = table.name === 'system_jobs';
    const isSystemJobAttempts = table.name === 'system_job_attempts';
    const isSystemTriggerStatsHourly = table.name === 'system_trigger_stats_hourly';
    const isSystemEmails = table.name === 'system_emails';
    const disallowDirectCreate =
      isSystemFiles ||
      isSystemApiTokens ||
      isSystemSettings ||
      isSystemTables ||
      isSystemJobs ||
      isSystemJobAttempts ||
      isSystemTriggerStatsHourly ||
      isSystemEmails;
    const disallowDirectUpdate =
      isSystemJobs ||
      isSystemJobAttempts ||
      isSystemTriggerStatsHourly ||
      isSystemEmails;
    const disallowDirectDelete = isSystemSettings || isSystemTables;

    const canRead = permissions ? tablePerms?.read.allowed === true : true;
    const canCreate =
      !table.isView && (permissions ? tablePerms?.create.allowed === true : true);
    const rawCanUpdate =
      !table.isView && (permissions ? tablePerms?.update.allowed === true : true);
    const canUpdate = !disallowDirectUpdate && rawCanUpdate;
    const canRetryJob = isSystemJobs && rawCanUpdate;
    const canDelete =
      !table.isView &&
      !disallowDirectDelete &&
      (permissions ? tablePerms?.delete.allowed === true : true);

    const hasCustomCreateRoute = isSystemFiles || isSystemApiTokens || isSystemEmails;
    const effectiveCanCreate = hasCustomCreateRoute
      ? canCreate
      : !disallowDirectCreate && canCreate;

    if (!canRead && !effectiveCanCreate && !canUpdate && !canDelete && !canRetryJob) {
      continue;
    }

    const baseName = allocateUniqueBaseName(toPascalCase(table.name), usedNames);
    const rowSchemaName = `${baseName}Row`;
    const writeSchemaName = `${baseName}WriteInput`;
    const updateSchemaName = isSystemTriggers
      ? `${baseName}UpdateInput`
      : writeSchemaName;

    const readAllowedFields: ReadonlySet<string> | '*' = permissions
      ? (tablePerms?.read.allowedFields ?? EMPTY_FIELD_SET)
      : '*';

    if (!isSystemEmails || canRead || canDelete) {
      usedNames.add(rowSchemaName);
      setSafeProperty(
        schemas,
        rowSchemaName,
        buildTableRowSchema(table, canRead, readAllowedFields),
      );
    }

    if (isSystemTriggers) {
      if (canCreate) {
        const createAllowedFields: ReadonlySet<string> | '*' = permissions
          ? (tablePerms?.create.allowedFields ?? EMPTY_FIELD_SET)
          : '*';
        usedNames.add(writeSchemaName);
        setSafeProperty(
          schemas,
          writeSchemaName,
          buildTableWriteInputSchema(
            table,
            createAllowedFields,
            schemaRegistry,
            includeSystemTables,
            permissions,
            'create',
          ),
        );
      }
      if (canUpdate) {
        const updateAllowedFields: ReadonlySet<string> | '*' = permissions
          ? (tablePerms?.update.allowedFields ?? EMPTY_FIELD_SET)
          : '*';
        usedNames.add(updateSchemaName);
        setSafeProperty(
          schemas,
          updateSchemaName,
          buildTableWriteInputSchema(
            table,
            updateAllowedFields,
            schemaRegistry,
            includeSystemTables,
            permissions,
            'update',
          ),
        );
      }
    } else {
      const needsWriteSchema = disallowDirectCreate ? canUpdate : canCreate || canUpdate;
      if (needsWriteSchema) {
        const writeAllowedFields = resolveWriteAllowedFields(
          permissions,
          tablePerms,
          disallowDirectCreate ? false : canCreate,
          canUpdate,
        );
        usedNames.add(writeSchemaName);
        setSafeProperty(
          schemas,
          writeSchemaName,
          buildTableWriteInputSchema(
            table,
            writeAllowedFields,
            schemaRegistry,
            includeSystemTables,
            permissions,
          ),
        );
      }
    }

    if (isSystemSettings) {
      const settingsPathItem = buildSystemSettingsPathItem(
        rowSchemaName,
        writeSchemaName,
        {
          canRead,
          canUpdate,
        },
      );
      if (Object.keys(settingsPathItem).length > 0) {
        setSafeProperty(paths, table.routePath, settingsPathItem);
      }
      continue;
    }

    const collectionPathItem = buildCollectionPathItem(
      table,
      rowSchemaName,
      writeSchemaName,
      updateSchemaName,
      {
        canRead,
        canCreate: disallowDirectCreate ? false : canCreate,
        canFilterUpdate: isSystemTables || isSystemTriggers ? canUpdate : false,
        canDelete,
      },
    );
    if (Object.keys(collectionPathItem).length > 0) {
      setSafeProperty(paths, table.routePath, collectionPathItem);
    }

    if (isSystemFiles && canCreate) {
      setSafeProperty(
        paths,
        '/system/files/upload',
        buildSystemFilesUploadPathItem(rowSchemaName),
      );
    }

    if (isSystemApiTokens && canCreate) {
      const existingApiTokensPath = paths['/system/api_tokens'] as
        Record<string, unknown> | undefined;
      const mintPathItem = buildSystemApiTokensMintPathItem(rowSchemaName);
      setSafeProperty(paths, '/system/api_tokens', {
        ...(existingApiTokensPath ?? {}),
        ...mintPathItem,
      });
    }

    if (isSystemEmails && effectiveCanCreate) {
      setSafeProperty(paths, '/system/emails/send', buildSystemEmailSendPathItem());
    }

    if (table.primaryKey.length === 1) {
      const singleRecordPath = `${table.routePath}/{id}`;
      if (!RESERVED_PLATFORM_PATHS.has(singleRecordPath.toLowerCase())) {
        const singleRecordPathItem = buildSingleRecordPathItem(
          table,
          rowSchemaName,
          updateSchemaName,
          {
            canRead,
            canUpdate,
            canDelete,
          },
        );
        if (Object.keys(singleRecordPathItem).length > 0) {
          setSafeProperty(paths, singleRecordPath, singleRecordPathItem);
        }
      }
    }

    if (isSystemFiles && canRead) {
      setSafeProperty(
        paths,
        '/system/files/{id}/content',
        buildSystemFilesContentPathItem(),
      );
    }

    if (isSystemTriggers && canRead) {
      setSafeProperty(
        paths,
        '/system/triggers/stats',
        buildSystemTriggersStatsListPathItem(),
      );
      setSafeProperty(
        paths,
        '/system/triggers/{id}/stats',
        buildSystemTriggersStatsByIdPathItem(),
      );
    }

    if (isSystemTriggers && canUpdate) {
      setSafeProperty(
        paths,
        '/system/triggers/{id}/ping',
        buildSystemTriggersPingPathItem(),
      );
    }

    if (isSystemJobs && canRead) {
      setSafeProperty(
        paths,
        '/system/jobs/{id}/attempts',
        buildSystemJobsAttemptsPathItem(),
      );
    }

    if (isSystemJobs && canRetryJob) {
      setSafeProperty(
        paths,
        '/system/jobs/{id}/retry',
        buildSystemJobsRetryPathItem(rowSchemaName),
      );
    }
  }

  Object.assign(paths, platformPaths);

  return {
    openapi: '3.1.0',
    info: {
      title: options?.title ?? 'Freebase API',
      version: options?.version ?? '0.1.0',
      description:
        options?.description ??
        `Auto-generated OpenAPI 3.1.0 specification for PostgreSQL schema "${schemaRegistry.schemaName}"`,
    },
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description:
            'Short-lived access JWT (from POST /system/login), external OIDC / SSO Bearer JWT (configured via AUTH_EXTERNAL_ISSUERS), or revocable freebase_... API token (from POST /system/api_tokens)',
        },
      },
      schemas,
    },
    security: [{ bearerAuth: [] }, {}],
    paths,
  };
}

function resolveWriteAllowedFields(
  permissions: OpenApiPermissionsSnapshot | undefined,
  tablePerms: OpenApiTablePermissions | undefined,
  canCreate: boolean,
  canUpdate: boolean,
): ReadonlySet<string> | '*' {
  if (!permissions) {
    return '*';
  }

  const createFields = canCreate ? tablePerms?.create.allowedFields : undefined;
  const updateFields = canUpdate ? tablePerms?.update.allowedFields : undefined;

  if (createFields === '*' || updateFields === '*') {
    return '*';
  }

  const merged = new Set<string>();
  if (createFields) {
    for (const field of createFields) {
      merged.add(field);
    }
  }
  if (updateFields) {
    for (const field of updateFields) {
      merged.add(field);
    }
  }
  return merged;
}

function buildTableRowSchema(
  table: TableSchema,
  canRead: boolean,
  allowedFields: ReadonlySet<string> | '*',
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  if (canRead) {
    for (const [colName, colSchema] of table.columns.entries()) {
      if (
        isWriteOnlyColumn(table.name, colName) ||
        (table.name === 'system_settings' && colName === 'id')
      ) {
        continue;
      }
      if (allowedFields !== '*' && !allowedFields.has(colName)) {
        continue;
      }
      setSafeProperty(properties, colName, buildColumnJsonSchema(colSchema));
      required.push(colName);
    }
  }

  return {
    type: 'object',
    description: table.isView
      ? `Read-only view "${table.name}" record`
      : `Table "${table.name}" record`,
    properties,
    required,
    additionalProperties: true,
  };
}

function buildTableWriteInputSchema(
  table: TableSchema,
  allowedFields: ReadonlySet<string> | '*',
  schemaRegistry: SchemaRegistry,
  includeSystemTables: boolean,
  permissions?: OpenApiPermissionsSnapshot,
  mode?: 'create' | 'update',
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};

  for (const [colName, colSchema] of table.columns.entries()) {
    if (table.name === 'system_files' && IMMUTABLE_SYSTEM_FILE_COLUMNS.has(colName)) {
      continue;
    }
    if (
      table.name === 'system_api_tokens' &&
      IMMUTABLE_SYSTEM_API_TOKEN_COLUMNS.has(colName)
    ) {
      continue;
    }
    if (
      table.name === 'system_settings' &&
      IMMUTABLE_SYSTEM_SETTINGS_COLUMNS.has(colName)
    ) {
      continue;
    }
    if (table.name === 'system_tables' && IMMUTABLE_SYSTEM_TABLE_COLUMNS.has(colName)) {
      continue;
    }
    if (
      table.name === 'system_triggers' &&
      (IMMUTABLE_SYSTEM_TRIGGER_COLUMNS.has(colName) ||
        colName === 'webhook_secret_hash' ||
        colName === 'webhook_secret_env')
    ) {
      continue;
    }
    if (allowedFields !== '*' && !allowedFields.has(colName)) {
      continue;
    }
    setSafeProperty(properties, colName, buildColumnJsonSchema(colSchema));
  }

  if (
    table.name === 'system_users' &&
    (allowedFields === '*' ||
      allowedFields.has('password') ||
      allowedFields.has('password_hash'))
  ) {
    setSafeProperty(properties, 'password', {
      type: ['string', 'null'],
      minLength: 8,
      maxLength: 256,
      description: 'Plaintext password hashed server-side before saving',
    });
  }

  if (table.name === 'system_triggers') {
    if (allowedFields === '*' || allowedFields.has('signing_secret')) {
      setSafeProperty(properties, 'signing_secret', {
        type: 'string',
      });
    }
    if (
      allowedFields === '*' ||
      allowedFields.has('webhook_secret') ||
      allowedFields.has('webhook_secret_hash') ||
      allowedFields.has('webhook_secret_env')
    ) {
      setSafeProperty(properties, 'webhook_secret', {
        type: ['string', 'null'],
        minLength: 8,
        maxLength: 512,
        description:
          'Plaintext incoming endpoint secret hashed server-side into webhook_secret_hash',
      });
    }
    if (allowedFields === '*' || allowedFields.has('custom_headers')) {
      setSafeProperty(properties, 'custom_headers', {
        type: ['object', 'null'],
        additionalProperties: { type: 'string' },
        description:
          'Optional extra HTTP headers sent on outbound webhook deliveries (supports $ENV.VAR_NAME interpolation; reserved headers are rejected)',
      });
    }
    if (allowedFields === '*' || allowedFields.has('payload_template')) {
      setSafeProperty(properties, 'payload_template', {
        type: ['object', 'null'],
        additionalProperties: true,
        description:
          'Optional JSON object template rendered against the outbound trigger envelope using {{path.to.field}} placeholders',
      });
    }
    if (allowedFields === '*' || allowedFields.has('paused_at')) {
      setSafeProperty(properties, 'paused_at', {
        type: ['string', 'null'],
        format: 'date-time',
        description:
          'Timestamp when the trigger was auto-paused by the circuit breaker; set to null via PATCH to resume and reset consecutive_failures',
      });
    }
  }

  for (const [relName, rel] of table.relations.entries()) {
    if (
      rel.kind === 'polymorphic' ||
      Object.prototype.hasOwnProperty.call(properties, relName)
    ) {
      continue;
    }

    const targetTable = schemaRegistry.tables.get(rel.targetTable);
    if (
      !targetTable ||
      targetTable.isInternal ||
      INTERNAL_SYSTEM_TABLES.has(targetTable.name.toLowerCase()) ||
      (!includeSystemTables && targetTable.isSystem)
    ) {
      continue;
    }

    const targetPerms = permissions?.tables.get(targetTable.name);
    const isTargetSpecialCreate =
      targetTable.name === 'system_files' ||
      targetTable.name === 'system_api_tokens' ||
      targetTable.name === 'system_settings' ||
      targetTable.name === 'system_tables' ||
      targetTable.name === 'system_jobs' ||
      targetTable.name === 'system_emails';
    const isTargetDisallowDirectUpdate =
      targetTable.name === 'system_jobs' || targetTable.name === 'system_emails';
    const targetCanCreate =
      !isTargetSpecialCreate && targetPerms?.create.allowed === true;
    const targetCanUpdate =
      !isTargetDisallowDirectUpdate && targetPerms?.update.allowed === true;

    if (rel.kind === 'many-to-one') {
      if (allowedFields !== '*' && !allowedFields.has(rel.sourceColumn)) {
        continue;
      }
      if (
        permissions &&
        !targetCanCreate &&
        !targetCanUpdate &&
        targetPerms?.read.allowed !== true
      ) {
        continue;
      }
      setSafeProperty(properties, relName, {
        oneOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }],
        description: `Nested many-to-one write payload for "${relName}"`,
      });
      continue;
    }

    if (rel.kind === 'one-to-many') {
      if (
        permissions &&
        !targetCanCreate &&
        !targetCanUpdate &&
        targetPerms?.delete.allowed !== true
      ) {
        continue;
      }
      const o2mActionProperties: Record<string, unknown> = {
        ...(!isTargetSpecialCreate
          ? {
              create: {
                type: 'array',
                items: { type: 'object', additionalProperties: true },
              },
            }
          : {}),
        ...(!isTargetDisallowDirectUpdate
          ? {
              update: {
                type: 'array',
                items: { type: 'object', additionalProperties: true },
              },
            }
          : {}),
        delete: {
          type: 'array',
          items: {
            oneOf: [
              { type: 'string' },
              { type: 'integer' },
              { type: 'object', additionalProperties: true },
            ],
          },
        },
      };
      setSafeProperty(properties, relName, {
        oneOf: [
          {
            type: 'array',
            items: { type: 'object', additionalProperties: true },
          },
          {
            type: 'object',
            properties: o2mActionProperties,
            additionalProperties: false,
          },
        ],
        description: `Nested one-to-many write payload for "${relName}"`,
      });
      continue;
    }

    // many-to-many
    const junctionTable = schemaRegistry.tables.get(rel.junctionTable);
    if (
      !junctionTable ||
      junctionTable.isInternal ||
      INTERNAL_SYSTEM_TABLES.has(junctionTable.name.toLowerCase()) ||
      (!includeSystemTables && junctionTable.isSystem)
    ) {
      continue;
    }

    if (permissions) {
      const junctionPerms = permissions.tables.get(junctionTable.name);
      const canMutateJunction =
        junctionPerms?.create.allowed === true || junctionPerms?.delete.allowed === true;
      const canAccessTarget =
        targetCanCreate ||
        targetCanUpdate ||
        targetPerms?.delete.allowed === true ||
        targetPerms?.read.allowed === true;
      if (!canMutateJunction || !canAccessTarget) {
        continue;
      }
    }

    const idOrObjectItem = {
      oneOf: [
        { type: 'string' },
        { type: 'integer' },
        { type: 'object', additionalProperties: true },
      ],
    };

    const m2mActionProperties: Record<string, unknown> = {
      ...(!isTargetSpecialCreate
        ? {
            create: {
              type: 'array',
              items: { type: 'object', additionalProperties: true },
            },
          }
        : {}),
      link: {
        type: 'array',
        items: idOrObjectItem,
      },
      ...(!isTargetDisallowDirectUpdate
        ? {
            update: {
              type: 'array',
              items: { type: 'object', additionalProperties: true },
            },
          }
        : {}),
      unlink: {
        type: 'array',
        items: idOrObjectItem,
      },
      delete: {
        type: 'array',
        items: idOrObjectItem,
      },
    };

    setSafeProperty(properties, relName, {
      oneOf: [
        {
          type: 'array',
          items: { type: 'object', additionalProperties: true },
        },
        {
          type: 'object',
          properties: m2mActionProperties,
          additionalProperties: false,
        },
      ],
      description: `Nested many-to-many write payload for "${relName}"`,
    });
  }

  if (table.name === 'system_triggers' && mode === 'create') {
    const required: string[] = [];
    for (const [colName, colSchema] of table.columns.entries()) {
      if (
        Object.prototype.hasOwnProperty.call(properties, colName) &&
        !colSchema.isNullable &&
        !colSchema.hasDefault
      ) {
        required.push(colName);
      }
    }
    if (
      Object.prototype.hasOwnProperty.call(properties, 'signing_secret') &&
      !required.includes('signing_secret')
    ) {
      required.push('signing_secret');
    }
    return {
      type: 'object',
      description: `Write payload for table "${table.name}"`,
      properties,
      ...(required.length > 0 ? { required } : {}),
      additionalProperties: false,
    };
  }

  return {
    type: 'object',
    description:
      mode === 'update'
        ? `Update payload for table "${table.name}"`
        : `Write payload for table "${table.name}"`,
    properties,
    additionalProperties: false,
  };
}

function buildColumnJsonSchema(column: ColumnSchema): Record<string, unknown> {
  const baseType = column.isLargeInteger ? 'string' : column.jsonType;
  const schema: Record<string, unknown> = {
    type: column.isNullable ? [baseType, 'null'] : baseType,
  };

  const format = inferColumnFormat(column);
  if (format) {
    schema.format = format;
  }

  if (column.isEnum && column.enumValues && column.enumValues.length > 0) {
    schema.enum = column.isNullable
      ? [...column.enumValues, null]
      : [...column.enumValues];
  }

  if (baseType === 'array') {
    schema.items = inferArrayItemsSchema(column);
  }

  if (column.isLargeInteger) {
    schema.description =
      '64-bit integer (int8) serialized as string to preserve precision';
  }

  return schema;
}

function inferColumnFormat(column: ColumnSchema): string | undefined {
  const udt = column.udtName.toLowerCase();
  const dt = column.dataType.toLowerCase();

  if (udt === 'timestamptz' || udt === 'timestamp' || dt.startsWith('timestamp')) {
    return 'date-time';
  }

  if (udt === 'date' || dt === 'date') {
    return 'date';
  }

  if (udt === 'time' || udt === 'timetz' || dt.startsWith('time')) {
    return 'time';
  }

  if (udt === 'uuid' || dt === 'uuid') {
    return 'uuid';
  }

  return undefined;
}

function inferArrayItemsSchema(column: ColumnSchema): Record<string, unknown> {
  switch (column.udtName.toLowerCase()) {
    case '_int8':
    case '_numeric':
      return {
        type: 'string',
        description: '64-bit integer (int8) serialized as string',
      };
    case '_int4':
    case '_int2':
      return { type: 'integer' };
    case '_float4':
    case '_float8':
      return { type: 'number' };
    case '_bool':
      return { type: 'boolean' };
    case '_uuid':
      return { type: 'string', format: 'uuid' };
    case '_timestamptz':
    case '_timestamp':
      return { type: 'string', format: 'date-time' };
    case '_text':
    case '_varchar':
    case '_bpchar':
      return { type: 'string' };
    default:
      return {};
  }
}

interface CollectionOperationFlags {
  canRead: boolean;
  canCreate: boolean;
  canFilterUpdate?: boolean;
  canDelete: boolean;
}

function buildSystemSettingsPathItem(
  rowSchemaName: string,
  writeSchemaName: string,
  ops: { canRead: boolean; canUpdate: boolean },
): Record<string, unknown> {
  const rowRef = { $ref: `#/components/schemas/${rowSchemaName}` };
  const singleDataResponse = (description: string) => ({
    description,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['data'],
          properties: {
            data: rowRef,
          },
        },
      },
    },
  });

  const pathItem: Record<string, unknown> = {};

  if (ops.canRead) {
    pathItem.get = {
      tags: ['System Tables'],
      summary: 'Get global platform settings (WebSockets toggle)',
      responses: {
        '200': singleDataResponse('Global platform settings'),
        '404': errorResponseRef('Settings not found or access denied'),
      },
    };
  }

  if (ops.canUpdate) {
    pathItem.patch = {
      tags: ['System Tables'],
      summary: 'Update global platform settings (WebSockets toggle)',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              $ref: `#/components/schemas/${writeSchemaName}`,
            },
          },
        },
      },
      responses: {
        '200': singleDataResponse('Updated global platform settings'),
        '400': errorResponseRef('Unknown column or empty update payload'),
        '404': errorResponseRef('Settings not found or access denied'),
        '422': errorResponseRef('Validation or policy check failure'),
      },
    };
  }

  return pathItem;
}

function buildCollectionPathItem(
  table: TableSchema,
  rowSchemaName: string,
  writeSchemaName: string,
  updateSchemaName: string,
  ops: CollectionOperationFlags,
): Record<string, unknown> {
  const tag = table.isSystem ? 'System Tables' : 'Tables';
  const rowRef = { $ref: `#/components/schemas/${rowSchemaName}` };
  const pathItem: Record<string, unknown> = {};

  if (ops.canRead) {
    pathItem.get = {
      tags: [tag],
      summary: `List ${table.name} records`,
      parameters: buildCollectionQueryParameters(),
      responses: {
        '200': {
          description: `List of ${table.name} records`,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['data'],
                properties: {
                  data: {
                    type: 'array',
                    items: rowRef,
                  },
                  meta: {
                    $ref: '#/components/schemas/PaginationMeta',
                  },
                },
              },
            },
          },
        },
        '400': errorResponseRef('Invalid query parameters'),
        '404': errorResponseRef('Table not found or access denied'),
      },
    };
  }

  if (ops.canCreate) {
    pathItem.post = {
      tags: [tag],
      summary: `Create a ${table.name} record`,
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              $ref: `#/components/schemas/${writeSchemaName}`,
            },
          },
        },
      },
      responses: {
        '201': {
          description: `Created ${table.name} record`,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['data'],
                properties: {
                  data: rowRef,
                },
              },
            },
          },
        },
        '400': errorResponseRef('Unknown column or malformed payload'),
        '404': errorResponseRef('Table not found or access denied'),
        '409': errorResponseRef('Unique constraint conflict'),
        '422': errorResponseRef('Validation or policy check failure'),
      },
    };
  }

  if (ops.canFilterUpdate) {
    pathItem.patch = {
      tags: [tag],
      summary: `Update ${table.name} records matching filter`,
      parameters: [
        {
          name: 'filter',
          in: 'query',
          required: true,
          description: 'Non-empty JSON-encoded filter selecting rows to update',
          schema: { type: 'string' },
        },
      ],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              $ref: `#/components/schemas/${updateSchemaName}`,
            },
          },
        },
      },
      responses: {
        '200': {
          description: `Updated ${table.name} records`,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['data'],
                properties: {
                  data: {
                    type: 'array',
                    items: rowRef,
                  },
                },
              },
            },
          },
        },
        '400': errorResponseRef('Missing or invalid filter or update payload'),
        '404': errorResponseRef('Table not found or access denied'),
        '422': errorResponseRef('Validation or policy check failure'),
      },
    };
  }

  if (ops.canDelete) {
    pathItem.delete = {
      tags: [tag],
      summary: `Delete ${table.name} records matching filter`,
      parameters: [
        {
          name: 'filter',
          in: 'query',
          required: true,
          description: 'Non-empty JSON-encoded filter selecting rows to delete',
          schema: { type: 'string' },
        },
      ],
      responses: {
        '200': {
          description: `Deleted ${table.name} records`,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['data', 'meta'],
                properties: {
                  data: {
                    type: 'array',
                    items: rowRef,
                  },
                  meta: {
                    type: 'object',
                    required: ['deleted_count'],
                    properties: {
                      deleted_count: { type: 'integer' },
                    },
                  },
                },
              },
            },
          },
        },
        '400': errorResponseRef('Missing or invalid filter query parameter'),
        '404': errorResponseRef('Table not found or access denied'),
        '422': errorResponseRef('Record is still referenced by foreign key'),
      },
    };
  }

  return pathItem;
}

interface SingleRecordOperationFlags {
  canRead: boolean;
  canUpdate: boolean;
  canDelete: boolean;
}

function buildSingleRecordPathItem(
  table: TableSchema,
  rowSchemaName: string,
  writeSchemaName: string,
  ops: SingleRecordOperationFlags,
): Record<string, unknown> {
  const tag = table.isSystem ? 'System Tables' : 'Tables';
  const pkName = table.primaryKey[0] ?? 'id';
  const rowRef = { $ref: `#/components/schemas/${rowSchemaName}` };
  const idParameter = {
    name: 'id',
    in: 'path',
    required: true,
    description: `Primary key (${pkName}) of the ${table.name} record`,
    schema: { type: 'string' },
  };

  const singleDataResponse = (description: string) => ({
    description,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['data'],
          properties: {
            data: rowRef,
          },
        },
      },
    },
  });

  const pathItem: Record<string, unknown> = {};

  if (ops.canRead) {
    pathItem.get = {
      tags: [tag],
      summary: `Get a single ${table.name} record by ID`,
      parameters: [
        idParameter,
        {
          name: 'select',
          in: 'query',
          required: false,
          description: 'Comma-separated list of columns and nested relation paths',
          schema: { type: 'string' },
        },
        {
          name: 'include',
          in: 'query',
          required: false,
          description:
            'JSON object configuring nested relation options (filter, sort, limit)',
          schema: { type: 'string' },
        },
      ],
      responses: {
        '200': singleDataResponse(`${table.name} record`),
        '400': errorResponseRef('Invalid query parameters'),
        '404': errorResponseRef('Record not found or access denied'),
      },
    };
  }

  if (ops.canUpdate) {
    pathItem.patch = {
      tags: [tag],
      summary: `Update a ${table.name} record by ID`,
      parameters: [idParameter],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              $ref: `#/components/schemas/${writeSchemaName}`,
            },
          },
        },
      },
      responses: {
        '200': singleDataResponse(`Updated ${table.name} record`),
        '400': errorResponseRef('Unknown column or empty update payload'),
        '404': errorResponseRef('Record not found or access denied'),
        '409': errorResponseRef('Unique constraint conflict'),
        '422': errorResponseRef('Validation or policy check failure'),
      },
    };
  }

  if (ops.canDelete) {
    pathItem.delete = {
      tags: [tag],
      summary: `Delete a ${table.name} record by ID`,
      parameters: [idParameter],
      responses: {
        '200': singleDataResponse(`Deleted ${table.name} record`),
        '404': errorResponseRef('Record not found or access denied'),
        '422': errorResponseRef('Record is still referenced by foreign key'),
      },
    };
  }

  return pathItem;
}

function buildCollectionQueryParameters(): Array<Record<string, unknown>> {
  return [
    {
      name: 'select',
      in: 'query',
      required: false,
      description:
        'Comma-separated scalar columns and nested relation paths (e.g. id,title,author.name)',
      schema: { type: 'string' },
    },
    {
      name: 'filter',
      in: 'query',
      required: false,
      description:
        'JSON-encoded filter expression (e.g. {"status":{"_equals":"published"}})',
      schema: { type: 'string' },
    },
    {
      name: 'sort',
      in: 'query',
      required: false,
      description: 'Comma-separated sort columns; prefix with "-" for DESC',
      schema: { type: 'string' },
    },
    {
      name: 'limit',
      in: 'query',
      required: false,
      description: 'Maximum number of rows to return',
      schema: { type: 'integer', minimum: 0 },
    },
    {
      name: 'offset',
      in: 'query',
      required: false,
      description: 'Row offset for offset pagination',
      schema: { type: 'integer', minimum: 0 },
    },
    {
      name: 'after',
      in: 'query',
      required: false,
      description: 'Signed cursor bookmark from meta.next_cursor',
      schema: { type: 'string' },
    },
    {
      name: 'include',
      in: 'query',
      required: false,
      description: 'JSON-encoded per-relation query options (filter, sort, limit)',
      schema: { type: 'string' },
    },
    {
      name: 'count',
      in: 'query',
      required: false,
      description: 'Set to true to include meta.total_count in the response',
      schema: { type: 'boolean' },
    },
    {
      name: 'aggregate',
      in: 'query',
      required: false,
      description: 'JSON-encoded aggregate specification (count, sum, avg, min, max)',
      schema: { type: 'string' },
    },
    {
      name: 'groupBy',
      in: 'query',
      required: false,
      description: 'Comma-separated columns for grouped aggregations',
      schema: { type: 'string' },
    },
  ];
}

function buildPlatformComponentSchemas(): Record<string, unknown> {
  return {
    ApiError: {
      type: 'object',
      required: ['error'],
      properties: {
        error: {
          type: 'object',
          required: ['code', 'message'],
          properties: {
            code: { type: 'string' },
            message: { type: 'string' },
            details: {
              type: 'object',
              additionalProperties: true,
            },
          },
        },
      },
    },
    PaginationMeta: {
      type: 'object',
      description:
        'List query pagination metadata. next_cursor is returned automatically on cursor-eligible list queries without offset; total_count is included when count=true.',
      properties: {
        total_count: { type: ['integer', 'string'] },
        next_cursor: { type: ['string', 'null'] },
      },
    },
    BatchOperationInput: {
      type: 'object',
      required: ['action', 'table'],
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'update', 'delete'],
        },
        table: { type: 'string' },
        id: {
          oneOf: [
            { type: 'string' },
            { type: 'integer' },
            {
              type: 'object',
              required: ['$ref'],
              properties: { $ref: { type: 'string' } },
              additionalProperties: false,
            },
          ],
        },
        filter: {
          type: 'object',
          additionalProperties: true,
        },
        data: {
          type: 'object',
          additionalProperties: true,
        },
      },
    },
    BatchWriteRequest: {
      type: 'object',
      required: ['operations'],
      properties: {
        operations: {
          type: 'array',
          minItems: 1,
          items: { $ref: '#/components/schemas/BatchOperationInput' },
        },
      },
    },
    BatchWriteResponse: {
      type: 'object',
      required: ['data'],
      properties: {
        data: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: true,
          },
        },
      },
    },
  };
}

function buildPlatformPaths(
  includeSystemTables: boolean,
  permissions?: OpenApiPermissionsSnapshot,
): Record<string, unknown> {
  const paths: Record<string, unknown> = {
    '/system/health': {
      get: {
        tags: ['Platform'],
        summary: 'Database and server health check',
        responses: {
          '200': {
            description: 'Server and database are healthy',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data'],
                  properties: {
                    data: {
                      type: 'object',
                      required: ['status', 'database', 'timestamp'],
                      properties: {
                        status: { type: 'string', enum: ['ok'] },
                        database: { type: 'string', enum: ['connected'] },
                        timestamp: { type: 'string', format: 'date-time' },
                      },
                      additionalProperties: false,
                    },
                  },
                  additionalProperties: false,
                },
              },
            },
          },
          '503': errorResponseRef('Database unavailable'),
        },
      },
    },
    '/system/openapi.json': {
      get: {
        tags: ['Platform'],
        summary: 'Live OpenAPI 3.1.0 specification',
        responses: {
          '200': {
            description: 'OpenAPI 3.1.0 JSON document',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: true,
                },
              },
            },
          },
          '404': errorResponseRef('Access denied'),
        },
      },
    },
    '/system/docs': {
      get: {
        tags: ['Platform'],
        summary: 'Interactive API reference UI (self-hosted Scalar)',
        responses: {
          '200': {
            description: 'Self-hosted Scalar interactive API explorer HTML page',
            content: {
              'text/html': {
                schema: {
                  type: 'string',
                },
              },
            },
          },
          '404': errorResponseRef('Access denied'),
        },
      },
    },
  };

  if (!permissions || permissions.canRefreshSchema) {
    paths['/system/schema/refresh'] = {
      post: {
        tags: ['Platform'],
        security: [{ bearerAuth: [] }],
        summary: 'Re-introspect PostgreSQL schema and refresh routes/OpenAPI',
        responses: {
          '200': {
            description: 'Schema refreshed successfully',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: true,
                },
              },
            },
          },
          '404': errorResponseRef('Access denied'),
        },
      },
    };
  }

  const canManageSchema =
    !permissions || (permissions.canManageSchema ?? permissions.canRefreshSchema);

  if (canManageSchema) {
    Object.assign(paths, buildSchemaBuilderPaths());
  }

  const canManageReleases = !permissions || permissions.canManageReleases === true;

  if (canManageReleases) {
    Object.assign(paths, buildReleasePaths());
  }

  if (!permissions || permissions.canBatch) {
    paths['/system/batch'] = {
      post: {
        tags: ['Platform'],
        summary:
          'Execute multiple writes atomically in one transaction with step output references',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/BatchWriteRequest',
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'All batch operations committed',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/BatchWriteResponse',
                },
              },
            },
          },
          '400': errorResponseRef('Invalid batch payload or step reference'),
          '404': errorResponseRef('Access denied or target not found'),
          '409': errorResponseRef('Unique constraint conflict'),
          '422': errorResponseRef('Validation or policy check failure'),
        },
      },
    };
  }

  if (includeSystemTables) {
    paths['/system/auth/config'] = {
      get: {
        tags: ['Auth'],
        summary: 'Public auth capabilities enabled on this server',
        responses: {
          '200': {
            description: 'Enabled signup mode and OAuth providers',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data'],
                  properties: {
                    data: {
                      type: 'object',
                      required: [
                        'signup_mode',
                        'signup_enabled',
                        'oauth_providers',
                        'email_configured',
                      ],
                      properties: {
                        signup_mode: { type: 'string', enum: ['invite_only', 'open'] },
                        signup_enabled: { type: 'boolean' },
                        oauth_providers: {
                          type: 'array',
                          items: { type: 'string', enum: ['google', 'github'] },
                        },
                        email_configured: { type: 'boolean' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };

    paths['/system/login'] = {
      post: {
        tags: ['Auth'],
        summary:
          'Sign in with email/password, single-use magic link, or 60-second OAuth handoff code',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                oneOf: [
                  {
                    type: 'object',
                    required: ['email', 'password'],
                    properties: {
                      provider: { type: 'string', enum: ['password'] },
                      email: { type: 'string', format: 'email' },
                      password: { type: 'string' },
                    },
                    additionalProperties: false,
                  },
                  {
                    type: 'object',
                    required: ['provider', 'token'],
                    properties: {
                      provider: { type: 'string', const: 'magic_link' },
                      token: { type: 'string' },
                    },
                    additionalProperties: false,
                  },
                  {
                    type: 'object',
                    required: ['provider', 'code'],
                    properties: {
                      provider: { type: 'string', const: 'oauth' },
                      code: { type: 'string' },
                    },
                    additionalProperties: false,
                  },
                ],
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Access and refresh token pair',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: true,
                },
              },
            },
          },
          '400': errorResponseRef('Missing or unsupported sign-in credentials'),
          '401': errorResponseRef('Invalid or expired credentials'),
        },
      },
    };

    paths['/system/refresh'] = {
      post: {
        tags: ['Auth'],
        summary: 'Rotate refresh token and issue a new access token',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['refresh_token'],
                properties: {
                  refresh_token: { type: 'string' },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Refreshed token pair',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: true,
                },
              },
            },
          },
          '401': errorResponseRef('Invalid or expired refresh token'),
        },
      },
    };

    paths['/system/logout'] = {
      post: {
        tags: ['Auth'],
        summary: 'Revoke refresh token session',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['refresh_token'],
                properties: {
                  refresh_token: { type: 'string' },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Session revoked',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: true,
                },
              },
            },
          },
        },
      },
    };

    paths['/system/password_reset/request'] = {
      post: {
        tags: ['Auth'],
        summary: 'Request a password reset link by email',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email'],
                properties: {
                  email: { type: 'string', format: 'email' },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Password reset request accepted',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: true,
                },
              },
            },
          },
        },
      },
    };

    paths['/system/password_reset/confirm'] = {
      post: {
        tags: ['Auth'],
        summary: 'Reset password using a valid reset token',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['token', 'new_password'],
                properties: {
                  token: { type: 'string' },
                  new_password: { type: 'string' },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Password updated successfully',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: true,
                },
              },
            },
          },
          '400': errorResponseRef('Invalid or expired reset token'),
          '422': errorResponseRef('Password validation error'),
        },
      },
    };

    paths['/system/magic_link/request'] = {
      post: {
        tags: ['Auth'],
        summary: 'Request a single-use magic-link sign-in email',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  redirect_to: { type: 'string', format: 'uri' },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Magic-link request accepted',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: true,
                },
              },
            },
          },
          '400': errorResponseRef('Invalid email or disallowed redirect_to URL'),
        },
      },
    };

    paths['/system/oauth/{provider}'] = {
      get: {
        tags: ['Auth'],
        summary: 'Start Google or GitHub OAuth redirect sign-in',
        parameters: [
          {
            name: 'provider',
            in: 'path',
            required: true,
            schema: { type: 'string', enum: ['google', 'github'] },
          },
          {
            name: 'redirect_to',
            in: 'query',
            required: false,
            description: 'Allowed frontend callback URL from AUTH_REDIRECT_URLS',
            schema: { type: 'string', format: 'uri' },
          },
        ],
        responses: {
          '302': {
            description:
              'Redirects browser to external OAuth provider with signed PKCE state cookie',
          },
          '400': errorResponseRef('Disallowed redirect_to URL'),
          '404': errorResponseRef('Provider not enabled'),
        },
      },
    };

    paths['/system/oauth/{provider}/callback'] = {
      get: {
        tags: ['Auth'],
        summary:
          'Complete Google or GitHub OAuth callback and redirect with 60s handoff code',
        parameters: [
          {
            name: 'provider',
            in: 'path',
            required: true,
            schema: { type: 'string', enum: ['google', 'github'] },
          },
          {
            name: 'code',
            in: 'query',
            required: false,
            schema: { type: 'string' },
          },
          {
            name: 'state',
            in: 'query',
            required: false,
            schema: { type: 'string' },
          },
          {
            name: 'error',
            in: 'query',
            required: false,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '302': {
            description:
              'Redirects back to frontend with ?code=<handoffCode> or ?error=access_denied',
          },
          '400': errorResponseRef('Invalid or expired OAuth state'),
          '404': errorResponseRef('Provider not enabled'),
        },
      },
    };

    if (!permissions || permissions.canUseMcp !== false) {
      paths['/system/mcp'] = buildSystemMcpPathItem();
    }

    if (!permissions || permissions.canInvokeAutomations === true) {
      paths['/system/automations/{idOrSlug}'] = buildSystemAutomationsInvokePathItem();
    }
  }

  return paths;
}

function buildSystemAutomationsInvokePathItem(): Record<string, unknown> {
  return {
    post: {
      tags: ['Triggers & Automations'],
      summary: 'Invoke an enabled endpoint automation trigger by ID or slug',
      parameters: [
        {
          name: 'idOrSlug',
          in: 'path',
          required: true,
          description: 'Trigger UUID or custom endpoint slug',
          schema: { type: 'string' },
        },
        {
          name: 'X-Automation-Secret',
          in: 'header',
          required: false,
          description:
            'Optional incoming automation secret when endpoint_auth is "secret"',
          schema: { type: 'string' },
        },
      ],
      requestBody: {
        required: false,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: true,
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Synchronous automation execution completed',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['data'],
                properties: {
                  data: {
                    type: 'object',
                    required: ['job_id', 'status', 'result'],
                    properties: {
                      job_id: { type: 'string', format: 'uuid' },
                      status: { type: 'string', enum: ['completed'] },
                      result: {},
                    },
                    additionalProperties: false,
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        '202': {
          description: 'Asynchronous automation job queued for delivery',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['data'],
                properties: {
                  data: {
                    type: 'object',
                    required: ['job_id', 'status'],
                    properties: {
                      job_id: { type: 'string', format: 'uuid' },
                      status: { type: 'string', enum: ['pending'] },
                    },
                    additionalProperties: false,
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        '404': errorResponseRef(
          'Automation endpoint not found, disabled, or access denied',
        ),
        '409': errorResponseRef(
          'Trigger chain depth exceeded or automation already in active chain',
        ),
        '502': errorResponseRef('Upstream target URL returned a non-2xx response'),
        '504': errorResponseRef('Upstream target URL timed out'),
      },
    },
  };
}

function buildTriggerHealthStatsSchema(): Record<string, unknown> {
  return {
    type: 'object',
    required: [
      'trigger_id',
      'last_fired_at',
      'success_count',
      'failed_count',
      'success_rate',
      'avg_duration_ms',
    ],
    properties: {
      trigger_id: { type: 'string', format: 'uuid' },
      last_fired_at: { type: ['string', 'null'], format: 'date-time' },
      success_count: { type: 'integer', minimum: 0 },
      failed_count: { type: 'integer', minimum: 0 },
      success_rate: { type: ['number', 'null'], minimum: 0, maximum: 1 },
      avg_duration_ms: { type: ['integer', 'null'], minimum: 0 },
    },
    additionalProperties: false,
  };
}

function buildSystemTriggersStatsListPathItem(): Record<string, unknown> {
  return {
    get: {
      tags: ['Triggers & Automations'],
      summary: 'Get aggregated health stats for all accessible triggers',
      parameters: [
        {
          name: 'window',
          in: 'query',
          required: false,
          description: 'Aggregation window: 24h (default), 7d, or 30d',
          schema: { type: 'string', enum: ['24h', '7d', '30d'], default: '24h' },
        },
      ],
      responses: {
        '200': {
          description: 'Aggregated trigger delivery health stats',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['data'],
                properties: {
                  data: {
                    type: 'array',
                    items: buildTriggerHealthStatsSchema(),
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        '400': errorResponseRef('Invalid window query parameter'),
        '404': errorResponseRef('Triggers stats access denied'),
      },
    },
  };
}

function buildSystemTriggersStatsByIdPathItem(): Record<string, unknown> {
  return {
    get: {
      tags: ['Triggers & Automations'],
      summary: 'Get aggregated health stats for a single trigger',
      parameters: [
        {
          name: 'id',
          in: 'path',
          required: true,
          description: 'UUID of the system_triggers record',
          schema: { type: 'string', format: 'uuid' },
        },
        {
          name: 'window',
          in: 'query',
          required: false,
          description: 'Aggregation window: 24h (default), 7d, or 30d',
          schema: { type: 'string', enum: ['24h', '7d', '30d'], default: '24h' },
        },
      ],
      responses: {
        '200': {
          description: 'Aggregated trigger delivery health stats',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['data'],
                properties: {
                  data: buildTriggerHealthStatsSchema(),
                },
                additionalProperties: false,
              },
            },
          },
        },
        '400': errorResponseRef('Invalid window query parameter'),
        '404': errorResponseRef('Trigger not found or access denied'),
      },
    },
  };
}

function buildSystemTriggersPingPathItem(): Record<string, unknown> {
  return {
    post: {
      tags: ['Triggers & Automations'],
      summary: 'Send a signed test ping (or Dev-only sample payload) to a trigger target_url',
      parameters: [
        {
          name: 'id',
          in: 'path',
          required: true,
          description: 'UUID of the system_triggers record to test',
          schema: { type: 'string', format: 'uuid' },
        },
      ],
      requestBody: {
        required: false,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                mode: {
                  type: 'string',
                  enum: ['ping', 'sample'],
                  default: 'ping',
                  description:
                    'ping (default) sends a safe ping event; sample sends a fake sample payload (Dev only; rejected with 400 in production).',
                },
              },
              additionalProperties: false,
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'Ping delivery result',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['data'],
                properties: {
                  data: {
                    type: 'object',
                    required: ['ok', 'status_code', 'duration_ms', 'response_body'],
                    properties: {
                      ok: { type: 'boolean' },
                      status_code: { type: ['integer', 'null'] },
                      duration_ms: { type: 'integer', minimum: 0 },
                      response_body: {},
                      error: { type: 'string' },
                    },
                    additionalProperties: false,
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        '400': errorResponseRef('Invalid mode or sample mode disabled in production'),
        '404': errorResponseRef('Trigger not found or update access denied'),
      },
    },
  };
}

function buildSystemJobsAttemptsPathItem(): Record<string, unknown> {
  return {
    get: {
      tags: ['Triggers & Automations'],
      summary: 'List per-attempt delivery history for a trigger job',
      parameters: [
        {
          name: 'id',
          in: 'path',
          required: true,
          description: 'UUID of the system_jobs record',
          schema: { type: 'string', format: 'uuid' },
        },
      ],
      responses: {
        '200': {
          description: 'Ordered list of delivery attempts for the job',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['data'],
                properties: {
                  data: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: [
                        'id',
                        'job_id',
                        'attempt_number',
                        'status_code',
                        'duration_ms',
                        'error',
                        'response_body',
                        'started_at',
                        'finished_at',
                      ],
                      properties: {
                        id: { type: 'string', format: 'uuid' },
                        job_id: { type: 'string', format: 'uuid' },
                        attempt_number: { type: 'integer', minimum: 1 },
                        status_code: { type: ['integer', 'null'] },
                        duration_ms: { type: 'integer', minimum: 0 },
                        error: { type: ['string', 'null'] },
                        response_body: {},
                        started_at: { type: 'string', format: 'date-time' },
                        finished_at: { type: 'string', format: 'date-time' },
                      },
                      additionalProperties: false,
                    },
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        '404': errorResponseRef('Job not found or read access denied'),
      },
    },
  };
}

function buildSystemJobsRetryPathItem(rowSchemaName: string): Record<string, unknown> {
  return {
    post: {
      tags: ['Triggers & Automations'],
      summary: 'Replay a failed or completed trigger delivery job immediately',
      parameters: [
        {
          name: 'id',
          in: 'path',
          required: true,
          description: 'UUID of the failed or completed system_jobs record to replay',
          schema: { type: 'string', format: 'uuid' },
        },
      ],
      responses: {
        '200': {
          description: 'Reset job queued for immediate replay',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['data'],
                properties: {
                  data: { $ref: `#/components/schemas/${rowSchemaName}` },
                },
                additionalProperties: false,
              },
            },
          },
        },
        '404': errorResponseRef('Job not found or retry access denied'),
        '409': errorResponseRef('Job is currently pending or running'),
      },
    },
  };
}

function buildSystemEmailSendPathItem(): Record<string, unknown> {
  return {
    post: {
      tags: ['Outbound Email'],
      summary: 'Queue an email for background delivery',
      description:
        'Queues an email in system_emails for background delivery from EMAIL_FROM via the configured EMAIL_TRANSPORT provider. Requires create permission on system_emails (plus read permission on system_files when attaching files).',
      security: [{ bearerAuth: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['to'],
              properties: {
                to: {
                  oneOf: [
                    {
                      type: 'string',
                      format: 'email',
                      description: 'Single recipient email address',
                    },
                    {
                      type: 'array',
                      items: { type: 'string', format: 'email' },
                      minItems: 1,
                      maxItems: 50,
                      description: 'Up to 50 recipient email addresses',
                    },
                  ],
                  description:
                    'Single email address or array of up to 50 email addresses',
                },
                from: {
                  type: 'string',
                  description:
                    'Optional sender override (email or "Display Name <email>")',
                },
                replyTo: {
                  type: 'string',
                  description:
                    'Optional Reply-To address (email or "Display Name <email>")',
                },
                cc: {
                  oneOf: [
                    { type: 'string', format: 'email' },
                    {
                      type: 'array',
                      items: { type: 'string', format: 'email' },
                      minItems: 1,
                      maxItems: 50,
                    },
                  ],
                  description: 'Optional single email or array of up to 50 CC recipients',
                },
                bcc: {
                  oneOf: [
                    { type: 'string', format: 'email' },
                    {
                      type: 'array',
                      items: { type: 'string', format: 'email' },
                      minItems: 1,
                      maxItems: 50,
                    },
                  ],
                  description:
                    'Optional single email or array of up to 50 BCC recipients',
                },
                subject: {
                  type: 'string',
                  description:
                    'Single-line email subject (required unless templateId is set; newlines rejected)',
                },
                text: {
                  type: 'string',
                  description:
                    'Plain-text email body (required with or without html unless templateId is set)',
                },
                html: {
                  type: 'string',
                  description:
                    'HTML email body (required with or without text unless templateId is set)',
                },
                templateId: {
                  type: 'string',
                  description:
                    'Hosted provider template ID or alias owned by your email provider',
                },
                templateData: {
                  type: 'object',
                  additionalProperties: true,
                  description:
                    'JSON variables passed to the provider template (requires templateId; concealed and wiped after send)',
                },
                attachments: {
                  type: 'array',
                  items: { type: 'string', format: 'uuid' },
                  maxItems: 10,
                  description:
                    'Up to 10 system_files UUIDs (25 MiB total cap; caller must have read access)',
                },
                idempotencyKey: {
                  type: 'string',
                  minLength: 1,
                  maxLength: 255,
                  description:
                    'Optional per-sender dedup key (1-255 chars); retries return the existing queued email',
                },
              },
              additionalProperties: false,
            },
          },
        },
      },
      responses: {
        '202': {
          description: 'Email queued for background delivery',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['data'],
                properties: {
                  data: {
                    type: 'object',
                    required: ['id', 'status', 'to_address', 'subject', 'created_at'],
                    properties: {
                      id: { type: 'string', format: 'uuid' },
                      status: {
                        type: 'string',
                        enum: ['pending', 'sending', 'sent', 'failed'],
                      },
                      to_address: { type: 'string', format: 'email' },
                      to_addresses: {
                        type: 'array',
                        items: { type: 'string', format: 'email' },
                      },
                      subject: { type: 'string' },
                      template_id: { type: 'string' },
                      idempotency_key: { type: 'string' },
                      created_at: { type: 'string', format: 'date-time' },
                    },
                    additionalProperties: false,
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        '400': errorResponseRef('Malformed request body'),
        '403': errorResponseRef('Email blocked by policy checkFilter'),
        '404': errorResponseRef(
          'Access denied, attachment file not accessible, or system tables disabled',
        ),
        '422': errorResponseRef(
          'Invalid address, subject newline, missing body/templateId, templateData without templateId, or attachment limits exceeded',
        ),
      },
    },
  };
}

function buildSystemApiTokensMintPathItem(
  rowSchemaName: string,
): Record<string, unknown> {
  return {
    post: {
      tags: ['Auth'],
      summary: 'Mint a revocable freebase_... API token for an AI or human user',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['name'],
              properties: {
                user_id: {
                  type: 'string',
                  format: 'uuid',
                  description:
                    'Target user ID (defaults to the authenticated caller when omitted)',
                },
                name: {
                  type: 'string',
                  minLength: 1,
                  maxLength: 128,
                  description: 'Human-readable label for the API token',
                },
                expires_at: {
                  type: ['string', 'null'],
                  format: 'date-time',
                  description:
                    'Optional UTC ISO-8601 expiration timestamp (mutually exclusive with expires_in_seconds)',
                },
                expires_in_seconds: {
                  type: 'integer',
                  minimum: 1,
                  description:
                    'Optional positive TTL in seconds (mutually exclusive with expires_at)',
                },
              },
              additionalProperties: false,
            },
          },
        },
      },
      responses: {
        '201': {
          description:
            'Minted API token (plaintext token shown once) and metadata record',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['data'],
                properties: {
                  data: {
                    type: 'object',
                    required: ['token', 'api_token'],
                    properties: {
                      token: {
                        type: 'string',
                        description:
                          'Plaintext freebase_... API token (returned only once)',
                      },
                      api_token: {
                        $ref: `#/components/schemas/${rowSchemaName}`,
                      },
                    },
                    additionalProperties: false,
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        '400': errorResponseRef(
          'Missing name, unknown property, or conflicting expiration options',
        ),
        '403': errorResponseRef(
          'Non-admin caller attempted to mint an API token for another user',
        ),
        '404': errorResponseRef('API tokens disabled or mint access denied'),
        '422': errorResponseRef(
          'Target user missing/suspended, invalid expiration, or policy check failure',
        ),
      },
    },
  };
}

function buildSystemMcpPathItem(): Record<string, unknown> {
  const jsonRpcObjectSchema: Record<string, unknown> = {
    type: 'object',
    required: ['jsonrpc', 'method'],
    properties: {
      jsonrpc: { type: 'string', enum: ['2.0'] },
      id: {
        oneOf: [
          { type: 'string' },
          { type: 'integer' },
          { type: 'number' },
          { type: 'null' },
        ],
      },
      method: { type: 'string' },
      params: {
        oneOf: [
          { type: 'object', additionalProperties: true },
          { type: 'array', items: {} },
        ],
      },
    },
    additionalProperties: false,
  };

  return {
    post: {
      tags: ['AI / MCP'],
      summary:
        'Streamable HTTP Model Context Protocol (MCP) JSON-RPC 2.0 endpoint for "ai" users',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              oneOf: [
                jsonRpcObjectSchema,
                {
                  type: 'array',
                  minItems: 1,
                  maxItems: MAX_MCP_BATCH_SIZE,
                  items: jsonRpcObjectSchema,
                },
              ],
            },
          },
        },
      },
      responses: {
        '200': {
          description: 'JSON-RPC 2.0 single response object or batch response array',
          content: {
            'application/json': {
              schema: {
                oneOf: [
                  { type: 'object', additionalProperties: true },
                  {
                    type: 'array',
                    items: { type: 'object', additionalProperties: true },
                  },
                ],
              },
            },
          },
        },
        '202': {
          description: 'Notification accepted (no response body)',
        },
        '400': errorResponseRef('Malformed JSON or invalid JSON-RPC 2.0 request'),
        '401': errorResponseRef('Missing, invalid, expired, or revoked Bearer API token'),
        '403': errorResponseRef('Authenticated caller is not an "ai" user'),
        '404': errorResponseRef('System tables / MCP endpoint disabled'),
      },
    },
  };
}

function buildSystemFilesUploadPathItem(rowSchemaName: string): Record<string, unknown> {
  return {
    post: {
      tags: ['File Storage'],
      summary: 'Upload a file (multipart/form-data or raw binary stream)',
      parameters: [
        {
          name: 'filename',
          in: 'query',
          required: false,
          description:
            'Download filename for raw binary uploads (alternative to X-File-Name header)',
          schema: { type: 'string' },
        },
        {
          name: 'title',
          in: 'query',
          required: false,
          description:
            'Optional human-readable title for raw binary uploads (alternative to X-File-Title header)',
          schema: { type: 'string' },
        },
        {
          name: 'metadata',
          in: 'query',
          required: false,
          description:
            'Optional JSON-encoded metadata object for raw binary uploads (alternative to X-File-Metadata header)',
          schema: { type: 'string' },
        },
        {
          name: 'X-File-Name',
          in: 'header',
          required: false,
          description: 'Original filename when uploading a raw binary request body',
          schema: { type: 'string' },
        },
        {
          name: 'X-File-Title',
          in: 'header',
          required: false,
          description: 'Optional title when uploading a raw binary request body',
          schema: { type: 'string' },
        },
        {
          name: 'X-File-Metadata',
          in: 'header',
          required: false,
          description:
            'Optional JSON-encoded metadata object when uploading a raw binary request body',
          schema: { type: 'string' },
        },
      ],
      requestBody: {
        required: true,
        content: {
          'multipart/form-data': {
            schema: {
              type: 'object',
              required: ['file'],
              properties: {
                file: {
                  type: 'string',
                  format: 'binary',
                  description: 'Binary file part to store',
                },
                title: {
                  type: 'string',
                  description: 'Optional human-readable file title',
                },
                metadata: {
                  type: 'string',
                  description: 'Optional JSON-encoded metadata object',
                },
              },
              additionalProperties: false,
            },
          },
          'application/octet-stream': {
            schema: {
              type: 'string',
              format: 'binary',
            },
          },
        },
      },
      responses: {
        '201': {
          description: 'Uploaded file metadata record',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['data'],
                properties: {
                  data: { $ref: `#/components/schemas/${rowSchemaName}` },
                },
              },
            },
          },
        },
        '400': errorResponseRef(
          'Missing file/filename, malformed multipart body, or file exceeds STORAGE_MAX_FILE_BYTES',
        ),
        '404': errorResponseRef('File storage disabled or upload access denied'),
        '422': errorResponseRef(
          'Uploaded file or metadata violates system_files policy checkFilter',
        ),
      },
    },
  };
}

function buildSystemFilesContentPathItem(): Record<string, unknown> {
  return {
    get: {
      tags: ['File Storage'],
      summary: 'Download or stream file bytes (supports ETag & Range)',
      parameters: [
        {
          name: 'id',
          in: 'path',
          required: true,
          description: 'UUID of the system_files record',
          schema: { type: 'string', format: 'uuid' },
        },
        {
          name: 'download',
          in: 'query',
          required: false,
          description: 'Set to true to force Content-Disposition: attachment',
          schema: { type: 'boolean' },
        },
        {
          name: 'Range',
          in: 'header',
          required: false,
          description: 'Optional HTTP byte range (e.g. bytes=0-1023)',
          schema: { type: 'string' },
        },
        {
          name: 'If-None-Match',
          in: 'header',
          required: false,
          description: 'Optional ETag ("<checksum_sha256>") for 304 conditional requests',
          schema: { type: 'string' },
        },
      ],
      responses: {
        '200': {
          description: 'Full file byte stream',
          content: {
            'application/octet-stream': {
              schema: {
                type: 'string',
                format: 'binary',
              },
            },
          },
        },
        '206': {
          description: 'Partial file byte stream matching Range header',
          content: {
            'application/octet-stream': {
              schema: {
                type: 'string',
                format: 'binary',
              },
            },
          },
        },
        '304': {
          description: 'Not Modified (ETag matched If-None-Match)',
        },
        '404': errorResponseRef('File not found or read access denied'),
        '416': errorResponseRef('Requested byte range is not satisfiable'),
      },
    },
  };
}

function errorResponseRef(description: string): Record<string, unknown> {
  return {
    description,
    content: {
      'application/json': {
        schema: {
          $ref: '#/components/schemas/ApiError',
        },
      },
    },
  };
}

function buildReleasePaths(): Record<string, unknown> {
  const releaseChangeSchema: Record<string, unknown> = {
    type: 'object',
    required: ['kind', 'action', 'target', 'destructive'],
    properties: {
      kind: { type: 'string' },
      action: { type: 'string', enum: ['create', 'update', 'delete'] },
      target: { type: 'string' },
      destructive: { type: 'boolean' },
      details: { type: 'object', additionalProperties: true },
    },
    additionalProperties: false,
  };

  const releaseWarningSchema: Record<string, unknown> = {
    type: 'object',
    required: ['code', 'message'],
    properties: {
      code: { type: 'string' },
      target: { type: 'string' },
      slug: { type: 'string' },
      message: { type: 'string' },
    },
    additionalProperties: false,
  };

  return {
    '/system/releases/snapshot': {
      get: {
        tags: ['Releases'],
        security: [{ bearerAuth: [] }],
        summary:
          'Export the live Postgres schema and platform configuration as a deterministic ReleaseSnapshotV1 JSON blueprint',
        responses: {
          '200': {
            description: 'Exported ReleaseSnapshotV1 and portability warnings',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data', 'warnings'],
                  properties: {
                    data: {
                      type: 'object',
                      additionalProperties: true,
                    },
                    warnings: {
                      type: 'array',
                      items: releaseWarningSchema,
                    },
                  },
                },
              },
            },
          },
          '404': errorResponseRef('Access denied (admin only)'),
        },
      },
    },
    '/system/releases/plan': {
      post: {
        tags: ['Releases'],
        security: [{ bearerAuth: [] }],
        summary:
          'Dry-run diff a ReleaseSnapshotV1 against this environment without modifying the database',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['snapshot'],
                properties: {
                  snapshot: {
                    type: 'object',
                    additionalProperties: true,
                    description:
                      'ReleaseSnapshotV1 JSON object to diff against this environment',
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': {
            description:
              'Computed release plan with planHash, changes, warnings, and missingEnvVars',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data'],
                  properties: {
                    data: {
                      type: 'object',
                      required: [
                        'planHash',
                        'hasChanges',
                        'hasDestructiveChanges',
                        'missingEnvVars',
                        'warnings',
                        'changes',
                      ],
                      properties: {
                        planHash: { type: 'string' },
                        hasChanges: { type: 'boolean' },
                        hasDestructiveChanges: { type: 'boolean' },
                        missingEnvVars: { type: 'array', items: { type: 'string' } },
                        warnings: { type: 'array', items: releaseWarningSchema },
                        changes: { type: 'array', items: releaseChangeSchema },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorResponseRef('INVALID_SNAPSHOT — snapshot validation failed'),
          '404': errorResponseRef('Access denied (admin only)'),
        },
      },
    },
    '/system/releases/apply': {
      post: {
        tags: ['Releases'],
        security: [{ bearerAuth: [] }],
        summary:
          'Apply a ReleaseSnapshotV1 atomically inside a locked transaction with stale-plan and destructive-change guards',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['snapshot'],
                properties: {
                  snapshot: {
                    type: 'object',
                    additionalProperties: true,
                    description: 'ReleaseSnapshotV1 JSON object to apply',
                  },
                  expectedPlanHash: {
                    type: 'string',
                    description:
                      'Optional planHash from POST /system/releases/plan to guard against concurrent environment changes',
                  },
                  allowDestructive: {
                    type: 'boolean',
                    description:
                      'Must be true to apply destructive drops (tables, columns, enums, roles, policies, or narrowing type changes)',
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': {
            description:
              'Release applied (or no-op if unchanged) and live schema reloaded',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data'],
                  properties: {
                    data: {
                      type: 'object',
                      required: ['applied', 'planHash', 'changes', 'refreshedAt'],
                      properties: {
                        applied: { type: 'boolean' },
                        planHash: { type: 'string' },
                        changes: { type: 'array', items: releaseChangeSchema },
                        refreshedAt: { type: 'string', format: 'date-time' },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorResponseRef(
            'INVALID_SNAPSHOT, DESTRUCTIVE_CONFIRMATION_REQUIRED, or MISSING_ENV_VARS',
          ),
          '404': errorResponseRef('Access denied (admin only)'),
          '409': errorResponseRef('DEPLOY_IN_PROGRESS or PLAN_STALE'),
        },
      },
    },
  };
}

function buildSchemaBuilderPaths(): Record<string, unknown> {
  const managedFieldTypes = Array.from(MANAGED_FIELD_TYPES);

  const createFieldSchema: Record<string, unknown> = {
    type: 'object',
    required: ['name', 'type'],
    properties: {
      name: { type: 'string' },
      type: { type: 'string', enum: managedFieldTypes },
      nullable: { type: 'boolean' },
      defaultValue: {},
      unique: { type: 'boolean' },
      indexed: { type: 'boolean' },
      enumValues: {
        type: 'array',
        items: { type: 'string' },
      },
      references: {
        type: 'object',
        required: ['table'],
        properties: {
          table: { type: 'string' },
          column: { type: 'string' },
          onDelete: {
            type: 'string',
            enum: ['restrict', 'cascade', 'set_null'],
          },
        },
        additionalProperties: false,
      },
    },
    additionalProperties: false,
  };

  const dataObjectEnvelope = (description: string): Record<string, unknown> => ({
    description,
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['data'],
          properties: {
            data: {
              type: 'object',
              additionalProperties: true,
            },
          },
        },
      },
    },
  });

  const tablePathParam = {
    name: 'table',
    in: 'path',
    required: true,
    description: 'User table name',
    schema: { type: 'string' },
  };

  const inspectTablePathParam = {
    name: 'table',
    in: 'path',
    required: true,
    description: 'Table or view name',
    schema: { type: 'string' },
  };

  const extensibleTablePathParam = {
    name: 'table',
    in: 'path',
    required: true,
    description:
      'User table or extensible system table name (system_users, system_files, system_roles)',
    schema: { type: 'string' },
  };

  const columnPathParam = {
    name: 'column',
    in: 'path',
    required: true,
    description: 'Column name',
    schema: { type: 'string' },
  };

  const constraintNamePathParam = {
    name: 'constraintName',
    in: 'path',
    required: true,
    description: 'Foreign key constraint name or polymorphic relation name',
    schema: { type: 'string' },
  };

  return {
    '/system/schema': {
      get: {
        tags: ['Schema Builder'],
        security: [{ bearerAuth: [] }],
        summary:
          'Inspect live tables, columns, defaults, indexes, foreign keys, and relations',
        responses: {
          '200': dataObjectEnvelope('Managed schema snapshot'),
          '404': errorResponseRef('Access denied'),
        },
      },
    },
    '/system/schema/tables': {
      post: {
        tags: ['Schema Builder'],
        security: [{ bearerAuth: [] }],
        summary:
          'Create a new user table with primary key, timestamps, and initial columns',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: {
                  name: { type: 'string' },
                  primaryKey: { type: 'string', enum: ['bigint', 'uuid'] },
                  timestamps: { type: 'boolean' },
                  columns: {
                    type: 'array',
                    items: createFieldSchema,
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '201': dataObjectEnvelope('Created table schema'),
          '400': errorResponseRef('Invalid table or column specification'),
          '403': errorResponseRef('Reserved system_ table or insufficient DB privileges'),
          '404': errorResponseRef('Access denied or referenced table not found'),
          '409': errorResponseRef('Table already exists'),
          '422': errorResponseRef('Invalid default or enum specification'),
        },
      },
    },
    '/system/schema/tables/{table}': {
      get: {
        tags: ['Schema Builder'],
        security: [{ bearerAuth: [] }],
        summary: 'Inspect schema metadata for a single table or view',
        parameters: [inspectTablePathParam],
        responses: {
          '200': dataObjectEnvelope('Single table or view schema metadata'),
          '400': errorResponseRef('Invalid table or view name'),
          '404': errorResponseRef('Table or view not found or access denied'),
        },
      },
      patch: {
        tags: ['Schema Builder'],
        security: [{ bearerAuth: [] }],
        summary: 'Rename an existing user table',
        parameters: [tablePathParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['newName'],
                properties: {
                  newName: { type: 'string' },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': dataObjectEnvelope('Renamed table schema'),
          '400': errorResponseRef('Invalid table name'),
          '403': errorResponseRef(
            'Reserved system_ table, view, or insufficient DB privileges',
          ),
          '404': errorResponseRef('Table not found or access denied'),
          '409': errorResponseRef('Target table name already exists'),
        },
      },
      delete: {
        tags: ['Schema Builder'],
        security: [{ bearerAuth: [] }],
        summary: 'Delete a user table with non-empty row-count guard',
        parameters: [
          tablePathParam,
          {
            name: 'confirmDelete',
            in: 'query',
            required: false,
            schema: { type: 'boolean' },
          },
          {
            name: 'cascade',
            in: 'query',
            required: false,
            schema: { type: 'boolean' },
          },
        ],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  confirmDelete: { type: 'boolean' },
                  cascade: { type: 'boolean' },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': dataObjectEnvelope('Deleted table confirmation'),
          '400': errorResponseRef('Invalid table name or delete options'),
          '403': errorResponseRef(
            'Reserved system_ table, view, or insufficient DB privileges',
          ),
          '404': errorResponseRef('Table not found or access denied'),
          '409': errorResponseRef('Table contains rows or has dependent objects'),
        },
      },
    },
    '/system/schema/tables/{table}/columns': {
      post: {
        tags: ['Schema Builder'],
        security: [{ bearerAuth: [] }],
        summary:
          'Add a custom column to a user table or extensible system table (system_users, system_files, system_roles)',
        parameters: [extensibleTablePathParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: createFieldSchema,
            },
          },
        },
        responses: {
          '201': dataObjectEnvelope('Created column metadata'),
          '400': errorResponseRef('Invalid column specification'),
          '403': errorResponseRef(
            'Reserved system_ table, built-in system_ column, view, or insufficient DB privileges',
          ),
          '404': errorResponseRef('Table not found or access denied'),
          '409': errorResponseRef('Column already exists'),
          '422': errorResponseRef('Validation constraint failure'),
        },
      },
    },
    '/system/schema/tables/{table}/columns/{column}': {
      patch: {
        tags: ['Schema Builder'],
        security: [{ bearerAuth: [] }],
        summary:
          'Update a non-primary-key custom column on a user table or extensible system table (system_users, system_files, system_roles)',
        parameters: [extensibleTablePathParam, columnPathParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  newName: { type: 'string' },
                  type: { type: 'string', enum: managedFieldTypes },
                  nullable: { type: 'boolean' },
                  defaultValue: {},
                  unique: { type: 'boolean' },
                  indexed: { type: 'boolean' },
                  enumValues: {
                    type: 'array',
                    items: { type: 'string' },
                  },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': dataObjectEnvelope('Updated column metadata'),
          '400': errorResponseRef('Invalid update or primary key modification attempt'),
          '403': errorResponseRef(
            'Reserved system_ table, built-in system_ column, view, or insufficient DB privileges',
          ),
          '404': errorResponseRef('Table or column not found'),
          '409': errorResponseRef('Target column name or unique constraint conflict'),
          '422': errorResponseRef('Existing data cannot satisfy new type or constraint'),
        },
      },
      delete: {
        tags: ['Schema Builder'],
        security: [{ bearerAuth: [] }],
        summary:
          'Delete a non-primary-key custom column from a user table or extensible system table (system_users, system_files, system_roles)',
        parameters: [
          extensibleTablePathParam,
          columnPathParam,
          {
            name: 'confirmDelete',
            in: 'query',
            required: false,
            schema: { type: 'boolean' },
          },
        ],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  confirmDelete: { type: 'boolean' },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': dataObjectEnvelope('Deleted column confirmation'),
          '400': errorResponseRef('Cannot drop primary key column'),
          '403': errorResponseRef(
            'Reserved system_ table, built-in system_ column, view, or insufficient DB privileges',
          ),
          '404': errorResponseRef('Table or column not found'),
          '409': errorResponseRef('Table contains rows or has dependent objects'),
        },
      },
    },
    '/system/schema/relationships': {
      post: {
        tags: ['Schema Builder'],
        security: [{ bearerAuth: [] }],
        summary:
          'Create a many-to-one, many-to-many, or polymorphic relationship on user tables or extensible system tables (system_users, system_files, system_roles) with covering indexes',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                oneOf: [
                  {
                    type: 'object',
                    required: ['kind', 'sourceTable', 'sourceColumn', 'targetTable'],
                    properties: {
                      kind: { type: 'string', enum: ['many-to-one'] },
                      sourceTable: { type: 'string' },
                      sourceColumn: { type: 'string' },
                      targetTable: { type: 'string' },
                      targetColumn: { type: 'string' },
                      nullable: { type: 'boolean' },
                      onDelete: {
                        type: 'string',
                        enum: ['restrict', 'cascade', 'set_null'],
                      },
                    },
                    additionalProperties: false,
                  },
                  {
                    type: 'object',
                    required: ['kind', 'sourceTable', 'targetTable'],
                    properties: {
                      kind: { type: 'string', enum: ['many-to-many'] },
                      sourceTable: { type: 'string' },
                      targetTable: { type: 'string' },
                      junctionTable: { type: 'string' },
                      sourceColumn: { type: 'string' },
                      targetColumn: { type: 'string' },
                    },
                    additionalProperties: false,
                  },
                  {
                    type: 'object',
                    required: ['kind', 'name', 'sourceTable', 'allowedTables'],
                    properties: {
                      kind: { type: 'string', enum: ['polymorphic'] },
                      name: { type: 'string' },
                      sourceTable: { type: 'string' },
                      typeColumn: { type: 'string' },
                      keyColumn: { type: 'string' },
                      allowedTables: {
                        type: 'array',
                        minItems: 1,
                        items: { type: 'string' },
                      },
                      nullable: { type: 'boolean' },
                    },
                    additionalProperties: false,
                  },
                ],
              },
            },
          },
        },
        responses: {
          '201': dataObjectEnvelope('Created relationship metadata'),
          '400': errorResponseRef('Invalid relationship specification'),
          '403': errorResponseRef(
            'Reserved system_ table, built-in system_ column, view, or insufficient DB privileges',
          ),
          '404': errorResponseRef('Table not found or access denied'),
          '409': errorResponseRef('Relationship or junction table already exists'),
          '422': errorResponseRef(
            'Existing data violates foreign key or nullability constraint',
          ),
        },
      },
    },
    '/system/schema/relationships/{table}/{constraintName}': {
      patch: {
        tags: ['Schema Builder'],
        security: [{ bearerAuth: [] }],
        summary:
          'Update a foreign key onDelete rule or polymorphic allowedTables list in place',
        parameters: [extensibleTablePathParam, constraintNamePathParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                oneOf: [
                  {
                    type: 'object',
                    required: ['onDelete'],
                    properties: {
                      onDelete: {
                        type: 'string',
                        enum: ['restrict', 'cascade', 'set_null'],
                      },
                    },
                    additionalProperties: false,
                  },
                  {
                    type: 'object',
                    required: ['allowedTables'],
                    properties: {
                      allowedTables: {
                        type: 'array',
                        minItems: 1,
                        items: { type: 'string' },
                      },
                    },
                    additionalProperties: false,
                  },
                ],
              },
            },
          },
        },
        responses: {
          '200': dataObjectEnvelope('Updated relationship metadata'),
          '400': errorResponseRef('Invalid relationship update payload'),
          '403': errorResponseRef('Reserved system table or built-in column'),
          '404': errorResponseRef('Table or relationship not found'),
          '422': errorResponseRef(
            'Existing data violates updated allowedTables or foreign key constraint',
          ),
        },
      },
      delete: {
        tags: ['Schema Builder'],
        security: [{ bearerAuth: [] }],
        summary:
          'Delete a custom foreign key or polymorphic relationship on a user table or extensible system table (system_users, system_files, system_roles) and optionally drop its underlying column(s)',
        parameters: [
          extensibleTablePathParam,
          constraintNamePathParam,
          {
            name: 'dropColumn',
            in: 'query',
            required: false,
            schema: { type: 'boolean' },
          },
          {
            name: 'confirmDelete',
            in: 'query',
            required: false,
            schema: { type: 'boolean' },
          },
        ],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  dropColumn: { type: 'boolean' },
                  confirmDelete: { type: 'boolean' },
                },
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          '200': dataObjectEnvelope('Deleted relationship confirmation'),
          '400': errorResponseRef('Invalid constraint or primary key drop attempt'),
          '403': errorResponseRef(
            'Reserved system_ table, built-in system_ column, view, or insufficient DB privileges',
          ),
          '404': errorResponseRef('Table or relationship not found'),
          '409': errorResponseRef('Table contains rows when dropColumn is requested'),
        },
      },
    },
  };
}

function toPascalCase(identifier: string): string {
  const parts = identifier.split(/[^a-zA-Z0-9]+/).filter((segment) => segment.length > 0);

  if (parts.length === 0) {
    return 'Table';
  }

  const joined = parts
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');

  return /^[0-9]/.test(joined) ? `T${joined}` : joined;
}

function allocateUniqueBaseName(
  candidate: string,
  usedNames: ReadonlySet<string>,
): string {
  if (
    !usedNames.has(`${candidate}Row`) &&
    !usedNames.has(`${candidate}WriteInput`) &&
    !usedNames.has(`${candidate}UpdateInput`)
  ) {
    return candidate;
  }

  let suffix = 2;
  while (
    usedNames.has(`${candidate}${suffix}Row`) ||
    usedNames.has(`${candidate}${suffix}WriteInput`) ||
    usedNames.has(`${candidate}${suffix}UpdateInput`)
  ) {
    suffix += 1;
  }
  return `${candidate}${suffix}`;
}
