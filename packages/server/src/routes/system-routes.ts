import { Router as createExpressRouter, type Request, type Router } from 'express';
import type { AccessGate } from '../access/access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import type { ServerConfig } from '../config/server-config.js';
import type { DatabaseClient } from '../db/database-types.js';
import type { EmailService } from '../email/index.js';
import { AppError } from '../errors/app-error.js';
import { createMcpServer, type McpServer } from '../mcp/index.js';
import {
  buildScalarDocsHtml,
  resolveScalarStandaloneBundle,
} from '../openapi/scalar-docs.js';
import type { ServerPlugin } from '../plugins/server-plugin.js';
import { compileFilterToSql, executeListQuery } from '../query-engine/index.js';
import {
  createSchemaManager,
  type CreateFieldInput,
  type CreateRelationshipRequest,
  type CreateTableRequest,
  type RenameTableRequest,
  type UpdateFieldRequest,
  type UpdateRelationshipRequest,
} from '../schema-manager/index.js';
import type {
  PolymorphicRelationConfig,
  SchemaRegistry,
  TableSchema,
} from '../schema/schema-types.js';
import type { FileService, StorageAdapter } from '../storage/index.js';
import type { AuthService, OAuthService } from '../system-access/index.js';
import type { TriggerService } from '../triggers/index.js';
import {
  executeBatchWrites,
  executeFilterUpdate,
  executeSingleWrite,
  type BatchWriteRequest,
} from '../write-engine/index.js';
import type { TableHandlers } from './table-routes.js';

const RESERVED_SYSTEM_SLUGS: ReadonlySet<string> = new Set([
  'health',
  'openapi.json',
  'docs',
  'schema',
  'batch',
  'login',
  'refresh',
  'logout',
  'password_reset',
  'magic_link',
  'oauth',
  'mcp',
  'settings',
  'websockets',
  'automations',
  'releases',
  'studio',
]);

