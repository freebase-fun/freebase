import type { Server } from 'node:http';
import cors from 'cors';
import express, { type Express } from 'express';
import {
  createAccessGate,
  type AccessGate,
  type PolicyProvider,
} from './access/access-gate.js';
import { createAuthMiddleware, type AuthResolver } from './auth/request-actor.js';
import { loadServerConfig, type ServerConfig } from './config/server-config.js';
import { createDatabaseClient, type DatabaseClient } from './db/index.js';
import {
  createDefaultEmailProviderRegistry,
  createEmailService,
  createMailer,
  type EmailService,
  type Mailer,
} from './email/index.js';
import { createMcpServer, type McpServer } from './mcp/index.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import {
  createRequestLogger,
  type RequestLogEntry,
} from './middleware/request-logger.js';
import {
  generateOpenApiDocument,
  generateScopedOpenApiDocument,
} from './openapi/index.js';
import type { ServerPlugin } from './plugins/server-plugin.js';
import {
  createAuthRateLimiter,
  MemoryRateLimitStore,
} from './rate-limit/index.js';
import { createReleaseRouter } from './routes/release-routes.js';
import { createStudioRouter } from './routes/studio-routes.js';
import { createSystemRouter } from './routes/system-routes.js';
import {
  createDynamicTableHandlers,
  createUserTableRouter,
} from './routes/table-routes.js';
import {
  introspectSchema,
  type PolymorphicRelationConfig,
  type SchemaRegistry,
} from './schema/index.js';
import {
  createFileService,
  createStorageAdapter,
  type StorageAdapter,
} from './storage/index.js';
import {
  bootstrapDemoSeed,
  bootstrapSystemTables,
  createAuthService,
  createBearerTokenVerifier,
  createDatabasePolicyProvider,
  createExternalOidcTokenVerifier,
  createOAuthService,
  syncSystemTables,
  type AuthService,
  type BearerTokenVerifier,
  type ExternalTokenVerifier,
  type OAuthService,
} from './system-access/index.js';
import { createTriggerService, type TriggerService } from './triggers/index.js';
import { createWebSocketHub, type WebSocketHub } from './websockets/index.js';

export const CORS_ALLOWED_HEADERS: readonly string[] = [
  'Authorization',
  'Content-Type',
  'Accept',
  'X-Request-Id',
  'X-Automation-Secret',
  'Mcp-Session-Id',
  'MCP-Protocol-Version',
  'Last-Event-ID',
  'X-File-Name',
  'X-File-Title',
  'X-File-Metadata',
  'Range',
  'If-None-Match',
];

export const CORS_EXPOSED_HEADERS: readonly string[] = [
  'ETag',
  'Content-Range',
  'Accept-Ranges',
  'Content-Disposition',
  'X-Request-Id',
  'Mcp-Session-Id',
];

