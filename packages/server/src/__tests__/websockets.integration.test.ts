import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { startTestPostgres, type TestPostgresInstance } from '@freebase-fun/test-harness';
import {
  createFreebaseServer,
  loadServerConfig,
  signAccessToken,
  WEBSOCKET_CLOSE_UNAUTHORIZED,
  type FreebaseServerInstance,
  type ManagedSchemaSnapshot,
  type WebSocketServerMessage,
} from '../index.js';

interface ApiItemResponse<T = Record<string, unknown>> {
  data: T;
}

interface ApiListResponse<T = Record<string, unknown>> {
  data: T[];
  meta?: Record<string, unknown>;
}

interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

interface LoginPayload {
  access_token: string;
  refresh_token: string;
  user: {
    id: string;
    email: string | null;
    kind: 'human' | 'ai';
    is_admin: boolean;
  };
}

interface MintedTokenPayload {
  token: string;
  api_token: {
    id: string;
    user_id: string;
    name: string;
    token_prefix: string;
    expires_at: string | null;
  };
}

interface SystemTableRecord {
  id: string;
  name: string;
  websockets_enabled: boolean;
}

function readBody<T>(res: { body: T }): T {
  return res.body;
}

class WsTestClient {
  public readonly ws: WebSocket;
  public readonly messages: WebSocketServerMessage[] = [];
  public closeInfo: { code: number; reason: string } | null = null;
  private waiters: Array<{
    predicate: (msg: WebSocketServerMessage) => boolean;
    resolve: (msg: WebSocketServerMessage) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  private closeWaiters: Array<{
    resolve: (info: { code: number; reason: string }) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      const text = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : Array.isArray(data)
          ? Buffer.concat(data).toString('utf8')
          : Buffer.from(data).toString('utf8');
      const parsed = JSON.parse(text) as WebSocketServerMessage;

      for (let i = 0; i < this.waiters.length; i += 1) {
        const waiter = this.waiters[i];
        if (waiter && waiter.predicate(parsed)) {
          this.waiters.splice(i, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(parsed);
          return;
        }
      }

      this.messages.push(parsed);
    });

    ws.on('close', (code, reasonBuf) => {
      const info = { code, reason: reasonBuf.toString('utf8') };
      this.closeInfo = info;
      for (const cw of this.closeWaiters.splice(0)) {
        clearTimeout(cw.timer);
        cw.resolve(info);
      }
      for (const w of this.waiters.splice(0)) {
        clearTimeout(w.timer);
        w.reject(new Error(`WebSocket closed (${code}) while waiting for message`));
      }
    });
  }

  public static async connect(
    url: string,
    headers?: Record<string, string>,
  ): Promise<WsTestClient> {
    const ws = new WebSocket(url, { headers });
    const client = new WsTestClient(ws);
    await new Promise<void>((resolve, reject) => {
      const onOpen = (): void => {
        ws.off('error', onErr);
        resolve();
      };
      const onErr = (err: Error): void => {
        ws.off('open', onOpen);
        reject(err);
      };
      ws.once('open', onOpen);
      ws.once('error', onErr);
    });
    return client;
  }