export function createSystemRouter(deps: SystemRouteDependencies): Router {
  const router = createExpressRouter();
  const schemaManager = createSchemaManager({
    dbClient: deps.dbClient,
    getSchemaRegistry: deps.getSchemaRegistry,
    refreshSchema: deps.refreshSchema,
    enableSystemTables: deps.config.enableSystemTables,
    polymorphicRelations: deps.polymorphicRelations,
  });
  const mcpServer =
    deps.mcpServer ??
    (deps.config.enableSystemTables
      ? createMcpServer({
          dbClient: deps.dbClient,
          accessGate: deps.accessGate,
          config: deps.config,
          getSchemaRegistry: deps.getSchemaRegistry,
          refreshSchema: deps.refreshSchema,
          storageAdapter: deps.storageAdapter,
          plugins: deps.plugins,
          polymorphicRelations: deps.polymorphicRelations,
          triggerService: deps.triggerService,
          emailService: deps.emailService,
        })
      : undefined);

  const requireSchemaManage = async (actor: RequestActor): Promise<void> => {
    const allowed = await deps.accessGate.authorizeSystemAction(actor, 'schema:manage');
    if (!allowed) {
      throw new AppError('NOT_FOUND');
    }
  };

  router.get('/health', async (req, res) => {
    const allowed = await deps.accessGate.authorizeSystemAction(req.actor, 'health');
    if (!allowed) {
      throw new AppError('NOT_FOUND');
    }

    await deps.dbClient.ping();
    res.status(200).json({
      data: {
        status: 'ok',
        database: 'connected',
        timestamp: new Date().toISOString(),
      },
    });
  });

  router.get('/openapi.json', async (req, res) => {
    const allowed = await deps.accessGate.authorizeSystemAction(req.actor, 'openapi');
    if (!allowed) {
      throw new AppError('NOT_FOUND');
    }

    const doc = await deps.getOpenApiDocument(req.actor);
    res.status(200).json(doc);
  });

  router.get('/docs', async (req, res) => {
    const allowed = await deps.accessGate.authorizeSystemAction(req.actor, 'openapi');
    if (!allowed) {
      throw new AppError('NOT_FOUND');
    }

    res
      .status(200)
      .setHeader('Content-Type', 'text/html; charset=utf-8')
      .send(buildScalarDocsHtml());
  });

  router.get('/docs/scalar.js', async (req, res) => {
    const allowed = await deps.accessGate.authorizeSystemAction(req.actor, 'openapi');
    if (!allowed) {
      throw new AppError('NOT_FOUND');
    }

    const bundle = await resolveScalarStandaloneBundle();
    res
      .status(200)
      .setHeader('Content-Type', 'application/javascript; charset=utf-8')
      .send(bundle);
  });

  router.post('/schema/refresh', async (req, res) => {
    const allowed = await deps.accessGate.authorizeSystemAction(
      req.actor,
      'schema:refresh',
    );
    if (!allowed) {
      throw new AppError('NOT_FOUND');
    }

    const refreshed = await deps.refreshSchema();
    res.status(200).json({
      data: {
        refreshed_at: refreshed.refreshedAt,
        table_count: refreshed.tables.size,
        warnings: refreshed.warnings,
      },
    });
  });

  router.get('/schema', async (req, res) => {
    await requireSchemaManage(req.actor);
    const snapshot = await schemaManager.inspectSchema();
    res.status(200).json({ data: snapshot });
  });

  router.get('/schema/tables/:table', async (req, res) => {
    await requireSchemaManage(req.actor);
    const tableMeta = await schemaManager.inspectTable(req.params.table);
    res.status(200).json({ data: tableMeta });
  });

  router.post('/schema/tables', async (req, res) => {
    await requireSchemaManage(req.actor);
    const created = await schemaManager.createTable(req.body as CreateTableRequest);
    res.status(201).json({ data: created });
  });

  router.patch('/schema/tables/:table', async (req, res) => {
    await requireSchemaManage(req.actor);
    const renamed = await schemaManager.renameTable(
      req.params.table,
      req.body as RenameTableRequest,
    );
    res.status(200).json({ data: renamed });
  });

  router.delete('/schema/tables/:table', async (req, res) => {
    await requireSchemaManage(req.actor);
    const body = parseOptionalObjectBody(req.body);
    const confirmDelete = readBooleanFlag(req.query, body, 'confirmDelete');
    const cascade = readBooleanFlag(req.query, body, 'cascade');
    const deleted = await schemaManager.deleteTable(req.params.table, {
      confirmDelete,
      cascade,
    });
    res.status(200).json({ data: deleted });
  });

  router.post('/schema/tables/:table/columns', async (req, res) => {
    await requireSchemaManage(req.actor);
    const created = await schemaManager.createField(
      req.params.table,
      req.body as CreateFieldInput,
    );
    res.status(201).json({ data: created });
  });

  router.patch('/schema/tables/:table/columns/:column', async (req, res) => {
    await requireSchemaManage(req.actor);
    const updated = await schemaManager.updateField(
      req.params.table,
      req.params.column,
      req.body as UpdateFieldRequest,
    );
    res.status(200).json({ data: updated });
  });

  router.delete('/schema/tables/:table/columns/:column', async (req, res) => {
    await requireSchemaManage(req.actor);
    const body = parseOptionalObjectBody(req.body);
    const confirmDelete = readBooleanFlag(req.query, body, 'confirmDelete');
    const deleted = await schemaManager.deleteField(req.params.table, req.params.column, {
      confirmDelete,
    });
    res.status(200).json({ data: deleted });
  });

  router.post('/schema/relationships', async (req, res) => {
    await requireSchemaManage(req.actor);
    const created = await schemaManager.createRelationship(
      req.body as CreateRelationshipRequest,
    );
    res.status(201).json({ data: created });
  });

  router.patch('/schema/relationships/:table/:constraintName', async (req, res) => {
    await requireSchemaManage(req.actor);
    const updated = await schemaManager.updateRelationship(
      req.params.table,
      req.params.constraintName,
      req.body as UpdateRelationshipRequest,
    );
    res.status(200).json({ data: updated });
  });

  router.delete('/schema/relationships/:table/:constraintName', async (req, res) => {
    await requireSchemaManage(req.actor);
    const body = parseOptionalObjectBody(req.body);
    const dropColumn = readBooleanFlag(req.query, body, 'dropColumn');
    const confirmDelete = readBooleanFlag(req.query, body, 'confirmDelete');
    const deleted = await schemaManager.deleteRelationship(
      req.params.table,
      req.params.constraintName,
      { dropColumn, confirmDelete },
    );
    res.status(200).json({ data: deleted });
  });

  router.post('/batch', async (req, res) => {
    const writeCtx = {
      schemaRegistry: deps.getSchemaRegistry(),
      accessGate: deps.accessGate,
      actor: req.actor,
      compileFilter: compileFilterToSql,
      maxNestingDepth: deps.config.maxNestingDepth,
      storageAdapter: deps.storageAdapter,
    };
    const results = await executeBatchWrites(
      deps.dbClient,
      req.body as BatchWriteRequest,
      writeCtx,
      { plugins: deps.plugins },
    );

    res.status(200).json({ data: results });
  });

  router.get('/auth/config', (_req, res) => {
    if (!deps.config.enableSystemTables || !deps.authService) {
      throw new AppError('NOT_FOUND');
    }

    const oauthProviders: Array<'google' | 'github'> = [];
    if (deps.config.googleClientId && deps.config.googleClientSecret) {
      oauthProviders.push('google');
    }
    if (deps.config.githubClientId && deps.config.githubClientSecret) {
      oauthProviders.push('github');
    }

    res.status(200).json({
      data: {
        signup_mode: deps.config.authSignupMode,
        signup_enabled: deps.config.authSignupMode === 'open',
        oauth_providers: oauthProviders,
        email_configured: deps.config.emailTransport !== 'log',
      },
    });
  });

  router.post('/login', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.authService) {
      throw new AppError('NOT_FOUND');
    }
    const body = ensureObjectBody(req.body);
    const provider =
      typeof body.provider === 'string' && body.provider.trim().length > 0
        ? body.provider.trim()
        : 'password';
    const result = await deps.authService.login(provider, body);
    res.status(200).json({ data: result });
  });

  router.post('/refresh', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.authService) {
      throw new AppError('NOT_FOUND');
    }
    const body = ensureObjectBody(req.body);
    if (typeof body.refresh_token !== 'string' || body.refresh_token.length === 0) {
      throw new AppError('BAD_REQUEST', 'refresh_token is required');
    }
    const result = await deps.authService.refresh(body.refresh_token);
    res.status(200).json({ data: result });
  });

  router.post('/logout', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.authService) {
      throw new AppError('NOT_FOUND');
    }
    const body = ensureObjectBody(req.body);
    if (typeof body.refresh_token !== 'string' || body.refresh_token.length === 0) {
      throw new AppError('BAD_REQUEST', 'refresh_token is required');
    }
    const result = await deps.authService.logout(body.refresh_token);
    res.status(200).json({ data: result });
  });

  router.post('/password_reset/request', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.authService) {
      throw new AppError('NOT_FOUND');
    }
    const body = ensureObjectBody(req.body);
    if (typeof body.email !== 'string' || body.email.trim().length === 0) {
      throw new AppError('BAD_REQUEST', 'email is required');
    }
    const result = await deps.authService.requestPasswordReset(body.email);
    res.status(200).json({ data: result });
  });

  router.post('/password_reset/confirm', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.authService) {
      throw new AppError('NOT_FOUND');
    }
    const body = ensureObjectBody(req.body);
    if (typeof body.token !== 'string' || body.token.length === 0) {
      throw new AppError('BAD_REQUEST', 'token is required');
    }
    if (typeof body.new_password !== 'string' || body.new_password.length === 0) {
      throw new AppError('BAD_REQUEST', 'new_password is required');
    }
    const result = await deps.authService.confirmPasswordReset(
      body.token,
      body.new_password,
    );
    res.status(200).json({ data: result });
  });

  router.post('/magic_link/request', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.authService) {
      throw new AppError('NOT_FOUND');
    }
    const body = ensureObjectBody(req.body);
    if (typeof body.email !== 'string' || body.email.trim().length === 0) {
      throw new AppError('BAD_REQUEST', 'email is required');
    }
    if (body.redirect_to !== undefined && typeof body.redirect_to !== 'string') {
      throw new AppError('BAD_REQUEST', 'redirect_to must be a string');
    }
    const result = await deps.authService.requestMagicLink(body.email, body.redirect_to);
    res.status(200).json({ data: result });
  });

  router.get('/oauth/:provider', (req, res) => {
    if (!deps.config.enableSystemTables || !deps.oauthService) {
      throw new AppError('NOT_FOUND');
    }
    const init = deps.oauthService.startRedirect(req, req.params.provider);
    res
      .setHeader('Set-Cookie', init.setCookieHeader)
      .setHeader('Cache-Control', 'no-store')
      .redirect(302, init.redirectUrl);
  });

  router.get('/oauth/:provider/callback', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.oauthService) {
      throw new AppError('NOT_FOUND');
    }
    try {
      const outcome = await deps.oauthService.handleCallback(req, req.params.provider);
      res
        .setHeader('Set-Cookie', outcome.setCookieHeader)
        .setHeader('Cache-Control', 'no-store')
        .redirect(302, outcome.redirectUrl);
    } catch (err) {
      const errorCookie = deps.oauthService.buildCallbackErrorCookieHeader(
        req,
        req.params.provider,
      );
      if (errorCookie !== undefined) {
        res.setHeader('Set-Cookie', errorCookie);
      }
      res.setHeader('Cache-Control', 'no-store');
      throw err;
    }
  });

  router.post('/files/upload', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.fileService) {
      if (!req.readableEnded) {
        res.setHeader('Connection', 'close');
      }
      throw new AppError('NOT_FOUND');
    }
    await deps.fileService.handleUpload(req, res);
  });

  router.get('/files/:id/content', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.fileService) {
      throw new AppError('NOT_FOUND');
    }
    await deps.fileService.handleDownloadContent(req, res, req.params.id);
  });

  router.post('/api_tokens', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.authService) {
      throw new AppError('NOT_FOUND');
    }
    const writeCtx = {
      schemaRegistry: deps.getSchemaRegistry(),
      accessGate: deps.accessGate,
      actor: req.actor,
      compileFilter: compileFilterToSql,
      maxNestingDepth: deps.config.maxNestingDepth,
      storageAdapter: deps.storageAdapter,
    };
    const result = await deps.authService.mintApiToken(req.body, writeCtx, deps.plugins);
    res.status(201).json({ data: result });
  });

  const requireMcpAiActor = (actor: RequestActor): McpServer => {
    if (!deps.config.enableSystemTables || !mcpServer) {
      throw new AppError('NOT_FOUND');
    }
    if (!actor.userId) {
      throw new AppError('UNAUTHORIZED', 'Authentication is required for /system/mcp');
    }
    if (actor.userKind !== 'ai') {
      throw new AppError(
        'FORBIDDEN',
        'Only "ai" users are permitted to access /system/mcp',
      );
    }
    return mcpServer;
  };

  router.post('/mcp', async (req, res) => {
    const server = requireMcpAiActor(req.actor);
    const outcome = await server.handlePayload(req.body, req.actor);
    if (outcome.kind === 'accepted') {
      res.status(202).end();
      return;
    }
    res.status(outcome.statusCode).json(outcome.payload);
  });

  router.get('/mcp', (req, res) => {
    requireMcpAiActor(req.actor);
    res
      .status(405)
      .setHeader('Allow', 'POST, DELETE')
      .json({
        error: {
          code: 'BAD_REQUEST',
          message: 'GET is not supported on /system/mcp; send JSON-RPC messages via POST',
        },
      });
  });

  router.delete('/mcp', (req, res) => {
    requireMcpAiActor(req.actor);
    res.status(204).end();
  });

  const resolveSystemSettingsTable = (): TableSchema => {
    if (!deps.config.enableSystemTables) {
      throw new AppError('NOT_FOUND');
    }
    const table = deps.getSchemaRegistry().tables.get('system_settings');
    if (!table || table.isInternal) {
      throw new AppError('NOT_FOUND');
    }
    return table;
  };

  router.get('/settings', async (req, res) => {
    const settingsTable = resolveSystemSettingsTable();
    const schemaRegistry = deps.getSchemaRegistry();

    const record = await deps.dbClient.withTimeout(async (trx) => {
      const accessDecision = await deps.accessGate.authorizeTableAction(
        req.actor,
        settingsTable.name,
        'read',
        trx,
      );
      if (!accessDecision.allowed) {
        throw new AppError('NOT_FOUND');
      }

      const listRes = await executeListQuery({
        db: trx,
        schemaRegistry,
        accessGate: deps.accessGate,
        config: deps.config,
        actor: req.actor,
        table: settingsTable,
        accessDecision,
        limit: 1,
      });

      const first = listRes.data[0];
      if (!first) {
        throw new AppError('NOT_FOUND');
      }
      return first;
    });

    res.status(200).json({ data: record });
  });

  router.patch('/settings', async (req, res) => {
    const settingsTable = resolveSystemSettingsTable();
    const writeCtx = {
      schemaRegistry: deps.getSchemaRegistry(),
      accessGate: deps.accessGate,
      actor: req.actor,
      compileFilter: compileFilterToSql,
      maxNestingDepth: deps.config.maxNestingDepth,
      storageAdapter: deps.storageAdapter,
    };
    const record = await executeSingleWrite(
      deps.dbClient,
      {
        action: 'update',
        table: settingsTable.name,
        id: 'true',
        data: req.body as Record<string, unknown>,
      },
      writeCtx,
      deps.plugins,
    );

    res.status(200).json({ data: record });
  });

  router.post('/settings', async (req, _res) => {
    const settingsTable = resolveSystemSettingsTable();
    const decision = await deps.accessGate.authorizeTableAction(
      req.actor,
      settingsTable.name,
      'create',
    );
    if (!decision.allowed) {
      throw new AppError('NOT_FOUND');
    }
    throw new AppError(
      'BAD_REQUEST',
      'system_settings singleton row is server-managed; use PATCH /system/settings',
      { table: 'system_settings' },
    );
  });

  router.delete('/settings', async (req, _res) => {
    const settingsTable = resolveSystemSettingsTable();
    const decision = await deps.accessGate.authorizeTableAction(
      req.actor,
      settingsTable.name,
      'delete',
    );
    if (!decision.allowed) {
      throw new AppError('NOT_FOUND');
    }
    throw new AppError(
      'BAD_REQUEST',
      'system_settings singleton row is server-managed; use PATCH /system/settings',
      { table: 'system_settings' },
    );
  });

  router.delete('/settings/:id', async (req, _res) => {
    const settingsTable = resolveSystemSettingsTable();
    const decision = await deps.accessGate.authorizeTableAction(
      req.actor,
      settingsTable.name,
      'delete',
    );
    if (!decision.allowed) {
      throw new AppError('NOT_FOUND');
    }
    throw new AppError(
      'BAD_REQUEST',
      'system_settings singleton row is server-managed; use PATCH /system/settings',
      { table: 'system_settings' },
    );
  });

  router.patch('/tables', async (req, res) => {
    if (!deps.config.enableSystemTables) {
      throw new AppError('NOT_FOUND');
    }
    const tablesSchema = deps.getSchemaRegistry().tables.get('system_tables');
    if (!tablesSchema || tablesSchema.isInternal) {
      throw new AppError('NOT_FOUND');
    }

    if (req.query.filter !== undefined && typeof req.query.filter !== 'string') {
      const decision = await deps.accessGate.authorizeTableAction(
        req.actor,
        tablesSchema.name,
        'update',
      );
      if (!decision.allowed) {
        throw new AppError('NOT_FOUND');
      }
      throw new AppError(
        'BAD_REQUEST',
        'Query parameter "filter" must be a single string',
      );
    }

    const rawFilter = typeof req.query.filter === 'string' ? req.query.filter : undefined;
    const writeCtx = {
      schemaRegistry: deps.getSchemaRegistry(),
      accessGate: deps.accessGate,
      actor: req.actor,
      compileFilter: compileFilterToSql,
      maxNestingDepth: deps.config.maxNestingDepth,
      storageAdapter: deps.storageAdapter,
    };

    const outcome = await executeFilterUpdate(
      deps.dbClient,
      {
        table: tablesSchema.name,
        filter: rawFilter,
        data: req.body,
      },
      writeCtx,
      { plugins: deps.plugins },
    );

    res.status(200).json({ data: outcome.records });
  });

  router.post('/automations/:idOrSlug', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.triggerService) {
      throw new AppError('NOT_FOUND');
    }
    const result = await deps.triggerService.invokeAutomation({
      idOrSlug: req.params.idOrSlug,
      actor: req.actor,
      body: req.body,
      query: req.query,
      headers: req.headers,
    });
    res.status(result.httpStatus).json({ data: result.data });
  });

  router.post('/jobs/:id/retry', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.triggerService) {
      throw new AppError('NOT_FOUND');
    }
    const retried = await deps.triggerService.retryJob(req.actor, req.params.id);
    res.status(200).json({ data: retried });
  });

  router.get('/jobs/:id/attempts', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.triggerService) {
      throw new AppError('NOT_FOUND');
    }
    const attempts = await deps.triggerService.getJobAttempts(req.actor, req.params.id);
    res.status(200).json({ data: attempts });
  });

  router.get('/triggers/stats', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.triggerService) {
      throw new AppError('NOT_FOUND');
    }
    if (req.query.window !== undefined && typeof req.query.window !== 'string') {
      const decision = await deps.accessGate.authorizeTableAction(
        req.actor,
        'system_triggers',
        'read',
      );
      if (!decision.allowed) {
        throw new AppError('NOT_FOUND');
      }
      throw new AppError(
        'BAD_REQUEST',
        'Query parameter "window" must be a single string',
      );
    }
    const stats = await deps.triggerService.getTriggerStatsAll(
      req.actor,
      typeof req.query.window === 'string' ? req.query.window : undefined,
    );
    res.status(200).json({ data: stats });
  });

  router.get('/triggers/:id/stats', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.triggerService) {
      throw new AppError('NOT_FOUND');
    }
    if (req.query.window !== undefined && typeof req.query.window !== 'string') {
      const decision = await deps.accessGate.authorizeTableAction(
        req.actor,
        'system_triggers',
        'read',
      );
      if (!decision.allowed) {
        throw new AppError('NOT_FOUND');
      }
      throw new AppError(
        'BAD_REQUEST',
        'Query parameter "window" must be a single string',
      );
    }
    const stats = await deps.triggerService.getTriggerStatsById(
      req.actor,
      req.params.id,
      typeof req.query.window === 'string' ? req.query.window : undefined,
    );
    res.status(200).json({ data: stats });
  });

  router.post('/triggers/:id/ping', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.triggerService) {
      throw new AppError('NOT_FOUND');
    }
    if (req.body !== undefined && req.body !== null && !isPlainObject(req.body)) {
      const decision = await deps.accessGate.authorizeTableAction(
        req.actor,
        'system_triggers',
        'update',
      );
      if (!decision.allowed) {
        throw new AppError('NOT_FOUND');
      }
      throw new AppError('BAD_REQUEST', 'Request body must be a JSON object');
    }
    const body = parseOptionalObjectBody(req.body);
    if (body.mode !== undefined && typeof body.mode !== 'string') {
      const decision = await deps.accessGate.authorizeTableAction(
        req.actor,
        'system_triggers',
        'update',
      );
      if (!decision.allowed) {
        throw new AppError('NOT_FOUND');
      }
      throw new AppError('BAD_REQUEST', 'Field "mode" must be "ping" or "sample"', {
        field: 'mode',
      });
    }
    const result = await deps.triggerService.pingTrigger(req.actor, req.params.id, {
      mode: body.mode as 'ping' | 'sample' | undefined,
    });
    res.status(200).json({ data: result });
  });

  router.patch('/triggers', async (req, res) => {
    if (!deps.config.enableSystemTables) {
      throw new AppError('NOT_FOUND');
    }
    const triggersSchema = deps.getSchemaRegistry().tables.get('system_triggers');
    if (!triggersSchema || triggersSchema.isInternal) {
      throw new AppError('NOT_FOUND');
    }

    if (req.query.filter !== undefined && typeof req.query.filter !== 'string') {
      const decision = await deps.accessGate.authorizeTableAction(
        req.actor,
        triggersSchema.name,
        'update',
      );
      if (!decision.allowed) {
        throw new AppError('NOT_FOUND');
      }
      throw new AppError(
        'BAD_REQUEST',
        'Query parameter "filter" must be a single string',
      );
    }

    const rawFilter = typeof req.query.filter === 'string' ? req.query.filter : undefined;
    const writeCtx = {
      schemaRegistry: deps.getSchemaRegistry(),
      accessGate: deps.accessGate,
      actor: req.actor,
      compileFilter: compileFilterToSql,
      maxNestingDepth: deps.config.maxNestingDepth,
      storageAdapter: deps.storageAdapter,
    };

    const outcome = await executeFilterUpdate(
      deps.dbClient,
      {
        table: triggersSchema.name,
        filter: rawFilter,
        data: req.body,
      },
      writeCtx,
      { plugins: deps.plugins },
    );

    res.status(200).json({ data: outcome.records });
  });

  router.patch('/jobs', async (req, _res) => {
    if (!deps.config.enableSystemTables) {
      throw new AppError('NOT_FOUND');
    }
    const jobsSchema = deps.getSchemaRegistry().tables.get('system_jobs');
    if (!jobsSchema || jobsSchema.isInternal) {
      throw new AppError('NOT_FOUND');
    }
    const decision = await deps.accessGate.authorizeTableAction(
      req.actor,
      jobsSchema.name,
      'update',
    );
    if (!decision.allowed) {
      throw new AppError('NOT_FOUND');
    }
    throw new AppError(
      'BAD_REQUEST',
      'system_jobs rows are managed by the trigger engine and cannot be created or updated directly',
      { table: 'system_jobs' },
    );
  });

  router.post('/emails/send', async (req, res) => {
    if (!deps.config.enableSystemTables || !deps.emailService) {
      throw new AppError('NOT_FOUND');
    }
    const queued = await deps.emailService.sendEmail(req.actor, req.body);
    res.status(202).json({ data: queued });
  });

  router.patch('/emails', async (req, _res) => {
    if (!deps.config.enableSystemTables) {
      throw new AppError('NOT_FOUND');
    }
    const emailsSchema = deps.getSchemaRegistry().tables.get('system_emails');
    if (!emailsSchema || emailsSchema.isInternal) {
      throw new AppError('NOT_FOUND');
    }
    const decision = await deps.accessGate.authorizeTableAction(
      req.actor,
      emailsSchema.name,
      'update',
    );
    if (!decision.allowed) {
      throw new AppError('NOT_FOUND');
    }
    throw new AppError(
      'BAD_REQUEST',
      'Use POST /system/emails/send to send emails; system_emails rows cannot be created or updated directly',
      { table: 'system_emails' },
    );
  });

  const resolveSystemTable = (slug: string): TableSchema => {
    if (RESERVED_SYSTEM_SLUGS.has(slug.toLowerCase())) {
      throw new AppError('NOT_FOUND');
    }
    if (!deps.config.enableSystemTables) {
      throw new AppError('NOT_FOUND');
    }
    const table = deps.getSchemaRegistry().systemRouteMap.get(slug);
    if (!table || table.isInternal) {
      throw new AppError('NOT_FOUND');
    }
    return table;
  };

  router.get('/:slug', async (req, res) => {
    const table = resolveSystemTable(req.params.slug);
    await deps.tableHandlers.listOrAggregate(req, res, table);
  });

  router.post('/:slug', async (req, res) => {
    const table = resolveSystemTable(req.params.slug);
    await deps.tableHandlers.create(req, res, table);
  });

  router.delete('/:slug', async (req, res) => {
    const table = resolveSystemTable(req.params.slug);
    await deps.tableHandlers.removeByFilter(req, res, table);
  });

  router.get('/:slug/:id', async (req, res) => {
    const table = resolveSystemTable(req.params.slug);
    await deps.tableHandlers.getById(req, res, table, req.params.id);
  });

  router.patch('/:slug/:id', async (req, res) => {
    const table = resolveSystemTable(req.params.slug);
    await deps.tableHandlers.update(req, res, table, req.params.id);
  });

  router.delete('/:slug/:id', async (req, res) => {
    const table = resolveSystemTable(req.params.slug);
    await deps.tableHandlers.remove(req, res, table, req.params.id);
  });

  return router;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function ensureObjectBody(body: unknown): Record<string, unknown> {
  if (!isPlainObject(body)) {
    throw new AppError('BAD_REQUEST', 'Request body must be a JSON object');
  }
  return body;
}