export async function createFreebaseServer(
  options: CreateFreebaseServerOptions = {},
): Promise<FreebaseServerInstance> {
  const config = loadServerConfig(options.env ?? process.env, options.config);
  const dbClient = options.dbClient ?? (await createDatabaseClient(config));
  const hasCustomMailer = options.mailer !== undefined;
  const mailer = options.mailer ?? createMailer(config);
  const providerRegistry = mailer.registry ?? createDefaultEmailProviderRegistry(config);
  const storageAdapter = options.storageAdapter ?? createStorageAdapter(config);
  const userPlugins = options.plugins ?? [];

  const runtimePolymorphicRelations: PolymorphicRelationConfig[] = (
    options.polymorphicRelations ?? []
  ).map((entry) => ({
    ...entry,
    allowedTables: [...entry.allowedTables],
  }));

  if (config.enableSystemTables) {
    await bootstrapSystemTables(dbClient, config);
    if (config.demoSeed) {
      await bootstrapDemoSeed(dbClient, config);
    }
    await syncSystemTables(dbClient, config.databaseSchema);
  }

  let currentSchema = await introspectSchema(dbClient, config.databaseSchema, {
    polymorphicRelations: runtimePolymorphicRelations,
  });
  let currentOpenApi = generateOpenApiDocument(currentSchema, {
    enableSystemTables: config.enableSystemTables,
  });

  logSchemaWarnings(currentSchema, options.onWarning);

  const externalTokenVerifier: ExternalTokenVerifier | undefined =
    !options.bearerTokenVerifier
      ? (options.externalTokenVerifier ??
        (config.enableSystemTables && config.authExternalIssuers.length > 0
          ? createExternalOidcTokenVerifier({
              dbClient,
              config,
              fetchImpl: options.oidcFetchImpl ?? options.oauthFetchImpl,
            })
          : undefined))
      : undefined;

  const bearerTokenVerifier: BearerTokenVerifier | undefined =
    options.bearerTokenVerifier ??
    (config.enableSystemTables
      ? createBearerTokenVerifier({
          dbClient,
          databaseSchema: config.databaseSchema,
          jwtSecret: config.jwtSecret,
          externalTokenVerifier,
        })
      : undefined);

  const dbPolicyProvider = config.enableSystemTables
    ? createDatabasePolicyProvider(dbClient, {
        databaseSchema: config.databaseSchema,
        jwtSecret: config.jwtSecret,
        bearerTokenVerifier,
      })
    : undefined;

  const authResolver: AuthResolver | undefined = options.authResolver ?? dbPolicyProvider;

  const policyProvider: PolicyProvider | undefined =
    options.policyProvider ?? dbPolicyProvider;

  const accessGate = createAccessGate({
    bootstrapOpenAccess: config.bootstrapOpenAccess,
    policyProvider,
  });

  const websocketHub = createWebSocketHub({
    dbClient,
    accessGate,
    config,
    getSchemaRegistry: () => currentSchema,
    bearerTokenVerifier,
    customAuthResolver: options.authResolver,
  });
  await websocketHub.initialize();

  const triggerService: TriggerService | undefined = config.enableSystemTables
    ? createTriggerService({
        dbClient,
        accessGate,
        config,
        getSchemaRegistry: () => currentSchema,
        fetchImpl: options.triggerFetchImpl,
      })
    : undefined;

  const emailService: EmailService | undefined = config.enableSystemTables
    ? createEmailService({
        dbClient,
        config,
        accessGate,
        getSchemaRegistry: () => currentSchema,
        providerRegistry,
        storageAdapter,
        ...(hasCustomMailer ? { customMailer: mailer } : {}),
      })
    : undefined;

  const plugins: ServerPlugin[] = [
    websocketHub.plugin,
    ...(triggerService ? [triggerService.plugin] : []),
    ...userPlugins,
  ];

  const authService: AuthService | undefined =
    options.authService ??
    (config.enableSystemTables
      ? createAuthService({
          dbClient,
          config,
          mailer,
          emailService,
          plugins,
          onAuthEventInTransaction: triggerService
            ? (trx, ev) => triggerService.handleAuthEventInTransaction(trx, ev)
            : undefined,
          onAfterAuthCommit: triggerService
            ? (ev) => {
                triggerService.handleAfterAuthCommit(ev);
              }
            : undefined,
        })
      : undefined);

  const oauthService: OAuthService | undefined =
    options.oauthService ??
    (config.enableSystemTables
      ? createOAuthService({
          dbClient,
          config,
          fetchImpl: options.oauthFetchImpl,
        })
      : undefined);

  const fileService = config.enableSystemTables
    ? createFileService({
        dbClient,
        accessGate,
        config,
        storageAdapter,
        getSchemaRegistry: () => currentSchema,
        plugins,
      })
    : undefined;

  let refreshInFlight: Promise<unknown> = Promise.resolve();

  const performSchemaRefresh = async (): Promise<SchemaRegistry> => {
    if (config.enableSystemTables) {
      await syncSystemTables(dbClient, config.databaseSchema);
    }
    const nextSchema = await introspectSchema(dbClient, config.databaseSchema, {
      polymorphicRelations: runtimePolymorphicRelations,
    });
    const nextOpenApi = generateOpenApiDocument(nextSchema, {
      enableSystemTables: config.enableSystemTables,
    });
    currentSchema = nextSchema;
    currentOpenApi = nextOpenApi;
    logSchemaWarnings(nextSchema, options.onWarning);

    for (const plugin of plugins) {
      await plugin.onSchemaRefresh?.(nextSchema);
    }

    return nextSchema;
  };

  const refreshSchema = (): Promise<SchemaRegistry> => {
    const nextRefresh = refreshInFlight.then(performSchemaRefresh, performSchemaRefresh);
    refreshInFlight = nextRefresh.then(
      () => undefined,
      () => undefined,
    );
    return nextRefresh;
  };

  const mcpServer: McpServer | undefined = config.enableSystemTables
    ? createMcpServer({
        dbClient,
        accessGate,
        config,
        getSchemaRegistry: () => currentSchema,
        refreshSchema,
        reloadWebsocketsState: () => websocketHub.initialize(),
        env: options.env,
        storageAdapter,
        plugins,
        polymorphicRelations: runtimePolymorphicRelations,
        triggerService,
        emailService,
      })
    : undefined;

  const app = express();
  app.disable('x-powered-by');
  // Resolve the real client IP behind a proxy/load balancer so auth rate
  // limiting keys on the caller, not the proxy.
  app.set('trust proxy', config.trustProxy);

  const authRateLimitStore = new MemoryRateLimitStore();
  const authRateLimiter = createAuthRateLimiter({
    store: authRateLimitStore,
    enabled: config.authRateLimitEnabled,
    maxAttempts: config.authRateLimitMaxAttempts,
    windowMs: config.authRateLimitWindowMs,
  });

  app.use(
    cors({
      origin: config.corsOrigins === '*' ? true : config.corsOrigins,
      credentials: config.corsOrigins !== '*',
      allowedHeaders: [...CORS_ALLOWED_HEADERS],
      exposedHeaders: [...CORS_EXPOSED_HEADERS],
    }),
  );

  app.use(express.json({ limit: '2mb' }));
  app.use(createAuthMiddleware(authResolver));
  app.use(
    createRequestLogger({
      enabled: config.logRequests,
      onLog: options.onLog,
    }),
  );

  const tableHandlers = createDynamicTableHandlers({
    dbClient,
    accessGate,
    config,
    getSchemaRegistry: () => currentSchema,
    plugins,
    storageAdapter,
  });

  app.use(
    '/system/releases',
    createReleaseRouter({
      dbClient,
      config,
      refreshSchema,
      reloadWebsocketsState: () => websocketHub.initialize(),
      env: options.env,
    }),
  );

  app.use(
    '/system/studio',
    createStudioRouter({
      studioDistDir: options.studioDistDir,
      env: options.env,
    }),
  );

  app.use(
    '/system',
    createSystemRouter({
      dbClient,
      accessGate,
      config,
      authService,
      oauthService,
      fileService,
      mcpServer,
      triggerService,
      emailService,
      storageAdapter,
      getSchemaRegistry: () => currentSchema,
      getOpenApiDocument: (actor) =>
        actor.isAdmin
          ? generateScopedOpenApiDocument(currentSchema, accessGate, actor, {
              enableSystemTables: config.enableSystemTables,
            })
          : dbClient.withTimeout((trx) =>
              generateScopedOpenApiDocument(currentSchema, accessGate, actor, {
                enableSystemTables: config.enableSystemTables,
                executor: trx,
              }),
            ),
      refreshSchema,
      tableHandlers,
      plugins,
      polymorphicRelations: runtimePolymorphicRelations,
      authRateLimiter,
    }),
  );

  app.use(
    '/',
    createUserTableRouter(
      {
        dbClient,
        accessGate,
        config,
        getSchemaRegistry: () => currentSchema,
        plugins,
        storageAdapter,
      },
      tableHandlers,
    ),
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  for (const plugin of plugins) {
    await plugin.onServerStart?.();
  }

  if (triggerService && config.triggersWorkerEnabled) {
    triggerService.start();
  }
  emailService?.start();

  let httpServer: Server | null = null;
  const ownsDbClient = !options.dbClient;

  return {
    app,
    config,
    dbClient,
    mailer,
    storageAdapter,
    authService,
    oauthService,
    bearerTokenVerifier,
    mcpServer,
    triggerService,
    emailService,
    websocketHub,
    accessGate,
    getSchemaRegistry: () => currentSchema,
    getOpenApiDocument: () => currentOpenApi,
    refreshSchema,
    attachWebSockets(server: Server): void {
      websocketHub.attachServer(server);
    },
    async start(port = config.port): Promise<number> {
      return new Promise((resolve, reject) => {
        const srv = app.listen(port, () => {
          httpServer = srv;
          const address = srv.address();
          const boundPort = address && typeof address === 'object' ? address.port : port;
          config.port = boundPort;
          resolve(boundPort);
        });
        websocketHub.attachServer(srv);
        srv.on('error', reject);
      });
    },
    async stop(): Promise<void> {
      await websocketHub.close();

      if (httpServer) {
        const srv = httpServer;
        httpServer = null;
        await new Promise<void>((resolve, reject) => {
          srv.close((err) => {
            if (err) {
              reject(err);
            } else {
              resolve();
            }
          });
        });
      }

      authRateLimitStore.stop();
      await triggerService?.stop();
      await emailService?.stop();

      for (const plugin of plugins) {
        await plugin.onServerStop?.();
      }

      if (ownsDbClient) {
        await dbClient.close();
      }
    },
  };
}

function logSchemaWarnings(
  schema: SchemaRegistry,
  onWarning?: (message: string) => void,
): void {
  for (const warning of schema.warnings) {
    if (onWarning) {
      onWarning(warning.message);
    }
  }
}

export interface CreateFreebaseServerOptions {
  env?: NodeJS.ProcessEnv;
  config?: Partial<ServerConfig>;
  dbClient?: DatabaseClient;
  mailer?: Mailer;
  storageAdapter?: StorageAdapter;
  authResolver?: AuthResolver;
  bearerTokenVerifier?: BearerTokenVerifier;
  externalTokenVerifier?: ExternalTokenVerifier;
  policyProvider?: PolicyProvider;
  authService?: AuthService;
  oauthService?: OAuthService;
  oauthFetchImpl?: typeof fetch;
  oidcFetchImpl?: typeof fetch;
  triggerFetchImpl?: typeof fetch;
  plugins?: ServerPlugin[];
  polymorphicRelations?: PolymorphicRelationConfig[];
  studioDistDir?: string;
  onLog?: (entry: RequestLogEntry) => void;
  onWarning?: (message: string) => void;
}

export interface FreebaseServerInstance {
  app: Express;
  config: ServerConfig;
  dbClient: DatabaseClient;
  mailer: Mailer;
  storageAdapter: StorageAdapter;
  authService?: AuthService;
  oauthService?: OAuthService;
  bearerTokenVerifier?: BearerTokenVerifier;
  mcpServer?: McpServer;
  triggerService?: TriggerService;
  emailService?: EmailService;
  websocketHub: WebSocketHub;
  accessGate: AccessGate;
  getSchemaRegistry: () => SchemaRegistry;
  getOpenApiDocument: () => Record<string, unknown>;
  refreshSchema: () => Promise<SchemaRegistry>;
  attachWebSockets: (server: Server) => void;
  start: (port?: number) => Promise<number>;
  stop: () => Promise<void>;
}
