import { mkdtemp, rm } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { createConnection, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  connectRealtimeRoom,
  type RealtimeRoomConnection,
} from '../../../realtime-client/src/index.js';
import { createDefaultCodecRegistry, type CodecRegistry } from '../codecs/index.js';
import {
  loadRealtimeConfig,
  parseAllowedTargets,
  type AllowedTargetRule,
} from '../config.js';
import { createRealtimeServer, type RealtimeServerInstance } from '../server.js';
import { createLocalStorageAdapter } from '../storage/local-storage.js';

interface MockTokenPolicy {
  readonly canReadTables: readonly string[];
  readonly canPatchTables: readonly string[];
  readonly canReadFiles: boolean;
  readonly canWriteFiles: boolean;
}

interface MockFileEntry {
  metadata: Record<string, unknown>;
  content: Uint8Array;
}

interface MockFreebasePatchRecord {
  readonly path: string;
  readonly token: string;
  readonly body: unknown;
}

interface MockFreebaseServer {
  readonly baseUrl: string;
  readonly tables: Map<string, Map<string, Record<string, unknown>>>;
  readonly files: Map<string, MockFileEntry>;
  readonly tokens: Map<string, MockTokenPolicy>;
  readonly dynamicTargets: Array<{
    target: string;
    format: string;
    enabled: boolean;
    max_users?: number;
  }>;
  readonly patchHistory: MockFreebasePatchRecord[];
  healthy: boolean;
  supportPutFileContent: boolean;
  wrapRowResponsesInDataEnvelope: boolean;
  close(): Promise<void>;
}

async function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function extractBearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    return null;
  }
  return header.slice('Bearer '.length).trim();
}