function parseOptionalObjectBody(body: unknown): Record<string, unknown> {
  if (body === undefined || body === null) {
    return {};
  }
  return ensureObjectBody(body);
}

function readBooleanFlag(
  query: Request['query'],
  body: Record<string, unknown>,
  flagName: string,
): boolean | undefined {
  const rawBodyVal = Object.prototype.hasOwnProperty.call(body, flagName)
    ? body[flagName]
    : undefined;
  let bodyBool: boolean | undefined;
  if (rawBodyVal !== undefined) {
    if (typeof rawBodyVal !== 'boolean') {
      throw new AppError(
        'BAD_REQUEST',
        `Field "${flagName}" in request body must be a boolean`,
      );
    }
    bodyBool = rawBodyVal;
  }

  const rawQueryVal = query[flagName];
  let queryBool: boolean | undefined;
  if (rawQueryVal !== undefined) {
    const strVal =
      typeof rawQueryVal === 'string'
        ? rawQueryVal
        : Array.isArray(rawQueryVal) && typeof rawQueryVal[0] === 'string'
          ? rawQueryVal[0]
          : undefined;
    if (strVal === 'true' || strVal === '1') {
      queryBool = true;
    } else if (strVal === 'false' || strVal === '0') {
      queryBool = false;
    } else {
      throw new AppError(
        'BAD_REQUEST',
        `Query parameter "${flagName}" must be "true" or "false"`,
      );
    }
  }

  return bodyBool ?? queryBool;
}

export interface SystemRouteDependencies {
  dbClient: DatabaseClient;
  accessGate: AccessGate;
  config: ServerConfig;
  authService?: AuthService;
  oauthService?: OAuthService;
  fileService?: FileService;
  mcpServer?: McpServer;
  triggerService?: TriggerService;
  emailService?: EmailService;
  storageAdapter?: StorageAdapter;
  getSchemaRegistry: () => SchemaRegistry;
  getOpenApiDocument: (
    actor: RequestActor,
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
  refreshSchema: () => Promise<SchemaRegistry>;
  tableHandlers: TableHandlers;
  plugins: ServerPlugin[];
  polymorphicRelations?: PolymorphicRelationConfig[];
}
