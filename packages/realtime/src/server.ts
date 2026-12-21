import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Redis } from '@hocuspocus/extension-redis';
import { Hocuspocus, type Connection, type Extension } from '@hocuspocus/server';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import * as Y from 'yjs';
import { createDefaultCodecRegistry, type CodecRegistry } from './codecs/index.js';
import {
  loadRealtimeConfig,
  type AllowedTargetRule,
  type RealtimeConfig,
} from './config.js';
import { DynamicTargetManager } from './dynamic-config.js';
import { FreebaseHttpClient, type FreebaseClient } from './freebase-client.js';
import { parseRoomName, type ParsedRoom } from './room-name.js';
import {
  createRealtimeStorageAdapter,
  type RealtimeStorageAdapter,
} from './storage/index.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type RealtimeLogger = (
  level: LogLevel,
  event: string,
  fields?: Readonly<Record<string, unknown>>,
) => void;

export interface CreateRealtimeServerOptions {
  readonly config?: RealtimeConfig;
  readonly codecRegistry?: CodecRegistry;
  readonly storage?: RealtimeStorageAdapter;
  readonly freebaseClient?: FreebaseClient;
  readonly logger?: RealtimeLogger;
}

export interface RealtimeServerStats {
  readonly rooms: number;
  readonly connections: number;
}

export interface RealtimeServerInstance {
  readonly url: string;
  readonly wsUrl: string;
  readonly port: number;
  readonly dynamicTargets: DynamicTargetManager;
  start(): Promise<void>;
  stop(): Promise<void>;
  getStats(): RealtimeServerStats;
}

interface RealtimeConnectionContext {
  readonly room?: ParsedRoom;
  readonly rule?: AllowedTargetRule;
  readonly token?: string;
  readOnly?: boolean;
  readonly socketId?: string;
}

interface ActiveConnectionEntry {
  readonly key: string;
  readonly socketId: string;
  readonly room: ParsedRoom;
  readonly token: string;
  readOnly: boolean;
  readonly connection: Connection<RealtimeConnectionContext>;
}

const SENSITIVE_LOG_KEYS = new Set([
  'token',
  'authorization',
  'secret',
  'password',
  'body',
  'content',
  'initialvalue',
  'initialbytes',
]);

function sanitizeLogFields(
  fields: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  if (fields === undefined) {
    return {};
  }
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (SENSITIVE_LOG_KEYS.has(key.toLowerCase())) {
      continue;
    }
    safe[key] = value;
  }
  return safe;
}

/**
 * Structured JSON logger that never logs tokens or document bodies.
 */
export function logEvent(
  level: LogLevel,
  event: string,
  fields?: Readonly<Record<string, unknown>>,
): void {
  const payload = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    event,
    ...sanitizeLogFields(fields),
  });
  if (level === 'error') {
    process.stderr.write(`${payload}\n`);
  } else {
    process.stdout.write(`${payload}\n`);
  }
}

function rawDataToUint8Array(data: RawData): Uint8Array {
  if (data instanceof Uint8Array) {
    return data;
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data);
  }
  return new Uint8Array(data);
}

function toFetchRequest(req: IncomingMessage): Request {
  const rawHost = req.headers.host;
  const host =
    typeof rawHost === 'string' && rawHost.trim().length > 0
      ? rawHost.trim()
      : 'localhost';
  if (/[\s@/?#\\]/.test(host)) {
    throw new Error('Invalid Host header');
  }
  const url = new URL(req.url ?? '/realtime', `http://${host}`);
  const headers = new Headers();

  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        headers.append(key, entry);
      }
    } else {
      headers.set(key, value);
    }
  }

  return new Request(url, {
    method: req.method ?? 'GET',
    headers,
  });
}

function isOriginAllowed(
  originHeader: string | undefined,
  corsOrigins: '*' | readonly string[],
): boolean {
  if (corsOrigins === '*') {
    return true;
  }
  if (originHeader === undefined || originHeader.trim().length === 0) {
    // Non-browser clients (e.g. Node/AI agents) do not send an Origin header.
    return true;
  }
  try {
    const normalized = new URL(originHeader.trim()).origin;
    return corsOrigins.includes(normalized);
  } catch {
    return false;
  }
}

function isRealtimeUpgradePath(rawUrl: string | undefined): boolean {
  if (rawUrl === undefined) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl, 'http://localhost');
    return parsed.pathname === '/realtime' || parsed.pathname.startsWith('/realtime/');
  } catch {
    return false;
  }
}