  public static expectUpgradeRejection(
    url: string,
    headers?: Record<string, string>,
  ): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(url, { headers });
      ws.once('unexpected-response', (_req, res) => {
        const code = res.statusCode ?? 0;
        res.resume();
        ws.terminate();
        resolve(code);
      });
      ws.once('open', () => {
        ws.close();
        reject(new Error('Expected WebSocket upgrade to be rejected, but it opened'));
      });
      ws.once('error', (err) => {
        reject(err);
      });
    });
  }

  public sendRaw(raw: string | Buffer): void {
    this.ws.send(raw);
  }

  public send(payload: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(payload));
  }

  public waitForMessage<T extends WebSocketServerMessage = WebSocketServerMessage>(
    predicate: (msg: WebSocketServerMessage) => boolean = () => true,
    timeoutMs = 4000,
  ): Promise<T> {
    const bufferedIdx = this.messages.findIndex(predicate);
    if (bufferedIdx >= 0) {
      const [found] = this.messages.splice(bufferedIdx, 1);
      return Promise.resolve(found as T);
    }

    if (this.closeInfo !== null) {
      return Promise.reject(new Error(`Socket already closed (${this.closeInfo.code})`));
    }

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) {
          this.waiters.splice(idx, 1);
        }
        reject(
          new Error(
            `Timed out waiting for WS message after ${timeoutMs}ms (buffered: ${JSON.stringify(this.messages)})`,
          ),
        );
      }, timeoutMs);

      this.waiters.push({
        predicate,
        resolve: (m) => {
          resolve(m as T);
        },
        reject,
        timer,
      });
    });
  }

  public waitForClose(timeoutMs = 4000): Promise<{ code: number; reason: string }> {
    if (this.closeInfo !== null) {
      return Promise.resolve(this.closeInfo);
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for WS close after ${timeoutMs}ms`));
      }, timeoutMs);
      this.closeWaiters.push({ resolve, timer });
    });
  }

  public async assertNoEventWithin(ms = 120): Promise<void> {
    await new Promise((r) => setTimeout(r, ms));
    const unexpected = this.messages.filter((m) => m.type === 'event');
    expect(unexpected).toEqual([]);
  }

  public async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) {
      return;
    }
    const closed = this.waitForClose().catch(() => undefined);
    this.ws.close();
    await closed;
  }
}

const JWT_SECRET = 'ws-integration-jwt-secret-minimum-32-characters-long';
const CURSOR_SECRET = 'ws-integration-cursor-secret-min-32-characters-long';

describe('WebSockets Milestone — system_settings, system_tables & ws://<host>/system/websockets Integration', () => {
  let pgInstance: TestPostgresInstance;
  let server: FreebaseServerInstance;
  let port: number;
  let wsUrl: string;
  let storageDir = '';
  let adminToken: string;

  beforeAll(async () => {
    pgInstance = await startTestPostgres();
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'freebase-ws-storage-'));

    // Pre-create one user table and one read-only view before server boot to verify boot-time sync
    await pgInstance.pool.query(`
      CREATE TABLE boot_items (
        id BIGSERIAL PRIMARY KEY,
        label TEXT NOT NULL
      );
      CREATE VIEW boot_items_view AS
        SELECT id, label FROM boot_items;
    `);

    server = await createFreebaseServer({
      env: {
        DATABASE_URL: pgInstance.connectionString,
        JWT_SECRET,
        CURSOR_SECRET,
        ADMIN_EMAIL: 'admin@ws.test',
        ADMIN_PASSWORD: 'admin-strong-password-123',
        STORAGE_DRIVER: 'local',
        STORAGE_LOCAL_DIR: storageDir,
        LOG_REQUESTS: 'false',
      },
    });

    port = await server.start(0);
    wsUrl = `ws://127.0.0.1:${port}/system/websockets`;

    const loginRes = await request(server.app)
      .post('/system/login')
      .send({ email: 'admin@ws.test', password: 'admin-strong-password-123' });
    expect(loginRes.status).toBe(200);
    adminToken = readBody<ApiItemResponse<LoginPayload>>(loginRes).data.access_token;
  }, 60_000);

  afterAll(async () => {
    await server.stop();
    await pgInstance.stop();
    if (storageDir.length > 0) {
      await rm(storageDir, { recursive: true, force: true });
    }
  }, 30_000);

  it('1. loads WebSockets env config defaults/overrides, bootstraps system_settings + auto-synced system_tables, and exposes accurate GET /system/schema + OpenAPI docs', async () => {
    const defaults = loadServerConfig({
      DATABASE_URL: 'postgres://localhost:5432/test',
    });
    expect(defaults.websocketsMaxConnections).toBe(1000);
    expect(defaults.websocketsMaxSubscriptionsPerConnection).toBe(50);
    expect(defaults.websocketsHeartbeatMs).toBe(30000);

    const custom = loadServerConfig({
      DATABASE_URL: 'postgres://localhost:5432/test',
      WEBSOCKETS_MAX_CONNECTIONS: '250',
      WEBSOCKETS_MAX_SUBSCRIPTIONS_PER_CONNECTION: '15',
      WEBSOCKETS_HEARTBEAT_MS: '10000',
    });
    expect(custom.websocketsMaxConnections).toBe(250);
    expect(custom.websocketsMaxSubscriptionsPerConnection).toBe(15);
    expect(custom.websocketsHeartbeatMs).toBe(10000);

    // 1a. GET /system/settings returns { data: { websockets_enabled: true } } with `id` omitted
    const settingsRes = await request(server.app)
      .get('/system/settings')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(settingsRes.status).toBe(200);
    const settingsData = readBody<ApiItemResponse>(settingsRes).data;
    expect(settingsData).toEqual({
      websockets_enabled: true,
    });
    expect(Object.prototype.hasOwnProperty.call(settingsData, 'id')).toBe(false);

    // 1b. GET /system/tables includes user tables + exposed writable system_* tables, excluding views & internal/meta tables
    const tablesRes = await request(server.app)
      .get('/system/tables?sort=name')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(tablesRes.status).toBe(200);
    const syncedTables = readBody<ApiListResponse<SystemTableRecord>>(tablesRes).data;
    const syncedNames = syncedTables.map((t) => t.name);

    expect(syncedNames).toEqual([
      'boot_items',
      'system_api_tokens',
      'system_files',
      'system_policies',
      'system_role_policies',
      'system_roles',
      'system_trigger_presets',
      'system_triggers',
      'system_user_policies',
      'system_user_roles',
      'system_users',
    ]);
    for (const row of syncedTables) {
      expect(row.websockets_enabled).toBe(false);
      expect(row.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
    }
    expect(syncedNames).not.toContain('boot_items_view');
    expect(syncedNames).not.toContain('system_sessions');
    expect(syncedNames).not.toContain('system_password_resets');
    expect(syncedNames).not.toContain('system_relations');
    expect(syncedNames).not.toContain('system_settings');
    expect(syncedNames).not.toContain('system_tables');
    expect(syncedNames).not.toContain('system_jobs');

    // 1c. GET /system/schema surfaces websocketsEnabled on each table and omits id on system_settings
    const schemaRes = await request(server.app)
      .get('/system/schema')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(schemaRes.status).toBe(200);
    const snapshot = readBody<ApiItemResponse<ManagedSchemaSnapshot>>(schemaRes).data;
    const snapBootItems = snapshot.tables.find((t) => t.name === 'boot_items');
    expect(snapBootItems?.websocketsEnabled).toBe(false);

    const snapSettings = snapshot.tables.find((t) => t.name === 'system_settings');
    expect(snapSettings).toBeDefined();
    expect(snapSettings?.columns.map((c) => c.name)).toEqual(['websockets_enabled']);

    // 1d. OpenAPI accurately documents /system/settings and /system/tables for admins, concealing both from anonymous callers
    const adminOpenApiRes = await request(server.app)
      .get('/system/openapi.json')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminOpenApiRes.status).toBe(200);
    const adminPaths = readBody<{ paths: Record<string, Record<string, unknown>> }>(
      adminOpenApiRes,
    ).paths;
    expect(adminPaths['/system/settings']?.get).toBeDefined();
    expect(adminPaths['/system/settings']?.patch).toBeDefined();
    expect(adminPaths['/system/settings']?.post).toBeUndefined();
    expect(adminPaths['/system/settings']?.delete).toBeUndefined();
    expect(adminPaths['/system/settings/{id}']).toBeUndefined();

    expect(adminPaths['/system/tables']?.get).toBeDefined();
    expect(adminPaths['/system/tables']?.patch).toBeDefined();
    expect(adminPaths['/system/tables']?.post).toBeUndefined();
    expect(adminPaths['/system/tables']?.delete).toBeUndefined();
    expect(adminPaths['/system/tables/{id}']?.get).toBeDefined();
    expect(adminPaths['/system/tables/{id}']?.patch).toBeDefined();
    expect(adminPaths['/system/tables/{id}']?.delete).toBeUndefined();

    const anonOpenApiRes = await request(server.app).get('/system/openapi.json');
    expect(anonOpenApiRes.status).toBe(200);
    const anonPaths = readBody<{ paths: Record<string, unknown> }>(anonOpenApiRes).paths;
    expect(anonPaths['/system/settings']).toBeUndefined();
    expect(anonPaths['/system/tables']).toBeUndefined();
    expect(anonPaths['/system/tables/{id}']).toBeUndefined();
  });

  it('2. enforces AccessGate 404 privacy and integrity guardrails on /system/settings and /system/tables', async () => {
    // Create an unprivileged human user
    const createUserRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'viewer@ws.test',
        password: 'viewer-password-123',
        kind: 'human',
      });
    expect(createUserRes.status).toBe(201);

    const viewerLogin = await request(server.app)
      .post('/system/login')
      .send({ email: 'viewer@ws.test', password: 'viewer-password-123' });
    const viewerToken =
      readBody<ApiItemResponse<LoginPayload>>(viewerLogin).data.access_token;

    // Anonymous and non-admin callers receive 404 NOT_FOUND on every method (even POST/DELETE)
    for (const headers of [
      {} as Record<string, string>,
      { Authorization: `Bearer ${viewerToken}` },
    ]) {
      const checks = await Promise.all([
        request(server.app).get('/system/settings').set(headers),
        request(server.app)
          .patch('/system/settings')
          .set(headers)
          .send({ websockets_enabled: false }),
        request(server.app).post('/system/settings').set(headers).send({}),
        request(server.app).delete('/system/settings').set(headers),
        request(server.app).get('/system/tables').set(headers),
        request(server.app)
          .patch('/system/tables?filter={"name":{"_equals":"boot_items"}}')
          .set(headers)
          .send({ websockets_enabled: true }),
        request(server.app).post('/system/tables').set(headers).send({ name: 'hack' }),
        request(server.app)
          .delete('/system/tables?filter={"name":{"_equals":"boot_items"}}')
          .set(headers),
      ]);

      for (const res of checks) {
        expect(res.status).toBe(404);
        expect(readBody<ApiErrorResponse>(res).error.code).toBe('NOT_FOUND');
      }
    }

    // Admin POST and DELETE on /system/settings fail with 400 BAD_REQUEST
    const postSettings = await request(server.app)
      .post('/system/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ websockets_enabled: true });
    expect(postSettings.status).toBe(400);
    expect(readBody<ApiErrorResponse>(postSettings).error.code).toBe('BAD_REQUEST');

    const delSettings = await request(server.app)
      .delete('/system/settings')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delSettings.status).toBe(400);
    expect(readBody<ApiErrorResponse>(delSettings).error.code).toBe('BAD_REQUEST');

    // Admin PATCH /system/settings validation checks
    const emptyPatchSettings = await request(server.app)
      .patch('/system/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(emptyPatchSettings.status).toBe(400);

    const unknownPatchSettings = await request(server.app)
      .patch('/system/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ unknown_flag: true });
    expect(unknownPatchSettings.status).toBe(400);
    expect(readBody<ApiErrorResponse>(unknownPatchSettings).error.code).toBe(
      'UNKNOWN_COLUMN',
    );

    const idPatchSettings = await request(server.app)
      .patch('/system/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ id: false, websockets_enabled: true });
    expect(idPatchSettings.status).toBe(422);
    expect(readBody<ApiErrorResponse>(idPatchSettings).error.code).toBe(
      'VALIDATION_ERROR',
    );

    const nonBoolSettings = await request(server.app)
      .patch('/system/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ websockets_enabled: 'yes' });
    expect(nonBoolSettings.status).toBe(422);
    expect(readBody<ApiErrorResponse>(nonBoolSettings).error.code).toBe(
      'VALIDATION_ERROR',
    );

    // Admin POST and DELETE on /system/tables fail with 400 BAD_REQUEST (including via /system/batch)
    const postTables = await request(server.app)
      .post('/system/tables')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'manual_table', websockets_enabled: true });
    expect(postTables.status).toBe(400);
    expect(readBody<ApiErrorResponse>(postTables).error.code).toBe('BAD_REQUEST');

    const delTables = await request(server.app)
      .delete('/system/tables?filter={"name":{"_equals":"boot_items"}}')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delTables.status).toBe(400);
    expect(readBody<ApiErrorResponse>(delTables).error.code).toBe('BAD_REQUEST');

    const batchCreateTables = await request(server.app)
      .post('/system/batch')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        operations: [
          { action: 'create', table: 'system_tables', data: { name: 'rogue' } },
        ],
      });
    expect(batchCreateTables.status).toBe(400);
    expect(readBody<ApiErrorResponse>(batchCreateTables).error.code).toBe('BAD_REQUEST');

    // PATCH /system/tables without ?filter= fails with 400 BAD_REQUEST
    const missingFilterPatch = await request(server.app)
      .patch('/system/tables')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ websockets_enabled: true });
    expect(missingFilterPatch.status).toBe(400);
    expect(readBody<ApiErrorResponse>(missingFilterPatch).error.code).toBe('BAD_REQUEST');

    // PATCH /system/tables?filter=... rejects editing `name` or `id` with 422 VALIDATION_ERROR
    const editNameRes = await request(server.app)
      .patch('/system/tables?filter={"name":{"_equals":"boot_items"}}')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'renamed_illegally' });
    expect(editNameRes.status).toBe(422);
    expect(readBody<ApiErrorResponse>(editNameRes).error.code).toBe('VALIDATION_ERROR');

    const bootRowRes = await request(server.app)
      .get('/system/tables?filter={"name":{"_equals":"boot_items"}}')
      .set('Authorization', `Bearer ${adminToken}`);
    const bootRow = readBody<ApiListResponse<SystemTableRecord>>(bootRowRes).data[0];
    if (!bootRow) {
      throw new Error('Expected boot_items in system_tables');
    }

    const editIdByPkRes = await request(server.app)
      .patch(`/system/tables/${bootRow.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ id: '00000000-0000-4000-8000-000000000000' });
    expect(editIdByPkRes.status).toBe(422);
    expect(readBody<ApiErrorResponse>(editIdByPkRes).error.code).toBe('VALIDATION_ERROR');

    // PATCH /system/tables?filter=... updates one, several (_in), or all user tables (_not + _startsWith)
    const enableUserTablesRes = await request(server.app)
      .patch('/system/tables?filter={"_not":{"name":{"_startsWith":"system_"}}}')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ websockets_enabled: true });
    expect(enableUserTablesRes.status).toBe(200);
    expect(
      readBody<ApiListResponse<SystemTableRecord>>(enableUserTablesRes).data,
    ).toEqual([
      {
        id: bootRow.id,
        name: 'boot_items',
        websockets_enabled: true,
        ui_config: {},
      },
    ]);

    // Disable again by :id
    const disableByIdRes = await request(server.app)
      .patch(`/system/tables/${bootRow.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ websockets_enabled: false });
    expect(disableByIdRes.status).toBe(200);
    expect(readBody<ApiItemResponse<SystemTableRecord>>(disableByIdRes).data).toEqual({
      id: bootRow.id,
      name: 'boot_items',
      websockets_enabled: false,
      ui_config: {},
    });
  });

  it('3. keeps system_tables synced across Schema Builder create/rename/drop and raw SQL /system/schema/refresh (preserving id & websockets_enabled on rename and unsubscribing dropped/renamed tables)', async () => {
    // Create `draft_notes` via Schema Builder
    const createTblRes = await request(server.app)
      .post('/system/schema/tables')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'draft_notes',
        primaryKey: 'bigint',
        columns: [{ name: 'title', type: 'text', nullable: false }],
      });
    expect(createTblRes.status).toBe(201);
    expect(
      readBody<ApiItemResponse<{ websocketsEnabled: boolean }>>(createTblRes).data
        .websocketsEnabled,
    ).toBe(false);

    // Enable WebSockets on `draft_notes`
    const enableRes = await request(server.app)
      .patch('/system/tables?filter={"name":{"_equals":"draft_notes"}}')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ websockets_enabled: true });
    expect(enableRes.status).toBe(200);
    const originalSystemTableRow =
      readBody<ApiListResponse<SystemTableRecord>>(enableRes).data[0];
    if (!originalSystemTableRow) {
      throw new Error('Expected draft_notes in system_tables');
    }
    expect(originalSystemTableRow.websockets_enabled).toBe(true);

    // Connect admin WS client and subscribe to `draft_notes`
    const adminWs = await WsTestClient.connect(wsUrl, {
      Authorization: `Bearer ${adminToken}`,
    });
    adminWs.send({ type: 'subscribe', id: 'sub-rename', table: 'draft_notes' });
    const subAck = await adminWs.waitForMessage(
      (m) => m.type === 'subscribed' && m.id === 'sub-rename',
    );
    expect(subAck).toEqual({
      type: 'subscribed',
      id: 'sub-rename',
      table: 'draft_notes',
    });

    // Rename `draft_notes` -> `published_notes` via Schema Builder
    const renameRes = await request(server.app)
      .patch('/system/schema/tables/draft_notes')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ newName: 'published_notes' });
    expect(renameRes.status).toBe(200);
    expect(
      readBody<ApiItemResponse<{ websocketsEnabled: boolean }>>(renameRes).data
        .websocketsEnabled,
    ).toBe(true);

    // Subscriber on old name immediately gets `unsubscribed` with `table_disabled`
    const unsubOnRename = await adminWs.waitForMessage(
      (m) => m.type === 'unsubscribed' && m.id === 'sub-rename',
    );
    expect(unsubOnRename).toEqual({
      type: 'unsubscribed',
      id: 'sub-rename',
      reason: 'table_disabled',
    });

    // Verify `system_tables` preserved the exact UUID `id` and `websockets_enabled: true`
    const afterRenameLookup = await request(server.app)
      .get('/system/tables?filter={"name":{"_equals":"published_notes"}}')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(afterRenameLookup.status).toBe(200);
    expect(readBody<ApiListResponse<SystemTableRecord>>(afterRenameLookup).data).toEqual([
      {
        id: originalSystemTableRow.id,
        name: 'published_notes',
        websockets_enabled: true,
        ui_config: {},
      },
    ]);

    // Subscribe to `published_notes`, then drop it via Schema Builder -> unsubscribed (`table_disabled`) & removed from `system_tables`
    adminWs.send({ type: 'subscribe', id: 'sub-drop', table: 'published_notes' });
    await adminWs.waitForMessage((m) => m.type === 'subscribed' && m.id === 'sub-drop');

    const dropRes = await request(server.app)
      .delete('/system/schema/tables/published_notes')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(dropRes.status).toBe(200);

    const unsubOnDrop = await adminWs.waitForMessage(
      (m) => m.type === 'unsubscribed' && m.id === 'sub-drop',
    );
    expect(unsubOnDrop).toEqual({
      type: 'unsubscribed',
      id: 'sub-drop',
      reason: 'table_disabled',
    });

    const staleCheck = await request(server.app)
      .get('/system/tables?filter={"name":{"_in":["draft_notes","published_notes"]}}')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(readBody<ApiListResponse>(staleCheck).data).toEqual([]);

    // Raw SQL CREATE TABLE + CREATE VIEW + POST /system/schema/refresh syncs table & skips view
    await pgInstance.pool.query(`
      CREATE TABLE raw_sql_events (id SERIAL PRIMARY KEY, name TEXT NOT NULL);
      CREATE VIEW raw_sql_events_view AS SELECT id, name FROM raw_sql_events;
    `);
    const refresh1 = await request(server.app)
      .post('/system/schema/refresh')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(refresh1.status).toBe(200);

    const rawCheck = await request(server.app)
      .get(
        '/system/tables?filter={"name":{"_in":["raw_sql_events","raw_sql_events_view"]}}',
      )
      .set('Authorization', `Bearer ${adminToken}`);
    expect(
      readBody<ApiListResponse<SystemTableRecord>>(rawCheck).data.map((r) => r.name),
    ).toEqual(['raw_sql_events']);

    // Enable `raw_sql_events`, subscribe, then raw SQL DROP TABLE + refresh -> unsubscribes & cleans row
    await request(server.app)
      .patch('/system/tables?filter={"name":{"_equals":"raw_sql_events"}}')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ websockets_enabled: true });

    adminWs.send({ type: 'subscribe', id: 'sub-raw', table: 'raw_sql_events' });
    await adminWs.waitForMessage((m) => m.type === 'subscribed' && m.id === 'sub-raw');

    await pgInstance.pool.query(`
      DROP VIEW raw_sql_events_view;
      DROP TABLE raw_sql_events;
    `);
    await request(server.app)
      .post('/system/schema/refresh')
      .set('Authorization', `Bearer ${adminToken}`);

    const unsubRaw = await adminWs.waitForMessage(
      (m) => m.type === 'unsubscribed' && m.id === 'sub-raw',
    );
    expect(unsubRaw).toEqual({
      type: 'unsubscribed',
      id: 'sub-raw',
      reason: 'table_disabled',
    });

    await adminWs.close();
  });

  it('4. enforces two-gate NOT_FOUND privacy, anonymous "public" role subscriptions, pipelined JWT + freebase_... API token auth, and protocol commands', async () => {
    // Reject non-/system/websockets upgrade path with 404
    const wrongPathStatus = await WsTestClient.expectUpgradeRejection(
      `ws://127.0.0.1:${port}/wrong-ws-path`,
    );
    expect(wrongPathStatus).toBe(404);

    // Reject invalid Authorization header on upgrade with 401
    const badHeaderStatus = await WsTestClient.expectUpgradeRejection(wsUrl, {
      Authorization: 'Bearer invalid.jwt.token',
    });
    expect(badHeaderStatus).toBe(401);

    // Create `public_announcements` and `private_secrets` tables
    for (const tbl of ['public_announcements', 'private_secrets']) {
      const res = await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: tbl,
          primaryKey: 'bigint',
          timestamps: false,
          columns: [{ name: 'headline', type: 'text', nullable: false }],
        });
      expect(res.status).toBe(201);
    }

    // Enable WebSockets ONLY on `private_secrets` initially (not `public_announcements`)
    await request(server.app)
      .patch('/system/tables?filter={"name":{"_equals":"private_secrets"}}')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ websockets_enabled: true });

    const anonWs = await WsTestClient.connect(wsUrl);

    // Ping -> Pong & malformed/unknown commands -> BAD_REQUEST
    anonWs.send({ type: 'ping' });
    expect(await anonWs.waitForMessage((m) => m.type === 'pong')).toEqual({
      type: 'pong',
    });

    anonWs.sendRaw('{malformed-json');
    const badJsonErr = await anonWs.waitForMessage((m) => m.type === 'error');
    expect(badJsonErr.type === 'error' && badJsonErr.code).toBe('BAD_REQUEST');

    // Every disallowed/disabled/unknown/view/internal target returns identical `NOT_FOUND`!
    for (const [idx, target] of [
      'does_not_exist',
      'boot_items_view',
      'system_sessions',
      'system_settings',
      'system_tables',
      'public_announcements', // websockets_enabled: false
      'private_secrets', // websockets_enabled: true, but no public read policy!
    ].entries()) {
      const subId = `probe-${idx}`;
      anonWs.send({ type: 'subscribe', id: subId, table: target });
      const errMsg = await anonWs.waitForMessage(
        (m) => m.type === 'error' && m.id === subId,
      );
      expect(errMsg).toEqual({
        type: 'error',
        id: subId,
        code: 'NOT_FOUND',
        message: 'Resource not found',
      });
    }

    // Grant `"public"` role read on `public_announcements` AND enable WebSockets on `public_announcements`
    const roleRes = await request(server.app)
      .post('/system/roles')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'public' });
    const publicRoleId = readBody<ApiItemResponse<{ id: string }>>(roleRes).data.id;

    const polRes = await request(server.app)
      .post('/system/policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'public-read-announcements',
        rules: [{ table: 'public_announcements', action: 'read', columns: '*' }],
      });
    const publicPolId = readBody<ApiItemResponse<{ id: string }>>(polRes).data.id;

    await request(server.app)
      .post('/system/role_policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role_id: publicRoleId, policy_id: publicPolId });

    await request(server.app)
      .patch('/system/tables?filter={"name":{"_equals":"public_announcements"}}')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ websockets_enabled: true });

    // Anonymous client can now subscribe to `public_announcements`, receives live events, and rejects duplicate sub ID
    anonWs.send({ type: 'subscribe', id: 'pub-1', table: 'public_announcements' });
    expect(
      await anonWs.waitForMessage((m) => m.type === 'subscribed' && m.id === 'pub-1'),
    ).toEqual({
      type: 'subscribed',
      id: 'pub-1',
      table: 'public_announcements',
    });

    anonWs.send({ type: 'subscribe', id: 'pub-1', table: 'public_announcements' });
    const dupErr = await anonWs.waitForMessage(
      (m) => m.type === 'error' && m.id === 'pub-1',
    );
    expect(dupErr.type === 'error' && dupErr.code).toBe('CONFLICT');

    // Legacy `fields` property on subscribe returns BAD_REQUEST instead of streaming all columns
    anonWs.send({
      type: 'subscribe',
      id: 'legacy-fields',
      table: 'public_announcements',
      fields: ['id'],
    });
    const legacyFieldsErr = await anonWs.waitForMessage(
      (m) => m.type === 'error' && m.id === 'legacy-fields',
    );
    expect(legacyFieldsErr.type === 'error' && legacyFieldsErr.code).toBe('BAD_REQUEST');

    const createdAnn = await request(server.app)
      .post('/public_announcements')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ headline: 'Hello Realtime World' });
    expect(createdAnn.status).toBe(201);
    const createdAnnId = readBody<ApiItemResponse<{ id: string }>>(createdAnn).data.id;

    const livePubEvent = await anonWs.waitForMessage(
      (m) => m.type === 'event' && m.id === 'pub-1',
    );
    expect(livePubEvent).toEqual({
      type: 'event',
      id: 'pub-1',
      table: 'public_announcements',
      action: 'create',
      data: {
        id: createdAnnId,
        headline: 'Hello Realtime World',
      },
    });

    // Client unsubscribe replies `reason: "client"` and stops further events
    anonWs.send({ type: 'unsubscribe', id: 'pub-1' });
    expect(
      await anonWs.waitForMessage((m) => m.type === 'unsubscribed' && m.id === 'pub-1'),
    ).toEqual({
      type: 'unsubscribed',
      id: 'pub-1',
      reason: 'client',
    });

    await request(server.app)
      .post('/public_announcements')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ headline: 'After Unsubscribe' });
    await anonWs.assertNoEventWithin(100);

    await anonWs.close();
  });

  it('5. fans out live create/update/delete events across REST, nested writes, /system/batch, /system/mcp ("ai" user), and /system/files/upload while enforcing rowFilter, per-rule column masking, relation filters, and delete privacy', async () => {
    // Build `projects` (id, name, owner_id) and `tasks` (id, project_id -> projects.id, assignee_id, title, is_public, secret_estimate)
    const createProjectsRes = await request(server.app)
      .post('/system/schema/tables')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'projects',
        primaryKey: 'bigint',
        timestamps: false,
        columns: [
          { name: 'name', type: 'text', nullable: false },
          {
            name: 'owner_id',
            type: 'uuid',
            nullable: false,
            references: { table: 'system_users', onDelete: 'cascade' },
          },
        ],
      });
    expect(createProjectsRes.status).toBe(201);

    const createTasksRes = await request(server.app)
      .post('/system/schema/tables')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'tasks',
        primaryKey: 'bigint',
        timestamps: false,
        columns: [
          {
            name: 'project_id',
            type: 'bigint',
            nullable: false,
            references: { table: 'projects', onDelete: 'cascade' },
          },
          {
            name: 'assignee_id',
            type: 'uuid',
            nullable: true,
            references: { table: 'system_users', onDelete: 'set_null' },
          },
          { name: 'title', type: 'text', nullable: false },
          {
            name: 'is_public',
            type: 'boolean',
            nullable: false,
            defaultValue: false,
          },
          { name: 'secret_estimate', type: 'integer', nullable: true },
          { name: 'admin_only_col', type: 'text', nullable: true },
        ],
      });
    expect(createTasksRes.status).toBe(201);

    // Enable WebSockets on `projects`, `tasks`, and `system_files` in one filter PATCH!
    const enableMultiRes = await request(server.app)
      .patch('/system/tables?filter={"name":{"_in":["projects","tasks","system_files"]}}')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ websockets_enabled: true });
    expect(enableMultiRes.status).toBe(200);
    expect(readBody<ApiListResponse>(enableMultiRes).data).toHaveLength(3);

    // Create Alice (human), Bob (human), and TriageBot (AI user)
    const aliceUserRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'alice@ws.test', password: 'alice-password-123', kind: 'human' });
    const aliceId = readBody<ApiItemResponse<{ id: string }>>(aliceUserRes).data.id;

    const bobUserRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'bob@ws.test', password: 'bob-password-123', kind: 'human' });
    const bobId = readBody<ApiItemResponse<{ id: string }>>(bobUserRes).data.id;

    const aiUserRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'bot@ws.test', kind: 'ai' });
    const aiUserId = readBody<ApiItemResponse<{ id: string }>>(aiUserRes).data.id;

    const aliceLogin = await request(server.app)
      .post('/system/login')
      .send({ email: 'alice@ws.test', password: 'alice-password-123' });
    const aliceJwt =
      readBody<ApiItemResponse<LoginPayload>>(aliceLogin).data.access_token;

    // Mint an API token for TriageBot
    const botMintRes = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: aiUserId, name: 'ws-triage-bot' });
    expect(botMintRes.status).toBe(201);
    const botToken = readBody<ApiItemResponse<MintedTokenPayload>>(botMintRes).data.token;

    // Policies:
    // Alice gets:
    //  - Rule 1 on `tasks`: own assigned tasks (`assignee_id = $USER_ID`) -> columns ['id', 'project_id', 'assignee_id', 'title', 'is_public', 'secret_estimate']
    //  - Rule 2 on `tasks`: public tasks (`is_public = true`) -> columns ['id', 'project_id', 'assignee_id', 'title', 'is_public'] (NO `secret_estimate`, and NEVER `admin_only_col`!)
    //  - Read on `projects` (`owner_id = $USER_ID`) and `system_files` (`uploaded_by = $USER_ID`)
    const alicePolRes = await request(server.app)
      .post('/system/policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'alice-ws-policy',
        rules: [
          {
            table: 'tasks',
            action: 'read',
            columns: [
              'id',
              'project_id',
              'assignee_id',
              'title',
              'is_public',
              'secret_estimate',
            ],
            rowFilter: { assignee_id: { _equals: '$USER_ID' } },
          },
          {
            table: 'tasks',
            action: 'read',
            columns: ['id', 'project_id', 'assignee_id', 'title', 'is_public'],
            rowFilter: { is_public: { _equals: true } },
          },
          {
            table: 'projects',
            action: 'read',
            columns: '*',
            rowFilter: { owner_id: { _equals: '$USER_ID' } },
          },
          {
            table: 'system_files',
            action: 'read',
            columns: '*',
            rowFilter: { uploaded_by: { _equals: '$USER_ID' } },
          },
          {
            table: 'system_files',
            action: 'create',
            columns: '*',
          },
        ],
      });
    const alicePolicyId = readBody<ApiItemResponse<{ id: string }>>(alicePolRes).data.id;

    await request(server.app)
      .post('/system/user_policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: aliceId, policy_id: alicePolicyId });

    // Bob gets relation-based read policy on `tasks` (`project.owner_id = $USER_ID`) + read on `projects`
    const bobPolRes = await request(server.app)
      .post('/system/policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'bob-project-owner-policy',
        rules: [
          {
            table: 'projects',
            action: 'read',
            columns: '*',
            rowFilter: { owner_id: { _equals: '$USER_ID' } },
          },
          {
            table: 'tasks',
            action: 'read',
            columns: ['id', 'project_id', 'title', 'is_public'],
            rowFilter: { project: { owner_id: { _equals: '$USER_ID' } } },
          },
        ],
      });
    const bobPolicyId = readBody<ApiItemResponse<{ id: string }>>(bobPolRes).data.id;
    await request(server.app)
      .post('/system/user_policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: bobId, policy_id: bobPolicyId });

    // AI Bot gets CRUD on `tasks`
    const botPolRes = await request(server.app)
      .post('/system/policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'bot-tasks-crud',
        rules: [{ table: 'tasks', action: '*', columns: '*' }],
      });
    const botPolicyId = readBody<ApiItemResponse<{ id: string }>>(botPolRes).data.id;
    await request(server.app)
      .post('/system/user_policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: aiUserId, policy_id: botPolicyId });

    const bobLogin = await request(server.app)
      .post('/system/login')
      .send({ email: 'bob@ws.test', password: 'bob-password-123' });
    const bobJwt = readBody<ApiItemResponse<LoginPayload>>(bobLogin).data.access_token;

    // Connect Alice (pipelining auth + subscribe), Bob (relation-filtered), and Bot (freebase_... API token)
    const aliceWs = await WsTestClient.connect(wsUrl);
    aliceWs.send({ type: 'auth', token: aliceJwt });
    aliceWs.send({ type: 'subscribe', id: 'alice-tasks', table: 'tasks' });
    aliceWs.send({
      type: 'subscribe',
      id: 'alice-files',
      table: 'system_files',
      columns: ['id', 'original_filename', 'mime_type', 'size_bytes'],
    });

    expect(await aliceWs.waitForMessage((m) => m.type === 'auth')).toEqual({
      type: 'auth',
      status: 'ok',
      user_id: aliceId,
    });
    expect(
      await aliceWs.waitForMessage(
        (m) => m.type === 'subscribed' && m.id === 'alice-tasks',
      ),
    ).toEqual({
      type: 'subscribed',
      id: 'alice-tasks',
      table: 'tasks',
    });
    expect(
      await aliceWs.waitForMessage(
        (m) => m.type === 'subscribed' && m.id === 'alice-files',
      ),
    ).toEqual({
      type: 'subscribed',
      id: 'alice-files',
      table: 'system_files',
    });

    // Reject Alice requesting or filtering on `admin_only_col` with UNKNOWN_COLUMN!
    aliceWs.send({
      type: 'subscribe',
      id: 'bad-columns',
      table: 'tasks',
      columns: ['id', 'admin_only_col'],
    });
    const badColumnErr = await aliceWs.waitForMessage(
      (m) => m.type === 'error' && m.id === 'bad-columns',
    );
    expect(badColumnErr.type === 'error' && badColumnErr.code).toBe('UNKNOWN_COLUMN');

    aliceWs.send({
      type: 'subscribe',
      id: 'bad-filter',
      table: 'tasks',
      filter: { admin_only_col: { _equals: 'top-secret' } },
    });
    const badFilterErr = await aliceWs.waitForMessage(
      (m) => m.type === 'error' && m.id === 'bad-filter',
    );
    expect(badFilterErr.type === 'error' && badFilterErr.code).toBe('UNKNOWN_COLUMN');

    // Bob connects and subscribes to `tasks` (whose read policy traverses `project.owner_id = $USER_ID`)
    const bobWs = await WsTestClient.connect(wsUrl);
    bobWs.send({ type: 'auth', token: bobJwt });
    bobWs.send({ type: 'subscribe', id: 'bob-proj-tasks', table: 'tasks' });
    await bobWs.waitForMessage((m) => m.type === 'auth');
    await bobWs.waitForMessage(
      (m) => m.type === 'subscribed' && m.id === 'bob-proj-tasks',
    );

    // AI Bot connects and authenticates with `freebase_...` API token
    const botWs = await WsTestClient.connect(wsUrl);
    botWs.send({ type: 'auth', token: botToken });
    botWs.send({
      type: 'subscribe',
      id: 'bot-tasks',
      table: 'tasks',
      columns: ['id', 'title'],
    });
    expect(await botWs.waitForMessage((m) => m.type === 'auth')).toEqual({
      type: 'auth',
      status: 'ok',
      user_id: aiUserId,
    });
    await botWs.waitForMessage((m) => m.type === 'subscribed' && m.id === 'bot-tasks');

    // Create 2 projects via /system/batch: Project A (owned by Alice) with nested O2M task, and Project B (owned by Bob)
    const batchProjects = await request(server.app)
      .post('/system/batch')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        operations: [
          {
            action: 'create',
            table: 'projects',
            data: {
              name: 'Alice Project',
              owner_id: aliceId,
              tasks: [
                {
                  assignee_id: aliceId,
                  title: 'Alice Private Task',
                  is_public: false,
                  secret_estimate: 42,
                  admin_only_col: 'hidden-from-alice',
                },
              ],
            },
          },
          {
            action: 'create',
            table: 'projects',
            data: { name: 'Bob Project', owner_id: bobId },
          },
        ],
      });
    expect(batchProjects.status).toBe(200);
    const batchData =
      readBody<ApiListResponse<{ id: string; tasks?: Array<{ id: string }> }>>(
        batchProjects,
      ).data;
    const aliceProjectId = batchData[0]?.id ?? '';
    const aliceTaskId = batchData[0]?.tasks?.[0]?.id ?? '';
    const bobProjectId = batchData[1]?.id ?? '';

    // Alice receives her nested-write task WITH `secret_estimate: 42` and WITHOUT `admin_only_col`!
    const aliceOwnEvent = await aliceWs.waitForMessage(
      (m) => m.type === 'event' && m.id === 'alice-tasks',
    );
    expect(aliceOwnEvent).toEqual({
      type: 'event',
      id: 'alice-tasks',
      table: 'tasks',
      action: 'create',
      data: {
        id: aliceTaskId,
        project_id: aliceProjectId,
        assignee_id: aliceId,
        title: 'Alice Private Task',
        is_public: false,
        secret_estimate: 42,
      },
    });

    // Bob does NOT receive Alice's project task!
    await bobWs.assertNoEventWithin(100);

    // Bot receives `{ id, title }` for Alice's task
    expect(
      await botWs.waitForMessage((m) => m.type === 'event' && m.id === 'bot-tasks'),
    ).toEqual({
      type: 'event',
      id: 'bot-tasks',
      table: 'tasks',
      action: 'create',
      data: { id: aliceTaskId, title: 'Alice Private Task' },
    });

    // Now AI Bot creates a PUBLIC task inside Bob's project via `POST /system/mcp` (`create_record`) with `secret_estimate: 99`!
    const mcpCreateRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${botToken}`)
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'create_record',
          arguments: {
            table: 'tasks',
            data: {
              project_id: bobProjectId,
              assignee_id: bobId,
              title: 'Public Task in Bob Project',
              is_public: true,
              secret_estimate: 99,
              admin_only_col: 'never-seen',
            },
          },
        },
      });
    expect(mcpCreateRes.status).toBe(200);
    const mcpEnvelope = readBody<{
      result: { content: Array<{ text: string }> };
    }>(mcpCreateRes);
    const createdViaMcp = (
      JSON.parse(mcpEnvelope.result.content[0]?.text ?? '{}') as {
        data: { id: string };
      }
    ).data;

    // Alice sees it (because `is_public: true`), WITH `secret_estimate` MASKED TO `null`!
    const alicePublicMaskedEvent = await aliceWs.waitForMessage(
      (m) => m.type === 'event' && m.id === 'alice-tasks',
    );
    expect(alicePublicMaskedEvent).toEqual({
      type: 'event',
      id: 'alice-tasks',
      table: 'tasks',
      action: 'create',
      data: {
        id: createdViaMcp.id,
        project_id: bobProjectId,
        assignee_id: bobId,
        title: 'Public Task in Bob Project',
        is_public: true,
        secret_estimate: null,
      },
    });

    // Bob sees it via SQL relation-filter fallback (`project.owner_id = $USER_ID`)!
    const bobRelCreateEvent = await bobWs.waitForMessage(
      (m) => m.type === 'event' && m.id === 'bob-proj-tasks',
    );
    expect(bobRelCreateEvent).toEqual({
      type: 'event',
      id: 'bob-proj-tasks',
      table: 'tasks',
      action: 'create',
      data: {
        id: createdViaMcp.id,
        project_id: bobProjectId,
        title: 'Public Task in Bob Project',
        is_public: true,
      },
    });
    await botWs.waitForMessage((m) => m.type === 'event' && m.id === 'bot-tasks');

    // Create a PRIVATE task in Bob's project (`is_public: false`, `assignee_id: bobId`) -> Bob + Bot receive it, Alice does NOT!
    const privateBobTaskRes = await request(server.app)
      .post('/tasks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        project_id: bobProjectId,
        assignee_id: bobId,
        title: 'Bob Confidential Task',
        is_public: false,
        secret_estimate: 500,
      });
    expect(privateBobTaskRes.status).toBe(201);
    const bobPrivTaskId =
      readBody<ApiItemResponse<{ id: string }>>(privateBobTaskRes).data.id;

    expect(
      await bobWs.waitForMessage((m) => m.type === 'event' && m.id === 'bob-proj-tasks'),
    ).toMatchObject({
      type: 'event',
      action: 'create',
      data: { id: bobPrivTaskId, title: 'Bob Confidential Task' },
    });
    await botWs.waitForMessage((m) => m.type === 'event' && m.id === 'bot-tasks');
    await aliceWs.assertNoEventWithin(100);

    // Delete `bobPrivTaskId`: Bob (relation filter `project.owner_id = $USER_ID`) AND Bot receive `{ id: bobPrivTaskId }`, while Alice receives NOTHING (zero delete leak)!
    const delBobPrivRes = await request(server.app)
      .delete(`/tasks/${bobPrivTaskId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delBobPrivRes.status).toBe(200);

    expect(
      await bobWs.waitForMessage((m) => m.type === 'event' && m.id === 'bob-proj-tasks'),
    ).toEqual({
      type: 'event',
      id: 'bob-proj-tasks',
      table: 'tasks',
      action: 'delete',
      data: { id: bobPrivTaskId },
    });
    expect(
      await botWs.waitForMessage((m) => m.type === 'event' && m.id === 'bot-tasks'),
    ).toEqual({
      type: 'event',
      id: 'bot-tasks',
      table: 'tasks',
      action: 'delete',
      data: { id: bobPrivTaskId },
    });
    await aliceWs.assertNoEventWithin(100);

    // Alice uploads a file via `POST /system/files/upload` -> receives live `system_files` create event!
    const uploadRes = await request(server.app)
      .post('/system/files/upload?filename=spec.txt')
      .set('Authorization', `Bearer ${aliceJwt}`)
      .set('Content-Type', 'text/plain')
      .send('hello live file stream');
    expect(uploadRes.status).toBe(201);
    const uploadedFileId = readBody<ApiItemResponse<{ id: string }>>(uploadRes).data.id;

    const fileEvent = await aliceWs.waitForMessage(
      (m) => m.type === 'event' && m.id === 'alice-files',
    );
    expect(fileEvent).toEqual({
      type: 'event',
      id: 'alice-files',
      table: 'system_files',
      action: 'create',
      data: {
        id: uploadedFileId,
        original_filename: 'spec.txt',
        mime_type: 'text/plain',
        size_bytes: '22',
      },
    });

    await aliceWs.close();
    await bobWs.close();
    await botWs.close();
  });

  it('6. enforces instant cutoffs on global/table toggle-off, policy/grant revocation, user suspension, API token revocation, and JWT expiry vs refresh', async () => {
    // Create dedicated test user + API token
    const userRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'cutoff@ws.test', password: 'cutoff-password-123', kind: 'human' });
    const cutoffUserId = readBody<ApiItemResponse<{ id: string }>>(userRes).data.id;

    const polRes = await request(server.app)
      .post('/system/policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'cutoff-tasks-read',
        rules: [
          {
            table: 'tasks',
            action: 'read',
            columns: ['id', 'title', 'is_public'],
          },
          {
            table: 'projects',
            action: 'read',
            columns: ['id', 'name'],
          },
        ],
      });
    const cutoffPolicyId = readBody<ApiItemResponse<{ id: string }>>(polRes).data.id;

    const grantRes = await request(server.app)
      .post('/system/user_policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: cutoffUserId, policy_id: cutoffPolicyId });
    const grantId = readBody<ApiItemResponse<{ id: string }>>(grantRes).data.id;

    const cutoffLogin = await request(server.app)
      .post('/system/login')
      .send({ email: 'cutoff@ws.test', password: 'cutoff-password-123' });
    const cutoffJwt =
      readBody<ApiItemResponse<LoginPayload>>(cutoffLogin).data.access_token;

    // 6a. Table toggle-off (`reason: "table_disabled"`) cuts off only that table
    const ws1 = await WsTestClient.connect(wsUrl);
    ws1.send({ type: 'auth', token: cutoffJwt });
    ws1.send({ type: 'subscribe', id: 's-tasks', table: 'tasks' });
    ws1.send({ type: 'subscribe', id: 's-projects', table: 'projects' });
    await ws1.waitForMessage((m) => m.type === 'auth');
    await ws1.waitForMessage((m) => m.type === 'subscribed' && m.id === 's-tasks');
    await ws1.waitForMessage((m) => m.type === 'subscribed' && m.id === 's-projects');

    await request(server.app)
      .patch('/system/tables?filter={"name":{"_equals":"projects"}}')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ websockets_enabled: false });

    expect(
      await ws1.waitForMessage((m) => m.type === 'unsubscribed' && m.id === 's-projects'),
    ).toEqual({
      type: 'unsubscribed',
      id: 's-projects',
      reason: 'table_disabled',
    });

    // 6b. Global switch off (`PATCH /system/settings` `{ websockets_enabled: false }`) -> `reason: "websockets_disabled"`, preserving `system_tables`
    await request(server.app)
      .patch('/system/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ websockets_enabled: false });

    expect(
      await ws1.waitForMessage((m) => m.type === 'unsubscribed' && m.id === 's-tasks'),
    ).toEqual({
      type: 'unsubscribed',
      id: 's-tasks',
      reason: 'websockets_disabled',
    });

    // Verify `tasks` in `system_tables` STILL has `websockets_enabled: true`!
    const tasksFlagCheck = await request(server.app)
      .get('/system/tables?filter={"name":{"_equals":"tasks"}}')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(
      readBody<ApiListResponse<SystemTableRecord>>(tasksFlagCheck).data[0]
        ?.websockets_enabled,
    ).toBe(true);

    // Re-enable global switch -> client can immediately subscribe to `tasks` again!
    await request(server.app)
      .patch('/system/settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ websockets_enabled: true });

    ws1.send({ type: 'subscribe', id: 's-tasks-2', table: 'tasks' });
    await ws1.waitForMessage((m) => m.type === 'subscribed' && m.id === 's-tasks-2');

    // 6c. Policy / grant revocation (`DELETE /system/user_policies/:id`) -> `reason: "permission_revoked"`
    await request(server.app)
      .delete(`/system/user_policies/${grantId}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(
      await ws1.waitForMessage((m) => m.type === 'unsubscribed' && m.id === 's-tasks-2'),
    ).toEqual({
      type: 'unsubscribed',
      id: 's-tasks-2',
      reason: 'permission_revoked',
    });
    await ws1.close();

    // 6d. API token revocation (`DELETE /system/api_tokens/:id`) -> closes socket with 4401!
    const mintRes = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: cutoffUserId, name: 'revocable-ws-token' });
    const minted = readBody<ApiItemResponse<MintedTokenPayload>>(mintRes).data;

    const apiTokenWs = await WsTestClient.connect(wsUrl);
    apiTokenWs.send({ type: 'auth', token: minted.token });
    await apiTokenWs.waitForMessage((m) => m.type === 'auth');

    const delTokenRes = await request(server.app)
      .delete(`/system/api_tokens/${minted.api_token.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delTokenRes.status).toBe(200);

    const revokedClose = await apiTokenWs.waitForClose();
    expect(revokedClose.code).toBe(WEBSOCKET_CLOSE_UNAUTHORIZED);

    // 6e. Short-TTL JWT expiry vs refresh via `auth`!
    // Re-grant policy so subscription stays active across refresh
    await request(server.app)
      .post('/system/user_policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: cutoffUserId, policy_id: cutoffPolicyId });

    const shortExpiringJwt = signAccessToken(cutoffUserId, JWT_SECRET, 1);
    const expiringWs = await WsTestClient.connect(wsUrl);
    expiringWs.send({ type: 'auth', token: shortExpiringJwt });
    await expiringWs.waitForMessage((m) => m.type === 'auth');

    const expiredMsg = await expiringWs.waitForMessage(
      (m) => m.type === 'error' && m.code === 'UNAUTHORIZED',
      3000,
    );
    expect(expiredMsg).toMatchObject({
      type: 'error',
      code: 'UNAUTHORIZED',
      message: 'Access token expired',
    });
    const expClose = await expiringWs.waitForClose();
    expect(expClose.code).toBe(WEBSOCKET_CLOSE_UNAUTHORIZED);

    // Refreshing via `{ type: "auth", token: freshJwt }` before expiry keeps socket & subscriptions alive!
    const shortRefreshableJwt = signAccessToken(cutoffUserId, JWT_SECRET, 1);
    const refreshedWs = await WsTestClient.connect(wsUrl);
    refreshedWs.send({ type: 'auth', token: shortRefreshableJwt });
    refreshedWs.send({ type: 'subscribe', id: 'keepalive-sub', table: 'tasks' });
    await refreshedWs.waitForMessage((m) => m.type === 'auth');
    await refreshedWs.waitForMessage(
      (m) => m.type === 'subscribed' && m.id === 'keepalive-sub',
    );

    // Refresh after 350ms with a 300s JWT
    await new Promise((r) => setTimeout(r, 350));
    const freshLongJwt = signAccessToken(cutoffUserId, JWT_SECRET, 300);
    refreshedWs.send({ type: 'auth', token: freshLongJwt });
    await refreshedWs.waitForMessage((m) => m.type === 'auth');

    // Wait past original 1s expiry — socket stays open!
    await new Promise((r) => setTimeout(r, 900));
    expect(refreshedWs.closeInfo).toBeNull();

    // 6f. User suspension (`PATCH /system/users/:id` `{ status: "suspended" }`) -> closes socket immediately (`4401`)!
    const suspendRes = await request(server.app)
      .patch(`/system/users/${cutoffUserId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'suspended' });
    expect(suspendRes.status).toBe(200);

    const suspendedClose = await refreshedWs.waitForClose();
    expect(suspendedClose.code).toBe(WEBSOCKET_CLOSE_UNAUTHORIZED);
  });

  it('7. enforces CORS_ORIGINS (403), WEBSOCKETS_MAX_CONNECTIONS (503), WEBSOCKETS_MAX_SUBSCRIPTIONS_PER_CONNECTION (LIMIT_EXCEEDED), MAX_COLUMNS_PER_REQUEST (LIMIT_EXCEEDED), heartbeat dead-peer cleanup, and ENABLE_SYSTEM_TABLES=false (404)', async () => {
    const cappedServer = await createFreebaseServer({
      dbClient: server.dbClient,
      env: {
        DATABASE_URL: pgInstance.connectionString,
        JWT_SECRET,
        CURSOR_SECRET,
        CORS_ORIGINS: 'https://allowed.example.com',
        WEBSOCKETS_MAX_CONNECTIONS: '2',
        WEBSOCKETS_MAX_SUBSCRIPTIONS_PER_CONNECTION: '2',
        MAX_COLUMNS_PER_REQUEST: '2',
        WEBSOCKETS_HEARTBEAT_MS: '80',
        LOG_REQUESTS: 'false',
      },
    });
    const cappedPort = await cappedServer.start(0);
    const cappedWsUrl = `ws://127.0.0.1:${cappedPort}/system/websockets`;

    try {
      // Disallowed Origin -> 403
      const badOriginCode = await WsTestClient.expectUpgradeRejection(cappedWsUrl, {
        Origin: 'https://evil.example.com',
      });
      expect(badOriginCode).toBe(403);

      // Allowed Origin -> connects cleanly
      const c1 = await WsTestClient.connect(cappedWsUrl, {
        Origin: 'https://allowed.example.com',
        Authorization: `Bearer ${adminToken}`,
      });
      const c2 = await WsTestClient.connect(cappedWsUrl, {
        Origin: 'https://allowed.example.com',
        Authorization: `Bearer ${adminToken}`,
      });

      // 3rd connection rejected with 503 (`WEBSOCKETS_MAX_CONNECTIONS=2`)
      const maxConnCode = await WsTestClient.expectUpgradeRejection(cappedWsUrl, {
        Origin: 'https://allowed.example.com',
      });
      expect(maxConnCode).toBe(503);

      // Column cap (`MAX_COLUMNS_PER_REQUEST=2`) rejects explicit & wildcard `columns` exceeding the limit with LIMIT_EXCEEDED
      c1.send({
        type: 'subscribe',
        id: 'col-cap-explicit',
        table: 'tasks',
        columns: ['id', 'title', 'is_public'],
      });
      const explicitColCapErr = await c1.waitForMessage(
        (m) => m.type === 'error' && m.id === 'col-cap-explicit',
      );
      expect(explicitColCapErr.type === 'error' && explicitColCapErr.code).toBe(
        'LIMIT_EXCEEDED',
      );

      c1.send({
        type: 'subscribe',
        id: 'col-cap-wildcard',
        table: 'tasks',
        columns: ['*'],
      });
      const wildcardColCapErr = await c1.waitForMessage(
        (m) => m.type === 'error' && m.id === 'col-cap-wildcard',
      );
      expect(wildcardColCapErr.type === 'error' && wildcardColCapErr.code).toBe(
        'LIMIT_EXCEEDED',
      );

      // Subscription cap (`WEBSOCKETS_MAX_SUBSCRIPTIONS_PER_CONNECTION=2`)
      c1.send({ type: 'subscribe', id: 's1', table: 'tasks' });
      c1.send({ type: 'subscribe', id: 's2', table: 'public_announcements' });
      c1.send({ type: 'subscribe', id: 's3', table: 'system_files' });

      await c1.waitForMessage((m) => m.type === 'subscribed' && m.id === 's1');
      await c1.waitForMessage((m) => m.type === 'subscribed' && m.id === 's2');
      const capErr = await c1.waitForMessage((m) => m.type === 'error' && m.id === 's3');
      expect(capErr.type === 'error' && capErr.code).toBe('LIMIT_EXCEEDED');

      // Closing c2 frees a slot so a new connection succeeds
      await c2.close();
      await new Promise((r) => setTimeout(r, 30));

      // Test dead-peer termination by disabling automatic pong on a raw ws client
      const deadRawWs = new WebSocket(cappedWsUrl, {
        headers: { Origin: 'https://allowed.example.com' },
      });
      // Override ws internal pong responder so server sees a dead peer
      deadRawWs.pong = (() => undefined) as typeof deadRawWs.pong;
      await new Promise<void>((resolve, reject) => {
        deadRawWs.once('open', () => {
          resolve();
        });
        deadRawWs.once('error', reject);
      });

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('Expected dead peer to be terminated by heartbeat'));
        }, 2000);
        deadRawWs.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
      });

      await c1.close();
    } finally {
      await cappedServer.stop();
    }

    // ENABLE_SYSTEM_TABLES=false -> rejects upgrade with 404
    const noSysServer = await createFreebaseServer({
      dbClient: server.dbClient,
      env: {
        DATABASE_URL: pgInstance.connectionString,
        JWT_SECRET,
        CURSOR_SECRET,
        ENABLE_SYSTEM_TABLES: 'false',
        LOG_REQUESTS: 'false',
      },
    });
    const noSysPort = await noSysServer.start(0);
    try {
      const noSysCode = await WsTestClient.expectUpgradeRejection(
        `ws://127.0.0.1:${noSysPort}/system/websockets`,
      );
      expect(noSysCode).toBe(404);
    } finally {
      await noSysServer.stop();
    }
  });

  it('8. guarantees zero leaked events on rolled-back batches, emits composite PKs on M2M join-table deletes, and revokes subscriptions on re-auth user switch, column removal, or admin demotion', async () => {
    // 8a. Rolled-back /system/batch emits ZERO WebSocket events from earlier steps in the transaction
    const adminWs = await WsTestClient.connect(wsUrl, {
      Authorization: `Bearer ${adminToken}`,
    });
    adminWs.send({ type: 'subscribe', id: 'rb-check', table: 'public_announcements' });
    await adminWs.waitForMessage((m) => m.type === 'subscribed' && m.id === 'rb-check');

    const failedBatch = await request(server.app)
      .post('/system/batch')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        operations: [
          {
            action: 'create',
            table: 'public_announcements',
            data: { headline: 'Should Roll Back Completely' },
          },
          {
            action: 'create',
            table: 'public_announcements',
            data: { non_existent_column: 'boom' },
          },
        ],
      });
    expect(failedBatch.status).toBe(400);
    await adminWs.assertNoEventWithin(120);

    // 8b. Composite primary key on M2M join table emits all PK columns on delete
    const tagsRes = await request(server.app)
      .post('/system/schema/tables')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'tags',
        primaryKey: 'bigint',
        timestamps: false,
        columns: [{ name: 'label', type: 'text', nullable: false }],
      });
    expect(tagsRes.status).toBe(201);

    const m2mRes = await request(server.app)
      .post('/system/schema/relationships')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        kind: 'many-to-many',
        sourceTable: 'tasks',
        targetTable: 'tags',
        junctionTable: 'task_tags',
      });
    expect(m2mRes.status).toBe(201);

    await request(server.app)
      .patch('/system/tables?filter={"name":{"_equals":"task_tags"}}')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ websockets_enabled: true });

    adminWs.send({ type: 'subscribe', id: 'junc-sub', table: 'task_tags' });
    await adminWs.waitForMessage((m) => m.type === 'subscribed' && m.id === 'junc-sub');

    const tagCreate = await request(server.app)
      .post('/tags')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ label: 'urgent' });
    const tagId = readBody<ApiItemResponse<{ id: string }>>(tagCreate).data.id;

    const tasksList = await request(server.app)
      .get('/tasks?limit=1')
      .set('Authorization', `Bearer ${adminToken}`);
    const existingTaskId =
      readBody<ApiListResponse<{ id: string }>>(tasksList).data[0]?.id ?? '';

    const linkCreate = await request(server.app)
      .post('/task_tags')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ task_id: existingTaskId, tag_id: tagId });
    expect(linkCreate.status).toBe(201);

    expect(
      await adminWs.waitForMessage((m) => m.type === 'event' && m.id === 'junc-sub'),
    ).toEqual({
      type: 'event',
      id: 'junc-sub',
      table: 'task_tags',
      action: 'create',
      data: { task_id: existingTaskId, tag_id: tagId },
    });

    const unlinkRes = await request(server.app)
      .delete(
        `/task_tags?filter=${encodeURIComponent(
          JSON.stringify({
            _and: [
              { task_id: { _equals: existingTaskId } },
              { tag_id: { _equals: tagId } },
            ],
          }),
        )}`,
      )
      .set('Authorization', `Bearer ${adminToken}`);
    expect(unlinkRes.status).toBe(200);

    expect(
      await adminWs.waitForMessage((m) => m.type === 'event' && m.id === 'junc-sub'),
    ).toEqual({
      type: 'event',
      id: 'junc-sub',
      table: 'task_tags',
      action: 'delete',
      data: { task_id: existingTaskId, tag_id: tagId },
    });
    await adminWs.close();

    // 8c. Re-authenticating an open socket as a less-privileged user drops unauthorized subscriptions while keeping permitted ones
    const viewerLogin = await request(server.app)
      .post('/system/login')
      .send({ email: 'viewer@ws.test', password: 'viewer-password-123' });
    const viewerJwt =
      readBody<ApiItemResponse<LoginPayload>>(viewerLogin).data.access_token;

    const switchWs = await WsTestClient.connect(wsUrl, {
      Authorization: `Bearer ${adminToken}`,
    });
    switchWs.send({ type: 'subscribe', id: 'priv-sub', table: 'private_secrets' });
    switchWs.send({ type: 'subscribe', id: 'pub-sub', table: 'public_announcements' });
    await switchWs.waitForMessage((m) => m.type === 'subscribed' && m.id === 'priv-sub');
    await switchWs.waitForMessage((m) => m.type === 'subscribed' && m.id === 'pub-sub');

    switchWs.send({ type: 'auth', token: viewerJwt });
    expect(
      await switchWs.waitForMessage(
        (m) => m.type === 'unsubscribed' && m.id === 'priv-sub',
      ),
    ).toEqual({
      type: 'unsubscribed',
      id: 'priv-sub',
      reason: 'permission_revoked',
    });
    await switchWs.waitForMessage((m) => m.type === 'auth');

    // `pub-sub` (permitted via `"public"` role) stays alive!
    await request(server.app)
      .post('/public_announcements')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ headline: 'Still Subscribed After Re-Auth' });
    expect(
      await switchWs.waitForMessage((m) => m.type === 'event' && m.id === 'pub-sub'),
    ).toMatchObject({
      type: 'event',
      id: 'pub-sub',
      action: 'create',
      data: { headline: 'Still Subscribed After Re-Auth' },
    });
    await switchWs.close();

    // 8d. Narrowing policy `columns` so a subscribed column/filter column is no longer readable, OR demoting `is_admin: false`, revokes immediately
    const tempAdminRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'tempadmin@ws.test',
        password: 'temp-admin-password-123',
        kind: 'human',
        is_admin: true,
      });
    const tempAdminId = readBody<ApiItemResponse<{ id: string }>>(tempAdminRes).data.id;

    const tempAdminLogin = await request(server.app)
      .post('/system/login')
      .send({ email: 'tempadmin@ws.test', password: 'temp-admin-password-123' });
    const tempAdminJwt =
      readBody<ApiItemResponse<LoginPayload>>(tempAdminLogin).data.access_token;

    const demoteWs = await WsTestClient.connect(wsUrl, {
      Authorization: `Bearer ${tempAdminJwt}`,
    });
    demoteWs.send({ type: 'subscribe', id: 'admin-only-sub', table: 'private_secrets' });
    await demoteWs.waitForMessage(
      (m) => m.type === 'subscribed' && m.id === 'admin-only-sub',
    );

    const demoteRes = await request(server.app)
      .patch(`/system/users/${tempAdminId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ is_admin: false });
    expect(demoteRes.status).toBe(200);

    expect(
      await demoteWs.waitForMessage(
        (m) => m.type === 'unsubscribed' && m.id === 'admin-only-sub',
      ),
    ).toEqual({
      type: 'unsubscribed',
      id: 'admin-only-sub',
      reason: 'permission_revoked',
    });

    // Grant tempadmin read on `tasks` (`id`, `title`, `is_public`), subscribe filtering on `is_public`, then remove `is_public` from policy `columns`
    const colPolRes = await request(server.app)
      .post('/system/policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'temp-col-policy',
        rules: [
          { table: 'tasks', action: 'read', columns: ['id', 'title', 'is_public'] },
        ],
      });
    const colPolId = readBody<ApiItemResponse<{ id: string }>>(colPolRes).data.id;

    await request(server.app)
      .post('/system/user_policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: tempAdminId, policy_id: colPolId });

    demoteWs.send({
      type: 'subscribe',
      id: 'col-filter-sub',
      table: 'tasks',
      filter: { is_public: { _equals: true } },
    });
    await demoteWs.waitForMessage(
      (m) => m.type === 'subscribed' && m.id === 'col-filter-sub',
    );

    await request(server.app)
      .patch(`/system/policies/${colPolId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        rules: [{ table: 'tasks', action: 'read', columns: ['id', 'title'] }],
      });

    expect(
      await demoteWs.waitForMessage(
        (m) => m.type === 'unsubscribed' && m.id === 'col-filter-sub',
      ),
    ).toEqual({
      type: 'unsubscribed',
      id: 'col-filter-sub',
      reason: 'permission_revoked',
    });

    await demoteWs.close();
  });
});
