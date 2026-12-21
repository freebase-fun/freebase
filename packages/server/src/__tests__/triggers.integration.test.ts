import { createHash, createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { startTestPostgres, type TestPostgresInstance } from '@freebase-fun/test-harness';
import {
  createFreebaseServer,
  MAX_UPSTREAM_RESPONSE_BYTES,
  signAccessToken,
  verifySignedWebhookSignature,
  type FreebaseServerInstance,
  type EmailMessage,
  type Mailer,
  type ManagedSchemaSnapshot,
  type OutboundTriggerEnvelope,
  type PingTriggerResult,
  type SystemJobAttemptRow,
  type SystemJobRow,
  type TriggerHealthStats,
  type WebSocketServerMessage,
} from '../index.js';
import { bootstrapSystemTables } from '../system-access/system-tables.js';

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

interface JsonRpcSuccessEnvelope<T = Record<string, unknown>> {
  jsonrpc: '2.0';
  id: string | number | null;
  result: T;
  error?: undefined;
}

interface JsonRpcErrorEnvelope {
  jsonrpc: '2.0';
  id: string | number | null;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
  result?: undefined;
}

type JsonRpcEnvelope<T = Record<string, unknown>> =
  JsonRpcSuccessEnvelope<T> | JsonRpcErrorEnvelope;

interface McpToolListingResult {
  tools: Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }>;
}

interface McpToolCallEnvelopeResult {
  content: Array<{
    type: 'text';
    text: string;
  }>;
  isError?: boolean;
}

interface CapturedWebhookRequest {
  path: string;
  method: string;
  headers: Record<string, string>;
  rawBody: string;
  envelope: OutboundTriggerEnvelope;
}

interface CustomRouteResponse {
  status: number;
  body?: unknown;
}

type CustomWebhookHandler = (
  captured: CapturedWebhookRequest,
  req: http.IncomingMessage,
) => Promise<CustomRouteResponse> | CustomRouteResponse;

function readBody<T>(res: { body: T }): T {
  return res.body;
}

function readRecordField(envelope: OutboundTriggerEnvelope, key: string): unknown {
  const rec = envelope.data.record;
  if (typeof rec === 'object' && rec !== null && !Array.isArray(rec)) {
    return (rec as Record<string, unknown>)[key];
  }
  return undefined;
}

function parseToolText<T = Record<string, unknown>>(
  envelope: JsonRpcEnvelope<McpToolCallEnvelopeResult>,
  _typeHint?: T,
): { isError: boolean; data: T } {
  if ('error' in envelope && envelope.error !== undefined) {
    throw new Error(
      `Expected JSON-RPC tool result, received protocol error ${envelope.error.code}: ${envelope.error.message}`,
    );
  }
  const firstText = envelope.result.content[0]?.text ?? '{}';
  return {
    isError: envelope.result.isError === true,
    data: JSON.parse(firstText) as T,
  };
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

class LocalWebhookReceiver {
  public readonly deliveries: CapturedWebhookRequest[] = [];
  private server: http.Server | null = null;
  private baseUrl = '';
  private readonly handlers = new Map<string, CustomWebhookHandler>();
  private readonly waiters: Array<{
    predicate: (req: CapturedWebhookRequest) => boolean;
    resolve: (req: CapturedWebhookRequest) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  public async start(): Promise<string> {
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer | string) => {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
      });
      req.on('end', () => {
        void this.handleIncoming(req, res, Buffer.concat(chunks).toString('utf8'));
      });
    });

    await new Promise<void>((resolve, reject) => {
      srv.listen(0, '127.0.0.1', () => {
        resolve();
      });
      srv.once('error', reject);
    });

    this.server = srv;
    const addr = srv.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${addr.port}`;
    return this.baseUrl;
  }

  public url(routePath: string): string {
    const normalized = routePath.startsWith('/') ? routePath : `/${routePath}`;
    return `${this.baseUrl}${normalized}`;
  }

  public setHandler(routePath: string, handler: CustomWebhookHandler): void {
    const normalized = routePath.startsWith('/') ? routePath : `/${routePath}`;
    this.handlers.set(normalized, handler);
  }

  public deliveriesForPath(routePath: string): CapturedWebhookRequest[] {
    const normalized = routePath.startsWith('/') ? routePath : `/${routePath}`;
    return this.deliveries.filter((d) => d.path === normalized);
  }

  public waitForDelivery(
    predicate: (req: CapturedWebhookRequest) => boolean,
    timeoutMs = 5000,
  ): Promise<CapturedWebhookRequest> {
    const existing = this.deliveries.find(predicate);
    if (existing) {
      return Promise.resolve(existing);
    }

    return new Promise<CapturedWebhookRequest>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx !== -1) {
          this.waiters.splice(idx, 1);
        }
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for webhook delivery`));
      }, timeoutMs);

      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  public async stop(): Promise<void> {
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Webhook receiver stopped'));
    }
    if (!this.server) {
      return;
    }
    const srv = this.server;
    this.server = null;
    await new Promise<void>((resolve) => {
      srv.close(() => {
        resolve();
      });
    });
  }

  private async handleIncoming(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rawBody: string,
  ): Promise<void> {
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const headers: Record<string, string> = {};
    for (const [key, val] of Object.entries(req.headers)) {
      if (typeof val === 'string') {
        headers[key.toLowerCase()] = val;
      } else if (Array.isArray(val) && val[0] !== undefined) {
        headers[key.toLowerCase()] = val.join(', ');
      }
    }

    const envelope = JSON.parse(rawBody) as OutboundTriggerEnvelope;
    const captured: CapturedWebhookRequest = {
      path: parsedUrl.pathname,
      method: req.method ?? 'POST',
      headers,
      rawBody,
      envelope,
    };

    const customHandler = this.handlers.get(parsedUrl.pathname);
    let outcome: CustomRouteResponse = { status: 200, body: { ok: true } };

    if (customHandler) {
      try {
        outcome = await customHandler(captured, req);
      } catch (err) {
        outcome = {
          status: 500,
          body: {
            error: err instanceof Error ? err.message : 'Receiver handler failed',
          },
        };
      }
    }

    this.deliveries.push(captured);
    for (let i = this.waiters.length - 1; i >= 0; i -= 1) {
      const waiter = this.waiters[i];
      if (waiter && waiter.predicate(captured)) {
        this.waiters.splice(i, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(captured);
      }
    }

    if (!res.writableEnded && !res.destroyed) {
      const responseJson = outcome.body === undefined ? '' : JSON.stringify(outcome.body);
      res.writeHead(outcome.status, {
        'Content-Type': 'application/json',
      });
      res.end(responseJson);
    }
  }
}