function getContentTypeForFormat(format: string): string {
  if (format === 'json' || format === 'richtext') {
    return 'application/json';
  }
  return 'text/plain; charset=utf-8';
}

function buildRedisExtension(redisUrl: string): Redis {
  const parsed = new URL(redisUrl);
  const port = parsed.port.length > 0 ? Number.parseInt(parsed.port, 10) : 6379;
  const options: Record<string, unknown> = {};

  if (parsed.password.length > 0) {
    options.password = decodeURIComponent(parsed.password);
  }
  if (parsed.username.length > 0) {
    options.username = decodeURIComponent(parsed.username);
  }
  if (parsed.protocol === 'rediss:') {
    options.tls = {};
  }

  return new Redis({
    host: parsed.hostname,
    port,
    ...(Object.keys(options).length > 0 ? { options } : {}),
  });
}

function writeJsonResponse(
  res: ServerResponse,
  statusCode: number,
  body: Record<string, unknown>,
): void {
  const serialized = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(serialized),
  });
  res.end(serialized);
}

export async function createRealtimeServer(
  options: CreateRealtimeServerOptions = {},
): Promise<RealtimeServerInstance> {
  const config = options.config ?? loadRealtimeConfig();
  const codecRegistry = options.codecRegistry ?? createDefaultCodecRegistry();
  const storage = options.storage ?? createRealtimeStorageAdapter(config);
  const freebaseClient =
    options.freebaseClient ?? new FreebaseHttpClient({ baseUrl: config.freebaseUrl });
  const logger = options.logger ?? logEvent;

  const dynamicTargets = new DynamicTargetManager({
    staticRules: config.allowedTargets,
    ...(config.configTable !== undefined ? { configTable: config.configTable } : {}),
    ...(config.serviceToken !== undefined ? { serviceToken: config.serviceToken } : {}),
    pollIntervalMs: config.configPollMs,
    freebaseClient,
    onError: (error: unknown) => {
      logger('warn', 'dynamic_config_poll_failed', {
        message: error instanceof Error ? error.message : String(error),
      });
    },
  });

  const activeSockets = new Set<WebSocket>();
  const activeConnections = new Map<string, ActiveConnectionEntry>();
  const lastWriterTokenByRoom = new Map<string, string>();
  const pendingAuthByRoom = new Map<string, number>();
  const pendingAuthKeys = new Set<string>();

  const makeConnectionKey = (socketId: string, documentName: string): string =>
    `${socketId}:${documentName}`;

  const incrementPendingAuth = (key: string, documentName: string): void => {
    if (pendingAuthKeys.has(key)) {
      return;
    }
    pendingAuthKeys.add(key);
    pendingAuthByRoom.set(documentName, (pendingAuthByRoom.get(documentName) ?? 0) + 1);
  };

  const decrementPendingAuth = (key: string, documentName: string): void => {
    if (!pendingAuthKeys.delete(key)) {
      return;
    }
    const remaining = (pendingAuthByRoom.get(documentName) ?? 1) - 1;
    if (remaining <= 0) {
      pendingAuthByRoom.delete(documentName);
    } else {
      pendingAuthByRoom.set(documentName, remaining);
    }
  };

  let redisExtension: Redis | null = null;
  const extensions: Extension[] = [];
  if (config.redisUrl !== undefined) {
    redisExtension = buildRedisExtension(config.redisUrl);
    extensions.push(redisExtension);
  }

  let isStopping = false;
  let isRechecking = false;
  let boundPort = config.port;
  let authRecheckTimer: ReturnType<typeof setInterval> | null = null;

  const hocuspocus = new Hocuspocus<RealtimeConnectionContext>({
    name: 'freebase-realtime',
    quiet: true,
    debounce: config.saveDebounceMs,
    maxDebounce: config.saveMaxWaitMs,
    extensions,

    async onAuthenticate({ documentName, token, connectionConfig, socketId }) {
      const room = parseRoomName(documentName);
      if (room === null) {
        logger('warn', 'auth_rejected_invalid_room', { room: documentName });
        throw new Error('Invalid room name');
      }

      const rule = dynamicTargets.matchRoom(room);
      if (rule === null) {
        logger('warn', 'auth_rejected_disallowed_target', { room: documentName });
        throw new Error('Room target is not allowed');
      }

      if (!codecRegistry.has(rule.format)) {
        logger('error', 'auth_rejected_missing_codec', {
          room: documentName,
          format: rule.format,
        });
        throw new Error(`Unsupported document format "${rule.format}"`);
      }

      const maxUsers = rule.maxUsers ?? config.maxUsersPerRoom;
      const existingCount =
        hocuspocus.documents.get(documentName)?.getConnectionsCount() ?? 0;
      const pendingCount = pendingAuthByRoom.get(documentName) ?? 0;

      if (existingCount + pendingCount >= maxUsers) {
        logger('warn', 'auth_rejected_room_full', {
          room: documentName,
          maxUsers,
        });
        throw new Error('Room user limit reached');
      }

      const connKey = makeConnectionKey(socketId, documentName);
      incrementPendingAuth(connKey, documentName);
      try {
        const auth = await freebaseClient.verifyAccess(room, token, {
          bypassCache: false,
        });
        if (!auth.allowed) {
          logger('warn', 'auth_rejected_unauthorized', { room: documentName });
          throw new Error('Unauthorized');
        }

        connectionConfig.readOnly = auth.readOnly;
        if (!auth.readOnly && !lastWriterTokenByRoom.has(documentName)) {
          lastWriterTokenByRoom.set(documentName, token);
        }

        const contextAdditions: RealtimeConnectionContext = {
          room,
          rule,
          token,
          readOnly: auth.readOnly,
          socketId,
        };

        return contextAdditions;
      } catch (error: unknown) {
        decrementPendingAuth(connKey, documentName);
        throw error;
      }
    },

    connected({ connection, context, documentName, socketId }) {
      const connKey = makeConnectionKey(socketId, documentName);
      decrementPendingAuth(connKey, documentName);

      const readOnly = context.readOnly ?? true;
      if (context.room !== undefined && context.token !== undefined) {
        activeConnections.set(connKey, {
          key: connKey,
          socketId,
          room: context.room,
          token: context.token,
          readOnly,
          connection,
        });
      }

      connection.sendStateless(JSON.stringify({ type: 'freebase:access', readOnly }));

      logger('info', 'client_connected', {
        room: documentName,
        readOnly,
      });

      return Promise.resolve();
    },

    async onLoadDocument({ document, documentName, context }) {
      try {
        const room = context.room ?? parseRoomName(documentName);
        if (room === null) {
          throw new Error('Invalid room name');
        }
        const rule = context.rule ?? dynamicTargets.matchRoom(room);
        if (rule === null) {
          throw new Error('Room target is not allowed');
        }
        const codec = codecRegistry.get(rule.format);
        if (codec === undefined) {
          throw new Error(`Unsupported document format "${rule.format}"`);
        }

        const persistedState = await storage.loadState(documentName);
        if (persistedState !== null && persistedState.byteLength > 0) {
          Y.applyUpdate(document, persistedState);
          return document;
        }

        if (context.token === undefined) {
          throw new Error('Missing token for initial document load');
        }

        const initial = await freebaseClient.loadInitialTarget(
          room,
          context.token,
          config.maxDocumentBytes,
        );

        if (room.type === 'file') {
          codec.seedFromBytes(document, initial.initialBytes ?? new Uint8Array(0));
        } else {
          codec.seedFromExternal(document, initial.initialValue);
        }

        return document;
      } catch (error: unknown) {
        if (context.socketId !== undefined) {
          decrementPendingAuth(
            makeConnectionKey(context.socketId, documentName),
            documentName,
          );
        }
        throw error;
      }
    },

    onChange({ documentName, context }) {
      if (context.readOnly === false && context.token !== undefined) {
        lastWriterTokenByRoom.set(documentName, context.token);
      }
      return Promise.resolve();
    },

    async onStoreDocument({ document, documentName, lastContext }) {
      const update = Y.encodeStateAsUpdate(document);
      if (update.byteLength > config.maxDocumentBytes) {
        logger('warn', 'store_skipped_document_too_large', {
          room: documentName,
          bytes: update.byteLength,
          maxBytes: config.maxDocumentBytes,
        });
        return;
      }

      await storage.saveState(documentName, update);

      const room = lastContext.room ?? parseRoomName(documentName);
      if (room === null) {
        return;
      }

      const rule = lastContext.rule ?? dynamicTargets.matchRoom(room);
      if (rule === null) {
        return;
      }

      const codec = codecRegistry.get(rule.format);
      if (codec === undefined) {
        return;
      }

      const exportedValue = codec.exportToExternal(document);
      const exportedBytes = codec.exportToBytes(document);
      const contentType = getContentTypeForFormat(rule.format);

      if (room.type === 'file') {
        await storage.saveExport(documentName, exportedBytes, contentType);
      }

      const writerToken =
        lastWriterTokenByRoom.get(documentName) ??
        (lastContext.readOnly === false ? lastContext.token : undefined) ??
        config.serviceToken;

      if (writerToken === undefined) {
        logger('warn', 'store_skipped_no_writer_token', { room: documentName });
        return;
      }

      const payload = {
        value: exportedValue,
        bytes: exportedBytes,
        format: rule.format,
        contentType,
      };

      let saveResult = await freebaseClient.saveTarget(room, payload, writerToken);

      if (
        !saveResult.ok &&
        saveResult.status === 401 &&
        config.serviceToken !== undefined &&
        writerToken !== config.serviceToken
      ) {
        logger('info', 'store_retrying_with_service_token', {
          room: documentName,
          previousStatus: saveResult.status,
        });
        saveResult = await freebaseClient.saveTarget(room, payload, config.serviceToken);
      }

      if (!saveResult.ok) {
        logger('error', 'store_freebase_failed', {
          room: documentName,
          status: saveResult.status,
        });
      } else {
        logger('info', 'store_completed', {
          room: documentName,
          bytes: update.byteLength,
        });
      }
    },

    onDisconnect({ socketId, documentName }) {
      const connKey = makeConnectionKey(socketId, documentName);
      decrementPendingAuth(connKey, documentName);
      activeConnections.delete(connKey);
      logger('info', 'client_disconnected', { room: documentName });
      return Promise.resolve();
    },

    afterUnloadDocument({ documentName }) {
      lastWriterTokenByRoom.delete(documentName);
      return Promise.resolve();
    },
  });

  const runAuthRecheck = async (): Promise<void> => {
    if (isRechecking) {
      return;
    }
    isRechecking = true;
    try {
      const entries = Array.from(activeConnections.values());
      await Promise.all(
        entries.map(async (entry) => {
          try {
            const check = await freebaseClient.verifyAccess(entry.room, entry.token, {
              bypassCache: true,
            });
            if (!check.allowed) {
              activeConnections.delete(entry.key);
              if (lastWriterTokenByRoom.get(entry.room.raw) === entry.token) {
                lastWriterTokenByRoom.delete(entry.room.raw);
              }
              logger('info', 'client_revoked', { room: entry.room.raw });
              entry.connection.close({ code: 4401, reason: 'Access revoked' });
              return;
            }

            if (check.readOnly !== entry.readOnly) {
              entry.readOnly = check.readOnly;
              entry.connection.readOnly = check.readOnly;
              entry.connection.context.readOnly = check.readOnly;
              if (
                check.readOnly &&
                lastWriterTokenByRoom.get(entry.room.raw) === entry.token
              ) {
                lastWriterTokenByRoom.delete(entry.room.raw);
              }
              entry.connection.sendStateless(
                JSON.stringify({
                  type: 'freebase:access',
                  readOnly: check.readOnly,
                }),
              );
            }
          } catch (error: unknown) {
            logger('warn', 'auth_recheck_error', {
              room: entry.room.raw,
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }),
      );
    } finally {
      isRechecking = false;
    }
  };

  const getRedisReadyStatus = (): 'ok' | 'disabled' | 'error' => {
    if (redisExtension === null) {
      return 'disabled';
    }
    const redis = redisExtension as unknown as {
      pub?: { status?: unknown };
      sub?: { status?: unknown };
    };
    return redis.pub?.status === 'ready' && redis.sub?.status === 'ready'
      ? 'ok'
      : 'error';
  };

  const getStats = (): RealtimeServerStats => ({
    rooms: hocuspocus.getDocumentsCount(),
    connections: hocuspocus.getConnectionsCount(),
  });

  const httpServer = createServer((req, res) => {
    const method = req.method ?? 'GET';
    let pathname = '/';
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      writeJsonResponse(res, 400, { error: 'Invalid URL' });
      return;
    }

    if (method === 'GET' && pathname === '/health') {
      const stats = getStats();
      writeJsonResponse(res, 200, {
        status: 'ok',
        rooms: stats.rooms,
        connections: stats.connections,
      });
      return;
    }

    if (method === 'GET' && pathname === '/ready') {
      void Promise.all([freebaseClient.checkHealth(), storage.checkHealth()])
        .then(([freebaseOk, storageOk]) => {
          const redisStatus = getRedisReadyStatus();
          const ready = freebaseOk && storageOk && redisStatus !== 'error';
          writeJsonResponse(res, ready ? 200 : 503, {
            status: ready ? 'ready' : 'degraded',
            freebase: freebaseOk ? 'ok' : 'error',
            storage: storageOk ? 'ok' : 'error',
            redis: redisStatus,
          });
        })
        .catch(() => {
          writeJsonResponse(res, 503, {
            status: 'degraded',
            freebase: 'error',
            storage: 'error',
            redis: getRedisReadyStatus(),
          });
        });
      return;
    }

    writeJsonResponse(res, 404, { error: 'Not found' });
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: config.maxDocumentBytes,
  });

  httpServer.on('upgrade', (req, socket, head) => {
    if (isStopping) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!isRealtimeUpgradePath(req.url)) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!isOriginAllowed(req.headers.origin, config.corsOrigins)) {
      logger('warn', 'ws_upgrade_rejected_origin', {
        origin: req.headers.origin ?? '',
      });
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (activeSockets.size >= config.maxConnections) {
      logger('warn', 'ws_upgrade_rejected_max_connections', {
        maxConnections: config.maxConnections,
      });
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    let fetchRequest: Request;
    try {
      fetchRequest = toFetchRequest(req);
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      const clientConnection = hocuspocus.handleConnection(ws, fetchRequest);
      activeSockets.add(ws);

      ws.on('pong', () => {
        clientConnection.touch();
      });

      ws.on('message', (data: RawData) => {
        clientConnection.handleMessage(rawDataToUint8Array(data));
      });

      ws.on('close', (code: number, reason: Buffer) => {
        activeSockets.delete(ws);
        clientConnection.handleClose({
          code,
          reason: reason.toString('utf8'),
        });
      });

      ws.on('error', (error: Error) => {
        activeSockets.delete(ws);
        logger('warn', 'ws_socket_error', { message: error.message });
      });
    });
  });

  const formatPublicHost = (): string =>
    config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host;

  let started = false;
  let stopped = false;

  const instance: RealtimeServerInstance = {
    get port(): number {
      return boundPort;
    },
    get url(): string {
      return `http://${formatPublicHost()}:${boundPort}`;
    },
    get wsUrl(): string {
      return `ws://${formatPublicHost()}:${boundPort}/realtime`;
    },
    dynamicTargets,

    async start(): Promise<void> {
      if (started) {
        return;
      }
      started = true;
      isStopping = false;

      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => {
          httpServer.off('listening', onListening);
          reject(error);
        };
        const onListening = (): void => {
          httpServer.off('error', onError);
          const address = httpServer.address() as AddressInfo | null;
          if (address !== null) {
            boundPort = address.port;
          }
          resolve();
        };
        httpServer.once('error', onError);
        httpServer.once('listening', onListening);
        httpServer.listen(config.port, config.host);
      });

      dynamicTargets.start();

      if (config.authRecheckMs > 0) {
        authRecheckTimer = setInterval(() => {
          void runAuthRecheck();
        }, config.authRecheckMs);
        authRecheckTimer.unref();
      }

      logger('info', 'realtime_server_started', {
        url: instance.url,
        wsUrl: instance.wsUrl,
        storageDriver: config.storageDriver,
        redisEnabled: config.redisUrl !== undefined,
      });
    },

    async stop(): Promise<void> {
      if (stopped) {
        return;
      }
      stopped = true;
      isStopping = true;

      dynamicTargets.stop();
      if (authRecheckTimer !== null) {
        clearInterval(authRecheckTimer);
        authRecheckTimer = null;
      }

      // Flush all pending debounced saves and cleanly unload every open room.
      hocuspocus.flushPendingStores();
      await hocuspocus.destroy();

      for (const ws of activeSockets) {
        try {
          ws.close(1001, 'Server shutting down');
        } catch {
          // Ignore already closed sockets.
        }
      }
      activeSockets.clear();
      activeConnections.clear();
      pendingAuthKeys.clear();
      pendingAuthByRoom.clear();

      await new Promise<void>((resolve) => {
        wss.close(() => {
          resolve();
        });
      });

      if (httpServer.listening) {
        await new Promise<void>((resolve, reject) => {
          httpServer.close((err) => {
            if (err !== undefined) {
              reject(err);
              return;
            }
            resolve();
          });
        });
      }

      logger('info', 'realtime_server_stopped');
    },

    getStats,
  };

  return Promise.resolve(instance);
}