async function startMockFreebaseServer(): Promise<MockFreebaseServer> {
  const tables = new Map<string, Map<string, Record<string, unknown>>>();
  const files = new Map<string, MockFileEntry>();
  const tokens = new Map<string, MockTokenPolicy>();
  const dynamicTargets: Array<{
    target: string;
    format: string;
    enabled: boolean;
    max_users?: number;
  }> = [];
  const patchHistory: MockFreebasePatchRecord[] = [];

  const state: MockFreebaseServer = {
    baseUrl: '',
    tables,
    files,
    tokens,
    dynamicTargets,
    patchHistory,
    healthy: true,
    supportPutFileContent: false,
    wrapRowResponsesInDataEnvelope: false,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err !== undefined) {
            reject(err);
            return;
          }
          resolve();
        });
      });
    },
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const method = req.method ?? 'GET';
      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = parsedUrl.pathname;

      if (method === 'GET' && pathname === '/system/health') {
        sendJson(res, state.healthy ? 200 : 503, {
          status: state.healthy ? 'ok' : 'error',
        });
        return;
      }

      const token = extractBearerToken(req);
      const policy = token !== null ? tokens.get(token) : undefined;
      if (token === null || policy === undefined) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }

      if (method === 'GET' && pathname === '/system/openapi.json') {
        const paths: Record<string, Record<string, unknown>> = {};
        for (const table of policy.canPatchTables) {
          paths[`/${table}/{id}`] = {
            patch: {
              requestBody: {
                content: {
                  'application/json': {
                    schema: { type: 'object' },
                  },
                },
              },
            },
          };
        }
        if (policy.canWriteFiles) {
          paths['/system/files/{id}'] = {
            patch: {
              requestBody: {
                content: {
                  'application/json': {
                    schema: { type: 'object' },
                  },
                },
              },
            },
          };
        }
        sendJson(res, 200, { openapi: '3.1.0', paths });
        return;
      }

      // Dynamic config table: GET /realtime_targets
      if (method === 'GET' && pathname === '/realtime_targets') {
        if (!policy.canReadTables.includes('realtime_targets')) {
          sendJson(res, 403, { error: 'Forbidden' });
          return;
        }
        sendJson(res, 200, { data: dynamicTargets });
        return;
      }

      // File routes: /system/files/:id and /system/files/:id/content
      const fileContentMatch = /^\/system\/files\/([^/]+)\/content$/.exec(pathname);
      if (fileContentMatch !== null) {
        const fileId = decodeURIComponent(fileContentMatch[1] ?? '');
        const entry = files.get(fileId);

        if (method === 'GET') {
          if (!policy.canReadFiles) {
            sendJson(res, 403, { error: 'Forbidden' });
            return;
          }
          if (entry === undefined) {
            sendJson(res, 404, { error: 'Not found' });
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Length': entry.content.byteLength,
          });
          res.end(Buffer.from(entry.content));
          return;
        }

        if (method === 'PUT') {
          if (!state.supportPutFileContent) {
            sendJson(res, 405, { error: 'Method Not Allowed' });
            return;
          }
          if (!policy.canWriteFiles) {
            sendJson(res, 403, { error: 'Forbidden' });
            return;
          }
          if (entry === undefined) {
            sendJson(res, 404, { error: 'Not found' });
            return;
          }
          const body = await readRequestBody(req);
          entry.content = new Uint8Array(body);
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      const fileMetaMatch = /^\/system\/files\/([^/]+)$/.exec(pathname);
      if (fileMetaMatch !== null) {
        const fileId = decodeURIComponent(fileMetaMatch[1] ?? '');
        const entry = files.get(fileId);

        if (method === 'GET') {
          if (!policy.canReadFiles) {
            sendJson(res, 403, { error: 'Forbidden' });
            return;
          }
          if (entry === undefined) {
            sendJson(res, 404, { error: 'Not found' });
            return;
          }
          sendJson(res, 200, { id: fileId, metadata: entry.metadata });
          return;
        }

        if (method === 'PATCH') {
          if (!policy.canWriteFiles) {
            sendJson(res, 403, { error: 'Forbidden' });
            return;
          }
          if (entry === undefined) {
            sendJson(res, 404, { error: 'Not found' });
            return;
          }
          const rawBody = await readRequestBody(req);
          const parsed = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
          if (
            typeof parsed.metadata === 'object' &&
            parsed.metadata !== null &&
            !Array.isArray(parsed.metadata)
          ) {
            entry.metadata = parsed.metadata as Record<string, unknown>;
          }
          patchHistory.push({ path: pathname, token, body: parsed });
          sendJson(res, 200, { id: fileId, metadata: entry.metadata });
          return;
        }
      }

      // Table row routes: /:table/:id
      const tableRowMatch = /^\/([^/]+)\/([^/]+)$/.exec(pathname);
      if (tableRowMatch !== null) {
        const tableName = decodeURIComponent(tableRowMatch[1] ?? '');
        const rowId = decodeURIComponent(tableRowMatch[2] ?? '');
        const tableMap = tables.get(tableName);
        const row = tableMap?.get(rowId);

        if (method === 'GET') {
          if (!policy.canReadTables.includes(tableName)) {
            sendJson(res, 403, { error: 'Forbidden' });
            return;
          }
          if (row === undefined) {
            sendJson(res, 404, { error: 'Not found' });
            return;
          }
          sendJson(res, 200, state.wrapRowResponsesInDataEnvelope ? { data: row } : row);
          return;
        }

        if (method === 'PATCH') {
          if (!policy.canPatchTables.includes(tableName)) {
            sendJson(res, 403, { error: 'Forbidden' });
            return;
          }
          if (row === undefined) {
            sendJson(res, 404, { error: 'Not found' });
            return;
          }
          const rawBody = await readRequestBody(req);
          const parsed = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
          Object.assign(row, parsed);
          patchHistory.push({ path: pathname, token, body: parsed });
          sendJson(res, 200, row);
          return;
        }
      }

      sendJson(res, 404, { error: 'Not found' });
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  Object.defineProperty(state, 'baseUrl', {
    value: `http://127.0.0.1:${address.port}`,
    enumerable: true,
  });

  return state;
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 8_000,
  intervalMs = 25,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, intervalMs);
    });
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe('realtime server end-to-end integration', () => {
  let mockFreebase: MockFreebaseServer;
  let storageDir: string;
  let realtimeServer: RealtimeServerInstance | null = null;
  const openClients: RealtimeRoomConnection[] = [];

  const trackClient = (client: RealtimeRoomConnection): RealtimeRoomConnection => {
    openClients.push(client);
    return client;
  };

  beforeEach(async () => {
    storageDir = await mkdtemp(join(tmpdir(), 'freebase-realtime-e2e-'));
    mockFreebase = await startMockFreebaseServer();

    mockFreebase.tables.set('posts', new Map([['42', { id: '42', body: 'Hello' }]]));
    mockFreebase.tables.set(
      'notes',
      new Map([['7', { id: '7', content: 'Initial note' }]]),
    );

    mockFreebase.files.set('file-1', {
      metadata: { title: 'Spec' },
      content: new TextEncoder().encode('# Doc'),
    });

    mockFreebase.tokens.set('token-human-1', {
      canReadTables: ['posts', 'notes'],
      canPatchTables: ['posts', 'notes'],
      canReadFiles: true,
      canWriteFiles: true,
    });
    mockFreebase.tokens.set('token-human-2', {
      canReadTables: ['posts', 'notes'],
      canPatchTables: ['posts', 'notes'],
      canReadFiles: true,
      canWriteFiles: true,
    });
    mockFreebase.tokens.set('freebase_ai_agent_token', {
      canReadTables: ['posts', 'notes'],
      canPatchTables: ['posts', 'notes'],
      canReadFiles: true,
      canWriteFiles: true,
    });
    mockFreebase.tokens.set('token-readonly', {
      canReadTables: ['posts', 'notes'],
      canPatchTables: [],
      canReadFiles: true,
      canWriteFiles: false,
    });
    mockFreebase.tokens.set('freebase_service_token', {
      canReadTables: ['posts', 'notes', 'realtime_targets'],
      canPatchTables: ['posts', 'notes'],
      canReadFiles: true,
      canWriteFiles: true,
    });
  });

  afterEach(async () => {
    for (const client of openClients.splice(0, openClients.length)) {
      client.destroy();
    }
    if (realtimeServer !== null) {
      await realtimeServer.stop();
      realtimeServer = null;
    }
    await mockFreebase.close();
    await rm(storageDir, { recursive: true, force: true });
  });

  async function bootServer(
    overrides: Partial<{
      allowedTargets: readonly AllowedTargetRule[];
      codecRegistry: CodecRegistry;
      saveDebounceMs: number;
      saveMaxWaitMs: number;
      authRecheckMs: number;
      maxUsersPerRoom: number;
      configTable: string;
      serviceToken: string;
      configPollMs: number;
    }> = {},
  ): Promise<RealtimeServerInstance> {
    const config = loadRealtimeConfig(
      {},
      {
        freebaseUrl: mockFreebase.baseUrl,
        host: '127.0.0.1',
        port: 0,
        storageDriver: 'local',
        storageDir,
        allowedTargets: overrides.allowedTargets ?? [
          { target: 'posts:body', format: 'text', enabled: true },
          { target: 'files:*', format: 'text', enabled: true },
        ],
        saveDebounceMs: overrides.saveDebounceMs ?? 150,
        saveMaxWaitMs: overrides.saveMaxWaitMs ?? 500,
        authRecheckMs: overrides.authRecheckMs ?? 60_000,
        maxUsersPerRoom: overrides.maxUsersPerRoom ?? 50,
        ...(overrides.configTable !== undefined
          ? { configTable: overrides.configTable }
          : {}),
        ...(overrides.serviceToken !== undefined
          ? { serviceToken: overrides.serviceToken }
          : {}),
        ...(overrides.configPollMs !== undefined
          ? { configPollMs: overrides.configPollMs }
          : {}),
      },
    );

    const server = await createRealtimeServer({
      config,
      ...(overrides.codecRegistry !== undefined
        ? { codecRegistry: overrides.codecRegistry }
        : {}),
      logger: () => {
        // Silence structured logs during integration tests.
      },
    });
    await server.start();
    realtimeServer = server;
    return server;
  }

  it('merges concurrent edits from two humans and an AI agent, exposes cursors, and auto-saves to Freebase', async () => {
    const server = await bootServer({ saveDebounceMs: 120, saveMaxWaitMs: 400 });
    const target = { type: 'table' as const, table: 'posts', id: '42', column: 'body' };

    const human1 = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target,
        getToken: () => 'token-human-1',
        user: { name: 'Alice', color: '#4f46e5', kind: 'human' },
        WebSocketPolyfill: WebSocket,
      }),
    );

    await waitFor(() => human1.doc.getText('content').toJSON() === 'Hello');

    const human2 = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target,
        getToken: () => 'token-human-2',
        user: { name: 'Bob', color: '#059669', kind: 'human' },
        WebSocketPolyfill: WebSocket,
      }),
    );

    const aiAgent = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target,
        getToken: () => 'freebase_ai_agent_token',
        user: { name: 'WriterBot', color: '#d97706', kind: 'ai' },
        WebSocketPolyfill: WebSocket,
      }),
    );

    await waitFor(
      () =>
        human2.doc.getText('content').toJSON() === 'Hello' &&
        aiAgent.doc.getText('content').toJSON() === 'Hello',
    );

    // Verify all 3 peers (including AI agent) appear in awareness.
    await waitFor(() => {
      const peers = human1.getPeers();
      const names = peers.map((peer) => peer.user.name);
      return (
        names.includes('Alice') &&
        names.includes('Bob') &&
        names.includes('WriterBot') &&
        peers.some((peer) => peer.user.kind === 'ai')
      );
    });

    // Apply concurrent edits from all three participants.
    human1.doc.getText('content').insert(5, ' Alice');
    human2.doc.getText('content').insert(5, ' Bob');
    aiAgent.doc.getText('content').insert(5, ' AI');

    await waitFor(() => {
      const t1 = human1.doc.getText('content').toJSON();
      const t2 = human2.doc.getText('content').toJSON();
      const t3 = aiAgent.doc.getText('content').toJSON();
      return (
        t1 === t2 &&
        t2 === t3 &&
        t1.includes('Hello') &&
        t1.includes('Alice') &&
        t1.includes('Bob') &&
        t1.includes('AI')
      );
    });

    const mergedText = human1.doc.getText('content').toJSON();

    // Wait for debounced auto-save PATCH to Freebase.
    await waitFor(() => {
      const row = mockFreebase.tables.get('posts')?.get('42');
      return row?.body === mergedText;
    });

    expect(mockFreebase.tables.get('posts')?.get('42')?.body).toBe(mergedText);
  });

  it('enforces read-only access for users without PATCH permission', async () => {
    const server = await bootServer({ saveDebounceMs: 120, saveMaxWaitMs: 400 });
    const target = { type: 'table' as const, table: 'posts', id: '42', column: 'body' };

    const writer = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target,
        getToken: () => 'token-human-1',
        user: { name: 'Alice', color: '#4f46e5', kind: 'human' },
        WebSocketPolyfill: WebSocket,
      }),
    );

    let readOnlyState: boolean | null = null;
    const reader = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target,
        getToken: () => 'token-readonly',
        user: { name: 'Viewer', color: '#64748b', kind: 'human' },
        WebSocketPolyfill: WebSocket,
        onReadOnly: (isReadOnly) => {
          readOnlyState = isReadOnly;
        },
      }),
    );

    await waitFor(
      () =>
        readOnlyState === true &&
        reader.doc.getText('content').toJSON() === 'Hello' &&
        writer.doc.getText('content').toJSON() === 'Hello',
    );

    // Writer edits -> reader sees it live.
    writer.doc.getText('content').insert(5, ' World');
    await waitFor(() => reader.doc.getText('content').toJSON() === 'Hello World');

    // Reader attempts to mutate -> server ignores it, writer never receives it.
    reader.doc.getText('content').insert(0, 'HACKED ');
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 300);
    });

    expect(writer.doc.getText('content').toJSON()).toBe('Hello World');
    await waitFor(
      () => mockFreebase.tables.get('posts')?.get('42')?.body === 'Hello World',
    );
  });

  it('rejects disallowed targets and invalid tokens', async () => {
    const server = await bootServer();

    let disallowedError: string | null = null;
    trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target: { type: 'table', table: 'notes', id: '7', column: 'content' },
        getToken: () => 'token-human-1',
        WebSocketPolyfill: WebSocket,
        onAuthError: (reason) => {
          disallowedError = reason;
        },
      }),
    );

    let invalidTokenError: string | null = null;
    trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target: { type: 'table', table: 'posts', id: '42', column: 'body' },
        getToken: () => 'totally-invalid-token',
        WebSocketPolyfill: WebSocket,
        onAuthError: (reason) => {
          invalidTokenError = reason;
        },
      }),
    );

    await waitFor(() => disallowedError !== null && invalidTokenError !== null);
    expect(disallowedError).not.toBeNull();
    expect(invalidTokenError).not.toBeNull();
  });

  it('disconnects active clients when Freebase revokes their token', async () => {
    const server = await bootServer({ authRecheckMs: 1_000 });
    const target = { type: 'table' as const, table: 'posts', id: '42', column: 'body' };

    let closedByServer = false;
    const client = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target,
        getToken: () => 'token-human-1',
        WebSocketPolyfill: WebSocket,
      }),
    );
    client.provider.on('close', () => {
      closedByServer = true;
    });

    await waitFor(() => client.doc.getText('content').toJSON() === 'Hello');
    expect(server.getStats().connections).toBe(1);

    // Revoke token in Freebase.
    mockFreebase.tokens.delete('token-human-1');

    // Periodic re-check should kick the client out of the room cleanly.
    await waitFor(() => server.getStats().connections === 0 && closedByServer, 5_000);
    expect(server.getStats().connections).toBe(0);
    expect(closedByServer).toBe(true);
  });

  it('falls back to FREEBASE_SERVICE_TOKEN when the writer token expires before auto-save', async () => {
    const server = await bootServer({
      saveDebounceMs: 350,
      saveMaxWaitMs: 600,
      serviceToken: 'freebase_service_token',
    });
    const target = { type: 'table' as const, table: 'posts', id: '42', column: 'body' };

    const writer = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target,
        getToken: () => 'token-human-1',
        WebSocketPolyfill: WebSocket,
      }),
    );

    await waitFor(() => writer.doc.getText('content').toJSON() === 'Hello');

    // Edit document, then expire writer's token before debounce fires.
    writer.doc.getText('content').insert(5, ' via fallback');
    mockFreebase.tokens.delete('token-human-1');

    await waitFor(
      () => mockFreebase.tables.get('posts')?.get('42')?.body === 'Hello via fallback',
    );

    const lastPatch = mockFreebase.patchHistory.at(-1);
    expect(lastPatch?.token).toBe('freebase_service_token');
  });

  it('loads file rooms from /system/files/:id/content, merges edits, persists storage export, and patches file metadata', async () => {
    const server = await bootServer({ saveDebounceMs: 120, saveMaxWaitMs: 400 });
    const target = { type: 'file' as const, id: 'file-1' };

    const client = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target,
        getToken: () => 'token-human-1',
        WebSocketPolyfill: WebSocket,
      }),
    );

    await waitFor(() => client.doc.getText('content').toJSON() === '# Doc');

    client.doc.getText('content').insert(5, '\nUpdated live');

    await waitFor(() => {
      const meta = mockFreebase.files.get('file-1')?.metadata;
      return meta !== undefined && 'realtime' in meta;
    });

    const updatedMeta = mockFreebase.files.get('file-1')?.metadata;
    expect(updatedMeta?.title).toBe('Spec');
    const realtimeMeta = updatedMeta?.realtime as Record<string, unknown>;
    expect(realtimeMeta.format).toBe('text');
    expect(typeof realtimeMeta.lastSyncedAt).toBe('string');

    // Verify local storage persisted both Yjs binary state and readable export.
    const storage = createLocalStorageAdapter({ storageDir });
    const savedState = await storage.loadState('file:file-1');
    const savedExport = await storage.loadExport('file:file-1');
    expect(savedState).not.toBeNull();
    expect(savedExport).not.toBeNull();
    expect(new TextDecoder().decode(savedExport ?? new Uint8Array())).toBe(
      '# Doc\nUpdated live',
    );
  });

  it('enables new targets live via FREEBASE_CONFIG_TABLE without restarting', async () => {
    const server = await bootServer({
      allowedTargets: [{ target: 'posts:body', format: 'text', enabled: true }],
      configTable: 'realtime_targets',
      serviceToken: 'freebase_service_token',
      configPollMs: 1_000,
    });

    // Initially notes:content is not allowed.
    let initialRejected = false;
    const rejectedClient = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target: { type: 'table', table: 'notes', id: '7', column: 'content' },
        getToken: () => 'token-human-1',
        WebSocketPolyfill: WebSocket,
        onAuthError: () => {
          initialRejected = true;
        },
      }),
    );
    await waitFor(() => initialRejected);
    rejectedClient.destroy();

    // Add notes:content dynamically in Freebase and refresh.
    mockFreebase.dynamicTargets.push({
      target: 'notes:content',
      format: 'text',
      enabled: true,
    });
    await server.dynamicTargets.refreshNow();

    const allowedClient = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target: { type: 'table', table: 'notes', id: '7', column: 'content' },
        getToken: () => 'token-human-1',
        WebSocketPolyfill: WebSocket,
      }),
    );

    await waitFor(() => allowedClient.doc.getText('content').toJSON() === 'Initial note');
    expect(allowedClient.doc.getText('content').toJSON()).toBe('Initial note');
  });

  it('exposes /health and /ready, enforces max users per room, and flushes dirty state on graceful stop()', async () => {
    const server = await bootServer({
      maxUsersPerRoom: 2,
      saveDebounceMs: 30_000,
      saveMaxWaitMs: 60_000,
    });

    const healthRes = await fetch(`${server.url}/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    expect(healthJson).toEqual({ status: 'ok', rooms: 0, connections: 0 });

    const readyRes = await fetch(`${server.url}/ready`);
    expect(readyRes.status).toBe(200);
    const readyJson = (await readyRes.json()) as Record<string, unknown>;
    expect(readyJson).toEqual({
      status: 'ready',
      freebase: 'ok',
      storage: 'ok',
      redis: 'disabled',
    });

    const target = { type: 'table' as const, table: 'posts', id: '42', column: 'body' };

    const c1 = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target,
        getToken: () => 'token-human-1',
        WebSocketPolyfill: WebSocket,
      }),
    );
    const c2 = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target,
        getToken: () => 'token-human-2',
        WebSocketPolyfill: WebSocket,
      }),
    );

    await waitFor(
      () =>
        c1.doc.getText('content').toJSON() === 'Hello' &&
        c2.doc.getText('content').toJSON() === 'Hello' &&
        server.getStats().connections === 2,
    );

    // 3rd user should be rejected by maxUsersPerRoom = 2.
    let roomFullError: string | null = null;
    const c3 = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target,
        getToken: () => 'freebase_ai_agent_token',
        WebSocketPolyfill: WebSocket,
        onAuthError: (reason) => {
          roomFullError = reason;
        },
      }),
    );
    await waitFor(() => roomFullError !== null);
    c3.destroy();

    // Mutate document with long debounce (30s) so auto-save hasn't fired yet.
    c1.doc.getText('content').insert(5, ' flushed on stop');
    await waitFor(() => c2.doc.getText('content').toJSON() === 'Hello flushed on stop');
    expect(mockFreebase.tables.get('posts')?.get('42')?.body).toBe('Hello');

    // Graceful stop() must flush dirty state to both local storage and Freebase.
    await server.stop();
    realtimeServer = null;

    expect(mockFreebase.tables.get('posts')?.get('42')?.body).toBe(
      'Hello flushed on stop',
    );

    const storage = createLocalStorageAdapter({ storageDir });
    const persisted = await storage.loadState('table:posts:42:body');
    expect(persisted).not.toBeNull();
  });

  it('round-trips a column literally named "data" without envelope corruption', async () => {
    mockFreebase.wrapRowResponsesInDataEnvelope = true;
    mockFreebase.tables.set('docs', new Map([['1', { id: '1', data: 'Original data' }]]));
    mockFreebase.tokens.set('token-docs', {
      canReadTables: ['docs'],
      canPatchTables: ['docs'],
      canReadFiles: false,
      canWriteFiles: false,
    });

    const server = await bootServer({
      allowedTargets: parseAllowedTargets('docs:data:text'),
      saveDebounceMs: 120,
      saveMaxWaitMs: 400,
    });

    const client = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target: { type: 'table', table: 'docs', id: '1', column: 'data' },
        getToken: () => 'token-docs',
        WebSocketPolyfill: WebSocket,
      }),
    );

    await waitFor(() => client.doc.getText('content').toJSON() === 'Original data');
    client.doc.getText('content').insert(13, ' updated');

    await waitFor(
      () => mockFreebase.tables.get('docs')?.get('1')?.data === 'Original data updated',
    );
    expect(mockFreebase.tables.get('docs')?.get('1')?.data).toBe('Original data updated');
  });

  it('does NOT fall back to FREEBASE_SERVICE_TOKEN when Freebase returns 403 on save', async () => {
    const server = await bootServer({
      saveDebounceMs: 250,
      saveMaxWaitMs: 500,
      serviceToken: 'freebase_service_token',
    });
    const target = { type: 'table' as const, table: 'posts', id: '42', column: 'body' };

    const writer = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target,
        getToken: () => 'token-human-1',
        WebSocketPolyfill: WebSocket,
      }),
    );

    await waitFor(() => writer.doc.getText('content').toJSON() === 'Hello');

    // Downgrade token-human-1 so PATCH returns 403 Forbidden (not 401).
    mockFreebase.tokens.set('token-human-1', {
      canReadTables: ['posts'],
      canPatchTables: [],
      canReadFiles: false,
      canWriteFiles: false,
    });

    writer.doc.getText('content').insert(5, ' denied');

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 650);
    });

    expect(mockFreebase.tables.get('posts')?.get('42')?.body).toBe('Hello');
    expect(
      mockFreebase.patchHistory.some((p) => p.token === 'freebase_service_token'),
    ).toBe(false);
  });

  it('returns 400 Bad Request instead of crashing on a malformed Host header during WS upgrade', async () => {
    const server = await bootServer();

    const rawResponse = await new Promise<string>((resolve, reject) => {
      const socket = createConnection({ host: '127.0.0.1', port: server.port }, () => {
        socket.write(
          [
            'GET /realtime HTTP/1.1',
            'Host: bad host:notaport',
            'Upgrade: websocket',
            'Connection: Upgrade',
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
            'Sec-WebSocket-Version: 13',
            '',
            '',
          ].join('\r\n'),
        );
      });

      let data = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => {
        data += chunk;
      });
      socket.on('end', () => {
        resolve(data);
      });
      socket.on('error', (err) => {
        reject(err);
      });
    });

    expect(rawResponse).toContain('HTTP/1.1 400 Bad Request');

    // Server must still be healthy after rejecting the malformed upgrade.
    const healthRes = await fetch(`${server.url}/health`);
    expect(healthRes.status).toBe(200);
  });

  it('supports custom codecs registered in CodecRegistry with REALTIME_ALLOWED_TARGETS', async () => {
    const codecRegistry = createDefaultCodecRegistry();
    codecRegistry.register({
      format: 'uppercase',
      seedFromExternal(doc, value) {
        const yText = doc.getText('content');
        yText.delete(0, yText.length);
        yText.insert(0, typeof value === 'string' ? value.toUpperCase() : '');
      },
      exportToExternal(doc) {
        return doc.getText('content').toJSON().toUpperCase();
      },
      seedFromBytes(doc, bytes) {
        const decoded = new TextDecoder().decode(bytes);
        this.seedFromExternal(doc, decoded);
      },
      exportToBytes(doc) {
        return new TextEncoder().encode(String(this.exportToExternal(doc)));
      },
    });

    const server = await bootServer({
      allowedTargets: parseAllowedTargets('posts:body:uppercase'),
      codecRegistry,
      saveDebounceMs: 120,
      saveMaxWaitMs: 400,
    });

    const client = trackClient(
      connectRealtimeRoom({
        url: server.wsUrl,
        target: { type: 'table', table: 'posts', id: '42', column: 'body' },
        getToken: () => 'token-human-1',
        WebSocketPolyfill: WebSocket,
      }),
    );

    await waitFor(() => client.doc.getText('content').toJSON() === 'HELLO');
    client.doc.getText('content').insert(5, ' world');

    await waitFor(
      () => mockFreebase.tables.get('posts')?.get('42')?.body === 'HELLO WORLD',
    );
    expect(mockFreebase.tables.get('posts')?.get('42')?.body).toBe('HELLO WORLD');
  });
});