describe('Triggers & Automations Real-Postgres Integration Suite', () => {
  let pg: TestPostgresInstance | undefined;
  let server: FreebaseServerInstance;
  let receiver: LocalWebhookReceiver | undefined;
  let tempStorageDir = '';

  const bootWarnings: string[] = [];
  const sentEmails: EmailMessage[] = [];

  let adminAccessToken = '';
  let adminUserId = '';

  let humanUserId = '';
  let humanAccessToken = '';

  let aiBotUserId = '';
  let aiBotApiToken = '';

  let adminAiUserId = '';
  let adminAiApiToken = '';

  const ADMIN_EMAIL = 'triggers-admin@example.com';
  const ADMIN_PASSWORD = 'TriggersAdminPassword!123';
  const HUMAN_EMAIL = 'triggers-member@example.com';
  const HUMAN_PASSWORD = 'TriggersMemberPassword!123';
  const SIGNING_SECRET = 'whsec_integration_signing_secret_2026';

  function receiverUrl(routePath: string): string {
    if (!receiver) {
      throw new Error('Webhook receiver is not started');
    }
    return receiver.url(routePath);
  }

  function getReceiver(): LocalWebhookReceiver {
    if (!receiver) {
      throw new Error('Webhook receiver is not started');
    }
    return receiver;
  }

  async function runServerTickNow(
    now?: Date,
    targetServer: FreebaseServerInstance = server,
  ): Promise<void> {
    if (!targetServer.triggerService) {
      throw new Error('Expected triggerService to be initialized');
    }
    await targetServer.triggerService.runTickNow(now);
  }

  async function waitForJobStatus(
    jobId: string,
    expectedStatus: 'pending' | 'running' | 'completed' | 'failed',
    timeoutMs = 5000,
  ): Promise<SystemJobRow> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const res = await request(server.app)
        .get(`/system/jobs/${jobId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`);
      if (res.status === 200) {
        const job = readBody<ApiItemResponse<SystemJobRow>>(res).data;
        if (job.status === expectedStatus) {
          return job;
        }
      }
      await waitMs(25);
    }
    throw new Error(
      `Timed out waiting for job ${jobId} to reach status "${expectedStatus}"`,
    );
  }

  beforeAll(async () => {
    const startedPg = await startTestPostgres();
    pg = startedPg;
    tempStorageDir = await mkdtemp(path.join(os.tmpdir(), 'freebase-triggers-int-'));
    const startedReceiver = new LocalWebhookReceiver();
    await startedReceiver.start();
    receiver = startedReceiver;

    const testMailer: Mailer = {
      sentMessages: sentEmails,
      send(msg: EmailMessage): Promise<void> {
        sentEmails.push(msg);
        return Promise.resolve();
      },
    };

    server = await createFreebaseServer({
      config: {
        databaseUrl: startedPg.connectionString,
        jwtSecret: 'triggers-integration-jwt-secret-key-32chars!!',
        cursorSecret: 'triggers-integration-cursor-secret-32chars!!',
        enableSystemTables: true,
        bootstrapOpenAccess: false,
        adminEmail: ADMIN_EMAIL,
        adminPassword: ADMIN_PASSWORD,
        storageDriver: 'local',
        storageLocalDir: tempStorageDir,
        triggersWorkerEnabled: true,
        triggersPollIntervalMs: 250,
        triggersStaleLockMs: 5000,
        triggersMaxChainDepth: 3,
        triggersAllowPrivateTargets: true,
        logRequests: false,
      },
      mailer: testMailer,
      onWarning: (msg) => {
        bootWarnings.push(msg);
      },
    });

    await server.start(0);

    // Sign in seeded admin
    const adminLoginRes = await request(server.app)
      .post('/system/login')
      .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })
      .expect(200);
    const adminLogin = readBody<ApiItemResponse<LoginPayload>>(adminLoginRes).data;
    adminAccessToken = adminLogin.access_token;
    adminUserId = adminLogin.user.id;

    // Create user tables: orders, projects, and tasks (with FK tasks.project_id -> projects.id)
    await request(server.app)
      .post('/system/schema/tables')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        name: 'orders',
        primaryKey: 'bigint',
        timestamps: true,
        columns: [
          { name: 'title', type: 'text', nullable: false },
          { name: 'status', type: 'text', nullable: false, defaultValue: 'pending' },
          { name: 'notes', type: 'text', nullable: true },
          { name: 'amount', type: 'integer', nullable: false, defaultValue: 0 },
        ],
      })
      .expect(201);

    await request(server.app)
      .post('/system/schema/tables')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        name: 'projects',
        primaryKey: 'bigint',
        timestamps: false,
        columns: [
          { name: 'name', type: 'text', nullable: false },
          { name: 'is_public', type: 'boolean', nullable: false, defaultValue: true },
        ],
      })
      .expect(201);

    await request(server.app)
      .post('/system/schema/tables')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        name: 'tasks',
        primaryKey: 'bigint',
        timestamps: false,
        columns: [
          {
            name: 'project_id',
            type: 'bigint',
            nullable: false,
            references: { table: 'projects', column: 'id', onDelete: 'cascade' },
          },
          { name: 'title', type: 'text', nullable: false },
          { name: 'status', type: 'text', nullable: false, defaultValue: 'open' },
          { name: 'notes', type: 'text', nullable: true },
          { name: 'internal_estimate', type: 'integer', nullable: true },
          { name: 'secret_audit_code', type: 'text', nullable: true },
          { name: 'owner_id', type: 'uuid', nullable: true },
        ],
      })
      .expect(201);

    // Create non-admin human user
    const humanRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        email: HUMAN_EMAIL,
        password: HUMAN_PASSWORD,
        kind: 'human',
        is_admin: false,
        status: 'active',
      })
      .expect(201);
    humanUserId = readBody<ApiItemResponse<{ id: string }>>(humanRes).data.id;

    const humanLoginRes = await request(server.app)
      .post('/system/login')
      .send({ email: HUMAN_EMAIL, password: HUMAN_PASSWORD })
      .expect(200);
    humanAccessToken =
      readBody<ApiItemResponse<LoginPayload>>(humanLoginRes).data.access_token;

    // Create non-admin AI bot user + API token
    const aiUserRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        email: 'triggers-ai-bot@example.com',
        kind: 'ai',
        is_admin: false,
        status: 'active',
      })
      .expect(201);
    aiBotUserId = readBody<ApiItemResponse<{ id: string }>>(aiUserRes).data.id;

    const aiMintRes = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        user_id: aiBotUserId,
        name: 'ai-bot-token',
      })
      .expect(201);
    aiBotApiToken = readBody<ApiItemResponse<MintedTokenPayload>>(aiMintRes).data.token;

    // Create admin AI user + API token (for MCP list_tables inspection of system_triggers)
    const adminAiRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        email: 'triggers-admin-ai@example.com',
        kind: 'ai',
        is_admin: true,
        status: 'active',
      })
      .expect(201);
    adminAiUserId = readBody<ApiItemResponse<{ id: string }>>(adminAiRes).data.id;

    const adminAiMintRes = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        user_id: adminAiUserId,
        name: 'admin-ai-token',
      })
      .expect(201);
    adminAiApiToken =
      readBody<ApiItemResponse<MintedTokenPayload>>(adminAiMintRes).data.token;
  }, 60_000);

  afterAll(async () => {
    await (server as FreebaseServerInstance | undefined)?.stop();
    await (receiver as { stop: () => Promise<void> } | undefined)?.stop();
    await pg?.stop();
    if (tempStorageDir) {
      await rm(tempStorageDir, { recursive: true, force: true });
    }
  }, 30_000);

  describe('1. Bootstrap, Schema, Secret Concealment & Validation', () => {
    it('boots with zero MISSING_FK_INDEX warnings across all system_triggers and system_jobs foreign keys', () => {
      expect(bootWarnings).toEqual([]);
      expect(server.getSchemaRegistry().warnings).toEqual([]);
    });

    it('conceals signing_secret, webhook_secret_hash, and webhook_secret across CRUD, /system/schema, OpenAPI responses, and MCP list_tables', async () => {
      const plainWebhookSecret = 'incoming_endpoint_secret_abc12345';
      const createRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Secret Concealment Endpoint',
          slug: 'secret-concealment-check',
          kind: 'endpoint',
          endpoint_auth: 'secret',
          endpoint_mode: 'sync',
          webhook_secret: plainWebhookSecret,
          run_as: 'none',
          target_url: receiverUrl('/hooks/concealment'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);

      const created = readBody<ApiItemResponse>(createRes).data;
      const triggerId = String(created.id);
      expect(created.token_ttl_seconds).toBe(600);
      expect(created).not.toHaveProperty('signing_secret');
      expect(created).not.toHaveProperty('webhook_secret_hash');
      expect(created).not.toHaveProperty('webhook_secret');

      // Verify Postgres stored SHA-256 hash of webhook_secret (never plaintext) and signing_secret
      const dbRowRes = await sql<{
        signing_secret: string;
        webhook_secret_hash: string | null;
      }>`
        SELECT signing_secret, webhook_secret_hash
        FROM system_triggers
        WHERE id = ${triggerId}::uuid
      `.execute(server.dbClient.db);
      expect(dbRowRes.rows[0]?.signing_secret).toBe(SIGNING_SECRET);
      expect(dbRowRes.rows[0]?.webhook_secret_hash).toBe(
        createHash('sha256').update(plainWebhookSecret, 'utf8').digest('hex'),
      );

      // GET list & GET by ID conceal secrets
      const listRes = await request(server.app)
        .get('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      const listed = readBody<ApiListResponse>(listRes).data;
      const matching = listed.find((row) => row.id === triggerId);
      expect(matching).toBeDefined();
      expect(matching).not.toHaveProperty('signing_secret');
      expect(matching).not.toHaveProperty('webhook_secret_hash');
      expect(matching).not.toHaveProperty('webhook_secret');

      const getRes = await request(server.app)
        .get(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      const fetched = readBody<ApiItemResponse>(getRes).data;
      expect(fetched).not.toHaveProperty('signing_secret');
      expect(fetched).not.toHaveProperty('webhook_secret_hash');
      expect(fetched).not.toHaveProperty('webhook_secret');

      // PATCH conceals secrets
      const patchRes = await request(server.app)
        .patch(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ name: 'Secret Concealment Endpoint Updated' })
        .expect(200);
      const patched = readBody<ApiItemResponse>(patchRes).data;
      expect(patched.name).toBe('Secret Concealment Endpoint Updated');
      expect(patched).not.toHaveProperty('signing_secret');
      expect(patched).not.toHaveProperty('webhook_secret_hash');
      expect(patched).not.toHaveProperty('webhook_secret');

      // Filtering on signing_secret or webhook_secret_hash is rejected
      await request(server.app)
        .get('/system/triggers')
        .query({
          filter: JSON.stringify({ signing_secret: { _contains: 'whsec' } }),
        })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(400);

      // GET /system/schema conceals secret columns
      const schemaRes = await request(server.app)
        .get('/system/schema')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      const snapshot = readBody<ApiItemResponse<ManagedSchemaSnapshot>>(schemaRes).data;
      const triggersTableMeta = snapshot.tables.find((t) => t.name === 'system_triggers');
      expect(triggersTableMeta).toBeDefined();
      const schemaColNames = (triggersTableMeta?.columns ?? []).map((c) => c.name);
      expect(schemaColNames).not.toContain('signing_secret');
      expect(schemaColNames).not.toContain('webhook_secret_hash');
      expect(schemaColNames).not.toContain('webhook_secret');

      // GET /system/openapi.json conceals secrets on Row schema while exposing signing_secret & webhook_secret on WriteInput/UpdateInput
      const openApiRes = await request(server.app)
        .get('/system/openapi.json')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      const openApiDoc = readBody<{
        components: {
          schemas: Record<
            string,
            { properties?: Record<string, unknown>; required?: string[] }
          >;
        };
      }>(openApiRes);
      const rowProps = openApiDoc.components.schemas.SystemTriggersRow?.properties ?? {};
      const writeProps =
        openApiDoc.components.schemas.SystemTriggersWriteInput?.properties ?? {};
      const updateProps =
        openApiDoc.components.schemas.SystemTriggersUpdateInput?.properties ?? {};

      expect(rowProps).not.toHaveProperty('signing_secret');
      expect(rowProps).not.toHaveProperty('webhook_secret_hash');
      expect(rowProps).not.toHaveProperty('webhook_secret');

      expect(writeProps).toHaveProperty('signing_secret');
      expect(writeProps).toHaveProperty('webhook_secret');
      expect(writeProps).not.toHaveProperty('webhook_secret_hash');
      expect(writeProps).not.toHaveProperty('last_scheduled_at');
      expect(writeProps).not.toHaveProperty('created_at');

      expect(updateProps).toHaveProperty('signing_secret');
      expect(updateProps).toHaveProperty('webhook_secret');
      expect(updateProps).not.toHaveProperty('webhook_secret_hash');
      expect(updateProps).not.toHaveProperty('last_scheduled_at');
      expect(updateProps).not.toHaveProperty('created_at');

      // MCP list_tables conceals secrets from readableColumns while exposing signing_secret & webhook_secret in writableColumns
      const mcpRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${adminAiApiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'list_tables',
            arguments: { includeSystemTables: true },
          },
        })
        .expect(200);

      const mcpParsed = parseToolText<{
        tables: Array<{
          name: string;
          readableColumns: Array<{ name: string }>;
          writableColumns: string[];
        }>;
      }>(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(mcpRes));
      expect(mcpParsed.isError).toBe(false);
      const mcpTriggers = mcpParsed.data.tables.find((t) => t.name === 'system_triggers');
      expect(mcpTriggers).toBeDefined();
      const mcpReadableNames = (mcpTriggers?.readableColumns ?? []).map((c) => c.name);
      expect(mcpReadableNames).not.toContain('signing_secret');
      expect(mcpReadableNames).not.toContain('webhook_secret_hash');
      expect(mcpReadableNames).not.toContain('webhook_secret');
      expect(mcpTriggers?.writableColumns).toContain('signing_secret');
      expect(mcpTriggers?.writableColumns).toContain('webhook_secret');
      expect(mcpTriggers?.writableColumns).not.toContain('webhook_secret_hash');

      // Clean up test trigger
      await request(server.app)
        .delete(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });

    it('rejects invalid trigger configurations and immutable column mutations with 422 VALIDATION_ERROR', async () => {
      // Create a suspended user to test inactive run_as_user_id
      const suspendedUserRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: 'suspended-bot@example.com',
          kind: 'ai',
          is_admin: false,
          status: 'suspended',
        })
        .expect(201);
      const suspendedUserId =
        readBody<ApiItemResponse<{ id: string }>>(suspendedUserRes).data.id;

      const invalidCreatePayloads: Array<{
        label: string;
        body: Record<string, unknown>;
      }> = [
        {
          label: 'UUID slug',
          body: {
            name: 'Invalid UUID Slug',
            slug: '550e8400-e29b-41d4-a716-446655440000',
            kind: 'endpoint',
            endpoint_auth: 'public',
            run_as: 'none',
            target_url: receiverUrl('/hooks/invalid'),
            signing_secret: SIGNING_SECRET,
          },
        },
        {
          label: 'uppercase slug',
          body: {
            name: 'Invalid Uppercase Slug',
            slug: 'Invalid-Upper-Slug',
            kind: 'endpoint',
            endpoint_auth: 'public',
            run_as: 'none',
            target_url: receiverUrl('/hooks/invalid'),
            signing_secret: SIGNING_SECRET,
          },
        },
        {
          label: 'invalid cron expression',
          body: {
            name: 'Invalid Cron',
            kind: 'schedule',
            cron: '99 25 * * *',
            run_as: 'none',
            target_url: receiverUrl('/hooks/invalid'),
            signing_secret: SIGNING_SECRET,
          },
        },
        {
          label: 'schedule with run_as=actor',
          body: {
            name: 'Schedule Actor Invalid',
            kind: 'schedule',
            cron: '0 2 * * *',
            run_as: 'actor',
            target_url: receiverUrl('/hooks/invalid'),
            signing_secret: SIGNING_SECRET,
          },
        },
        {
          label: 'endpoint_auth=secret missing webhook_secret',
          body: {
            name: 'Secret Endpoint Missing Secret',
            kind: 'endpoint',
            endpoint_auth: 'secret',
            run_as: 'none',
            target_url: receiverUrl('/hooks/invalid'),
            signing_secret: SIGNING_SECRET,
          },
        },
        {
          label: 'data trigger with malformed filter operator',
          body: {
            name: 'Data Bad Filter Op',
            kind: 'data',
            table_name: 'orders',
            actions: ['create'],
            filter: { status: { _notARealOperator: 'paid' } },
            run_as: 'none',
            target_url: receiverUrl('/hooks/invalid'),
            signing_secret: SIGNING_SECRET,
          },
        },
        {
          label: 'data trigger with filter referencing unknown column',
          body: {
            name: 'Data Unknown Filter Column',
            kind: 'data',
            table_name: 'orders',
            actions: ['create'],
            filter: { imaginary_column: { _equals: 'paid' } },
            run_as: 'none',
            target_url: receiverUrl('/hooks/invalid'),
            signing_secret: SIGNING_SECRET,
          },
        },
        {
          label: 'data trigger with unknown watch_columns',
          body: {
            name: 'Data Unknown Watch Column',
            kind: 'data',
            table_name: 'orders',
            actions: ['update'],
            watch_columns: ['status', 'does_not_exist'],
            run_as: 'none',
            target_url: receiverUrl('/hooks/invalid'),
            signing_secret: SIGNING_SECRET,
          },
        },
        {
          label: 'inactive (suspended) run_as_user_id',
          body: {
            name: 'Inactive Bot Trigger',
            kind: 'data',
            table_name: 'orders',
            actions: ['create'],
            run_as: 'user',
            run_as_user_id: suspendedUserId,
            target_url: receiverUrl('/hooks/invalid'),
            signing_secret: SIGNING_SECRET,
          },
        },
        {
          label: 'immutable last_scheduled_at on create',
          body: {
            name: 'Spoofed Schedule Timestamp',
            kind: 'schedule',
            cron: '0 2 * * *',
            run_as: 'none',
            last_scheduled_at: '2030-01-01T00:00:00.000Z',
            target_url: receiverUrl('/hooks/invalid'),
            signing_secret: SIGNING_SECRET,
          },
        },
        {
          label: 'immutable created_at on create',
          body: {
            name: 'Spoofed Created Timestamp',
            kind: 'schedule',
            cron: '0 2 * * *',
            run_as: 'none',
            created_at: '2020-01-01T00:00:00.000Z',
            target_url: receiverUrl('/hooks/invalid'),
            signing_secret: SIGNING_SECRET,
          },
        },
        {
          label: 'token_ttl_seconds below minimum (5)',
          body: {
            name: 'Too Short Token TTL',
            kind: 'endpoint',
            endpoint_auth: 'public',
            run_as: 'none',
            token_ttl_seconds: 5,
            target_url: receiverUrl('/hooks/invalid'),
            signing_secret: SIGNING_SECRET,
          },
        },
        {
          label: 'token_ttl_seconds above maximum (90000)',
          body: {
            name: 'Too Long Token TTL',
            kind: 'endpoint',
            endpoint_auth: 'public',
            run_as: 'none',
            token_ttl_seconds: 90000,
            target_url: receiverUrl('/hooks/invalid'),
            signing_secret: SIGNING_SECRET,
          },
        },
      ];

      for (const testCase of invalidCreatePayloads) {
        const res = await request(server.app)
          .post('/system/triggers')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send(testCase.body);
        expect(res.status, testCase.label).toBe(422);
        expect(readBody<ApiErrorResponse>(res).error.code, testCase.label).toBe(
          'VALIDATION_ERROR',
        );
      }

      // Create a valid trigger and verify mutating immutable columns (last_scheduled_at, created_at) rejects with 422
      const validRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Immutable Check Trigger',
          kind: 'schedule',
          cron: '0 3 * * *',
          run_as: 'none',
          target_url: receiverUrl('/hooks/immutable-check'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const validId = readBody<ApiItemResponse<{ id: string }>>(validRes).data.id;

      for (const immutablePatch of [
        { last_scheduled_at: '2026-12-01T03:00:00.000Z' },
        { created_at: '2025-01-01T00:00:00.000Z' },
        { webhook_secret_hash: 'deadbeef' },
        { token_ttl_seconds: 5 },
        { token_ttl_seconds: 90000 },
      ]) {
        const mutRes = await request(server.app)
          .patch(`/system/triggers/${validId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send(immutablePatch)
          .expect(422);
        expect(readBody<ApiErrorResponse>(mutRes).error.code).toBe('VALIDATION_ERROR');
      }

      // Switching an endpoint trigger to endpoint_auth='secret' via PATCH without webhook_secret rejects with 422
      const pubSwitchRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Switch To Secret Check',
          kind: 'endpoint',
          endpoint_auth: 'public',
          run_as: 'none',
          target_url: receiverUrl('/hooks/switch-secret'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const pubSwitchId = readBody<ApiItemResponse<{ id: string }>>(pubSwitchRes).data.id;

      await request(server.app)
        .patch(`/system/triggers/${pubSwitchId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ endpoint_auth: 'secret' })
        .expect(422);

      await request(server.app)
        .delete('/system/triggers')
        .query({ filter: JSON.stringify({ id: { _in: [validId, pubSwitchId] } }) })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });

    it('supports bulk PATCH /system/triggers?filter=... (400 if filter omitted) and conceals /system/triggers and /system/jobs as 404 for non-admins', async () => {
      const t1Res = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'bulk-toggle-1',
          kind: 'endpoint',
          endpoint_auth: 'public',
          run_as: 'none',
          target_url: receiverUrl('/hooks/bulk-1'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const t2Res = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'bulk-toggle-2',
          kind: 'endpoint',
          endpoint_auth: 'public',
          run_as: 'none',
          target_url: receiverUrl('/hooks/bulk-2'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);

      const t1Id = readBody<ApiItemResponse<{ id: string }>>(t1Res).data.id;
      const t2Id = readBody<ApiItemResponse<{ id: string }>>(t2Res).data.id;

      // Omitting filter on bulk PATCH returns 400 BAD_REQUEST
      const missingFilterRes = await request(server.app)
        .patch('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ enabled: false })
        .expect(400);
      expect(readBody<ApiErrorResponse>(missingFilterRes).error.code).toBe('BAD_REQUEST');

      // Bulk disable matching triggers
      const bulkDisableRes = await request(server.app)
        .patch('/system/triggers')
        .query({
          filter: JSON.stringify({ name: { _startsWith: 'bulk-toggle-' } }),
        })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ enabled: false })
        .expect(200);

      const disabledRows =
        readBody<ApiListResponse<{ id: string; enabled: boolean }>>(bulkDisableRes).data;
      expect(disabledRows).toHaveLength(2);
      expect(disabledRows.every((r) => !r.enabled)).toBe(true);

      // Non-admin receives 404 NOT_FOUND on /system/triggers and /system/jobs
      for (const checkReq of [
        request(server.app)
          .get('/system/triggers')
          .set('Authorization', `Bearer ${humanAccessToken}`),
        request(server.app)
          .post('/system/triggers')
          .set('Authorization', `Bearer ${humanAccessToken}`)
          .send({ name: 'denied' }),
        request(server.app)
          .patch('/system/triggers')
          .query({ filter: JSON.stringify({ enabled: { _equals: false } }) })
          .set('Authorization', `Bearer ${humanAccessToken}`)
          .send({ enabled: true }),
        request(server.app)
          .get('/system/jobs')
          .set('Authorization', `Bearer ${humanAccessToken}`),
        request(server.app)
          .post(`/system/jobs/${t1Id}/retry`)
          .set('Authorization', `Bearer ${humanAccessToken}`),
      ]) {
        const denied = await checkReq.expect(404);
        expect(readBody<ApiErrorResponse>(denied).error.code).toBe('NOT_FOUND');
      }

      // Cleanup
      await request(server.app)
        .delete('/system/triggers')
        .query({
          filter: JSON.stringify({ id: { _in: [t1Id, t2Id] } }),
        })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });
  });

  describe('2. data Triggers, Rollback Safety, watch_columns, Dynamic Permissions & Callback Tokens', () => {
    it('delivers signed webhooks on create, update, and delete with valid X-Freebase-Signature and X-Freebase-Signature-256', async () => {
      const trigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Orders Lifecycle Trigger',
          kind: 'data',
          table_name: 'orders',
          actions: ['create', 'update', 'delete'],
          run_as: 'none',
          target_url: receiverUrl('/hooks/orders-crud'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const triggerId = readBody<ApiItemResponse<{ id: string }>>(trigRes).data.id;

      // 1. CREATE
      const createOrderRes = await request(server.app)
        .post('/orders')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ title: 'Widget Order', status: 'pending', amount: 250 })
        .expect(201);
      const orderId = readBody<ApiItemResponse<{ id: string }>>(createOrderRes).data.id;

      const createDelivery = await getReceiver().waitForDelivery(
        (d) =>
          d.path === '/hooks/orders-crud' &&
          d.envelope.event === 'data.create' &&
          readRecordField(d.envelope, 'id') === orderId,
      );

      // Verify both signature headers against rawBody!
      expect(
        verifySignedWebhookSignature({
          rawBody: createDelivery.rawBody,
          signatureHeader: createDelivery.headers['x-freebase-signature'] ?? '',
          signingSecret: SIGNING_SECRET,
        }),
      ).toBe(true);
      const expectedSha256 = createHmac('sha256', SIGNING_SECRET)
        .update(createDelivery.rawBody, 'utf8')
        .digest('hex');
      expect(createDelivery.headers['x-freebase-signature-256']).toBe(expectedSha256);
      expect(createDelivery.headers['x-freebase-event']).toBe('data.create');
      expect(createDelivery.headers['x-freebase-event-id']).toBe(
        createDelivery.envelope.id,
      );
      expect(createDelivery.envelope.auth).toBeNull();
      expect(createDelivery.envelope.data).toMatchObject({
        table: 'orders',
        action: 'create',
        previous_record: null,
        record: {
          id: orderId,
          title: 'Widget Order',
          status: 'pending',
          amount: 250,
        },
      });

      // 2. UPDATE
      await request(server.app)
        .patch(`/orders/${orderId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ status: 'paid', amount: 300 })
        .expect(200);

      const updateDelivery = await getReceiver().waitForDelivery(
        (d) =>
          d.path === '/hooks/orders-crud' &&
          d.envelope.event === 'data.update' &&
          readRecordField(d.envelope, 'id') === orderId,
      );
      expect(
        verifySignedWebhookSignature({
          rawBody: updateDelivery.rawBody,
          signatureHeader: updateDelivery.headers['x-freebase-signature'] ?? '',
          signingSecret: SIGNING_SECRET,
        }),
      ).toBe(true);
      expect(updateDelivery.headers['x-freebase-signature-256']).toBe(
        createHmac('sha256', SIGNING_SECRET)
          .update(updateDelivery.rawBody, 'utf8')
          .digest('hex'),
      );
      expect(updateDelivery.envelope.data).toMatchObject({
        table: 'orders',
        action: 'update',
        record: { id: orderId, status: 'paid', amount: 300 },
        previous_record: { id: orderId, status: 'pending', amount: 250 },
      });

      // 3. DELETE
      await request(server.app)
        .delete(`/orders/${orderId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);

      const deleteDelivery = await getReceiver().waitForDelivery(
        (d) =>
          d.path === '/hooks/orders-crud' &&
          d.envelope.event === 'data.delete' &&
          readRecordField(d.envelope, 'id') === orderId,
      );
      expect(
        verifySignedWebhookSignature({
          rawBody: deleteDelivery.rawBody,
          signatureHeader: deleteDelivery.headers['x-freebase-signature'] ?? '',
          signingSecret: SIGNING_SECRET,
        }),
      ).toBe(true);
      expect(deleteDelivery.envelope.data).toMatchObject({
        table: 'orders',
        action: 'delete',
        previous_record: null,
        record: { id: orderId, status: 'paid', amount: 300 },
      });

      await request(server.app)
        .delete(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });

    it('enqueues zero system_jobs rows and delivers zero webhooks on rolled-back batch writes and checkFilter rejections', async () => {
      // Grant humanUserId create permission on orders with checkFilter amount <= 1000
      const polRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'human-orders-capped-create',
          rules: [
            {
              table: 'orders',
              action: 'create',
              columns: ['title', 'status', 'amount'],
              checkFilter: { amount: { _lessThanOrEquals: 1000 } },
            },
            {
              table: 'orders',
              action: 'read',
              columns: '*',
            },
          ],
        })
        .expect(201);
      const policyId = readBody<ApiItemResponse<{ id: string }>>(polRes).data.id;

      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: humanUserId, policy_id: policyId })
        .expect(201);

      const trigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Rollback Safety Trigger',
          kind: 'data',
          table_name: 'orders',
          actions: ['create', 'update', 'delete'],
          run_as: 'none',
          target_url: receiverUrl('/hooks/rollback-safety'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const triggerId = readBody<ApiItemResponse<{ id: string }>>(trigRes).data.id;

      // 1. Failing step 2 in POST /system/batch rolls back step 1 AND any trigger job
      await request(server.app)
        .post('/system/batch')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          operations: [
            {
              action: 'create',
              table: 'orders',
              data: { title: 'Rolled Back Step 1', status: 'pending', amount: 100 },
            },
            {
              action: 'create',
              table: 'orders',
              data: { status: 'pending', amount: 200 }, // missing NOT NULL title -> 422 rollback!
            },
          ],
        })
        .expect(422);

      // 2. checkFilter rejection rolls back INSERT before commit
      await request(server.app)
        .post('/orders')
        .set('Authorization', `Bearer ${humanAccessToken}`)
        .send({ title: 'Over Budget Order', status: 'pending', amount: 5000 })
        .expect(422);

      await runServerTickNow();

      const jobsRes = await request(server.app)
        .get('/system/jobs')
        .query({ filter: JSON.stringify({ trigger_id: { _equals: triggerId } }) })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      expect(readBody<ApiListResponse>(jobsRes).data).toHaveLength(0);
      expect(getReceiver().deliveriesForPath('/hooks/rollback-safety')).toHaveLength(0);

      await request(server.app)
        .delete(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      await request(server.app)
        .delete(`/system/policies/${policyId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });

    it('honors watch_columns: updating an unwatched column skips enqueueing while updating a watched column sends record and previous_record', async () => {
      const orderRes = await request(server.app)
        .post('/orders')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          title: 'Watched Order',
          status: 'draft',
          notes: 'initial',
          amount: 50,
        })
        .expect(201);
      const orderId = readBody<ApiItemResponse<{ id: string }>>(orderRes).data.id;

      const trigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Watch Status Only',
          kind: 'data',
          table_name: 'orders',
          actions: ['update'],
          watch_columns: ['status'],
          run_as: 'none',
          target_url: receiverUrl('/hooks/watch-status'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const triggerId = readBody<ApiItemResponse<{ id: string }>>(trigRes).data.id;

      // Updating unwatched column "notes" (and even setting status to identical value 'draft') must NOT enqueue a job
      await request(server.app)
        .patch(`/orders/${orderId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ notes: 'updated unwatched note', status: 'draft' })
        .expect(200);

      await runServerTickNow();

      const afterUnwatchedJobs = await request(server.app)
        .get('/system/jobs')
        .query({ filter: JSON.stringify({ trigger_id: { _equals: triggerId } }) })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      expect(readBody<ApiListResponse>(afterUnwatchedJobs).data).toHaveLength(0);
      expect(getReceiver().deliveriesForPath('/hooks/watch-status')).toHaveLength(0);

      // Updating watched column "status" enqueues job with both record and previous_record
      await request(server.app)
        .patch(`/orders/${orderId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ status: 'shipped' })
        .expect(200);

      const watchedDelivery = await getReceiver().waitForDelivery(
        (d) => d.path === '/hooks/watch-status',
      );
      expect(watchedDelivery.envelope.event).toBe('data.update');
      expect(watchedDelivery.envelope.data).toMatchObject({
        table: 'orders',
        action: 'update',
        record: {
          id: orderId,
          status: 'shipped',
          notes: 'updated unwatched note',
        },
        previous_record: {
          id: orderId,
          status: 'draft',
          notes: 'updated unwatched note',
        },
      });

      await request(server.app)
        .delete(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });

    it('enforces dynamic permissions (column concealment, conditional null masking, relational SQL rowFilter, unreadable skip) and live callback tokens over REST and MCP', async () => {
      // Create one public project and one private project
      const pubProjRes = await request(server.app)
        .post('/projects')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ name: 'Public Roadmap', is_public: true })
        .expect(201);
      const privProjRes = await request(server.app)
        .post('/projects')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ name: 'Stealth R&D', is_public: false })
        .expect(201);

      const publicProjectId =
        readBody<ApiItemResponse<{ id: string }>>(pubProjRes).data.id;
      const privateProjectId =
        readBody<ApiItemResponse<{ id: string }>>(privProjRes).data.id;

      // Configure AI bot policy:
      // - Read projects
      // - Read tasks ONLY when relational project.is_public == true, concealing secret_audit_code,
      //   and masking internal_estimate to null unless status == 'approved'
      // - Update tasks ONLY on notes & status (with checkFilter status in ['open', 'triaged', 'approved'])
      const aiPolRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'ai-bot-tasks-dynamic-policy',
          rules: [
            {
              table: 'projects',
              action: 'read',
              columns: ['id', 'name', 'is_public'],
            },
            {
              table: 'tasks',
              action: 'read',
              columns: ['id', 'project_id', 'title', 'status', 'notes'],
              rowFilter: { project: { is_public: { _equals: true } } },
            },
            {
              table: 'tasks',
              action: 'read',
              columns: ['internal_estimate'],
              rowFilter: {
                _and: [
                  { project: { is_public: { _equals: true } } },
                  { status: { _equals: 'approved' } },
                ],
              },
            },
            {
              table: 'tasks',
              action: 'update',
              columns: ['notes', 'status'],
              rowFilter: { project: { is_public: { _equals: true } } },
              checkFilter: { status: { _in: ['open', 'triaged', 'approved'] } },
            },
          ],
        })
        .expect(201);
      const aiPolicyId = readBody<ApiItemResponse<{ id: string }>>(aiPolRes).data.id;

      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: aiBotUserId, policy_id: aiPolicyId })
        .expect(201);

      // Configure human user policy for run_as: 'actor' test:
      // - Can create/read/update own tasks (owner_id == $USER_ID), concealing secret_audit_code
      const humanPolRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'human-actor-tasks-policy',
          rules: [
            {
              table: 'tasks',
              action: 'create',
              columns: ['project_id', 'title', 'status', 'notes', 'owner_id'],
              checkFilter: { owner_id: { _equals: '$USER_ID' } },
            },
            {
              table: 'tasks',
              action: 'read',
              columns: ['id', 'project_id', 'title', 'status', 'notes', 'owner_id'],
              rowFilter: { owner_id: { _equals: '$USER_ID' } },
            },
            {
              table: 'tasks',
              action: 'update',
              columns: ['notes'],
              rowFilter: { owner_id: { _equals: '$USER_ID' } },
            },
          ],
        })
        .expect(201);
      const humanPolicyId =
        readBody<ApiItemResponse<{ id: string }>>(humanPolRes).data.id;

      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: humanUserId, policy_id: humanPolicyId })
        .expect(201);

      // Create AI bot trigger (run_as: 'user' -> aiBotUserId); verify default token_ttl_seconds=600 then patch to 120
      const aiTrigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'AI Bot Scoped Tasks Trigger',
          kind: 'data',
          table_name: 'tasks',
          actions: ['create', 'update', 'delete'],
          run_as: 'user',
          run_as_user_id: aiBotUserId,
          target_url: receiverUrl('/hooks/ai-bot-tasks'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const aiTrigCreated =
        readBody<ApiItemResponse<{ id: string; token_ttl_seconds: number }>>(
          aiTrigRes,
        ).data;
      expect(aiTrigCreated.token_ttl_seconds).toBe(600);
      const aiTriggerId = aiTrigCreated.id;

      const patchAiTrigRes = await request(server.app)
        .patch(`/system/triggers/${aiTriggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ token_ttl_seconds: 120 })
        .expect(200);
      expect(
        readBody<ApiItemResponse<{ token_ttl_seconds: number }>>(patchAiTrigRes).data
          .token_ttl_seconds,
      ).toBe(120);

      // Create Actor trigger (run_as: 'actor') with custom token_ttl_seconds=120 on create
      const actorTrigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Actor Scoped Tasks Trigger',
          kind: 'data',
          table_name: 'tasks',
          actions: ['create'],
          run_as: 'actor',
          token_ttl_seconds: 120,
          target_url: receiverUrl('/hooks/actor-tasks'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const actorTrigCreated =
        readBody<ApiItemResponse<{ id: string; token_ttl_seconds: number }>>(
          actorTrigRes,
        ).data;
      expect(actorTrigCreated.token_ttl_seconds).toBe(120);
      const actorTriggerId = actorTrigCreated.id;

      // Receiver callback for AI Bot: uses envelope.auth.token over POST /system/mcp (tools/call update_record)
      const mcpCallbackResults: Array<{
        allowedCallError: boolean;
        deniedFieldCallError: boolean;
      }> = [];

      getReceiver().setHandler('/hooks/ai-bot-tasks', async (captured) => {
        if (captured.envelope.event !== 'data.create') {
          return { status: 200, body: { skippedCallback: true } };
        }
        const auth = captured.envelope.auth;
        if (!auth) {
          throw new Error('Expected auth block on run_as=user envelope');
        }
        const taskId = String(readRecordField(captured.envelope, 'id'));

        // 1. Permitted MCP update_record call using callback JWT
        const okResp = await fetch(`${auth.freebase_url}/system/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${auth.token}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'cb-1',
            method: 'tools/call',
            params: {
              name: 'update_record',
              arguments: {
                table: 'tasks',
                id: taskId,
                data: { notes: 'triaged-via-mcp-callback' },
              },
            },
          }),
        });
        const okJson =
          (await okResp.json()) as JsonRpcEnvelope<McpToolCallEnvelopeResult>;
        const okParsed = parseToolText(okJson);

        // 2. Unpermitted field update via MCP must fail live policy check
        const deniedResp = await fetch(`${auth.freebase_url}/system/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${auth.token}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'cb-2',
            method: 'tools/call',
            params: {
              name: 'update_record',
              arguments: {
                table: 'tasks',
                id: taskId,
                data: { secret_audit_code: 'UNAUTHORIZED_WRITE' },
              },
            },
          }),
        });
        const deniedJson =
          (await deniedResp.json()) as JsonRpcEnvelope<McpToolCallEnvelopeResult>;
        const deniedParsed = parseToolText(deniedJson);

        mcpCallbackResults.push({
          allowedCallError: okParsed.isError,
          deniedFieldCallError: deniedParsed.isError,
        });

        return { status: 200, body: { mcpCallbackDone: true } };
      });

      // Receiver callback for Human Actor: uses envelope.auth.token over REST PATCH /tasks/:id
      const restCallbackStatuses: Array<{ allowedStatus: number; deniedStatus: number }> =
        [];

      getReceiver().setHandler('/hooks/actor-tasks', async (captured) => {
        const auth = captured.envelope.auth;
        if (!auth || captured.envelope.actor.id !== humanUserId) {
          return { status: 200, body: { ignoredAdminEvent: true } };
        }
        const taskId = String(readRecordField(captured.envelope, 'id'));

        const okResp = await fetch(`${auth.freebase_url}/tasks/${taskId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${auth.token}`,
          },
          body: JSON.stringify({ notes: 'updated-via-rest-actor-callback' }),
        });

        const deniedResp = await fetch(`${auth.freebase_url}/tasks/${taskId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${auth.token}`,
          },
          body: JSON.stringify({ status: 'approved' }), // human only allowed to update 'notes'
        });

        restCallbackStatuses.push({
          allowedStatus: okResp.status,
          deniedStatus: deniedResp.status,
        });

        return { status: 200, body: { restCallbackDone: true } };
      });

      // A. Create task in PRIVATE project -> aiBotUserId cannot read via relational rowFilter -> skipped!
      const privTaskRes = await request(server.app)
        .post('/tasks')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          project_id: privateProjectId,
          title: 'Confidential Spec',
          status: 'approved',
          internal_estimate: 999,
          secret_audit_code: 'EYES-ONLY',
        })
        .expect(201);
      const privTaskId = readBody<ApiItemResponse<{ id: string }>>(privTaskRes).data.id;

      await runServerTickNow();
      expect(getReceiver().deliveriesForPath('/hooks/ai-bot-tasks')).toHaveLength(0);

      // B. Admin creates task in PUBLIC project with status='open' ->
      //    aiBotUserId CAN read via relational rowFilter, secret_audit_code is concealed,
      //    internal_estimate is masked to null (status != 'approved'), and MCP callback runs!
      const pubTaskRes = await request(server.app)
        .post('/tasks')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          project_id: publicProjectId,
          title: 'Ship Triggers',
          status: 'open',
          notes: 'initial',
          internal_estimate: 42,
          secret_audit_code: 'AUDIT-777',
        })
        .expect(201);
      const pubTaskId = readBody<ApiItemResponse<{ id: string }>>(pubTaskRes).data.id;

      const aiCreateDelivery = await getReceiver().waitForDelivery(
        (d) =>
          d.path === '/hooks/ai-bot-tasks' &&
          d.envelope.event === 'data.create' &&
          readRecordField(d.envelope, 'id') === pubTaskId,
      );

      const aiCreateRecord = aiCreateDelivery.envelope.data.record as Record<
        string,
        unknown
      >;
      expect(aiCreateRecord).not.toHaveProperty('secret_audit_code');
      expect(aiCreateRecord.internal_estimate).toBeNull();
      expect(aiCreateRecord.title).toBe('Ship Triggers');
      expect(aiCreateDelivery.envelope.auth?.user_id).toBe(aiBotUserId);
      const aiCallbackJwtPayload = JSON.parse(
        Buffer.from(
          (aiCreateDelivery.envelope.auth?.token ?? '').split('.')[1] ?? '',
          'base64url',
        ).toString('utf8'),
      ) as { iat?: number; exp?: number };
      expect((aiCallbackJwtPayload.exp ?? 0) - (aiCallbackJwtPayload.iat ?? 0)).toBe(120);

      expect(mcpCallbackResults).toEqual([
        { allowedCallError: false, deniedFieldCallError: true },
      ]);

      // Verify MCP callback updated notes on pubTaskId in Postgres
      const checkTaskAfterMcp = await request(server.app)
        .get(`/tasks/${pubTaskId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      expect(
        readBody<ApiItemResponse<{ notes: string }>>(checkTaskAfterMcp).data.notes,
      ).toBe('triaged-via-mcp-callback');

      // C. Admin updates pubTaskId to status='approved' -> internal_estimate unmasked (42) on record, null on previous_record!
      await request(server.app)
        .patch(`/tasks/${pubTaskId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ status: 'approved' })
        .expect(200);

      const aiUpdateDelivery = await getReceiver().waitForDelivery(
        (d) =>
          d.path === '/hooks/ai-bot-tasks' &&
          d.envelope.event === 'data.update' &&
          readRecordField(d.envelope, 'status') === 'approved',
      );
      const updRec = aiUpdateDelivery.envelope.data.record as Record<string, unknown>;
      const prevRec = aiUpdateDelivery.envelope.data.previous_record as Record<
        string,
        unknown
      >;
      expect(updRec).not.toHaveProperty('secret_audit_code');
      expect(prevRec).not.toHaveProperty('secret_audit_code');
      expect(updRec.internal_estimate).toBe(42);
      expect(prevRec.internal_estimate).toBeNull();

      // C2. Deleting private task is skipped; deleting approved public task evaluates relational snapshot & masks/conceals properly!
      await request(server.app)
        .delete(`/tasks/${privTaskId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      await runServerTickNow();
      expect(
        getReceiver()
          .deliveriesForPath('/hooks/ai-bot-tasks')
          .filter((d) => d.envelope.event === 'data.delete'),
      ).toHaveLength(0);

      await request(server.app)
        .delete(`/tasks/${pubTaskId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      const aiDeleteDelivery = await getReceiver().waitForDelivery(
        (d) =>
          d.path === '/hooks/ai-bot-tasks' &&
          d.envelope.event === 'data.delete' &&
          readRecordField(d.envelope, 'id') === pubTaskId,
      );
      const delRec = aiDeleteDelivery.envelope.data.record as Record<string, unknown>;
      expect(delRec).not.toHaveProperty('secret_audit_code');
      expect(delRec.internal_estimate).toBe(42);
      expect(aiDeleteDelivery.envelope.data.previous_record).toBeNull();

      // D. Human user creates own task -> run_as='actor' conceals secret_audit_code & internal_estimate and writes back via REST
      const humanTaskRes = await request(server.app)
        .post('/tasks')
        .set('Authorization', `Bearer ${humanAccessToken}`)
        .send({
          project_id: privateProjectId,
          title: 'Human Owned Task',
          status: 'open',
          notes: 'before-rest-cb',
          owner_id: humanUserId,
        })
        .expect(201);
      const humanTaskId = readBody<ApiItemResponse<{ id: string }>>(humanTaskRes).data.id;

      const actorDelivery = await getReceiver().waitForDelivery(
        (d) =>
          d.path === '/hooks/actor-tasks' &&
          readRecordField(d.envelope, 'id') === humanTaskId,
      );
      const actorRecord = actorDelivery.envelope.data.record as Record<string, unknown>;
      expect(actorRecord).not.toHaveProperty('secret_audit_code');
      expect(actorRecord).not.toHaveProperty('internal_estimate');
      expect(actorDelivery.envelope.actor).toEqual({
        id: humanUserId,
        kind: 'human',
      });
      expect(actorDelivery.envelope.auth?.user_id).toBe(humanUserId);
      const actorCallbackJwtPayload = JSON.parse(
        Buffer.from(
          (actorDelivery.envelope.auth?.token ?? '').split('.')[1] ?? '',
          'base64url',
        ).toString('utf8'),
      ) as { iat?: number; exp?: number };
      expect(
        (actorCallbackJwtPayload.exp ?? 0) - (actorCallbackJwtPayload.iat ?? 0),
      ).toBe(120);
      expect(restCallbackStatuses).toEqual([{ allowedStatus: 200, deniedStatus: 422 }]);

      const verifyHumanTask = await request(server.app)
        .get(`/tasks/${humanTaskId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      expect(
        readBody<ApiItemResponse<{ notes: string }>>(verifyHumanTask).data.notes,
      ).toBe('updated-via-rest-actor-callback');

      // Cleanup triggers & policies
      await request(server.app)
        .delete('/system/triggers')
        .query({
          filter: JSON.stringify({ id: { _in: [aiTriggerId, actorTriggerId] } }),
        })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      await request(server.app)
        .delete('/system/policies')
        .query({
          filter: JSON.stringify({ id: { _in: [aiPolicyId, humanPolicyId] } }),
        })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });
  });

  describe('3. Three-Layer Infinite Loop Protection', () => {
    it('prevents self-reentry via trg_ids when a webhook callback writes back to its own watched table', async () => {
      const trigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Self Loop Guard Trigger',
          kind: 'data',
          table_name: 'orders',
          actions: ['create', 'update'],
          run_as: 'user',
          run_as_user_id: adminUserId,
          target_url: receiverUrl('/hooks/self-loop'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const triggerId = readBody<ApiItemResponse<{ id: string }>>(trigRes).data.id;

      let callbackPatchStatus = 0;
      getReceiver().setHandler('/hooks/self-loop', async (captured) => {
        const auth = captured.envelope.auth;
        if (!auth) {
          throw new Error('Expected callback auth token');
        }
        const recId = String(readRecordField(captured.envelope, 'id'));
        const patchResp = await fetch(`${auth.freebase_url}/orders/${recId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${auth.token}`,
          },
          body: JSON.stringify({ notes: 'stamped-by-self-callback' }),
        });
        callbackPatchStatus = patchResp.status;
        return { status: 200, body: { stamped: true } };
      });

      const createOrderRes = await request(server.app)
        .post('/orders')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ title: 'Loop Test Order', status: 'pending', amount: 75 })
        .expect(201);
      const orderId = readBody<ApiItemResponse<{ id: string }>>(createOrderRes).data.id;

      await getReceiver().waitForDelivery((d) => d.path === '/hooks/self-loop');
      await runServerTickNow();

      expect(callbackPatchStatus).toBe(200);

      // Verify row was updated by the callback
      const orderCheck = await request(server.app)
        .get(`/orders/${orderId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      expect(readBody<ApiItemResponse<{ notes: string }>>(orderCheck).data.notes).toBe(
        'stamped-by-self-callback',
      );

      // Verify ONLY the initial data.create job was enqueued (zero re-triggered data.update jobs!)
      const jobsRes = await request(server.app)
        .get('/system/jobs')
        .query({ filter: JSON.stringify({ trigger_id: { _equals: triggerId } }) })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      const jobs = readBody<ApiListResponse<SystemJobRow>>(jobsRes).data;
      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.event_type).toBe('data.create');
      expect(getReceiver().deliveriesForPath('/hooks/self-loop')).toHaveLength(1);

      await request(server.app)
        .delete(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });

    it('stops chained triggers A -> B -> C cleanly once triggersMaxChainDepth (2) is reached (trg_depth guard)', async () => {
      if (!pg) {
        throw new Error('Expected Postgres instance');
      }
      await sql`CREATE SCHEMA IF NOT EXISTS chain_depth_test`.execute(server.dbClient.db);

      const chainStorageDir = await mkdtemp(
        path.join(os.tmpdir(), 'freebase-triggers-chain-'),
      );
      const chainServer = await createFreebaseServer({
        config: {
          databaseUrl: pg.connectionString,
          databaseSchema: 'chain_depth_test',
          jwtSecret: 'chain-depth-test-jwt-secret-key-32chars!!',
          cursorSecret: 'chain-depth-test-cursor-secret-32chars!!',
          enableSystemTables: true,
          bootstrapOpenAccess: false,
          adminEmail: ADMIN_EMAIL,
          adminPassword: ADMIN_PASSWORD,
          storageDriver: 'local',
          storageLocalDir: chainStorageDir,
          triggersWorkerEnabled: true,
          triggersPollIntervalMs: 100,
          triggersMaxChainDepth: 2,
          triggersAllowPrivateTargets: true,
          logRequests: false,
        },
      });

      try {
        await chainServer.start(0);

        const loginRes = await request(chainServer.app)
          .post('/system/login')
          .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })
          .expect(200);
        const chainAdmin = readBody<ApiItemResponse<LoginPayload>>(loginRes).data;

        for (const tbl of ['chain_a', 'chain_b', 'chain_c']) {
          await request(chainServer.app)
            .post('/system/schema/tables')
            .set('Authorization', `Bearer ${chainAdmin.access_token}`)
            .send({
              name: tbl,
              primaryKey: 'bigint',
              timestamps: false,
              columns: [{ name: 'label', type: 'text', nullable: false }],
            })
            .expect(201);
        }

        // Trigger A (chain_a -> chain_b), Trigger B (chain_b -> chain_c), Trigger C (watches chain_c)
        await request(chainServer.app)
          .post('/system/triggers')
          .set('Authorization', `Bearer ${chainAdmin.access_token}`)
          .send({
            name: 'Chain A',
            kind: 'data',
            table_name: 'chain_a',
            actions: ['create'],
            run_as: 'user',
            run_as_user_id: chainAdmin.user.id,
            target_url: receiverUrl('/hooks/chain-a'),
            signing_secret: SIGNING_SECRET,
          })
          .expect(201);
        await request(chainServer.app)
          .post('/system/triggers')
          .set('Authorization', `Bearer ${chainAdmin.access_token}`)
          .send({
            name: 'Chain B',
            kind: 'data',
            table_name: 'chain_b',
            actions: ['create'],
            run_as: 'user',
            run_as_user_id: chainAdmin.user.id,
            target_url: receiverUrl('/hooks/chain-b'),
            signing_secret: SIGNING_SECRET,
          })
          .expect(201);
        const trigCRes = await request(chainServer.app)
          .post('/system/triggers')
          .set('Authorization', `Bearer ${chainAdmin.access_token}`)
          .send({
            name: 'Chain C',
            kind: 'data',
            table_name: 'chain_c',
            actions: ['create'],
            run_as: 'user',
            run_as_user_id: chainAdmin.user.id,
            target_url: receiverUrl('/hooks/chain-c'),
            signing_secret: SIGNING_SECRET,
          })
          .expect(201);

        const trigCId = readBody<ApiItemResponse<{ id: string }>>(trigCRes).data.id;

        let chainCCreateStatus = 0;

        getReceiver().setHandler('/hooks/chain-a', async (captured) => {
          const auth = captured.envelope.auth;
          if (!auth) {
            throw new Error('Expected auth block on Chain A');
          }
          await fetch(`${auth.freebase_url}/chain_b`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${auth.token}`,
            },
            body: JSON.stringify({ label: 'hop-1-from-a' }),
          });
          return { status: 200, body: { hop: 1 } };
        });

        getReceiver().setHandler('/hooks/chain-b', async (captured) => {
          const auth = captured.envelope.auth;
          if (!auth) {
            throw new Error('Expected auth block on Chain B');
          }
          const resp = await fetch(`${auth.freebase_url}/chain_c`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${auth.token}`,
            },
            body: JSON.stringify({ label: 'hop-2-from-b' }),
          });
          chainCCreateStatus = resp.status;
          return { status: 200, body: { hop: 2 } };
        });

        // Kick off chain at depth 0
        await request(chainServer.app)
          .post('/chain_a')
          .set('Authorization', `Bearer ${chainAdmin.access_token}`)
          .send({ label: 'origin' })
          .expect(201);

        // Wait for Chain B webhook (depth 2) to finish writing to chain_c
        await getReceiver().waitForDelivery((d) => d.path === '/hooks/chain-b');
        await runServerTickNow(undefined, chainServer);

        expect(chainCCreateStatus).toBe(201);

        // Verify chain_c row was written, while Trigger C was suppressed at depth == 2!
        const chainCRows = await request(chainServer.app)
          .get('/chain_c')
          .set('Authorization', `Bearer ${chainAdmin.access_token}`)
          .expect(200);
        expect(readBody<ApiListResponse>(chainCRows).data).toHaveLength(1);

        const trigCJobs = await request(chainServer.app)
          .get('/system/jobs')
          .query({ filter: JSON.stringify({ trigger_id: { _equals: trigCId } }) })
          .set('Authorization', `Bearer ${chainAdmin.access_token}`)
          .expect(200);
        expect(readBody<ApiListResponse>(trigCJobs).data).toHaveLength(0);
        expect(getReceiver().deliveriesForPath('/hooks/chain-c')).toHaveLength(0);
      } finally {
        await chainServer.stop();
        await rm(chainStorageDir, { recursive: true, force: true });
      }
    });
  });

  describe('4. auth Triggers & schedule Cron Triggers', () => {
    it('fires auth.login, auth.logout (only when a valid refresh session is deleted), and auth.password_reset', async () => {
      const authTrigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Auth Lifecycle Trigger',
          kind: 'auth',
          actions: ['login', 'logout', 'password_reset'],
          run_as: 'actor',
          target_url: receiverUrl('/hooks/auth-events'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const authTrigId = readBody<ApiItemResponse<{ id: string }>>(authTrigRes).data.id;

      // Create dedicated human user for auth flow
      const authUserEmail = 'auth-trigger-user@example.com';
      const initialPassword = 'InitialPassword!123';
      const updatedPassword = 'ResetPassword!456';

      const userCreateRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: authUserEmail,
          password: initialPassword,
          kind: 'human',
          is_admin: false,
          status: 'active',
        })
        .expect(201);
      const authUserId = readBody<ApiItemResponse<{ id: string }>>(userCreateRes).data.id;

      // 1. Login -> fires auth.login
      const loginRes = await request(server.app)
        .post('/system/login')
        .send({ email: authUserEmail, password: initialPassword })
        .expect(200);
      const refreshToken =
        readBody<ApiItemResponse<LoginPayload>>(loginRes).data.refresh_token;

      const loginDelivery = await getReceiver().waitForDelivery(
        (d) =>
          d.path === '/hooks/auth-events' &&
          d.envelope.event === 'auth.login' &&
          d.envelope.data.user_id === authUserId,
      );
      expect(loginDelivery.envelope.actor).toEqual({ id: authUserId, kind: 'human' });
      expect(loginDelivery.envelope.auth?.user_id).toBe(authUserId);

      // 2. Logout with valid refresh token -> fires auth.logout
      await request(server.app)
        .post('/system/logout')
        .send({ refresh_token: refreshToken })
        .expect(200);

      await getReceiver().waitForDelivery(
        (d) =>
          d.path === '/hooks/auth-events' &&
          d.envelope.event === 'auth.logout' &&
          d.envelope.data.user_id === authUserId,
      );

      const logoutCountAfterValid = getReceiver()
        .deliveriesForPath('/hooks/auth-events')
        .filter((d) => d.envelope.event === 'auth.logout').length;
      expect(logoutCountAfterValid).toBe(1);

      // Calling logout again with already-deleted / bogus refresh token does NOT fire auth.logout
      await request(server.app)
        .post('/system/logout')
        .send({ refresh_token: refreshToken })
        .expect(200);
      await request(server.app)
        .post('/system/logout')
        .send({ refresh_token: 'nonexistent-refresh-token-value' })
        .expect(200);
      await runServerTickNow();

      const logoutCountAfterBogus = getReceiver()
        .deliveriesForPath('/hooks/auth-events')
        .filter((d) => d.envelope.event === 'auth.logout').length;
      expect(logoutCountAfterBogus).toBe(1);

      // 3. Password reset request + confirm -> fires auth.password_reset
      sentEmails.length = 0;
      await request(server.app)
        .post('/system/password_reset/request')
        .send({ email: authUserEmail })
        .expect(200);
      expect(sentEmails).toHaveLength(1);
      const tokenMatch = /[?&]token=([^&\s]+)/.exec(sentEmails[0]?.text ?? '');
      const rawResetToken = decodeURIComponent(tokenMatch?.[1] ?? '');
      expect(rawResetToken.length).toBeGreaterThan(10);

      await request(server.app)
        .post('/system/password_reset/confirm')
        .send({ token: rawResetToken, new_password: updatedPassword })
        .expect(200);

      const resetDelivery = await getReceiver().waitForDelivery(
        (d) =>
          d.path === '/hooks/auth-events' &&
          d.envelope.event === 'auth.password_reset' &&
          d.envelope.data.user_id === authUserId,
      );
      expect(resetDelivery.envelope.data).toEqual({
        action: 'password_reset',
        user_id: authUserId,
      });

      await request(server.app)
        .delete(`/system/triggers/${authTrigId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });

    it('fires schedule cron triggers via runTickNow, deduplicates within the same UTC minute, and fires again on the next matching minute/day', async () => {
      const everyMinRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Every Minute Cron',
          kind: 'schedule',
          cron: '* * * * *',
          run_as: 'user',
          run_as_user_id: aiBotUserId,
          target_url: receiverUrl('/hooks/cron-every-minute'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const dailyTwoAmRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Daily 02:00 UTC Cron',
          kind: 'schedule',
          cron: '0 2 * * *',
          run_as: 'none',
          target_url: receiverUrl('/hooks/cron-daily-2am'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);

      const everyMinId = readBody<ApiItemResponse<{ id: string }>>(everyMinRes).data.id;
      const dailyTwoAmId =
        readBody<ApiItemResponse<{ id: string }>>(dailyTwoAmRes).data.id;

      const futureDay1 = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      const futureDay2 = new Date(Date.now() + 8 * 86_400_000).toISOString().slice(0, 10);

      // Tick 1: futureDay1 at 02:00:15.000Z -> both '* * * * *' and '0 2 * * *' match!
      await runServerTickNow(new Date(`${futureDay1}T02:00:15.000Z`));

      const minDeliveries1 = getReceiver().deliveriesForPath('/hooks/cron-every-minute');
      const dailyDeliveries1 = getReceiver().deliveriesForPath('/hooks/cron-daily-2am');
      expect(minDeliveries1).toHaveLength(1);
      expect(dailyDeliveries1).toHaveLength(1);
      expect(minDeliveries1[0]?.envelope.data).toEqual({
        cron: '* * * * *',
        scheduled_for: `${futureDay1}T02:00:00.000Z`,
      });
      expect(minDeliveries1[0]?.envelope.auth?.user_id).toBe(aiBotUserId);
      expect(dailyDeliveries1[0]?.envelope.data).toEqual({
        cron: '0 2 * * *',
        scheduled_for: `${futureDay1}T02:00:00.000Z`,
      });
      expect(dailyDeliveries1[0]?.envelope.auth).toBeNull();

      // Tick 2: Same UTC minute (02:00:45Z) -> must NOT double-enqueue either trigger!
      await runServerTickNow(new Date(`${futureDay1}T02:00:45.000Z`));
      expect(getReceiver().deliveriesForPath('/hooks/cron-every-minute')).toHaveLength(1);
      expect(getReceiver().deliveriesForPath('/hooks/cron-daily-2am')).toHaveLength(1);

      // Tick 3: Next minute (02:01:00Z) -> '* * * * *' fires again, '0 2 * * *' does NOT!
      await runServerTickNow(new Date(`${futureDay1}T02:01:00.000Z`));
      expect(getReceiver().deliveriesForPath('/hooks/cron-every-minute')).toHaveLength(2);
      expect(
        getReceiver().deliveriesForPath('/hooks/cron-every-minute')[1]?.envelope.data,
      ).toEqual({
        cron: '* * * * *',
        scheduled_for: `${futureDay1}T02:01:00.000Z`,
      });
      expect(getReceiver().deliveriesForPath('/hooks/cron-daily-2am')).toHaveLength(1);

      // Tick 4: Next day at 02:00:00Z -> both fire!
      await runServerTickNow(new Date(`${futureDay2}T02:00:00.000Z`));
      expect(getReceiver().deliveriesForPath('/hooks/cron-every-minute')).toHaveLength(3);
      expect(getReceiver().deliveriesForPath('/hooks/cron-daily-2am')).toHaveLength(2);
      expect(
        getReceiver().deliveriesForPath('/hooks/cron-daily-2am')[1]?.envelope.data,
      ).toEqual({
        cron: '0 2 * * *',
        scheduled_for: `${futureDay2}T02:00:00.000Z`,
      });

      await request(server.app)
        .delete('/system/triggers')
        .query({
          filter: JSON.stringify({ id: { _in: [everyMinId, dailyTwoAmId] } }),
        })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });
  });

  describe('5. Custom Endpoints (POST /system/automations/:idOrSlug + MCP invoke_automation)', () => {
    it('supports UUID & slug invocation, all 4 endpoint_auth modes, async/sync/502/504 behaviors, and MCP invoke_automation', async () => {
      const incomingSecret = 'automation_shared_secret_2026';

      // Configure receiver handlers for endpoint tests
      getReceiver().setHandler('/hooks/ep-sync-echo', (captured) => ({
        status: 200,
        body: {
          ok: true,
          echoBody: captured.envelope.data.body,
          echoQuery: captured.envelope.data.query,
          actorId: captured.envelope.actor.id,
        },
      }));

      getReceiver().setHandler('/hooks/ep-upstream-500', () => ({
        status: 500,
        body: { upstreamError: 'boom' },
      }));

      getReceiver().setHandler(
        '/hooks/ep-upstream-hang',
        (_captured, req) =>
          new Promise<CustomRouteResponse>((resolve) => {
            const timer = setTimeout(() => {
              resolve({ status: 200, body: { late: true } });
            }, 900);
            req.socket.once('close', () => {
              clearTimeout(timer);
              resolve({ status: 504 });
            });
          }),
      );

      // 1. 'public' sync endpoint
      const pubEpRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Public Echo Endpoint',
          slug: 'public-echo',
          kind: 'endpoint',
          endpoint_auth: 'public',
          endpoint_mode: 'sync',
          run_as: 'none',
          target_url: receiverUrl('/hooks/ep-sync-echo'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const pubEpId = readBody<ApiItemResponse<{ id: string }>>(pubEpRes).data.id;

      // Invoke anonymously by UUID and by slug
      const bySlugRes = await request(server.app)
        .post('/system/automations/public-echo?source=slug-test')
        .send({ order_id: '42' })
        .expect(200);
      expect(readBody<ApiItemResponse>(bySlugRes).data).toMatchObject({
        status: 'completed',
        result: {
          ok: true,
          echoBody: { order_id: '42' },
          echoQuery: { source: 'slug-test' },
          actorId: null,
        },
      });

      const byIdRes = await request(server.app)
        .post(`/system/automations/${pubEpId}`)
        .send({ via: 'uuid' })
        .expect(200);
      expect(readBody<ApiItemResponse>(byIdRes).data).toMatchObject({
        status: 'completed',
        result: { ok: true, echoBody: { via: 'uuid' } },
      });

      // 2. 'authenticated' async endpoint
      const authEpRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Authenticated Async Endpoint',
          slug: 'auth-async-ep',
          kind: 'endpoint',
          endpoint_auth: 'authenticated',
          endpoint_mode: 'async',
          run_as: 'actor',
          target_url: receiverUrl('/hooks/ep-async'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const authEpId = readBody<ApiItemResponse<{ id: string }>>(authEpRes).data.id;

      // Anonymous caller receives 404 NOT_FOUND
      await request(server.app)
        .post('/system/automations/auth-async-ep')
        .send({ hello: 'world' })
        .expect(404);

      // Signed-in human caller receives 202 + background delivery completes
      const asyncInvokeRes = await request(server.app)
        .post('/system/automations/auth-async-ep')
        .set('Authorization', `Bearer ${humanAccessToken}`)
        .send({ ticket: 'T-100' })
        .expect(202);
      const asyncInvokeData =
        readBody<ApiItemResponse<{ job_id: string; status: string }>>(
          asyncInvokeRes,
        ).data;
      expect(asyncInvokeData.status).toBe('pending');

      const asyncDelivered = await getReceiver().waitForDelivery(
        (d) => d.path === '/hooks/ep-async' && d.envelope.id === asyncInvokeData.job_id,
      );
      expect(asyncDelivered.envelope.data).toEqual({
        body: { ticket: 'T-100' },
        query: {},
      });
      await waitForJobStatus(asyncInvokeData.job_id, 'completed');

      // 3. 'secret' sync endpoint via X-Automation-Secret (and Authorization: Bearer <secret>)
      const secEpRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Secret Protected Endpoint',
          slug: 'secret-hook-ep',
          kind: 'endpoint',
          endpoint_auth: 'secret',
          endpoint_mode: 'sync',
          webhook_secret: incomingSecret,
          run_as: 'none',
          target_url: receiverUrl('/hooks/ep-sync-echo'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const secEpId = readBody<ApiItemResponse<{ id: string }>>(secEpRes).data.id;

      // Missing or wrong secret -> 404 NOT_FOUND
      await request(server.app)
        .post('/system/automations/secret-hook-ep')
        .send({})
        .expect(404);
      await request(server.app)
        .post('/system/automations/secret-hook-ep')
        .set('X-Automation-Secret', 'wrong-secret-value')
        .send({})
        .expect(404);

      // Correct X-Automation-Secret -> 200
      await request(server.app)
        .post('/system/automations/secret-hook-ep')
        .set('X-Automation-Secret', incomingSecret)
        .send({ verifiedVia: 'header' })
        .expect(200);

      // Correct Authorization: Bearer <secret> -> 200
      await request(server.app)
        .post('/system/automations/secret-hook-ep')
        .set('Authorization', `Bearer ${incomingSecret}`)
        .send({ verifiedVia: 'bearer' })
        .expect(200);

      // 4. 'policy' sync endpoints + MCP invoke_automation for authorized "ai" user
      const allowedPolEpRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Refund Order Endpoint',
          slug: 'refund-order',
          kind: 'endpoint',
          endpoint_auth: 'policy',
          endpoint_mode: 'sync',
          run_as: 'actor',
          target_url: receiverUrl('/hooks/ep-sync-echo'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const forbiddenPolEpRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Wipe Ledger Endpoint',
          slug: 'wipe-ledger',
          kind: 'endpoint',
          endpoint_auth: 'policy',
          endpoint_mode: 'sync',
          run_as: 'actor',
          target_url: receiverUrl('/hooks/ep-sync-echo'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);

      const allowedPolEpId =
        readBody<ApiItemResponse<{ id: string }>>(allowedPolEpRes).data.id;
      const forbiddenPolEpId =
        readBody<ApiItemResponse<{ id: string }>>(forbiddenPolEpRes).data.id;

      // Grant policy on system_automations create with rowFilter slug == 'refund-order' to both humanUserId and aiBotUserId
      const autoPolRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'allow-refund-order-automation',
          rules: [
            {
              table: 'system_automations',
              action: 'create',
              columns: '*',
              rowFilter: { slug: { _equals: 'refund-order' } },
            },
          ],
        })
        .expect(201);
      const autoPolicyId = readBody<ApiItemResponse<{ id: string }>>(autoPolRes).data.id;

      for (const uid of [humanUserId, aiBotUserId]) {
        await request(server.app)
          .post('/system/user_policies')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({ user_id: uid, policy_id: autoPolicyId })
          .expect(201);
      }

      // Human user can invoke 'refund-order', receives 404 on 'wipe-ledger'
      await request(server.app)
        .post('/system/automations/refund-order')
        .set('Authorization', `Bearer ${humanAccessToken}`)
        .send({ orderId: 77 })
        .expect(200);
      await request(server.app)
        .post('/system/automations/wipe-ledger')
        .set('Authorization', `Bearer ${humanAccessToken}`)
        .send({})
        .expect(404);

      // Authorized AI user sees invoke_automation in tools/list and invokes via MCP
      const mcpToolsRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${aiBotApiToken}`)
        .send({ jsonrpc: '2.0', id: 'tl-1', method: 'tools/list' })
        .expect(200);
      const toolNames = readBody<JsonRpcSuccessEnvelope<McpToolListingResult>>(
        mcpToolsRes,
      ).result.tools.map((t) => t.name);
      expect(toolNames).toContain('invoke_automation');

      const mcpInvokeOkRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${aiBotApiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 'ia-1',
          method: 'tools/call',
          params: {
            name: 'invoke_automation',
            arguments: {
              idOrSlug: 'refund-order',
              payload: { orderId: 88, reason: 'duplicate' },
            },
          },
        })
        .expect(200);
      const mcpInvokeOk = parseToolText<{
        data: { status: string; result: { ok: boolean; actorId: string } };
      }>(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(mcpInvokeOkRes));
      expect(mcpInvokeOk.isError).toBe(false);
      expect(mcpInvokeOk.data.data).toMatchObject({
        status: 'completed',
        result: { ok: true, actorId: aiBotUserId },
      });

      const mcpInvokeDeniedRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${aiBotApiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 'ia-2',
          method: 'tools/call',
          params: {
            name: 'invoke_automation',
            arguments: { idOrSlug: 'wipe-ledger', payload: {} },
          },
        })
        .expect(200);
      const mcpInvokeDenied = parseToolText<{ error: { code: string } }>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(mcpInvokeDeniedRes),
      );
      expect(mcpInvokeDenied.isError).toBe(true);
      expect(mcpInvokeDenied.data.error.code).toBe('NOT_FOUND');

      // Disabled endpoint and non-endpoint trigger return 404 NOT_FOUND
      await request(server.app)
        .patch(`/system/triggers/${pubEpId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ enabled: false })
        .expect(200);
      await request(server.app)
        .post('/system/automations/public-echo')
        .send({})
        .expect(404);

      const nonEndpointRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Data Trigger Not Endpoint',
          kind: 'data',
          table_name: 'orders',
          actions: ['create'],
          run_as: 'none',
          target_url: receiverUrl('/hooks/noop'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const nonEndpointId =
        readBody<ApiItemResponse<{ id: string }>>(nonEndpointRes).data.id;
      await request(server.app)
        .post(`/system/automations/${nonEndpointId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({})
        .expect(404);

      // 5. Sync upstream 500 -> 502 UPSTREAM_ERROR & upstream timeout -> 504 QUERY_TIMEOUT
      const err500EpRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Upstream 500 Endpoint',
          slug: 'upstream-500-ep',
          kind: 'endpoint',
          endpoint_auth: 'public',
          endpoint_mode: 'sync',
          run_as: 'none',
          target_url: receiverUrl('/hooks/ep-upstream-500'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const timeoutEpRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Upstream Timeout Endpoint',
          slug: 'upstream-timeout-ep',
          kind: 'endpoint',
          endpoint_auth: 'public',
          endpoint_mode: 'sync',
          timeout_ms: 500,
          run_as: 'none',
          target_url: receiverUrl('/hooks/ep-upstream-hang'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);

      const err500EpId = readBody<ApiItemResponse<{ id: string }>>(err500EpRes).data.id;
      const timeoutEpId = readBody<ApiItemResponse<{ id: string }>>(timeoutEpRes).data.id;

      const res502 = await request(server.app)
        .post('/system/automations/upstream-500-ep')
        .send({})
        .expect(502);
      expect(readBody<ApiErrorResponse>(res502).error.code).toBe('UPSTREAM_ERROR');

      const res504 = await request(server.app)
        .post('/system/automations/upstream-timeout-ep')
        .send({})
        .expect(504);
      expect(readBody<ApiErrorResponse>(res504).error.code).toBe('QUERY_TIMEOUT');

      // Cleanup
      await request(server.app)
        .delete('/system/triggers')
        .query({
          filter: JSON.stringify({
            id: {
              _in: [
                pubEpId,
                authEpId,
                secEpId,
                allowedPolEpId,
                forbiddenPolEpId,
                nonEndpointId,
                err500EpId,
                timeoutEpId,
              ],
            },
          }),
        })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      await request(server.app)
        .delete(`/system/policies/${autoPolicyId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });
  });

  describe('6. Retries, Crash Recovery, Suspended User Cutoff & /system/jobs Lifecycle', () => {
    it('retries 503 -> 200 with the exact same X-Freebase-Event-Id and completes', async () => {
      let flakyCalls = 0;
      getReceiver().setHandler('/hooks/flaky-503', () => {
        flakyCalls += 1;
        if (flakyCalls === 1) {
          return { status: 503, body: { temporary: true } };
        }
        return { status: 200, body: { recovered: true } };
      });

      const trigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Flaky 503 Trigger',
          slug: 'flaky-503-ep',
          kind: 'endpoint',
          endpoint_auth: 'public',
          endpoint_mode: 'async',
          max_attempts: 3,
          run_as: 'none',
          target_url: receiverUrl('/hooks/flaky-503'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const triggerId = readBody<ApiItemResponse<{ id: string }>>(trigRes).data.id;

      const invokeRes = await request(server.app)
        .post('/system/automations/flaky-503-ep')
        .send({ retryTest: 1 })
        .expect(202);
      const jobId = readBody<ApiItemResponse<{ job_id: string }>>(invokeRes).data.job_id;

      // Wait for attempt 1 (503) to be recorded
      const firstAttemptReq = await getReceiver().waitForDelivery(
        (d) => d.path === '/hooks/flaky-503',
      );
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const check = await request(server.app)
          .get(`/system/jobs/${jobId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .expect(200);
        const job = readBody<ApiItemResponse<SystemJobRow>>(check).data;
        if (job.status === 'pending' && job.attempts === 1) {
          break;
        }
        await waitMs(20);
      }

      // Advance next_run_at in SQL instead of sleeping for exponential backoff!
      await sql`
        UPDATE system_jobs
        SET next_run_at = now() - interval '1 second'
        WHERE id = ${jobId}::uuid
      `.execute(server.dbClient.db);

      await runServerTickNow();

      const completedJob = await waitForJobStatus(jobId, 'completed');
      expect(completedJob.attempts).toBe(2);
      expect(completedJob.last_status_code).toBe(200);
      expect(completedJob.last_error).toBeNull();
      expect(completedJob.response_body).toEqual({ recovered: true });

      const flakyDeliveries = getReceiver().deliveriesForPath('/hooks/flaky-503');
      expect(flakyDeliveries).toHaveLength(2);
      expect(flakyDeliveries[0]?.headers['x-freebase-event-id']).toBe(jobId);
      expect(flakyDeliveries[1]?.headers['x-freebase-event-id']).toBe(
        firstAttemptReq.headers['x-freebase-event-id'],
      );
      expect(flakyDeliveries[1]?.envelope.id).toBe(jobId);

      await request(server.app)
        .delete(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });

    it('marks job failed after exhausting max_attempts, replays failed and completed jobs via POST /system/jobs/:id/retry and MCP retry_job, and returns 409 CONFLICT on running/pending jobs', async () => {
      let shouldSucceed = false;
      getReceiver().setHandler('/hooks/exhaust-then-replay', () => {
        if (!shouldSucceed) {
          return { status: 500, body: { error: 'still down' } };
        }
        return { status: 200, body: { replayed: true } };
      });

      const trigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Exhaust Attempts Trigger',
          slug: 'exhaust-attempts-ep',
          kind: 'endpoint',
          endpoint_auth: 'public',
          endpoint_mode: 'async',
          max_attempts: 2,
          run_as: 'none',
          target_url: receiverUrl('/hooks/exhaust-then-replay'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const triggerId = readBody<ApiItemResponse<{ id: string }>>(trigRes).data.id;

      // Enqueue Job 1 (for HTTP /retry)
      const inv1Res = await request(server.app)
        .post('/system/automations/exhaust-attempts-ep')
        .send({ seq: 1 })
        .expect(202);
      const job1Id = readBody<ApiItemResponse<{ job_id: string }>>(inv1Res).data.job_id;

      // Wait for attempt 1 to return to pending, then advance next_run_at to exhaust attempt 2 -> 'failed'
      const waitAttempt1 = async (targetJobId: string): Promise<void> => {
        const dl = Date.now() + 5000;
        while (Date.now() < dl) {
          const check = await request(server.app)
            .get(`/system/jobs/${targetJobId}`)
            .set('Authorization', `Bearer ${adminAccessToken}`)
            .expect(200);
          const j = readBody<ApiItemResponse<SystemJobRow>>(check).data;
          if (j.attempts >= 1 && j.status === 'pending') {
            return;
          }
          await waitMs(20);
        }
      };

      await waitAttempt1(job1Id);
      await sql`
        UPDATE system_jobs
        SET next_run_at = now() - interval '1 second'
        WHERE id = ${job1Id}::uuid
      `.execute(server.dbClient.db);
      await runServerTickNow();

      const failedJob1 = await waitForJobStatus(job1Id, 'failed');
      expect(failedJob1.attempts).toBe(2);
      expect(failedJob1.last_status_code).toBe(500);

      // Enqueue Job 2 (for MCP retry_job) while receiver still returns 500
      const inv2Res = await request(server.app)
        .post('/system/automations/exhaust-attempts-ep')
        .send({ seq: 2 })
        .expect(202);
      const job2Id = readBody<ApiItemResponse<{ job_id: string }>>(inv2Res).data.job_id;
      await waitAttempt1(job2Id);
      await sql`
        UPDATE system_jobs
        SET next_run_at = now() - interval '1 second'
        WHERE id = ${job2Id}::uuid
      `.execute(server.dbClient.db);
      await runServerTickNow();
      await waitForJobStatus(job2Id, 'failed');

      // Flip upstream receiver healthy
      shouldSucceed = true;

      // 1. Replay Job 1 via HTTP POST /system/jobs/:id/retry -> completed
      const retry1Res = await request(server.app)
        .post(`/system/jobs/${job1Id}/retry`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      expect(readBody<ApiItemResponse<SystemJobRow>>(retry1Res).data.attempts).toBe(0);

      const replayedJob1 = await waitForJobStatus(job1Id, 'completed');
      expect(replayedJob1.attempts).toBe(1);
      expect(replayedJob1.response_body).toEqual({ replayed: true });

      // Calling /retry on a 'completed' job replays it cleanly (200 OK)
      const replayCompletedRes = await request(server.app)
        .post(`/system/jobs/${job1Id}/retry`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      expect(
        readBody<ApiItemResponse<SystemJobRow>>(replayCompletedRes).data.status,
      ).toBe('pending');
      await waitForJobStatus(job1Id, 'completed');

      // Calling /retry on a 'running' job still returns 409 CONFLICT
      const seededRunningRes = await sql<{ id: string }>`
        INSERT INTO system_jobs (
          trigger_id,
          status,
          event_type,
          payload,
          locked_at,
          next_run_at
        )
        VALUES (
          ${triggerId}::uuid,
          'running',
          'endpoint.invoke',
          '{}'::jsonb,
          now(),
          now() + interval '10 minutes'
        )
        RETURNING id
      `.execute(server.dbClient.db);
      const runningJobId = String(seededRunningRes.rows[0]?.id);

      const conflictRes = await request(server.app)
        .post(`/system/jobs/${runningJobId}/retry`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(409);
      expect(readBody<ApiErrorResponse>(conflictRes).error.code).toBe('CONFLICT');

      // 2. Grant aiBotUserId read + update on system_jobs and replay Job 2 via MCP retry_job
      const jobsPolRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'ai-bot-jobs-retry-policy',
          rules: [
            { table: 'system_jobs', action: 'read', columns: '*' },
            { table: 'system_jobs', action: 'update', columns: '*' },
          ],
        })
        .expect(201);
      const jobsPolId = readBody<ApiItemResponse<{ id: string }>>(jobsPolRes).data.id;
      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: aiBotUserId, policy_id: jobsPolId })
        .expect(201);

      const mcpRetryRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${aiBotApiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 'rj-1',
          method: 'tools/call',
          params: {
            name: 'retry_job',
            arguments: { id: job2Id },
          },
        })
        .expect(200);
      const mcpRetryParsed = parseToolText<{ data: SystemJobRow }>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(mcpRetryRes),
      );
      expect(mcpRetryParsed.isError).toBe(false);
      await waitForJobStatus(job2Id, 'completed');

      // Calling MCP retry_job on already-'completed' Job 2 replays it cleanly
      const mcpReplayCompletedRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${aiBotApiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 'rj-2',
          method: 'tools/call',
          params: {
            name: 'retry_job',
            arguments: { id: job2Id },
          },
        })
        .expect(200);
      const mcpReplayCompletedParsed = parseToolText<{ data: SystemJobRow }>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(mcpReplayCompletedRes),
      );
      expect(mcpReplayCompletedParsed.isError).toBe(false);
      await waitForJobStatus(job2Id, 'completed');

      // Calling MCP retry_job on a 'running' job returns CONFLICT isError: true
      const mcpConflictRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${aiBotApiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 'rj-3',
          method: 'tools/call',
          params: {
            name: 'retry_job',
            arguments: { id: runningJobId },
          },
        })
        .expect(200);
      const mcpConflictParsed = parseToolText<{ error: { code: string } }>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(mcpConflictRes),
      );
      expect(mcpConflictParsed.isError).toBe(true);
      expect(mcpConflictParsed.data.error.code).toBe('CONFLICT');

      await request(server.app)
        .delete(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      await request(server.app)
        .delete(`/system/policies/${jobsPolId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });

    it('reclaims stale running jobs older than triggersStaleLockMs (crash recovery) and fails suspended target user jobs without calling target_url', async () => {
      // 1. Crash recovery: stale 'running' job with locked_at older than triggersStaleLockMs (5000ms)
      const crashTrigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Crash Recovery Trigger',
          kind: 'endpoint',
          endpoint_auth: 'public',
          endpoint_mode: 'async',
          run_as: 'none',
          target_url: receiverUrl('/hooks/crash-recovery'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const crashTriggerId =
        readBody<ApiItemResponse<{ id: string }>>(crashTrigRes).data.id;

      const staleInsertRes = await sql<{ id: string }>`
        INSERT INTO system_jobs (
          trigger_id,
          status,
          event_type,
          trigger_depth,
          trigger_chain,
          payload,
          attempts,
          max_attempts,
          next_run_at,
          locked_at
        )
        VALUES (
          ${crashTriggerId}::uuid,
          'running',
          'endpoint.invoke',
          1,
          ARRAY[${crashTriggerId}]::text[],
          '{"body":{"crashedWorker":true},"query":{}}'::jsonb,
          1,
          5,
          now() - interval '60 seconds',
          now() - interval '30 seconds'
        )
        RETURNING id
      `.execute(server.dbClient.db);
      const staleJobId = String(staleInsertRes.rows[0]?.id);

      await runServerTickNow();

      const recoveredDelivery = await getReceiver().waitForDelivery(
        (d) => d.path === '/hooks/crash-recovery' && d.envelope.id === staleJobId,
      );
      expect(recoveredDelivery.envelope.data).toEqual({
        body: { crashedWorker: true },
        query: {},
      });
      const recoveredJob = await waitForJobStatus(staleJobId, 'completed');
      expect(recoveredJob.attempts).toBe(2);

      // 2. Suspending run_as_user_id before delivery marks job 'failed' without calling target_url
      const tempUserRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: 'suspend-before-delivery@example.com',
          kind: 'ai',
          is_admin: false,
          status: 'active',
        })
        .expect(201);
      const tempUserId = readBody<ApiItemResponse<{ id: string }>>(tempUserRes).data.id;

      const suspendTrigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Suspend Cutoff Schedule Trigger',
          kind: 'schedule',
          cron: '0 6 * * *',
          run_as: 'user',
          run_as_user_id: tempUserId,
          target_url: receiverUrl('/hooks/never-called-suspended'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const suspendTriggerId =
        readBody<ApiItemResponse<{ id: string }>>(suspendTrigRes).data.id;

      // Suspend user BEFORE the scheduled tick delivers
      await request(server.app)
        .patch(`/system/users/${tempUserId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ status: 'suspended' })
        .expect(200);

      const futureDay = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      await runServerTickNow(new Date(`${futureDay}T06:00:10.000Z`));

      const cutoffJobsRes = await request(server.app)
        .get('/system/jobs')
        .query({ filter: JSON.stringify({ trigger_id: { _equals: suspendTriggerId } }) })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      const cutoffJobs = readBody<ApiListResponse<SystemJobRow>>(cutoffJobsRes).data;
      expect(cutoffJobs).toHaveLength(1);
      expect(cutoffJobs[0]?.status).toBe('failed');
      expect(cutoffJobs[0]?.last_error).toContain('inactive');
      expect(
        getReceiver().deliveriesForPath('/hooks/never-called-suspended'),
      ).toHaveLength(0);

      await request(server.app)
        .delete('/system/triggers')
        .query({
          filter: JSON.stringify({ id: { _in: [crashTriggerId, suspendTriggerId] } }),
        })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });

    it('rejects direct POST/PATCH on /system/jobs with 400 BAD_REQUEST and enforces 409 CONFLICT on deleting running jobs while deleting finished jobs', async () => {
      const trigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Jobs Lifecycle Trigger',
          kind: 'endpoint',
          endpoint_auth: 'public',
          endpoint_mode: 'sync',
          run_as: 'none',
          target_url: receiverUrl('/hooks/jobs-lifecycle'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const triggerId = readBody<ApiItemResponse<{ id: string }>>(trigRes).data.id;

      // Direct POST /system/jobs and PATCH /system/jobs* return 400 BAD_REQUEST
      const postJobsRes = await request(server.app)
        .post('/system/jobs')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ trigger_id: triggerId, event_type: 'endpoint.invoke', payload: {} })
        .expect(400);
      expect(readBody<ApiErrorResponse>(postJobsRes).error.code).toBe('BAD_REQUEST');

      const patchJobsCollectionRes = await request(server.app)
        .patch('/system/jobs')
        .query({ filter: JSON.stringify({ status: { _equals: 'completed' } }) })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ status: 'pending' })
        .expect(400);
      expect(readBody<ApiErrorResponse>(patchJobsCollectionRes).error.code).toBe(
        'BAD_REQUEST',
      );

      // Seed 1 running job (fresh lock so worker won't reclaim it) and 2 finished jobs ('completed' & 'failed')
      const seededJobsRes = await sql<{ id: string; status: string }>`
        INSERT INTO system_jobs (
          trigger_id,
          status,
          event_type,
          payload,
          locked_at,
          completed_at
        )
        VALUES
          (${triggerId}::uuid, 'running', 'endpoint.invoke', '{}'::jsonb, now() + interval '5 minutes', NULL),
          (${triggerId}::uuid, 'completed', 'endpoint.invoke', '{}'::jsonb, NULL, now()),
          (${triggerId}::uuid, 'failed', 'endpoint.invoke', '{}'::jsonb, NULL, now())
        RETURNING id, status
      `.execute(server.dbClient.db);

      const runningJobId = String(
        seededJobsRes.rows.find((r) => r.status === 'running')?.id,
      );
      const completedJobId = String(
        seededJobsRes.rows.find((r) => r.status === 'completed')?.id,
      );
      const failedJobId = String(
        seededJobsRes.rows.find((r) => r.status === 'failed')?.id,
      );

      const patchJobByIdRes = await request(server.app)
        .patch(`/system/jobs/${completedJobId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ status: 'pending' })
        .expect(400);
      expect(readBody<ApiErrorResponse>(patchJobByIdRes).error.code).toBe('BAD_REQUEST');

      // DELETE /system/jobs/:id and DELETE /system/jobs?filter=... on 'running' job return 409 CONFLICT
      const delRunningSingle = await request(server.app)
        .delete(`/system/jobs/${runningJobId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(409);
      expect(readBody<ApiErrorResponse>(delRunningSingle).error.code).toBe('CONFLICT');

      const delRunningFilter = await request(server.app)
        .delete('/system/jobs')
        .query({ filter: JSON.stringify({ trigger_id: { _equals: triggerId } }) })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(409);
      expect(readBody<ApiErrorResponse>(delRunningFilter).error.code).toBe('CONFLICT');

      // DELETE /system/jobs/:id deletes 'completed' job cleanly
      await request(server.app)
        .delete(`/system/jobs/${completedJobId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);

      // DELETE /system/jobs?filter=... deletes remaining finished ('failed') job cleanly
      const bulkDeleteFinished = await request(server.app)
        .delete('/system/jobs')
        .query({
          filter: JSON.stringify({
            _and: [
              { trigger_id: { _equals: triggerId } },
              { status: { _in: ['completed', 'failed'] } },
            ],
          }),
        })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      expect(
        readBody<ApiListResponse<{ id: string }>>(bulkDeleteFinished).data.map(
          (r) => r.id,
        ),
      ).toEqual([failedJobId]);

      await request(server.app)
        .delete(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });
  });

  describe('7. Security, Access Concealment, Schema DDL Sync, Bounded Streaming & BigInt Regression Suite', () => {
    it('conceals unauthorized access as 404 BEFORE 400 on PATCH /system/triggers, PATCH /system/jobs, expired JWT automations, and unlisted MCP tools', async () => {
      // 1. Anonymous & non-admin PATCH /system/triggers (even WITHOUT ?filter= or with array ?filter=) and POST/PATCH /system/jobs return 404 (never 400!)
      for (const token of [null, humanAccessToken]) {
        for (const reqBuilder of [
          request(server.app).patch('/system/triggers').send({ enabled: false }),
          request(server.app)
            .patch('/system/triggers?filter=a&filter=b')
            .send({ enabled: false }),
          request(server.app).patch('/system/jobs').send({ status: 'pending' }),
          request(server.app)
            .post('/system/jobs')
            .send({ event_type: 'endpoint.invoke', payload: {} }),
          request(server.app)
            .patch('/system/jobs/550e8400-e29b-41d4-a716-446655440000')
            .send({ status: 'pending' }),
        ]) {
          const finalReq = token
            ? reqBuilder.set('Authorization', `Bearer ${token}`)
            : reqBuilder;
          const res = await finalReq.expect(404);
          expect(readBody<ApiErrorResponse>(res).error.code).toBe('NOT_FOUND');
        }
      }

      // 2. Expired JWT & malformed Bearer token on POST /system/automations/:idOrSlug return 404 NOT_FOUND across all auth modes (never 401!)
      const authOnlyEpRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Auth Only Privacy Ep',
          slug: 'privacy-auth-ep',
          kind: 'endpoint',
          endpoint_auth: 'authenticated',
          endpoint_mode: 'sync',
          run_as: 'actor',
          target_url: receiverUrl('/hooks/privacy-ep'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const policyOnlyEpRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Policy Only Privacy Ep',
          slug: 'privacy-policy-ep',
          kind: 'endpoint',
          endpoint_auth: 'policy',
          endpoint_mode: 'sync',
          run_as: 'actor',
          target_url: receiverUrl('/hooks/privacy-ep'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const publicEpRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Public Privacy Ep',
          slug: 'privacy-public-ep',
          kind: 'endpoint',
          endpoint_auth: 'public',
          endpoint_mode: 'sync',
          run_as: 'none',
          target_url: receiverUrl('/hooks/privacy-ep'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);

      const authOnlyId = readBody<ApiItemResponse<{ id: string }>>(authOnlyEpRes).data.id;
      const policyOnlyId =
        readBody<ApiItemResponse<{ id: string }>>(policyOnlyEpRes).data.id;
      const publicId = readBody<ApiItemResponse<{ id: string }>>(publicEpRes).data.id;

      const expiredJwt = signAccessToken(
        humanUserId,
        server.config.jwtSecret,
        60,
        Math.floor(Date.now() / 1000) - 3600,
      );

      for (const slug of [
        'privacy-auth-ep',
        'privacy-policy-ep',
        'does-not-exist-slug',
      ]) {
        const expRes = await request(server.app)
          .post(`/system/automations/${slug}`)
          .set('Authorization', `Bearer ${expiredJwt}`)
          .send({})
          .expect(404);
        expect(readBody<ApiErrorResponse>(expRes).error.code).toBe('NOT_FOUND');
      }

      // 3. Unprivileged AI bot (zero system_automations / system_jobs policies) calling unlisted MCP invoke_automation or retry_job gets NOT_FOUND even with empty args or targeting a public/authenticated endpoint!
      for (const mcpCall of [
        { name: 'invoke_automation', arguments: {} },
        { name: 'invoke_automation', arguments: { idOrSlug: 'privacy-public-ep' } },
        { name: 'invoke_automation', arguments: { idOrSlug: 'privacy-auth-ep' } },
        { name: 'retry_job', arguments: {} },
        {
          name: 'retry_job',
          arguments: { id: '550e8400-e29b-41d4-a716-446655440000' },
        },
      ]) {
        const mcpDenied = await request(server.app)
          .post('/system/mcp')
          .set('Authorization', `Bearer ${aiBotApiToken}`)
          .send({
            jsonrpc: '2.0',
            id: 'unlisted-check',
            method: 'tools/call',
            params: mcpCall,
          })
          .expect(200);
        const parsed = parseToolText<{ error: { code: string } }>(
          readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(mcpDenied),
        );
        expect(parsed.isError).toBe(true);
        expect(parsed.data.error.code).toBe('NOT_FOUND');
      }

      // 4. Scoped AI bot with system_automations policy allowing ONLY 'privacy-policy-ep' cannot invoke 'privacy-public-ep' or 'privacy-auth-ep' via MCP
      const scopedMcpPolRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'scoped-mcp-automation-only-policy-ep',
          rules: [
            {
              table: 'system_automations',
              action: 'create',
              columns: '*',
              rowFilter: { slug: { _equals: 'privacy-policy-ep' } },
            },
          ],
        })
        .expect(201);
      const scopedMcpPolId =
        readBody<ApiItemResponse<{ id: string }>>(scopedMcpPolRes).data.id;
      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: aiBotUserId, policy_id: scopedMcpPolId })
        .expect(201);

      for (const disallowedSlug of ['privacy-public-ep', 'privacy-auth-ep']) {
        const deniedPublicMcp = await request(server.app)
          .post('/system/mcp')
          .set('Authorization', `Bearer ${aiBotApiToken}`)
          .send({
            jsonrpc: '2.0',
            id: 'scoped-deny',
            method: 'tools/call',
            params: {
              name: 'invoke_automation',
              arguments: { idOrSlug: disallowedSlug },
            },
          })
          .expect(200);
        const parsed = parseToolText<{ error: { code: string } }>(
          readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(deniedPublicMcp),
        );
        expect(parsed.isError).toBe(true);
        expect(parsed.data.error.code).toBe('NOT_FOUND');
      }

      await request(server.app)
        .delete(`/system/policies/${scopedMcpPolId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      await request(server.app)
        .delete('/system/triggers')
        .query({
          filter: JSON.stringify({ id: { _in: [authOnlyId, policyOnlyId, publicId] } }),
        })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });

    it('enforces scoped rowFilter, checkFilter, and read-column projection on POST /system/jobs/:id/retry', async () => {
      const allowedTrigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Allowed Scoped Retry Trigger',
          kind: 'endpoint',
          endpoint_auth: 'public',
          endpoint_mode: 'sync',
          run_as: 'none',
          target_url: receiverUrl('/hooks/scoped-retry-ok'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const otherTrigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Other Trigger Outside Filter',
          kind: 'endpoint',
          endpoint_auth: 'public',
          endpoint_mode: 'sync',
          run_as: 'none',
          target_url: receiverUrl('/hooks/scoped-retry-other'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);

      const allowedTrigId =
        readBody<ApiItemResponse<{ id: string }>>(allowedTrigRes).data.id;
      const otherTrigId = readBody<ApiItemResponse<{ id: string }>>(otherTrigRes).data.id;

      // Seed:
      // 1) allowedFailedJob (max_attempts = 3 -> passes checkFilter)
      // 2) allowedCheckFailJob (max_attempts = 10 -> fails checkFilter <= 5!)
      // 3) otherFailedJob & otherCompletedJob (belong to otherTrigId -> outside rowFilter -> MUST return 404, never 409!)
      const seeded = await sql<{ id: string; label: string }>`
        INSERT INTO system_jobs (trigger_id, status, event_type, payload, response_body, max_attempts, attempts, completed_at)
        VALUES
          (${allowedTrigId}::uuid, 'failed', 'endpoint.invoke', '{"secretCustomerPii":"ssn-123"}'::jsonb, '{"err":"fail"}'::jsonb, 3, 3, now()),
          (${allowedTrigId}::uuid, 'failed', 'endpoint.invoke', '{"secretCustomerPii":"ssn-456"}'::jsonb, NULL, 10, 10, now()),
          (${otherTrigId}::uuid, 'failed', 'endpoint.invoke', '{}'::jsonb, NULL, 3, 3, now()),
          (${otherTrigId}::uuid, 'completed', 'endpoint.invoke', '{}'::jsonb, NULL, 3, 1, now())
        RETURNING id, max_attempts::text || ':' || status || ':' || trigger_id::text AS label
      `.execute(server.dbClient.db);

      const allowedOkJobId = String(seeded.rows[0]?.id);
      const allowedCheckBlockedJobId = String(seeded.rows[1]?.id);
      const otherFailedJobId = String(seeded.rows[2]?.id);
      const otherCompletedJobId = String(seeded.rows[3]?.id);

      // Grant humanUserId:
      // - update on system_jobs ONLY when trigger_id == allowedTrigId AND checkFilter max_attempts <= 5
      // - read on system_jobs ONLY for ['id', 'trigger_id', 'status', 'attempts'] (concealing payload & response_body!)
      const scopedJobsPolRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'human-scoped-jobs-retry',
          rules: [
            {
              table: 'system_jobs',
              action: 'update',
              columns: '*',
              rowFilter: { trigger_id: { _equals: allowedTrigId } },
              checkFilter: { max_attempts: { _lessThanOrEquals: 5 } },
            },
            {
              table: 'system_jobs',
              action: 'read',
              columns: ['id', 'trigger_id', 'status', 'attempts'],
              rowFilter: { trigger_id: { _equals: allowedTrigId } },
            },
          ],
        })
        .expect(201);
      const scopedJobsPolId =
        readBody<ApiItemResponse<{ id: string }>>(scopedJobsPolRes).data.id;
      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: humanUserId, policy_id: scopedJobsPolId })
        .expect(201);

      // Jobs outside rowFilter (both failed and completed!) return 404 NOT_FOUND — never 409!
      for (const outOfScopeId of [otherFailedJobId, otherCompletedJobId]) {
        const res = await request(server.app)
          .post(`/system/jobs/${outOfScopeId}/retry`)
          .set('Authorization', `Bearer ${humanAccessToken}`)
          .expect(404);
        expect(readBody<ApiErrorResponse>(res).error.code).toBe('NOT_FOUND');
      }

      // Job matching rowFilter but violating checkFilter returns 422 VALIDATION_ERROR and stays 'failed'
      const checkFailRes = await request(server.app)
        .post(`/system/jobs/${allowedCheckBlockedJobId}/retry`)
        .set('Authorization', `Bearer ${humanAccessToken}`)
        .expect(422);
      expect(readBody<ApiErrorResponse>(checkFailRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      // Permitted job retries cleanly AND conceals unpermitted read columns (payload, response_body)!
      const okRetryRes = await request(server.app)
        .post(`/system/jobs/${allowedOkJobId}/retry`)
        .set('Authorization', `Bearer ${humanAccessToken}`)
        .expect(200);
      const retryData = readBody<ApiItemResponse>(okRetryRes).data;
      expect(retryData).toEqual({
        id: allowedOkJobId,
        trigger_id: allowedTrigId,
        status: 'pending',
        attempts: 0,
      });
      expect(retryData).not.toHaveProperty('payload');
      expect(retryData).not.toHaveProperty('response_body');

      await waitForJobStatus(allowedOkJobId, 'completed');

      await request(server.app)
        .delete(`/system/policies/${scopedJobsPolId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      await request(server.app)
        .delete('/system/triggers')
        .query({
          filter: JSON.stringify({ id: { _in: [allowedTrigId, otherTrigId] } }),
        })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });

    it('syncs system_triggers across Schema Builder table/column renames & table deletes and survives raw SQL DROP TABLE without crashing', async () => {
      await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'temp_events',
          primaryKey: 'bigint',
          timestamps: false,
          columns: [{ name: 'stage', type: 'text', nullable: false }],
        })
        .expect(201);

      const trigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Schema Sync Data Trigger',
          kind: 'data',
          table_name: 'temp_events',
          actions: ['create', 'update'],
          watch_columns: ['stage'],
          run_as: 'none',
          target_url: receiverUrl('/hooks/schema-sync'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const triggerId = readBody<ApiItemResponse<{ id: string }>>(trigRes).data.id;

      // 1. Rename column 'stage' -> 'lifecycle_stage' AND rename table 'temp_events' -> 'lifecycle_events'
      await request(server.app)
        .patch('/system/schema/tables/temp_events/columns/stage')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ newName: 'lifecycle_stage' })
        .expect(200);

      await request(server.app)
        .patch('/system/schema/tables/temp_events')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ newName: 'lifecycle_events' })
        .expect(200);

      const afterRenameTrig = await request(server.app)
        .get(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      const renamedTrigData =
        readBody<ApiItemResponse<{ table_name: string; watch_columns: string[] }>>(
          afterRenameTrig,
        ).data;
      expect(renamedTrigData.table_name).toBe('lifecycle_events');
      expect(renamedTrigData.watch_columns).toEqual(['lifecycle_stage']);

      // Writing to renamed table fires the trigger!
      const createdEv = await request(server.app)
        .post('/lifecycle_events')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ lifecycle_stage: 'started' })
        .expect(201);
      const evId = readBody<ApiItemResponse<{ id: string }>>(createdEv).data.id;

      const delivery = await getReceiver().waitForDelivery(
        (d) =>
          d.path === '/hooks/schema-sync' && readRecordField(d.envelope, 'id') === evId,
      );
      expect(delivery.envelope.data.table).toBe('lifecycle_events');

      // 2. Delete table via Schema Builder -> pauses trigger (enabled: false) while keeping job history intact
      await request(server.app)
        .delete('/system/schema/tables/lifecycle_events?confirmDelete=true')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);

      const afterDropTrig = await request(server.app)
        .get(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      expect(
        readBody<ApiItemResponse<{ enabled: boolean }>>(afterDropTrig).data.enabled,
      ).toBe(false);

      // Attempting to re-enable while target table is deleted fails with 422 VALIDATION_ERROR
      await request(server.app)
        .patch(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ enabled: true })
        .expect(422);

      // 3. Raw SQL DROP TABLE while an enabled data trigger points to it -> writes never crash, and PATCH { enabled: false } succeeds!
      await request(server.app)
        .post('/system/schema/tables')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'raw_dropped_items',
          primaryKey: 'bigint',
          timestamps: false,
          columns: [{ name: 'label', type: 'text', nullable: false }],
        })
        .expect(201);

      const rawTrigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Raw SQL Dropped Table Trigger',
          kind: 'data',
          table_name: 'raw_dropped_items',
          actions: ['create'],
          filter: { label: { _equals: 'match' } },
          watch_columns: ['label'],
          run_as: 'none',
          target_url: receiverUrl('/hooks/raw-drop'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const rawTrigId = readBody<ApiItemResponse<{ id: string }>>(rawTrigRes).data.id;

      await sql`DROP TABLE raw_dropped_items`.execute(server.dbClient.db);
      await request(server.app)
        .post('/system/schema/refresh')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);

      // Writes to other tables succeed cleanly
      await request(server.app)
        .post('/orders')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ title: 'Unaffected After Raw Drop', status: 'pending', amount: 10 })
        .expect(201);

      // Admin can disable the broken trigger via PATCH { enabled: false } without 422!
      const disableRawRes = await request(server.app)
        .patch(`/system/triggers/${rawTrigId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ enabled: false })
        .expect(200);
      expect(
        readBody<ApiItemResponse<{ enabled: boolean }>>(disableRawRes).data.enabled,
      ).toBe(false);

      await request(server.app)
        .delete('/system/triggers')
        .query({ filter: JSON.stringify({ id: { _in: [triggerId, rawTrigId] } }) })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });

    it('conceals signing_secret, webhook_secret_hash, and webhook_secret over live WebSocket subscriptions on system_triggers', async () => {
      // Enable WebSockets on system_triggers
      await request(server.app)
        .patch('/system/tables')
        .query({ filter: JSON.stringify({ name: { _equals: 'system_triggers' } }) })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ websockets_enabled: true })
        .expect(200);

      const wsMessages: WebSocketServerMessage[] = [];
      const ws = new WebSocket(`ws://127.0.0.1:${server.config.port}/system/websockets`, {
        headers: { Authorization: `Bearer ${adminAccessToken}` },
      });

      try {
        await new Promise<void>((resolve, reject) => {
          ws.once('open', () => {
            resolve();
          });
          ws.once('error', reject);
        });

        ws.on('message', (raw) => {
          const text = Buffer.isBuffer(raw)
            ? raw.toString('utf8')
            : Buffer.from(raw as ArrayBuffer).toString('utf8');
          wsMessages.push(JSON.parse(text) as WebSocketServerMessage);
        });

        ws.send(
          JSON.stringify({
            type: 'subscribe',
            id: 'sub-triggers',
            table: 'system_triggers',
          }),
        );

        const subDeadline = Date.now() + 3000;
        while (Date.now() < subDeadline) {
          if (wsMessages.some((m) => m.type === 'subscribed')) {
            break;
          }
          await waitMs(15);
        }
        expect(wsMessages.some((m) => m.type === 'subscribed')).toBe(true);

        const createRes = await request(server.app)
          .post('/system/triggers')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            name: 'WS Concealed Trigger',
            slug: 'ws-concealed-ep',
            kind: 'endpoint',
            endpoint_auth: 'secret',
            webhook_secret: 'ws_plain_webhook_secret_999',
            run_as: 'none',
            target_url: receiverUrl('/hooks/ws-conceal'),
            signing_secret: SIGNING_SECRET,
          })
          .expect(201);
        const wsTrigId = readBody<ApiItemResponse<{ id: string }>>(createRes).data.id;

        const eventDeadline = Date.now() + 3000;
        while (Date.now() < eventDeadline) {
          if (
            wsMessages.some(
              (m) =>
                m.type === 'event' && m.action === 'create' && m.data.id === wsTrigId,
            )
          ) {
            break;
          }
          await waitMs(15);
        }

        const createEv = wsMessages.find(
          (m): m is Extract<WebSocketServerMessage, { type: 'event' }> =>
            m.type === 'event' && m.action === 'create' && m.data.id === wsTrigId,
        );
        expect(createEv).toBeDefined();
        expect(createEv?.data.name).toBe('WS Concealed Trigger');
        expect(createEv?.data).not.toHaveProperty('signing_secret');
        expect(createEv?.data).not.toHaveProperty('webhook_secret_hash');
        expect(createEv?.data).not.toHaveProperty('webhook_secret');
        expect(JSON.stringify(createEv)).not.toContain(SIGNING_SECRET);
        expect(JSON.stringify(createEv)).not.toContain('ws_plain_webhook_secret_999');

        await request(server.app)
          .delete(`/system/triggers/${wsTrigId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .expect(200);
      } finally {
        ws.close();
        await request(server.app)
          .patch('/system/tables')
          .query({ filter: JSON.stringify({ name: { _equals: 'system_triggers' } }) })
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({ websockets_enabled: false })
          .expect(200);
      }
    });

    it('caps oversized upstream HTTP response bodies at 256 KiB, strips NUL bytes safely for jsonb, and preserves 64-bit bigint IDs > 2^53 as strings', async () => {
      // 1. Oversized (> 256 KiB) + NUL-byte upstream response handling on both sync and async endpoints
      const oversizedPayload = `{"nul":"a\\u0000b","pad":"${'X'.repeat(MAX_UPSTREAM_RESPONSE_BYTES + 40_000)}"}`;
      getReceiver().setHandler('/hooks/oversized-body', () => ({
        status: 200,
        body: oversizedPayload,
      }));
      getReceiver().setHandler('/hooks/nul-byte-json', () => ({
        status: 200,
        body: { ok: true, dirty: 'hello\u0000world' },
      }));

      const syncHugeRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Sync Huge Response Ep',
          slug: 'sync-huge-ep',
          kind: 'endpoint',
          endpoint_auth: 'public',
          endpoint_mode: 'sync',
          run_as: 'none',
          target_url: receiverUrl('/hooks/oversized-body'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const asyncHugeRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Async Huge Response Ep',
          slug: 'async-huge-ep',
          kind: 'endpoint',
          endpoint_auth: 'public',
          endpoint_mode: 'async',
          run_as: 'none',
          target_url: receiverUrl('/hooks/oversized-body'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const nulSyncRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Sync NUL Byte Ep',
          slug: 'sync-nul-ep',
          kind: 'endpoint',
          endpoint_auth: 'public',
          endpoint_mode: 'sync',
          run_as: 'none',
          target_url: receiverUrl('/hooks/nul-byte-json'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);

      const syncHugeId = readBody<ApiItemResponse<{ id: string }>>(syncHugeRes).data.id;
      const asyncHugeId = readBody<ApiItemResponse<{ id: string }>>(asyncHugeRes).data.id;
      const nulSyncId = readBody<ApiItemResponse<{ id: string }>>(nulSyncRes).data.id;

      // Sync oversized response -> 502 UPSTREAM_ERROR + truncated marker in system_jobs
      const syncErr = await request(server.app)
        .post('/system/automations/sync-huge-ep')
        .send({})
        .expect(502);
      expect(readBody<ApiErrorResponse>(syncErr).error.code).toBe('UPSTREAM_ERROR');

      // Async oversized 200 response -> bounded read completes job with truncated metadata (no OOM, no infinite retry!)
      const asyncQueued = await request(server.app)
        .post('/system/automations/async-huge-ep')
        .send({})
        .expect(202);
      const asyncJobId =
        readBody<ApiItemResponse<{ job_id: string }>>(asyncQueued).data.job_id;
      const completedHugeJob = await waitForJobStatus(asyncJobId, 'completed');
      expect(completedHugeJob.response_body).toMatchObject({
        truncated: true,
        max_bytes: MAX_UPSTREAM_RESPONSE_BYTES,
      });

      // NUL byte in upstream JSON -> sanitized cleanly without Postgres 22P05 error
      const nulOk = await request(server.app)
        .post('/system/automations/sync-nul-ep')
        .send({})
        .expect(200);
      expect(readBody<ApiItemResponse>(nulOk).data).toMatchObject({
        status: 'completed',
        result: { ok: true, dirty: 'helloworld' },
      });

      // 2. 64-bit bigint ID > Number.MAX_SAFE_INTEGER ('9007199254740993') preserved as string in system_jobs.payload and outbound webhooks!
      const bigIntTrigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'BigInt Precision Trigger',
          kind: 'data',
          table_name: 'orders',
          actions: ['create', 'update', 'delete'],
          run_as: 'none',
          target_url: receiverUrl('/hooks/bigint-precision'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const bigIntTrigId =
        readBody<ApiItemResponse<{ id: string }>>(bigIntTrigRes).data.id;

      const exact64BitId = '9007199254740993'; // 2^53 + 1
      const createBigRes = await request(server.app)
        .post('/orders')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          id: exact64BitId,
          title: '64-Bit Precision Order',
          status: 'pending',
          amount: 100,
        })
        .expect(201);
      expect(readBody<ApiItemResponse<{ id: unknown }>>(createBigRes).data.id).toBe(
        exact64BitId,
      );

      await request(server.app)
        .patch(`/orders/${exact64BitId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ status: 'paid' })
        .expect(200);

      const bigUpdateDelivery = await getReceiver().waitForDelivery(
        (d) =>
          d.path === '/hooks/bigint-precision' &&
          d.envelope.event === 'data.update' &&
          readRecordField(d.envelope, 'id') === exact64BitId,
      );

      const updRecord = bigUpdateDelivery.envelope.data.record as Record<string, unknown>;
      const prevRecord = bigUpdateDelivery.envelope.data.previous_record as Record<
        string,
        unknown
      >;
      expect(typeof updRecord.id).toBe('string');
      expect(updRecord.id).toBe('9007199254740993');
      expect(typeof prevRecord.id).toBe('string');
      expect(prevRecord.id).toBe('9007199254740993');

      // Also verify stored system_jobs.payload in Postgres preserves string "9007199254740993"
      const storedJobRes = await request(server.app)
        .get(`/system/jobs/${bigUpdateDelivery.envelope.id}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      const storedJob = readBody<ApiItemResponse<SystemJobRow>>(storedJobRes).data;
      expect((storedJob.payload.record as Record<string, unknown>).id).toBe(
        '9007199254740993',
      );
      expect((storedJob.payload.previous_record as Record<string, unknown>).id).toBe(
        '9007199254740993',
      );

      await request(server.app)
        .delete(`/orders/${exact64BitId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      const bigDeleteDelivery = await getReceiver().waitForDelivery(
        (d) =>
          d.path === '/hooks/bigint-precision' &&
          d.envelope.event === 'data.delete' &&
          readRecordField(d.envelope, 'id') === exact64BitId,
      );
      expect((bigDeleteDelivery.envelope.data.record as Record<string, unknown>).id).toBe(
        '9007199254740993',
      );

      await request(server.app)
        .delete('/system/triggers')
        .query({
          filter: JSON.stringify({
            id: { _in: [syncHugeId, asyncHugeId, nulSyncId, bigIntTrigId] },
          }),
        })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });
  });

  describe('8. Webhooks V1 Phase 1: Ping, Hourly Health Stats, Attempt History & Replay Completed', () => {
    it('supports POST /system/triggers/:id/ping in ping mode, Dev sample mode, rejects sample mode in production, and enforces SSRF blocking', async () => {
      getReceiver().setHandler('/hooks/phase1-ping', () => ({
        status: 200,
        body: { pong: true },
      }));

      const trigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Phase1 Ping Trigger',
          kind: 'data',
          table_name: 'orders',
          actions: ['create'],
          run_as: 'none',
          target_url: receiverUrl('/hooks/phase1-ping'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const triggerId = readBody<ApiItemResponse<{ id: string }>>(trigRes).data.id;

      // Non-admin is concealed as 404 (even with invalid mode)
      await request(server.app)
        .post(`/system/triggers/${triggerId}/ping`)
        .set('Authorization', `Bearer ${humanAccessToken}`)
        .send({ mode: 'invalid-mode' })
        .expect(404);

      // 1. Default ping mode (omitted body)
      const pingRes = await request(server.app)
        .post(`/system/triggers/${triggerId}/ping`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({})
        .expect(200);
      const pingData = readBody<ApiItemResponse<PingTriggerResult>>(pingRes).data;
      expect(pingData.ok).toBe(true);
      expect(pingData.status_code).toBe(200);
      expect(pingData.duration_ms).toBeGreaterThanOrEqual(0);
      expect(pingData.response_body).toEqual({ pong: true });

      const pingDelivery = await getReceiver().waitForDelivery(
        (d) =>
          d.path === '/hooks/phase1-ping' && d.headers['x-freebase-event'] === 'ping',
      );
      expect(
        verifySignedWebhookSignature({
          rawBody: pingDelivery.rawBody,
          signatureHeader: pingDelivery.headers['x-freebase-signature'] ?? '',
          signingSecret: SIGNING_SECRET,
        }),
      ).toBe(true);
      expect(pingDelivery.headers['x-freebase-event']).toBe('ping');

      // Ping does not create system_jobs rows
      const jobsAfterPing = await request(server.app)
        .get('/system/jobs')
        .query({ filter: JSON.stringify({ trigger_id: { _equals: triggerId } }) })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      expect(readBody<ApiListResponse<SystemJobRow>>(jobsAfterPing).data).toHaveLength(0);

      // 2. Sample mode in Dev sends fake record payload matching table schema
      const sampleRes = await request(server.app)
        .post(`/system/triggers/${triggerId}/ping`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ mode: 'sample' })
        .expect(200);
      const sampleData = readBody<ApiItemResponse<PingTriggerResult>>(sampleRes).data;
      expect(sampleData.ok).toBe(true);
      expect(sampleData.status_code).toBe(200);

      const sampleDelivery = await getReceiver().waitForDelivery(
        (d) => d.path === '/hooks/phase1-ping' && d.envelope.event === 'data.create',
      );
      expect(sampleDelivery.envelope.data.table).toBe('orders');
      expect(sampleDelivery.envelope.data.record).toBeDefined();

      // 3. Sample mode is rejected with 400 BAD_REQUEST in production
      const prevNodeEnv = process.env.NODE_ENV;
      try {
        process.env.NODE_ENV = 'production';
        const prodRejectRes = await request(server.app)
          .post(`/system/triggers/${triggerId}/ping`)
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({ mode: 'sample' })
          .expect(400);
        expect(readBody<ApiErrorResponse>(prodRejectRes).error.code).toBe('BAD_REQUEST');
      } finally {
        if (prevNodeEnv === undefined) {
          delete process.env.NODE_ENV;
        } else {
          process.env.NODE_ENV = prevNodeEnv;
        }
      }

      // 4. SSRF blocking on ping when triggersAllowPrivateTargets is false
      if (!pg) {
        throw new Error('Test postgres instance is not initialized');
      }
      await sql`CREATE SCHEMA IF NOT EXISTS ping_ssrf_test`.execute(server.dbClient.db);
      const ssrfStorageDir = await mkdtemp(
        path.join(os.tmpdir(), 'freebase-triggers-ping-ssrf-'),
      );
      const prevSsrfEnv = process.env.TEST_PHASE1_SSRF_URL;
      process.env.TEST_PHASE1_SSRF_URL = 'http://127.0.0.1:9999/ssrf-blocked';
      const ssrfServer = await createFreebaseServer({
        config: {
          databaseUrl: pg.connectionString,
          databaseSchema: 'ping_ssrf_test',
          jwtSecret: 'ping-ssrf-test-jwt-secret-key-32chars!!',
          cursorSecret: 'ping-ssrf-test-cursor-secret-32chars!!',
          enableSystemTables: true,
          bootstrapOpenAccess: false,
          adminEmail: ADMIN_EMAIL,
          adminPassword: ADMIN_PASSWORD,
          storageDriver: 'local',
          storageLocalDir: ssrfStorageDir,
          triggersWorkerEnabled: false,
          triggersAllowPrivateTargets: false,
          logRequests: false,
        },
      });
      try {
        await ssrfServer.start(0);
        const loginRes = await request(ssrfServer.app)
          .post('/system/login')
          .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })
          .expect(200);
        const ssrfAdminToken =
          readBody<ApiItemResponse<LoginPayload>>(loginRes).data.access_token;

        const ssrfTrigRes = await request(ssrfServer.app)
          .post('/system/triggers')
          .set('Authorization', `Bearer ${ssrfAdminToken}`)
          .send({
            name: 'SSRF Env Target Trigger',
            slug: 'ssrf-env-target',
            kind: 'endpoint',
            endpoint_auth: 'public',
            endpoint_mode: 'async',
            run_as: 'none',
            target_url: '$ENV.TEST_PHASE1_SSRF_URL',
            signing_secret: SIGNING_SECRET,
          })
          .expect(201);
        const ssrfTrigId = readBody<ApiItemResponse<{ id: string }>>(ssrfTrigRes).data.id;

        const ssrfPingRes = await request(ssrfServer.app)
          .post(`/system/triggers/${ssrfTrigId}/ping`)
          .set('Authorization', `Bearer ${ssrfAdminToken}`)
          .send({ mode: 'ping' })
          .expect(200);
        const ssrfPingData =
          readBody<ApiItemResponse<PingTriggerResult>>(ssrfPingRes).data;
        expect(ssrfPingData.ok).toBe(false);
        expect(ssrfPingData.status_code).toBeNull();
        expect(ssrfPingData.error).toBeTruthy();
      } finally {
        await ssrfServer.stop();
        await rm(ssrfStorageDir, { recursive: true, force: true });
        await sql`DROP SCHEMA IF EXISTS ping_ssrf_test CASCADE`.execute(
          server.dbClient.db,
        );
        if (prevSsrfEnv === undefined) {
          delete process.env.TEST_PHASE1_SSRF_URL;
        } else {
          process.env.TEST_PHASE1_SSRF_URL = prevSsrfEnv;
        }
      }

      await request(server.app)
        .delete(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });

    it('flushes and reads hourly health stats via GET /system/triggers/stats and GET /system/triggers/:id/stats', async () => {
      let callCount = 0;
      getReceiver().setHandler('/hooks/phase1-stats', () => {
        callCount += 1;
        if (callCount === 3) {
          return { status: 500, body: { error: 'boom' } };
        }
        return { status: 200, body: { ok: callCount } };
      });

      const trigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Phase1 Health Stats Trigger',
          slug: 'phase1-stats-ep',
          kind: 'endpoint',
          endpoint_auth: 'public',
          endpoint_mode: 'async',
          max_attempts: 1,
          run_as: 'none',
          target_url: receiverUrl('/hooks/phase1-stats'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const triggerId = readBody<ApiItemResponse<{ id: string }>>(trigRes).data.id;

      // Fire 2 successes and 1 failure
      const jobIds: string[] = [];
      for (let i = 1; i <= 3; i += 1) {
        const inv = await request(server.app)
          .post('/system/automations/phase1-stats-ep')
          .send({ n: i })
          .expect(202);
        jobIds.push(readBody<ApiItemResponse<{ job_id: string }>>(inv).data.job_id);
      }

      const [jobId1, jobId2, jobId3] = jobIds;
      if (!jobId1 || !jobId2 || !jobId3) {
        throw new Error('Expected 3 job IDs');
      }
      await waitForJobStatus(jobId1, 'completed');
      await waitForJobStatus(jobId2, 'completed');
      await waitForJobStatus(jobId3, 'failed');

      // Single-trigger stats (auto-flushes in-memory tallies)
      const singleRes = await request(server.app)
        .get(`/system/triggers/${triggerId}/stats`)
        .query({ window: '24h' })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      const singleStats = readBody<ApiItemResponse<TriggerHealthStats>>(singleRes).data;
      expect(singleStats.trigger_id).toBe(triggerId);
      expect(singleStats.success_count).toBe(2);
      expect(singleStats.failed_count).toBe(1);
      expect(singleStats.success_rate).toBeCloseTo(2 / 3, 3);
      expect(singleStats.avg_duration_ms).not.toBeNull();
      expect(singleStats.last_fired_at).not.toBeNull();

      // All-triggers stats list
      const allRes = await request(server.app)
        .get('/system/triggers/stats')
        .query({ window: '7d' })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      const allStats = readBody<ApiListResponse<TriggerHealthStats>>(allRes).data;
      const found = allStats.find((s) => s.trigger_id === triggerId);
      expect(found).toBeDefined();
      expect(found?.success_count).toBe(2);
      expect(found?.failed_count).toBe(1);

      // Invalid window returns 400 for admin, 404 for non-admin
      const badWinAdmin = await request(server.app)
        .get('/system/triggers/stats')
        .query({ window: '90d' })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(400);
      expect(readBody<ApiErrorResponse>(badWinAdmin).error.code).toBe('BAD_REQUEST');

      await request(server.app)
        .get('/system/triggers/stats')
        .query({ window: '90d' })
        .set('Authorization', `Bearer ${humanAccessToken}`)
        .expect(404);

      // Direct writes to system_trigger_stats_hourly are rejected with 400 BAD_REQUEST
      await request(server.app)
        .post('/system/trigger_stats_hourly')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ trigger_id: triggerId, bucket_hour: new Date().toISOString() })
        .expect(400);

      await request(server.app)
        .delete(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });

    it('records per-attempt delivery history across retries and completed-job replays via GET /system/jobs/:id/attempts and documents Phase 1 routes in OpenAPI', async () => {
      let attemptSeq = 0;
      getReceiver().setHandler('/hooks/phase1-attempts', () => {
        attemptSeq += 1;
        if (attemptSeq === 1) {
          return { status: 503, body: { err: 'try1' } };
        }
        if (attemptSeq === 2) {
          return { status: 500, body: { err: 'try2' } };
        }
        return { status: 200, body: { ok: `try${attemptSeq}` } };
      });

      const trigRes = await request(server.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'Phase1 Attempts Trigger',
          slug: 'phase1-attempts-ep',
          kind: 'endpoint',
          endpoint_auth: 'public',
          endpoint_mode: 'async',
          max_attempts: 2,
          run_as: 'none',
          target_url: receiverUrl('/hooks/phase1-attempts'),
          signing_secret: SIGNING_SECRET,
        })
        .expect(201);
      const triggerId = readBody<ApiItemResponse<{ id: string }>>(trigRes).data.id;

      const invRes = await request(server.app)
        .post('/system/automations/phase1-attempts-ep')
        .send({ hello: 'attempts' })
        .expect(202);
      const jobId = readBody<ApiItemResponse<{ job_id: string }>>(invRes).data.job_id;

      // Wait for attempt 1 (503 -> pending), then advance next_run_at for attempt 2 (500 -> failed)
      const dl = Date.now() + 5000;
      while (Date.now() < dl) {
        const check = await request(server.app)
          .get(`/system/jobs/${jobId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .expect(200);
        const j = readBody<ApiItemResponse<SystemJobRow>>(check).data;
        if (j.attempts >= 1 && j.status === 'pending') {
          break;
        }
        await waitMs(20);
      }
      await sql`
        UPDATE system_jobs
        SET next_run_at = now() - interval '1 second'
        WHERE id = ${jobId}::uuid
      `.execute(server.dbClient.db);
      await runServerTickNow();
      await waitForJobStatus(jobId, 'failed');

      // Replay failed job -> attempt 3 succeeds (200 -> completed)
      await request(server.app)
        .post(`/system/jobs/${jobId}/retry`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      await waitForJobStatus(jobId, 'completed');

      // Replay completed job -> attempt 4 succeeds (200 -> completed)
      await request(server.app)
        .post(`/system/jobs/${jobId}/retry`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      await waitForJobStatus(jobId, 'completed');

      // Fetch attempt history via GET /system/jobs/:id/attempts
      const attemptsRes = await request(server.app)
        .get(`/system/jobs/${jobId}/attempts`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      const attempts = readBody<ApiListResponse<SystemJobAttemptRow>>(attemptsRes).data;
      expect(attempts).toHaveLength(4);
      expect(attempts.map((a) => a.attempt_number)).toEqual([1, 2, 3, 4]);
      expect(attempts.map((a) => a.status_code)).toEqual([503, 500, 200, 200]);
      expect(attempts[0]?.response_body).toEqual({ err: 'try1' });
      expect(attempts[0]?.error).toBeTruthy();
      expect(attempts[1]?.response_body).toEqual({ err: 'try2' });
      expect(attempts[1]?.error).toBeTruthy();
      expect(attempts[2]?.response_body).toEqual({ ok: 'try3' });
      expect(attempts[2]?.error).toBeNull();
      expect(attempts[3]?.response_body).toEqual({ ok: 'try4' });
      expect(attempts[3]?.error).toBeNull();

      // Non-admin is concealed as 404
      await request(server.app)
        .get(`/system/jobs/${jobId}/attempts`)
        .set('Authorization', `Bearer ${humanAccessToken}`)
        .expect(404);

      // Direct writes to system_job_attempts are rejected with 400 BAD_REQUEST
      await request(server.app)
        .post('/system/job_attempts')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          job_id: jobId,
          attempt_number: 99,
          duration_ms: 1,
          started_at: new Date().toISOString(),
          finished_at: new Date().toISOString(),
        })
        .expect(400);

      // Verify OpenAPI documents all new Phase 1 routes for admin
      const openApiRes = await request(server.app)
        .get('/system/openapi.json')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
      const openApiPaths =
        (openApiRes.body as { paths?: Record<string, unknown> }).paths ?? {};
      expect(openApiPaths).toHaveProperty('/system/triggers/stats');
      expect(openApiPaths).toHaveProperty('/system/triggers/{id}/stats');
      expect(openApiPaths).toHaveProperty('/system/triggers/{id}/ping');
      expect(openApiPaths).toHaveProperty('/system/jobs/{id}/attempts');
      expect(openApiPaths).toHaveProperty('/system/jobs/{id}/retry');

      await request(server.app)
        .delete(`/system/triggers/${triggerId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);
    });
  });

  describe('Webhooks V1 Phase 2: Direct webhooks & circuit breaker', () => {
    it('delivers direct webhooks with inline $ENV custom_headers, policy-masked payload_template, signed rendered body, and sample ping rendering', async () => {
      const envKey = 'PHASE2_PARTNER_API_KEY';
      const prevEnv = process.env[envKey];
      process.env[envKey] = 'partner-secret-token-999';

      try {
        // Reject reserved header names with 422 VALIDATION_ERROR
        const badHeaderRes = await request(server.app)
          .post('/system/triggers')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            name: 'Bad Reserved Header Trigger',
            kind: 'data',
            table_name: 'orders',
            actions: ['create'],
            run_as: 'none',
            target_url: receiverUrl('/hooks/phase2-bad'),
            signing_secret: SIGNING_SECRET,
            custom_headers: { 'X-Freebase-Signature': 'forged' },
          })
          .expect(422);
        expect(readBody<ApiErrorResponse>(badHeaderRes).error.code).toBe(
          'VALIDATION_ERROR',
        );

        getReceiver().setHandler('/hooks/phase2-direct', () => ({
          status: 200,
          body: { accepted: true },
        }));

        // Create a role + policy for botUser that hides `notes` on `orders`
        const restrictedPolicyRes = await request(server.app)
          .post('/system/policies')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            name: 'phase2_orders_masked_policy',
            rules: [
              {
                table: 'orders',
                action: 'read',
                columns: ['id', 'title', 'status', 'amount'],
              },
            ],
          })
          .expect(201);
        const restrictedPolicyId =
          readBody<ApiItemResponse<{ id: string }>>(restrictedPolicyRes).data.id;

        const restrictedUserRes = await request(server.app)
          .post('/system/users')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            email: 'phase2-masked-bot@test.local',
            password: 'BotPassword123!',
            kind: 'ai',
          })
          .expect(201);
        const restrictedUserId =
          readBody<ApiItemResponse<{ id: string }>>(restrictedUserRes).data.id;

        await request(server.app)
          .post('/system/user_policies')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            user_id: restrictedUserId,
            policy_id: restrictedPolicyId,
          })
          .expect(201);

        const trigRes = await request(server.app)
          .post('/system/triggers')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            name: 'Phase2 Direct Webhook',
            kind: 'data',
            table_name: 'orders',
            actions: ['create'],
            run_as: 'user',
            run_as_user_id: restrictedUserId,
            target_url: receiverUrl('/hooks/phase2-direct'),
            signing_secret: SIGNING_SECRET,
            custom_headers: {
              Authorization: `Bearer $ENV.${envKey}`,
              'X-Channel': 'orders-feed',
            },
            payload_template: {
              text: 'New order: {{data.record.title}} ({{data.record.status}})',
              amount: '{{data.record.amount}}',
              concealedNotes: '{{data.record.notes}}',
              event: '{{event}}',
            },
          })
          .expect(201);
        const triggerId = readBody<ApiItemResponse<{ id: string }>>(trigRes).data.id;

        await request(server.app)
          .post('/orders')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            title: 'Direct Webhook Order',
            status: 'paid',
            amount: 250,
            notes: 'top-secret-internal-note',
          })
          .expect(201);

        const captured = await getReceiver().waitForDelivery(
          (d) => d.path === '/hooks/phase2-direct',
        );

        // Verify custom headers resolved and signed headers preserved
        expect(captured.headers['authorization']).toBe('Bearer partner-secret-token-999');
        expect(captured.headers['x-channel']).toBe('orders-feed');
        expect(captured.headers['content-type']).toBe('application/json');
        expect(captured.headers['x-freebase-event']).toBe('data.create');

        // Verify rendered payload preserves native number type and masks blocked `notes`
        const parsedBody = JSON.parse(captured.rawBody) as Record<string, unknown>;
        expect(parsedBody).toEqual({
          text: 'New order: Direct Webhook Order (paid)',
          amount: 250,
          concealedNotes: null,
          event: 'data.create',
        });

        // Verify HMAC signature signs the final rendered body
        const sigHeader = captured.headers['x-freebase-signature'] ?? '';
        expect(
          verifySignedWebhookSignature({
            rawBody: captured.rawBody,
            signatureHeader: sigHeader,
            signingSecret: SIGNING_SECRET,
          }),
        ).toBe(true);

        // Verify ping (mode: 'sample') sends custom_headers and renders payload_template
        const pingSampleRes = await request(server.app)
          .post(`/system/triggers/${triggerId}/ping`)
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({ mode: 'sample' })
          .expect(200);
        expect(readBody<ApiItemResponse<{ ok: boolean }>>(pingSampleRes).data.ok).toBe(
          true,
        );

        const allDeliveries = getReceiver().deliveriesForPath('/hooks/phase2-direct');
        const sampleDelivery = allDeliveries[allDeliveries.length - 1];
        expect(sampleDelivery?.headers['authorization']).toBe(
          'Bearer partner-secret-token-999',
        );
        const sampleBody = JSON.parse(sampleDelivery?.rawBody ?? '{}') as Record<
          string,
          unknown
        >;
        expect(typeof sampleBody.text).toBe('string');
        expect(sampleBody.event).toBe('data.create');

        await request(server.app)
          .delete(`/system/triggers/${triggerId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .expect(200);
      } finally {
        if (prevEnv === undefined) {
          Reflect.deleteProperty(process.env, envKey);
        } else {
          process.env[envKey] = prevEnv;
        }
      }
    });

    it('auto-pauses dead endpoints after threshold consecutive failures, skips new enqueues, resets on resume PATCH, and resets consecutive_failures on success', async () => {
      if (!pg) {
        throw new Error('Expected Postgres instance');
      }
      await sql`CREATE SCHEMA IF NOT EXISTS cb_test`.execute(server.dbClient.db);

      const cbStorageDir = await mkdtemp(path.join(os.tmpdir(), 'freebase-triggers-cb-'));
      const cbServer = await createFreebaseServer({
        config: {
          databaseUrl: pg.connectionString,
          databaseSchema: 'cb_test',
          jwtSecret: 'cb-test-jwt-secret-key-at-least-32chars!!',
          cursorSecret: 'cb-test-cursor-secret-at-least-32chars!!',
          enableSystemTables: true,
          bootstrapOpenAccess: false,
          adminEmail: ADMIN_EMAIL,
          adminPassword: ADMIN_PASSWORD,
          storageDriver: 'local',
          storageLocalDir: cbStorageDir,
          triggersWorkerEnabled: true,
          triggersPollIntervalMs: 100,
          triggersAllowPrivateTargets: true,
          triggersCircuitBreakerThreshold: 3,
          logRequests: false,
        },
      });

      try {
        await cbServer.start(0);

        const loginRes = await request(cbServer.app)
          .post('/system/login')
          .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })
          .expect(200);
        const cbAdmin = readBody<ApiItemResponse<LoginPayload>>(loginRes).data;
        const cbToken = cbAdmin.access_token;

        await request(cbServer.app)
          .post('/system/schema/tables')
          .set('Authorization', `Bearer ${cbToken}`)
          .send({
            name: 'cb_events',
            primaryKey: 'bigint',
            timestamps: false,
            columns: [{ name: 'label', type: 'text', nullable: false }],
          })
          .expect(201);

        let shouldFail = true;
        getReceiver().setHandler('/hooks/cb-target', () =>
          shouldFail
            ? { status: 500, body: { error: 'down' } }
            : { status: 200, body: { ok: true } },
        );

        const trigRes = await request(cbServer.app)
          .post('/system/triggers')
          .set('Authorization', `Bearer ${cbToken}`)
          .send({
            name: 'CB Data Trigger',
            kind: 'data',
            table_name: 'cb_events',
            actions: ['create'],
            run_as: 'none',
            max_attempts: 1,
            target_url: receiverUrl('/hooks/cb-target'),
            signing_secret: SIGNING_SECRET,
          })
          .expect(201);
        const triggerId = readBody<ApiItemResponse<{ id: string }>>(trigRes).data.id;

        const waitForCbJobCount = async (expectedFailed: number): Promise<void> => {
          const deadline = Date.now() + 5000;
          while (Date.now() < deadline) {
            await cbServer.triggerService?.runTickNow();
            const res = await request(cbServer.app)
              .get('/system/jobs')
              .query({
                filter: JSON.stringify({
                  trigger_id: { _equals: triggerId },
                  status: { _equals: 'failed' },
                }),
              })
              .set('Authorization', `Bearer ${cbToken}`)
              .expect(200);
            const list = readBody<ApiListResponse<SystemJobRow>>(res).data;
            if (list.length >= expectedFailed) {
              return;
            }
            await waitMs(25);
          }
          throw new Error(`Timed out waiting for ${expectedFailed} failed jobs`);
        };

        // 1 failure, then 1 success -> consecutive_failures resets to 0
        await request(cbServer.app)
          .post('/cb_events')
          .set('Authorization', `Bearer ${cbToken}`)
          .send({ label: 'fail-once' })
          .expect(201);
        await waitForCbJobCount(1);

        let trigCheck = await request(cbServer.app)
          .get(`/system/triggers/${triggerId}`)
          .set('Authorization', `Bearer ${cbToken}`)
          .expect(200);
        let trigData = readBody<
          ApiItemResponse<{
            consecutive_failures: number;
            paused_at: string | null;
            disabled_reason: string | null;
          }>
        >(trigCheck).data;
        expect(trigData.consecutive_failures).toBe(1);
        expect(trigData.paused_at).toBeNull();

        shouldFail = false;
        await request(cbServer.app)
          .post('/cb_events')
          .set('Authorization', `Bearer ${cbToken}`)
          .send({ label: 'succeed-reset' })
          .expect(201);

        const waitForCompleted = async (expectedCompleted: number): Promise<void> => {
          const deadline = Date.now() + 5000;
          while (Date.now() < deadline) {
            await cbServer.triggerService?.runTickNow();
            const res = await request(cbServer.app)
              .get('/system/jobs')
              .query({
                filter: JSON.stringify({
                  trigger_id: { _equals: triggerId },
                  status: { _equals: 'completed' },
                }),
              })
              .set('Authorization', `Bearer ${cbToken}`)
              .expect(200);
            const list = readBody<ApiListResponse<SystemJobRow>>(res).data;
            if (list.length >= expectedCompleted) {
              return;
            }
            await waitMs(25);
          }
          throw new Error(`Timed out waiting for ${expectedCompleted} completed jobs`);
        };
        await waitForCompleted(1);

        trigCheck = await request(cbServer.app)
          .get(`/system/triggers/${triggerId}`)
          .set('Authorization', `Bearer ${cbToken}`)
          .expect(200);
        trigData = readBody<
          ApiItemResponse<{
            consecutive_failures: number;
            paused_at: string | null;
            disabled_reason: string | null;
          }>
        >(trigCheck).data;
        expect(trigData.consecutive_failures).toBe(0);
        expect(trigData.paused_at).toBeNull();

        // Now fail 3 consecutive jobs -> auto-paused!
        shouldFail = true;
        for (let i = 1; i <= 3; i += 1) {
          await request(cbServer.app)
            .post('/cb_events')
            .set('Authorization', `Bearer ${cbToken}`)
            .send({ label: `trip-${i}` })
            .expect(201);
          await waitForCbJobCount(1 + i);
        }

        trigCheck = await request(cbServer.app)
          .get(`/system/triggers/${triggerId}`)
          .set('Authorization', `Bearer ${cbToken}`)
          .expect(200);
        trigData = readBody<
          ApiItemResponse<{
            consecutive_failures: number;
            paused_at: string | null;
            disabled_reason: string | null;
          }>
        >(trigCheck).data;
        expect(trigData.consecutive_failures).toBe(3);
        expect(trigData.paused_at).not.toBeNull();
        expect(trigData.disabled_reason).toBe('Auto-paused after 3 consecutive failures');

        // Creating another row while paused must NOT enqueue a new job
        const jobsBefore = readBody<ApiListResponse<SystemJobRow>>(
          await request(cbServer.app)
            .get('/system/jobs')
            .query({ filter: JSON.stringify({ trigger_id: { _equals: triggerId } }) })
            .set('Authorization', `Bearer ${cbToken}`)
            .expect(200),
        ).data.length;

        await request(cbServer.app)
          .post('/cb_events')
          .set('Authorization', `Bearer ${cbToken}`)
          .send({ label: 'skipped-while-paused' })
          .expect(201);
        await cbServer.triggerService?.runTickNow();

        const jobsAfter = readBody<ApiListResponse<SystemJobRow>>(
          await request(cbServer.app)
            .get('/system/jobs')
            .query({ filter: JSON.stringify({ trigger_id: { _equals: triggerId } }) })
            .set('Authorization', `Bearer ${cbToken}`)
            .expect(200),
        ).data.length;
        expect(jobsAfter).toBe(jobsBefore);

        // Resume via PATCH { paused_at: null } -> resets consecutive_failures & disabled_reason
        const resumeRes = await request(cbServer.app)
          .patch(`/system/triggers/${triggerId}`)
          .set('Authorization', `Bearer ${cbToken}`)
          .send({ paused_at: null })
          .expect(200);
        const resumed = readBody<
          ApiItemResponse<{
            consecutive_failures: number;
            paused_at: string | null;
            disabled_reason: string | null;
          }>
        >(resumeRes).data;
        expect(resumed.paused_at).toBeNull();
        expect(resumed.consecutive_failures).toBe(0);
        expect(resumed.disabled_reason).toBeNull();

        // After resume, deliveries flow again
        shouldFail = false;
        await request(cbServer.app)
          .post('/cb_events')
          .set('Authorization', `Bearer ${cbToken}`)
          .send({ label: 'after-resume' })
          .expect(201);
        await waitForCompleted(2);
      } finally {
        await cbServer.stop();
        await rm(cbStorageDir, { recursive: true, force: true });
        await sql`DROP SCHEMA IF EXISTS cb_test CASCADE`.execute(server.dbClient.db);
      }
    });
  });

  describe('system_trigger_presets (data-driven starter presets)', () => {
    it('seeds the 5 starter presets on first boot and does not overwrite existing rows on re-bootstrap', async () => {
      const listRes = await request(server.app)
        .get('/system/trigger_presets')
        .query({ sort: 'sort_order,name' })
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);

      const seeded = readBody<
        ApiListResponse<{
          id: string;
          slug: string;
          name: string;
          description: string;
          kind: string;
          default_trigger_name: string | null;
          target_url_placeholder: string | null;
          custom_headers: Record<string, string> | null;
          payload_template: Record<string, unknown> | null;
          helper_note: string | null;
          sort_order: number;
        }>
      >(listRes).data;

      expect(seeded.map((p) => p.slug)).toEqual([
        'slack',
        'discord',
        'n8n',
        'hatchet',
        'lambda',
      ]);
      expect(seeded.find((p) => p.slug === 'slack')?.payload_template).toEqual({
        text: 'New {{data.table}} event ({{data.action}}): #{{data.record.id}}',
      });
      expect(seeded.find((p) => p.slug === 'hatchet')?.kind).toBe('endpoint');

      // Modify one seeded preset and re-run bootstrapSystemTables
      const slackPreset = seeded.find((p) => p.slug === 'slack');
      if (!slackPreset) {
        throw new Error('Expected seeded slack preset');
      }
      await request(server.app)
        .patch(`/system/trigger_presets/${slackPreset.id}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ name: 'Slack Custom' })
        .expect(200);

      await bootstrapSystemTables(server.dbClient, server.config);

      const afterRebootstrap = readBody<ApiItemResponse<{ name: string }>>(
        await request(server.app)
          .get(`/system/trigger_presets/${slackPreset.id}`)
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .expect(200),
      ).data;
      expect(afterRebootstrap.name).toBe('Slack Custom');

      // Restore original name so later tests see clean state
      await request(server.app)
        .patch(`/system/trigger_presets/${slackPreset.id}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ name: 'Slack' })
        .expect(200);
    });

    it('supports admin CRUD on /system/trigger_presets and conceals the route from non-admins', async () => {
      // Anonymous and non-admin callers receive 404 (AccessGate privacy)
      await request(server.app).get('/system/trigger_presets').expect(404);
      await request(server.app)
        .get('/system/trigger_presets')
        .set('Authorization', `Bearer ${humanAccessToken}`)
        .expect(404);

      // Admin create
      const createRes = await request(server.app)
        .post('/system/trigger_presets')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          slug: 'linear-triage',
          name: 'Linear Triage',
          description: 'Forward high-priority bugs to Linear',
          kind: 'data',
          default_trigger_name: 'Sync to Linear',
          target_url_placeholder: '$ENV.LINEAR_WEBHOOK_URL',
          custom_headers: { Authorization: 'Bearer $ENV.LINEAR_API_KEY' },
          payload_template: { title: '{{data.record.title}}' },
          helper_note: 'Requires LINEAR_API_KEY in .env',
          sort_order: 60,
        })
        .expect(201);

      const created = readBody<
        ApiItemResponse<{
          id: string;
          slug: string;
          name: string;
          custom_headers: Record<string, string> | null;
          payload_template: Record<string, unknown> | null;
          sort_order: number;
        }>
      >(createRes).data;
      expect(created.slug).toBe('linear-triage');
      expect(created.custom_headers).toEqual({
        Authorization: 'Bearer $ENV.LINEAR_API_KEY',
      });
      expect(created.payload_template).toEqual({ title: '{{data.record.title}}' });

      // Admin update
      const patchRes = await request(server.app)
        .patch(`/system/trigger_presets/${created.id}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ name: 'Linear Triage v2', sort_order: 65 })
        .expect(200);
      const patched =
        readBody<ApiItemResponse<{ name: string; sort_order: number }>>(patchRes).data;
      expect(patched.name).toBe('Linear Triage v2');
      expect(patched.sort_order).toBe(65);

      // Admin delete
      await request(server.app)
        .delete(`/system/trigger_presets/${created.id}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(200);

      await request(server.app)
        .get(`/system/trigger_presets/${created.id}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .expect(404);
    });
  });
});
