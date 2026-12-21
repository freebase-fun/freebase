import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { sql } from 'kysely';
import { Client as PgClient } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestPostgres, type TestPostgresInstance } from '@freebase-fun/test-harness';
import {
  createFreebaseServer,
  verifySignedWebhookSignature,
  type FreebaseServerInstance,
  type OutboundTriggerEnvelope,
  type ReleaseApplyResult,
  type ReleasePlan,
  type ReleaseSnapshotV1,
  type ReleaseWarning,
} from '../index.js';

interface ApiItemResponse<T = Record<string, unknown>> {
  data: T;
  warnings?: ReleaseWarning[];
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

function readBody<T>(res: { body: T }): T {
  return res.body;
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
function parseToolText<T = Record<string, unknown>>(
  envelope: JsonRpcEnvelope<McpToolCallEnvelopeResult>,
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

class LocalWebhookReceiver {
  public readonly deliveries: CapturedWebhookRequest[] = [];
  private server: http.Server | null = null;
  private baseUrl = '';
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
        const rawBody = Buffer.concat(chunks).toString('utf8');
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
        this.deliveries.push(captured);
        for (let i = this.waiters.length - 1; i >= 0; i -= 1) {
          const waiter = this.waiters[i];
          if (waiter && waiter.predicate(captured)) {
            this.waiters.splice(i, 1);
            clearTimeout(waiter.timer);
            waiter.resolve(captured);
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, echoed: envelope.data }));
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
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    await new Promise<void>((resolve) => {
      srv.close(() => {
        resolve();
      });
    });
  }
}

describe('Dev-to-Prod Releases & Portable Triggers End-to-End Integration', () => {
  const DEV_SCHEMA = 'release_dev';
  const PROD_SCHEMA = 'release_prod';
  const ADMIN_EMAIL = 'release-admin@example.com';
  const ADMIN_PASSWORD = 'ReleaseAdminPassword!123';
  const MEMBER_EMAIL = 'release-member@example.com';
  const MEMBER_PASSWORD = 'ReleaseMemberPassword!123';

  const MANAGED_ENV_KEYS = [
    'TEST_TARGET_URL',
    'TEST_SIGNING_SECRET',
    'TEST_WEBHOOK_SECRET',
    'TEST_BOT_USER_ID',
    'RELEASE_PROD_TARGET_URL',
    'RELEASE_PROD_SIGNING_SECRET',
  ] as const;

  let pg: TestPostgresInstance;
  let devServer: FreebaseServerInstance;
  let prodServer: FreebaseServerInstance;
  let receiver: LocalWebhookReceiver;
  let devStorageDir = '';
  let prodStorageDir = '';

  let devAdminToken = '';
  let devMemberToken = '';
  let devBotUserId = '';
  let prodAdminToken = '';
  let prodMemberToken = '';

  let devAdminAiToken = '';
  let devNonAdminAiToken = '';
  let prodAdminAiToken = '';
  let prodNonAdminAiToken = '';

  const savedEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    for (const key of MANAGED_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      Reflect.deleteProperty(process.env, key);
    }

    pg = await startTestPostgres();
    devStorageDir = await mkdtemp(path.join(os.tmpdir(), 'freebase-rel-dev-'));
    prodStorageDir = await mkdtemp(path.join(os.tmpdir(), 'freebase-rel-prod-'));

    receiver = new LocalWebhookReceiver();
    await receiver.start();

    // Create two isolated Postgres schemas on the same database
    const setupClient = new PgClient({ connectionString: pg.connectionString });
    await setupClient.connect();
    try {
      await setupClient.query(`CREATE SCHEMA IF NOT EXISTS "${DEV_SCHEMA}"`);
      await setupClient.query(`CREATE SCHEMA IF NOT EXISTS "${PROD_SCHEMA}"`);
    } finally {
      await setupClient.end();
    }

    devServer = await createFreebaseServer({
      config: {
        databaseUrl: pg.connectionString,
        databaseSchema: DEV_SCHEMA,
        jwtSecret: 'release-dev-jwt-secret-key-32-chars-minimum!!',
        cursorSecret: 'release-dev-cursor-secret-key-32-chars-min!!',
        enableSystemTables: true,
        bootstrapOpenAccess: false,
        adminEmail: ADMIN_EMAIL,
        adminPassword: ADMIN_PASSWORD,
        storageDriver: 'local',
        storageLocalDir: devStorageDir,
        triggersWorkerEnabled: true,
        triggersPollIntervalMs: 150,
        triggersStaleLockMs: 5000,
        triggersAllowPrivateTargets: true,
        logRequests: false,
      },
    });
    await devServer.start(0);

    prodServer = await createFreebaseServer({
      config: {
        databaseUrl: pg.connectionString,
        databaseSchema: PROD_SCHEMA,
        jwtSecret: 'release-prod-jwt-secret-key-32-chars-minimum!',
        cursorSecret: 'release-prod-cursor-secret-key-32-chars-min!',
        enableSystemTables: true,
        bootstrapOpenAccess: false,
        adminEmail: ADMIN_EMAIL,
        adminPassword: ADMIN_PASSWORD,
        storageDriver: 'local',
        storageLocalDir: prodStorageDir,
        triggersWorkerEnabled: false,
        triggersAllowPrivateTargets: true,
        logRequests: false,
      },
    });
    await prodServer.start(0);

    // Sign in seeded admins
    const devLogin = await request(devServer.app)
      .post('/system/login')
      .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })
      .expect(200);
    devAdminToken = readBody<ApiItemResponse<LoginPayload>>(devLogin).data.access_token;

    const prodLogin = await request(prodServer.app)
      .post('/system/login')
      .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })
      .expect(200);
    prodAdminToken = readBody<ApiItemResponse<LoginPayload>>(prodLogin).data.access_token;

    // Create non-admin human users in Dev & Prod
    await request(devServer.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${devAdminToken}`)
      .send({
        email: MEMBER_EMAIL,
        password: MEMBER_PASSWORD,
        kind: 'human',
        is_admin: false,
      })
      .expect(201);
    const devMemberLogin = await request(devServer.app)
      .post('/system/login')
      .send({ email: MEMBER_EMAIL, password: MEMBER_PASSWORD })
      .expect(200);
    devMemberToken =
      readBody<ApiItemResponse<LoginPayload>>(devMemberLogin).data.access_token;

    await request(prodServer.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${prodAdminToken}`)
      .send({
        email: MEMBER_EMAIL,
        password: MEMBER_PASSWORD,
        kind: 'human',
        is_admin: false,
      })
      .expect(201);
    const prodMemberLogin = await request(prodServer.app)
      .post('/system/login')
      .send({ email: MEMBER_EMAIL, password: MEMBER_PASSWORD })
      .expect(200);
    prodMemberToken =
      readBody<ApiItemResponse<LoginPayload>>(prodMemberLogin).data.access_token;

    // Create bot user in Dev for run_as_user_env test (is_admin: true so it can read trigger tables)
    const botRes = await request(devServer.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${devAdminToken}`)
      .send({
        email: 'trigger-bot@example.com',
        kind: 'ai',
        is_admin: true,
      })
      .expect(201);
    devBotUserId = readBody<ApiItemResponse<{ id: string }>>(botRes).data.id;

    // Create Admin AI & Non-Admin AI users + tokens in Dev & Prod for MCP tests
    const mintAiUser = async (
      srv: FreebaseServerInstance,
      adminJwt: string,
      email: string,
      isAdmin: boolean,
    ): Promise<string> => {
      const userRes = await request(srv.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminJwt}`)
        .send({ email, kind: 'ai', is_admin: isAdmin })
        .expect(201);
      const userId = readBody<ApiItemResponse<{ id: string }>>(userRes).data.id;
      const tokenRes = await request(srv.app)
        .post('/system/api_tokens')
        .set('Authorization', `Bearer ${adminJwt}`)
        .send({ user_id: userId, name: `${email}-token` })
        .expect(201);
      return readBody<ApiItemResponse<MintedTokenPayload>>(tokenRes).data.token;
    };

    devAdminAiToken = await mintAiUser(
      devServer,
      devAdminToken,
      'dev-admin-ai@example.com',
      true,
    );
    devNonAdminAiToken = await mintAiUser(
      devServer,
      devAdminToken,
      'dev-reader-ai@example.com',
      false,
    );
    prodAdminAiToken = await mintAiUser(
      prodServer,
      prodAdminToken,
      'prod-admin-ai@example.com',
      true,
    );
    prodNonAdminAiToken = await mintAiUser(
      prodServer,
      prodAdminToken,
      'prod-reader-ai@example.com',
      false,
    );
  });

  afterAll(async () => {
    for (const key of MANAGED_ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        Reflect.deleteProperty(process.env, key);
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    await devServer.stop();
    await prodServer.stop();
    await receiver.stop();
    await pg.stop();
    if (devStorageDir) await rm(devStorageDir, { recursive: true, force: true });
    if (prodStorageDir) await rm(prodStorageDir, { recursive: true, force: true });
  });

  describe('1. Portable triggers (slug + $ENV)', () => {
    it('auto-generates unique slugs from name and appends -2 on collision', async () => {
      const firstRes = await request(devServer.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .send({
          name: 'Order Sync Hook',
          kind: 'schedule',
          cron: '0 * * * *',
          run_as: 'none',
          target_url: receiver.url('/hooks/slug-1'),
          signing_secret: 'whsec_slug_auto_test_secret_1111',
        })
        .expect(201);

      const first =
        readBody<ApiItemResponse<{ id: string; slug: string }>>(firstRes).data;
      expect(first.slug).toBe('order-sync-hook');

      const secondRes = await request(devServer.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .send({
          name: 'Order Sync Hook',
          kind: 'schedule',
          cron: '0 * * * *',
          run_as: 'none',
          target_url: receiver.url('/hooks/slug-2'),
          signing_secret: 'whsec_slug_auto_test_secret_2222',
        })
        .expect(201);

      const second =
        readBody<ApiItemResponse<{ id: string; slug: string }>>(secondRes).data;
      expect(second.slug).toBe('order-sync-hook-2');

      // Clean up temporary slug-test triggers so Dev stays clean for round-trip tests
      await request(devServer.app)
        .delete(`/system/triggers/${first.id}`)
        .set('Authorization', `Bearer ${devAdminToken}`)
        .expect(200);
      await request(devServer.app)
        .delete(`/system/triggers/${second.id}`)
        .set('Authorization', `Bearer ${devAdminToken}`)
        .expect(200);
    });

    it('accepts $ENV references on triggers, conceals secrets on read, verifies endpoint $ENV webhook_secret, and delivers signed data triggers with run_as_user_env', async () => {
      const webhookSecretValue = 'whsec_incoming_env_secret_2026_abc';
      const signingSecretValue = 'whsec_outbound_env_signing_2026_xyz';
      const targetUrlValue = receiver.url('/hooks/env-data-trigger');

      process.env.TEST_TARGET_URL = targetUrlValue;
      process.env.TEST_SIGNING_SECRET = signingSecretValue;
      process.env.TEST_WEBHOOK_SECRET = webhookSecretValue;
      process.env.TEST_BOT_USER_ID = devBotUserId;

      let epId = '';
      let dataTrigId = '';
      let createdTempTable = false;

      try {
        // Create an endpoint trigger using $ENV for target_url, signing_secret, and webhook_secret
        const epCreateRes = await request(devServer.app)
          .post('/system/triggers')
          .set('Authorization', `Bearer ${devAdminToken}`)
          .send({
            name: 'Env Secret Endpoint',
            slug: 'env-secret-endpoint',
            kind: 'endpoint',
            endpoint_auth: 'secret',
            endpoint_mode: 'sync',
            webhook_secret: '$ENV.TEST_WEBHOOK_SECRET',
            run_as: 'none',
            target_url: '$ENV.TEST_TARGET_URL',
            signing_secret: '$ENV.TEST_SIGNING_SECRET',
          })
          .expect(201);

        const epTrigger = readBody<ApiItemResponse>(epCreateRes).data;
        epId = epTrigger.id as string;
        expect(epTrigger.target_url).toBe('$ENV.TEST_TARGET_URL');
        expect(epTrigger.signing_secret).toBeUndefined();
        expect(epTrigger.webhook_secret_env).toBeUndefined();
        expect(epTrigger.webhook_secret_hash).toBeUndefined();

        // Reading the trigger back via GET also conceals signing_secret and webhook_secret_env
        const epGetRes = await request(devServer.app)
          .get(`/system/triggers/${epId}`)
          .set('Authorization', `Bearer ${devAdminToken}`)
          .expect(200);
        const epFetched = readBody<ApiItemResponse>(epGetRes).data;
        expect(epFetched.signing_secret).toBeUndefined();
        expect(epFetched.webhook_secret_env).toBeUndefined();
        expect(epFetched.webhook_secret_hash).toBeUndefined();

        // Wrong or missing secret -> 404 NOT_FOUND
        await request(devServer.app)
          .post('/system/automations/env-secret-endpoint')
          .send({ ping: true })
          .expect(404);
        await request(devServer.app)
          .post('/system/automations/env-secret-endpoint')
          .set('X-Automation-Secret', 'totally-wrong-secret')
          .send({ ping: true })
          .expect(404);

        // Correct secret matching process.env.TEST_WEBHOOK_SECRET -> 200 OK
        const epInvokeRes = await request(devServer.app)
          .post('/system/automations/env-secret-endpoint')
          .set('X-Automation-Secret', webhookSecretValue)
          .send({ action: 'verify-env-secret' })
          .expect(200);
        expect(epInvokeRes.body).toMatchObject({
          data: {
            status: 'completed',
            result: { ok: true },
          },
        });

        // Create a temporary table for the data trigger delivery test
        await request(devServer.app)
          .post('/system/schema/tables')
          .set('Authorization', `Bearer ${devAdminToken}`)
          .send({
            name: 'env_trigger_events',
            primaryKey: 'uuid',
            timestamps: false,
            columns: [{ name: 'title', type: 'text', nullable: false }],
          })
          .expect(201);
        createdTempTable = true;

        const dataTrigRes = await request(devServer.app)
          .post('/system/triggers')
          .set('Authorization', `Bearer ${devAdminToken}`)
          .send({
            name: 'Env Data Trigger',
            slug: 'env-data-trigger',
            kind: 'data',
            table_name: 'env_trigger_events',
            actions: ['create'],
            run_as: 'user',
            run_as_user_env: '$ENV.TEST_BOT_USER_ID',
            target_url: '$ENV.TEST_TARGET_URL',
            signing_secret: '$ENV.TEST_SIGNING_SECRET',
          })
          .expect(201);
        dataTrigId = readBody<ApiItemResponse<{ id: string }>>(dataTrigRes).data.id;

        // Insert a row to fire the data trigger
        await request(devServer.app)
          .post('/env_trigger_events')
          .set('Authorization', `Bearer ${devAdminToken}`)
          .send({ title: 'hello-env-trigger' })
          .expect(201);

        if (devServer.triggerService) {
          await devServer.triggerService.runTickNow();
        }

        const delivered = await receiver.waitForDelivery(
          (req) =>
            req.path === '/hooks/env-data-trigger' &&
            req.envelope.trigger.slug === 'env-data-trigger',
          5000,
        );

        // Verify HMAC signature against resolved TEST_SIGNING_SECRET
        const sigHeader = delivered.headers['x-freebase-signature'] ?? '';
        expect(
          verifySignedWebhookSignature({
            rawBody: delivered.rawBody,
            signatureHeader: sigHeader,
            signingSecret: signingSecretValue,
          }),
        ).toBe(true);

        // Verify bot user JWT was minted for TEST_BOT_USER_ID and works live
        const botToken = delivered.envelope.auth?.token;
        if (typeof botToken !== 'string') {
          throw new Error('Expected bot token to be a string');
        }
        const jwtParts = botToken.split('.');
        expect(jwtParts).toHaveLength(3);
        const jwtPayloadPart = jwtParts[1];
        if (!jwtPayloadPart) {
          throw new Error('Expected JWT payload segment');
        }
        const jwtPayload = JSON.parse(
          Buffer.from(jwtPayloadPart, 'base64url').toString('utf8'),
        ) as { sub?: string };
        expect(jwtPayload.sub).toBe(devBotUserId);

        const botReadRes = await request(devServer.app)
          .get('/env_trigger_events')
          .set('Authorization', `Bearer ${botToken}`)
          .expect(200);
        expect(readBody<ApiListResponse<{ title: string }>>(botReadRes).data).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ title: 'hello-env-trigger' }),
          ]),
        );
      } finally {
        if (epId) {
          await request(devServer.app)
            .delete(`/system/triggers/${epId}`)
            .set('Authorization', `Bearer ${devAdminToken}`);
        }
        if (dataTrigId) {
          await request(devServer.app)
            .delete(`/system/triggers/${dataTrigId}`)
            .set('Authorization', `Bearer ${devAdminToken}`);
        }
        if (createdTempTable) {
          await request(devServer.app)
            .delete('/system/schema/tables/env_trigger_events?confirmDelete=true')
            .set('Authorization', `Bearer ${devAdminToken}`);
        }
      }
    });
  });

  describe('2. Full Dev -> Prod round-trip across isolated Postgres schemas', () => {
    let portableSnapshot: ReleaseSnapshotV1;

    it('builds rich Dev schema + config, exports sorted snapshot with literal-secret warning, and blocks non-admins with 404', async () => {
      // 1. Create enum `post_status` + `posts` table + `comments` table + `activity_logs` table
      await sql`
        CREATE TYPE ${sql.id(DEV_SCHEMA, 'post_status')} AS ENUM ('draft', 'published')
      `.execute(devServer.dbClient.db);

      await sql`
        CREATE TABLE ${sql.id(DEV_SCHEMA, 'posts')} (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          title text NOT NULL,
          status ${sql.id(DEV_SCHEMA, 'post_status')} NOT NULL DEFAULT 'draft',
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `.execute(devServer.dbClient.db);

      await sql`
        CREATE INDEX idx_posts_title ON ${sql.id(DEV_SCHEMA, 'posts')} (title)
      `.execute(devServer.dbClient.db);

      await sql`
        CREATE TABLE ${sql.id(DEV_SCHEMA, 'comments')} (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          post_id uuid NOT NULL REFERENCES ${sql.id(DEV_SCHEMA, 'posts')}(id) ON DELETE CASCADE,
          body text NOT NULL
        )
      `.execute(devServer.dbClient.db);

      await sql`
        CREATE TABLE ${sql.id(DEV_SCHEMA, 'activity_logs')} (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          note text
        )
      `.execute(devServer.dbClient.db);

      // Refresh Dev schema so Schema Builder & system_tables see the new tables
      await request(devServer.app)
        .post('/system/schema/refresh')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .expect(200);

      // 2. Add custom nullable column `display_name` on `system_users`
      await request(devServer.app)
        .post('/system/schema/tables/system_users/columns')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .send({
          name: 'display_name',
          type: 'text',
          nullable: true,
        })
        .expect(201);

      // 3. Create polymorphic relation (`system_relations`) on `activity_logs` -> `posts`, `comments`
      await request(devServer.app)
        .post('/system/schema/relationships')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .send({
          kind: 'polymorphic',
          name: 'subject',
          sourceTable: 'activity_logs',
          allowedTables: ['posts', 'comments'],
          nullable: true,
        })
        .expect(201);

      // 4. Create policy `member-posts` and role `member` linked to `member-posts`
      const policyRes = await request(devServer.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .send({
          name: 'member-posts',
          description: 'Allow members to read and create posts',
          rules: [
            { table: 'posts', action: 'read', columns: '*' },
            { table: 'posts', action: 'create', columns: ['title', 'status'] },
          ],
        })
        .expect(201);
      const policyId = readBody<ApiItemResponse<{ id: string }>>(policyRes).data.id;

      const roleRes = await request(devServer.app)
        .post('/system/roles')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .send({
          name: 'member',
          description: 'Standard member role',
        })
        .expect(201);
      const roleId = readBody<ApiItemResponse<{ id: string }>>(roleRes).data.id;

      await request(devServer.app)
        .post('/system/role_policies')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .send({ role_id: roleId, policy_id: policyId })
        .expect(201);

      // 5. Configure realtime switches (`system_settings` + `system_tables`)
      await request(devServer.app)
        .patch('/system/settings')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .send({ websockets_enabled: true })
        .expect(200);

      const sysTablesRes = await request(devServer.app)
        .get('/system/tables')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .expect(200);
      const postsSysTable = readBody<
        ApiListResponse<{ id: string; name: string; websockets_enabled: boolean }>
      >(sysTablesRes).data.find((t) => t.name === 'posts');
      if (!postsSysTable) {
        throw new Error('Expected posts entry in system_tables');
      }

      await request(devServer.app)
        .patch(`/system/tables/${postsSysTable.id}`)
        .set('Authorization', `Bearer ${devAdminToken}`)
        .send({ websockets_enabled: true })
        .expect(200);

      // 6. Create a portable $ENV trigger AND a literal-secret trigger
      await request(devServer.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .send({
          name: 'Post Published Portable Hook',
          slug: 'post-published-portable',
          kind: 'data',
          table_name: 'posts',
          actions: ['create'],
          run_as: 'none',
          target_url: '$ENV.RELEASE_PROD_TARGET_URL',
          signing_secret: '$ENV.RELEASE_PROD_SIGNING_SECRET',
        })
        .expect(201);

      const literalTriggerRes = await request(devServer.app)
        .post('/system/triggers')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .send({
          name: 'Legacy Literal Secret Hook',
          slug: 'legacy-literal-hook',
          kind: 'schedule',
          cron: '0 0 * * *',
          run_as: 'none',
          target_url: receiver.url('/hooks/literal-only'),
          signing_secret: 'whsec_plaintext_literal_secret_not_portable',
        })
        .expect(201);
      const literalTriggerId =
        readBody<ApiItemResponse<{ id: string }>>(literalTriggerRes).data.id;

      // Non-admin caller gets 404 NOT_FOUND on release endpoints
      await request(devServer.app)
        .get('/system/releases/snapshot')
        .set('Authorization', `Bearer ${devMemberToken}`)
        .expect(404);
      await request(devServer.app).get('/system/releases/snapshot').expect(404);

      // Export snapshot as admin
      const snapRes = await request(devServer.app)
        .get('/system/releases/snapshot')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .expect(200);

      const body = readBody<ApiItemResponse<ReleaseSnapshotV1>>(snapRes);
      const snapshot = body.data;
      const warnings = body.warnings ?? [];

      expect(snapshot.version).toBe(1);
      expect(snapshot.enums).toEqual([
        { name: 'post_status', values: ['draft', 'published'] },
      ]);
      expect(snapshot.tables.map((t) => t.name)).toEqual([
        'activity_logs',
        'comments',
        'posts',
      ]);
      expect(
        snapshot.systemTableExtensions.system_users?.columns.map((c) => c.name),
      ).toContain('display_name');
      expect(snapshot.polymorphicRelations).toEqual([
        {
          name: 'subject',
          sourceTable: 'activity_logs',
          typeColumn: 'subject_table',
          keyColumn: 'subject_id',
          allowedTables: ['comments', 'posts'],
        },
      ]);
      expect(snapshot.policies.map((p) => p.name)).toContain('member-posts');
      expect(snapshot.roles).toContainEqual({
        name: 'member',
        description: 'Standard member role',
        policies: ['member-posts'],
      });
      expect(snapshot.realtime.enabled).toBe(true);
      expect(snapshot.realtime.tables.posts).toBe(true);

      // Literal secret trigger emits LITERAL_TRIGGER_SECRET warning and omits signing_secret
      expect(warnings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'LITERAL_TRIGGER_SECRET',
            slug: 'legacy-literal-hook',
          }),
        ]),
      );
      const exportedLiteral = snapshot.triggers.find(
        (t) => t.slug === 'legacy-literal-hook',
      );
      expect(exportedLiteral).toBeDefined();
      expect(exportedLiteral?.signing_secret).toBeUndefined();

      const exportedPortable = snapshot.triggers.find(
        (t) => t.slug === 'post-published-portable',
      );
      expect(exportedPortable?.target_url).toBe('$ENV.RELEASE_PROD_TARGET_URL');
      expect(exportedPortable?.signing_secret).toBe('$ENV.RELEASE_PROD_SIGNING_SECRET');

      // Zero user rows or tokens leaked anywhere in serialized snapshot
      const serialized = JSON.stringify(snapshot);
      expect(serialized).not.toContain(ADMIN_EMAIL);
      expect(serialized).not.toContain(MEMBER_EMAIL);
      expect(serialized).not.toContain('whsec_plaintext_literal_secret_not_portable');

      // Delete the non-portable literal trigger from Dev and re-export clean portable snapshot
      await request(devServer.app)
        .delete(`/system/triggers/${literalTriggerId}`)
        .set('Authorization', `Bearer ${devAdminToken}`)
        .expect(200);

      const cleanSnapRes = await request(devServer.app)
        .get('/system/releases/snapshot')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .expect(200);
      const cleanBody = readBody<ApiItemResponse<ReleaseSnapshotV1>>(cleanSnapRes);
      expect(cleanBody.warnings ?? []).toEqual([]);
      portableSnapshot = cleanBody.data;
    });

    it('detects missing $ENV vars on Prod plan/apply, then applies cleanly once set and works live without restart', async () => {
      delete process.env.RELEASE_PROD_TARGET_URL;
      delete process.env.RELEASE_PROD_SIGNING_SECRET;

      // Non-admin gets 404 on Prod plan & apply
      await request(prodServer.app)
        .post('/system/releases/plan')
        .set('Authorization', `Bearer ${prodMemberToken}`)
        .send({ snapshot: portableSnapshot })
        .expect(404);
      await request(prodServer.app)
        .post('/system/releases/apply')
        .set('Authorization', `Bearer ${prodMemberToken}`)
        .send({ snapshot: portableSnapshot })
        .expect(404);

      // Plan with missing env vars
      const missingPlanRes = await request(prodServer.app)
        .post('/system/releases/plan')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .send({ snapshot: portableSnapshot })
        .expect(200);
      const missingPlan = readBody<ApiItemResponse<ReleasePlan>>(missingPlanRes).data;

      expect(missingPlan.hasChanges).toBe(true);
      expect(missingPlan.hasDestructiveChanges).toBe(false);
      expect(missingPlan.planHash).toMatch(/^sha256:/);
      expect(missingPlan.missingEnvVars).toEqual([
        'RELEASE_PROD_SIGNING_SECRET',
        'RELEASE_PROD_TARGET_URL',
      ]);

      // Apply while env vars are missing -> 400 MISSING_ENV_VARS
      const missingApplyRes = await request(prodServer.app)
        .post('/system/releases/apply')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .send({
          snapshot: portableSnapshot,
          expectedPlanHash: missingPlan.planHash,
        })
        .expect(400);
      expect(readBody<ApiErrorResponse>(missingApplyRes).error.code).toBe(
        'MISSING_ENV_VARS',
      );

      // Set required env vars on Prod and re-plan
      process.env.RELEASE_PROD_TARGET_URL = receiver.url('/hooks/prod-posts');
      process.env.RELEASE_PROD_SIGNING_SECRET = 'whsec_prod_signing_secret_2026';

      const readyPlanRes = await request(prodServer.app)
        .post('/system/releases/plan')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .send({ snapshot: portableSnapshot })
        .expect(200);
      const readyPlan = readBody<ApiItemResponse<ReleasePlan>>(readyPlanRes).data;
      expect(readyPlan.missingEnvVars).toEqual([]);
      expect(readyPlan.hasChanges).toBe(true);
      expect(readyPlan.hasDestructiveChanges).toBe(false);

      // Apply with expectedPlanHash -> 200 applied: true
      const applyRes = await request(prodServer.app)
        .post('/system/releases/apply')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .send({
          snapshot: portableSnapshot,
          expectedPlanHash: readyPlan.planHash,
        })
        .expect(200);
      const applyResult = readBody<ApiItemResponse<ReleaseApplyResult>>(applyRes).data;
      expect(applyResult.applied).toBe(true);
      expect(applyResult.planHash).toBe(readyPlan.planHash);
      expect(applyResult.changes.length).toBeGreaterThan(0);

      // Immediately verify Prod works live without restarting!
      const createPostRes = await request(prodServer.app)
        .post('/posts')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .send({ title: 'First Prod Post', status: 'published' })
        .expect(201);
      const createdPost =
        readBody<ApiItemResponse<{ id: string; title: string; status: string }>>(
          createPostRes,
        ).data;
      expect(createdPost.title).toBe('First Prod Post');
      expect(createdPost.status).toBe('published');

      const listPostsRes = await request(prodServer.app)
        .get('/posts')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .expect(200);
      expect(
        readBody<ApiListResponse<{ id: string; title: string }>>(listPostsRes).data,
      ).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: createdPost.id })]),
      );

      // system_users immediately accepts the new display_name column
      const userWithDisplayNameRes = await request(prodServer.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .send({
          email: 'named-prod-user@example.com',
          password: 'NamedProdPassword!123',
          kind: 'human',
          is_admin: false,
          display_name: 'Ada Lovelace',
        })
        .expect(201);
      expect(
        readBody<ApiItemResponse<{ display_name: string }>>(userWithDisplayNameRes).data
          .display_name,
      ).toBe('Ada Lovelace');

      // Idempotent round-trip: re-planning the same snapshot reports hasChanges: false
      const secondPlanRes = await request(prodServer.app)
        .post('/system/releases/plan')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .send({ snapshot: portableSnapshot })
        .expect(200);
      const secondPlan = readBody<ApiItemResponse<ReleasePlan>>(secondPlanRes).data;
      expect(secondPlan.hasChanges).toBe(false);
      expect(secondPlan.changes).toEqual([]);

      // Re-applying returns applied: false, changes: []
      const secondApplyRes = await request(prodServer.app)
        .post('/system/releases/apply')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .send({
          snapshot: portableSnapshot,
          expectedPlanHash: secondPlan.planHash,
        })
        .expect(200);
      const secondApply =
        readBody<ApiItemResponse<ReleaseApplyResult>>(secondApplyRes).data;
      expect(secondApply.applied).toBe(false);
      expect(secondApply.changes).toEqual([]);
    });
  });

  describe('3. Safety guards', () => {
    it('rejects mismatched expectedPlanHash with 409 PLAN_STALE and returns the fresh plan', async () => {
      const currentSnapRes = await request(prodServer.app)
        .get('/system/releases/snapshot')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .expect(200);
      const currentSnap =
        readBody<ApiItemResponse<ReleaseSnapshotV1>>(currentSnapRes).data;

      const staleRes = await request(prodServer.app)
        .post('/system/releases/apply')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .send({
          snapshot: currentSnap,
          expectedPlanHash:
            'sha256:0000000000000000000000000000000000000000000000000000000000000000',
        })
        .expect(409);

      const errBody = readBody<ApiErrorResponse>(staleRes);
      expect(errBody.error.code).toBe('PLAN_STALE');
      const stalePlan = errBody.error.details?.plan as
        { planHash?: string; hasChanges?: boolean } | undefined;
      expect(stalePlan?.planHash).toMatch(/^sha256:/);
      expect(stalePlan?.hasChanges).toBe(false);
    });

    it('blocks destructive drops unless allowDestructive is true, then drops cleanly when confirmed', async () => {
      const currentSnapRes = await request(prodServer.app)
        .get('/system/releases/snapshot')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .expect(200);
      const baseSnap = readBody<ApiItemResponse<ReleaseSnapshotV1>>(currentSnapRes).data;

      // Remove `comments` table, remove `display_name` on `system_users`, and remove `member` role
      const reducedSnap: ReleaseSnapshotV1 = {
        ...baseSnap,
        tables: baseSnap.tables.filter((t) => t.name !== 'comments'),
        systemTableExtensions: {
          ...baseSnap.systemTableExtensions,
          system_users: {
            columns: (baseSnap.systemTableExtensions.system_users?.columns ?? []).filter(
              (c) => c.name !== 'display_name',
            ),
            foreignKeys: baseSnap.systemTableExtensions.system_users?.foreignKeys ?? [],
          },
        },
        polymorphicRelations: baseSnap.polymorphicRelations.map((r) => ({
          ...r,
          allowedTables: r.allowedTables.filter((t) => t !== 'comments'),
        })),
        roles: baseSnap.roles.filter((r) => r.name !== 'member'),
        realtime: {
          ...baseSnap.realtime,
          tables: Object.fromEntries(
            Object.entries(baseSnap.realtime.tables).filter(([k]) => k !== 'comments'),
          ),
        },
      };

      const planRes = await request(prodServer.app)
        .post('/system/releases/plan')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .send({ snapshot: reducedSnap })
        .expect(200);
      const plan = readBody<ApiItemResponse<ReleasePlan>>(planRes).data;
      expect(plan.hasChanges).toBe(true);
      expect(plan.hasDestructiveChanges).toBe(true);

      // Apply with allowDestructive: false -> 400 DESTRUCTIVE_CONFIRMATION_REQUIRED
      const blockedRes = await request(prodServer.app)
        .post('/system/releases/apply')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .send({
          snapshot: reducedSnap,
          expectedPlanHash: plan.planHash,
          allowDestructive: false,
        })
        .expect(400);
      expect(readBody<ApiErrorResponse>(blockedRes).error.code).toBe(
        'DESTRUCTIVE_CONFIRMATION_REQUIRED',
      );

      // Verify Prod was left untouched (`comments` still accessible)
      await request(prodServer.app)
        .get('/comments')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .expect(200);

      // Apply with allowDestructive: true -> succeeds and drops them cleanly
      const confirmRes = await request(prodServer.app)
        .post('/system/releases/apply')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .send({
          snapshot: reducedSnap,
          expectedPlanHash: plan.planHash,
          allowDestructive: true,
        })
        .expect(200);
      expect(readBody<ApiItemResponse<ReleaseApplyResult>>(confirmRes).data.applied).toBe(
        true,
      );

      // `comments` table is now gone (404), and re-plan is a no-op
      await request(prodServer.app)
        .get('/comments')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .expect(404);

      const verifySnapRes = await request(prodServer.app)
        .get('/system/releases/snapshot')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .expect(200);
      const afterSnap = readBody<ApiItemResponse<ReleaseSnapshotV1>>(verifySnapRes).data;
      expect(afterSnap.tables.map((t) => t.name)).not.toContain('comments');
      expect(afterSnap.roles.map((r) => r.name)).not.toContain('member');
      expect(
        afterSnap.systemTableExtensions.system_users?.columns.map((c) => c.name) ?? [],
      ).not.toContain('display_name');
    });

    it('rolls back all-or-nothing when an apply fails mid-transaction', async () => {
      const currentSnapRes = await request(prodServer.app)
        .get('/system/releases/snapshot')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .expect(200);
      const baseSnap = readBody<ApiItemResponse<ReleaseSnapshotV1>>(currentSnapRes).data;

      // `posts` already has a row in Prod from Test 2; adding a NOT NULL column without default
      // will fail in Postgres. Simultaneously add a brand-new table `should_rollback_table`
      // in the same snapshot and verify it is NOT left behind after the failure.
      const failingSnap: ReleaseSnapshotV1 = {
        ...baseSnap,
        tables: [
          ...baseSnap.tables.map((t) =>
            t.name === 'posts'
              ? {
                  ...t,
                  columns: [
                    ...t.columns,
                    {
                      name: 'required_without_default',
                      type: 'text',
                      nullable: false,
                    },
                  ],
                }
              : t,
          ),
          {
            name: 'should_rollback_table',
            columns: [
              {
                name: 'id',
                type: 'uuid',
                nullable: false,
                primaryKey: true,
                default: 'gen_random_uuid()',
              },
              { name: 'label', type: 'text', nullable: false },
            ],
            foreignKeys: [],
            indexes: [],
          },
        ],
      };

      const failRes = await request(prodServer.app)
        .post('/system/releases/apply')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .send({ snapshot: failingSnap });

      expect(failRes.status).toBeGreaterThanOrEqual(400);

      // Verify `should_rollback_table` was NOT created in Postgres
      const checkTable = await sql<{ table_name: string }>`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = ${PROD_SCHEMA}
          AND table_name = 'should_rollback_table'
      `.execute(prodServer.dbClient.db);
      expect(checkTable.rows).toHaveLength(0);

      // And `posts` still does not have `required_without_default`
      const checkCol = await sql<{ column_name: string }>`
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = ${PROD_SCHEMA}
          AND table_name = 'posts'
          AND column_name = 'required_without_default'
      `.execute(prodServer.dbClient.db);
      expect(checkCol.rows).toHaveLength(0);
    });

    it('returns 409 DEPLOY_IN_PROGRESS when another connection holds the release advisory lock', async () => {
      const currentSnapRes = await request(prodServer.app)
        .get('/system/releases/snapshot')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .expect(200);
      const currentSnap =
        readBody<ApiItemResponse<ReleaseSnapshotV1>>(currentSnapRes).data;

      const lockClient = new PgClient({ connectionString: pg.connectionString });
      await lockClient.connect();
      try {
        await lockClient.query(
          `SELECT pg_advisory_lock(hashtext('freebase_release'), hashtext($1))`,
          [PROD_SCHEMA],
        );

        const lockedRes = await request(prodServer.app)
          .post('/system/releases/apply')
          .set('Authorization', `Bearer ${prodAdminToken}`)
          .send({ snapshot: currentSnap })
          .expect(409);

        expect(readBody<ApiErrorResponse>(lockedRes).error.code).toBe(
          'DEPLOY_IN_PROGRESS',
        );
      } finally {
        await lockClient.query(
          `SELECT pg_advisory_unlock(hashtext('freebase_release'), hashtext($1))`,
          [PROD_SCHEMA],
        );
        await lockClient.end();
      }
    });
  });

  describe('4. MCP release tools (/system/mcp)', () => {
    it('allows admin AI users to run export_release_snapshot, plan_release, and apply_release, and denies non-admin AI users', async () => {
      // Non-admin AI does not see release tools in tools/list
      const nonAdminListRes = await request(prodServer.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${prodNonAdminAiToken}`)
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
        .expect(200);
      const nonAdminTools = readBody<JsonRpcSuccessEnvelope<McpToolListingResult>>(
        nonAdminListRes,
      ).result.tools.map((t) => t.name);
      expect(nonAdminTools).not.toContain('export_release_snapshot');
      expect(nonAdminTools).not.toContain('plan_release');
      expect(nonAdminTools).not.toContain('apply_release');

      // Non-admin AI calling export_release_snapshot / plan_release / apply_release gets NOT_FOUND
      for (const toolName of [
        'export_release_snapshot',
        'plan_release',
        'apply_release',
      ]) {
        const denyRes = await request(prodServer.app)
          .post('/system/mcp')
          .set('Authorization', `Bearer ${prodNonAdminAiToken}`)
          .send({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: toolName, arguments: {} },
          })
          .expect(200);
        const parsedDeny = parseToolText<ApiErrorResponse>(
          readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(denyRes),
        );
        expect(parsedDeny.isError).toBe(true);
        expect(parsedDeny.data.error.code).toBe('NOT_FOUND');
      }

      // Admin AI sees all 3 release tools in tools/list
      const adminListRes = await request(prodServer.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${prodAdminAiToken}`)
        .send({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} })
        .expect(200);
      const adminTools = readBody<JsonRpcSuccessEnvelope<McpToolListingResult>>(
        adminListRes,
      ).result.tools.map((t) => t.name);
      expect(adminTools).toContain('export_release_snapshot');
      expect(adminTools).toContain('plan_release');
      expect(adminTools).toContain('apply_release');

      // 1. Export current Prod snapshot via MCP export_release_snapshot
      const exportRes = await request(prodServer.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${prodAdminAiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'export_release_snapshot', arguments: {} },
        })
        .expect(200);
      const exported = parseToolText<ApiItemResponse<ReleaseSnapshotV1>>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(exportRes),
      );
      expect(exported.isError).toBe(false);
      expect(exported.data.data.version).toBe(1);

      // Also verify Dev MCP export works for admin AI and denies non-admin AI
      const devDenyRes = await request(devServer.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${devNonAdminAiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'export_release_snapshot', arguments: {} },
        })
        .expect(200);
      expect(
        parseToolText<ApiErrorResponse>(
          readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(devDenyRes),
        ).isError,
      ).toBe(true);

      const devExportRes = await request(devServer.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${devAdminAiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'export_release_snapshot', arguments: {} },
        })
        .expect(200);
      expect(
        parseToolText<ApiItemResponse<ReleaseSnapshotV1>>(
          readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(devExportRes),
        ).isError,
      ).toBe(false);

      // 2. Add a new table `mcp_deployed_items` and plan via MCP plan_release
      const desiredSnapshot: ReleaseSnapshotV1 = {
        ...exported.data.data,
        tables: [
          ...exported.data.data.tables,
          {
            name: 'mcp_deployed_items',
            columns: [
              {
                name: 'id',
                type: 'uuid',
                nullable: false,
                primaryKey: true,
                default: 'gen_random_uuid()',
              },
              { name: 'name', type: 'text', nullable: false },
            ],
            foreignKeys: [],
            indexes: [],
          },
        ],
      };

      const planRes = await request(prodServer.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${prodAdminAiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: {
            name: 'plan_release',
            arguments: { snapshot: desiredSnapshot },
          },
        })
        .expect(200);
      const planned = parseToolText<ApiItemResponse<ReleasePlan>>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(planRes),
      );
      expect(planned.isError).toBe(false);
      expect(planned.data.data.hasChanges).toBe(true);
      expect(planned.data.data.hasDestructiveChanges).toBe(false);

      // 3. Apply via MCP apply_release with expectedPlanHash
      const applyRes = await request(prodServer.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${prodAdminAiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 8,
          method: 'tools/call',
          params: {
            name: 'apply_release',
            arguments: {
              snapshot: desiredSnapshot,
              expectedPlanHash: planned.data.data.planHash,
            },
          },
        })
        .expect(200);
      const applied = parseToolText<ApiItemResponse<ReleaseApplyResult>>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(applyRes),
      );
      expect(applied.isError).toBe(false);
      expect(applied.data.data.applied).toBe(true);

      // Verify `mcp_deployed_items` works immediately over REST
      const itemRes = await request(prodServer.app)
        .post('/mcp_deployed_items')
        .set('Authorization', `Bearer ${prodAdminToken}`)
        .send({ name: 'Deployed over MCP' })
        .expect(201);
      expect(readBody<ApiItemResponse<{ name: string }>>(itemRes).data.name).toBe(
        'Deployed over MCP',
      );
    });

    it('exports, plans, and applies direct webhook custom_headers and payload_template while preserving Prod paused_at circuit breaker state', async () => {
      const envUrlKey = 'RELEASE_DIRECT_WEBHOOK_URL';
      const envSecretKey = 'RELEASE_DIRECT_SIGNING_SECRET';
      const envHeaderKey = 'RELEASE_DIRECT_HEADER_TOKEN';
      const prevUrlVal = process.env[envUrlKey];
      const prevSecretVal = process.env[envSecretKey];
      const prevHeaderVal = process.env[envHeaderKey];
      process.env[envUrlKey] = 'https://hooks.example.com/direct-release';
      process.env[envSecretKey] = 'direct-release-signing-secret-32chars!';
      process.env[envHeaderKey] = 'prod-direct-token-123';

      try {
        // Create a direct webhook trigger in Dev with custom_headers ($ENV + literal secret) & payload_template
        const createTrigRes = await request(devServer.app)
          .post('/system/triggers')
          .set('Authorization', `Bearer ${devAdminToken}`)
          .send({
            name: 'Direct Release Hook',
            slug: 'direct-release-hook',
            kind: 'data',
            table_name: 'posts',
            actions: ['create'],
            run_as: 'none',
            target_url: `$ENV.${envUrlKey}`,
            signing_secret: `$ENV.${envSecretKey}`,
            custom_headers: {
              Authorization: `Bearer $ENV.${envHeaderKey}`,
              'X-Api-Key': 'literal-secret-should-warn',
              'X-Env-Tag': 'release-v1',
            },
            payload_template: {
              text: 'Post created: {{data.record.title}}',
              postId: '{{data.record.id}}',
            },
          })
          .expect(201);
        expect(readBody<ApiItemResponse<{ slug: string }>>(createTrigRes).data.slug).toBe(
          'direct-release-hook',
        );

        // Export Dev snapshot -> verify custom_headers & payload_template included, warning emitted, and no runtime circuit-breaker fields
        const devExportRes = await request(devServer.app)
          .get('/system/releases/snapshot')
          .set('Authorization', `Bearer ${devAdminToken}`)
          .expect(200);
        const devExportBody = readBody<
          ApiItemResponse<ReleaseSnapshotV1> & {
            warnings?: Array<{ code: string; slug?: string }>;
          }
        >(devExportRes);
        const devSnap = devExportBody.data;
        const exportedTrig = devSnap.triggers.find(
          (t) => t.slug === 'direct-release-hook',
        );
        expect(exportedTrig).toBeDefined();
        expect(exportedTrig?.custom_headers).toEqual({
          Authorization: `Bearer $ENV.${envHeaderKey}`,
          'X-Api-Key': 'literal-secret-should-warn',
          'X-Env-Tag': 'release-v1',
        });
        expect(exportedTrig?.payload_template).toEqual({
          text: 'Post created: {{data.record.title}}',
          postId: '{{data.record.id}}',
        });
        expect(exportedTrig).not.toHaveProperty('paused_at');
        expect(exportedTrig).not.toHaveProperty('consecutive_failures');
        expect(exportedTrig).not.toHaveProperty('disabled_reason');
        expect(
          devExportBody.warnings?.some(
            (w) =>
              w.code === 'LITERAL_TRIGGER_HEADER_SECRET' &&
              w.slug === 'direct-release-hook',
          ),
        ).toBe(true);

        // Build a Prod-compatible snapshot adding `direct-release-hook` onto current Prod snapshot
        const prodSnapBefore = readBody<ApiItemResponse<ReleaseSnapshotV1>>(
          await request(prodServer.app)
            .get('/system/releases/snapshot')
            .set('Authorization', `Bearer ${prodAdminToken}`)
            .expect(200),
        ).data;

        if (!exportedTrig) {
          throw new Error('Expected direct-release-hook trigger in exported snapshot');
        }

        const addDirectTrigSnap: ReleaseSnapshotV1 = {
          ...prodSnapBefore,
          triggers: [...prodSnapBefore.triggers, exportedTrig],
        };

        const plan1 = readBody<ApiItemResponse<ReleasePlan>>(
          await request(prodServer.app)
            .post('/system/releases/plan')
            .set('Authorization', `Bearer ${prodAdminToken}`)
            .send({ snapshot: addDirectTrigSnap })
            .expect(200),
        ).data;
        expect(plan1.hasChanges).toBe(true);
        expect(plan1.missingEnvVars).toEqual([]);

        await request(prodServer.app)
          .post('/system/releases/apply')
          .set('Authorization', `Bearer ${prodAdminToken}`)
          .send({
            snapshot: addDirectTrigSnap,
            expectedPlanHash: plan1.planHash,
          })
          .expect(200);

        // Simulate Prod circuit breaker auto-pausing `direct-release-hook`
        const pausedTimestamp = '2026-12-16T08:00:00.000Z';
        await sql`
          UPDATE ${sql.id(PROD_SCHEMA, 'system_triggers')}
          SET
            consecutive_failures = 10,
            paused_at = ${pausedTimestamp}::timestamptz,
            disabled_reason = 'Auto-paused after 10 consecutive failures'
          WHERE slug = 'direct-release-hook'
        `.execute(prodServer.dbClient.db);

        // Now ship an update to `payload_template` & `custom_headers` from Dev -> Prod
        const updatedDirectTrigSnap: ReleaseSnapshotV1 = {
          ...prodSnapBefore,
          triggers: [
            ...prodSnapBefore.triggers,
            {
              ...exportedTrig,
              custom_headers: {
                Authorization: `Bearer $ENV.${envHeaderKey}`,
                'X-Env-Tag': 'release-v2',
              },
              payload_template: {
                text: 'Updated template: {{data.record.title}}',
              },
            },
          ],
        };

        const plan2 = readBody<ApiItemResponse<ReleasePlan>>(
          await request(prodServer.app)
            .post('/system/releases/plan')
            .set('Authorization', `Bearer ${prodAdminToken}`)
            .send({ snapshot: updatedDirectTrigSnap })
            .expect(200),
        ).data;
        expect(plan2.hasChanges).toBe(true);

        await request(prodServer.app)
          .post('/system/releases/apply')
          .set('Authorization', `Bearer ${prodAdminToken}`)
          .send({
            snapshot: updatedDirectTrigSnap,
            expectedPlanHash: plan2.planHash,
          })
          .expect(200);

        // Verify Prod trigger has updated template/headers AND preserved paused_at/consecutive_failures/disabled_reason!
        const prodRowRes = await sql<{
          custom_headers: Record<string, string> | null;
          payload_template: Record<string, unknown> | null;
          consecutive_failures: number;
          paused_at: Date | string | null;
          disabled_reason: string | null;
        }>`
          SELECT custom_headers, payload_template, consecutive_failures, paused_at, disabled_reason
          FROM ${sql.id(PROD_SCHEMA, 'system_triggers')}
          WHERE slug = 'direct-release-hook'
        `.execute(prodServer.dbClient.db);

        const prodRow = prodRowRes.rows[0];
        expect(prodRow?.custom_headers).toEqual({
          Authorization: `Bearer $ENV.${envHeaderKey}`,
          'X-Env-Tag': 'release-v2',
        });
        expect(prodRow?.payload_template).toEqual({
          text: 'Updated template: {{data.record.title}}',
        });
        expect(prodRow?.consecutive_failures).toBe(10);
        expect(prodRow?.paused_at).not.toBeNull();
        expect(prodRow?.disabled_reason).toBe(
          'Auto-paused after 10 consecutive failures',
        );
      } finally {
        if (prevUrlVal === undefined) {
          Reflect.deleteProperty(process.env, envUrlKey);
        } else {
          process.env[envUrlKey] = prevUrlVal;
        }
        if (prevSecretVal === undefined) {
          Reflect.deleteProperty(process.env, envSecretKey);
        } else {
          process.env[envSecretKey] = prevSecretVal;
        }
        if (prevHeaderVal === undefined) {
          Reflect.deleteProperty(process.env, envHeaderKey);
        } else {
          process.env[envHeaderKey] = prevHeaderVal;
        }
      }
    });

    it('exports, plans, and applies system_trigger_presets across Dev -> Prod releases', async () => {
      // Export current Dev snapshot (should contain the 5 seeded default presets)
      const devExportRes = await request(devServer.app)
        .get('/system/releases/snapshot')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .expect(200);
      const devSnapBefore =
        readBody<ApiItemResponse<ReleaseSnapshotV1>>(devExportRes).data;
      expect(devSnapBefore.triggerPresets?.map((p) => p.slug)).toEqual([
        'discord',
        'hatchet',
        'lambda',
        'n8n',
        'slack',
      ]);

      // Create a custom preset in Dev and edit one default preset in Dev
      const createdPresetRes = await request(devServer.app)
        .post('/system/trigger_presets')
        .set('Authorization', `Bearer ${devAdminToken}`)
        .send({
          slug: 'pagerduty-alert',
          name: 'PagerDuty Alert',
          description: 'Escalate critical incidents',
          kind: 'data',
          default_trigger_name: 'Page On-Call',
          target_url_placeholder: '$ENV.PAGERDUTY_URL',
          custom_headers: { 'X-Routing-Key': '$ENV.PAGERDUTY_KEY' },
          payload_template: { summary: 'Incident #{{data.record.id}}' },
          helper_note: 'Set PAGERDUTY_KEY in .env',
          sort_order: 60,
        })
        .expect(201);
      const createdPresetId =
        readBody<ApiItemResponse<{ id: string }>>(createdPresetRes).data.id;

      // Export Dev snapshot again and build a Prod-targeted snapshot with the custom preset + edited Slack + removed Lambda
      const devSnapAfter = readBody<ApiItemResponse<ReleaseSnapshotV1>>(
        await request(devServer.app)
          .get('/system/releases/snapshot')
          .set('Authorization', `Bearer ${devAdminToken}`)
          .expect(200),
      ).data;
      const exportedCustom = devSnapAfter.triggerPresets?.find(
        (p) => p.slug === 'pagerduty-alert',
      );
      if (!exportedCustom) {
        throw new Error('Expected exported pagerduty-alert preset');
      }

      const prodSnapBefore = readBody<ApiItemResponse<ReleaseSnapshotV1>>(
        await request(prodServer.app)
          .get('/system/releases/snapshot')
          .set('Authorization', `Bearer ${prodAdminToken}`)
          .expect(200),
      ).data;

      const desiredProdSnap: ReleaseSnapshotV1 = {
        ...prodSnapBefore,
        triggers: prodSnapBefore.triggers.filter((t) => t.slug !== 'direct-release-hook'),
        triggerPresets: [
          ...(prodSnapBefore.triggerPresets ?? [])
            .filter((p) => p.slug !== 'lambda')
            .map((p) => (p.slug === 'slack' ? { ...p, name: 'Slack Team Alerts' } : p)),
          exportedCustom,
        ],
      };

      try {
        const plan = readBody<ApiItemResponse<ReleasePlan>>(
          await request(prodServer.app)
            .post('/system/releases/plan')
            .set('Authorization', `Bearer ${prodAdminToken}`)
            .send({ snapshot: desiredProdSnap })
            .expect(200),
        ).data;

        expect(plan.hasChanges).toBe(true);
        expect(plan.hasDestructiveChanges).toBe(false);
        expect(plan.changes).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: 'trigger_preset',
              action: 'create',
              target: 'pagerduty-alert',
            }),
            expect.objectContaining({
              kind: 'trigger_preset',
              action: 'update',
              target: 'slack',
            }),
            expect.objectContaining({
              kind: 'trigger_preset',
              action: 'delete',
              target: 'lambda',
            }),
          ]),
        );

        await request(prodServer.app)
          .post('/system/releases/apply')
          .set('Authorization', `Bearer ${prodAdminToken}`)
          .send({
            snapshot: desiredProdSnap,
            expectedPlanHash: plan.planHash,
          })
          .expect(200);

        // Verify Prod rows match
        const prodPresets = readBody<
          ApiListResponse<{ slug: string; name: string; sort_order: number }>
        >(
          await request(prodServer.app)
            .get('/system/trigger_presets')
            .query({ sort: 'slug' })
            .set('Authorization', `Bearer ${prodAdminToken}`)
            .expect(200),
        ).data;
        expect(prodPresets.map((p) => p.slug)).toEqual([
          'discord',
          'hatchet',
          'n8n',
          'pagerduty-alert',
          'slack',
        ]);
        expect(prodPresets.find((p) => p.slug === 'slack')?.name).toBe(
          'Slack Team Alerts',
        );

        // Re-plan is a 0-change no-op
        const noopPlan = readBody<ApiItemResponse<ReleasePlan>>(
          await request(prodServer.app)
            .post('/system/releases/plan')
            .set('Authorization', `Bearer ${prodAdminToken}`)
            .send({ snapshot: desiredProdSnap })
            .expect(200),
        ).data;
        expect(noopPlan.hasChanges).toBe(false);
      } finally {
        // Clean up Dev custom preset
        await request(devServer.app)
          .delete(`/system/trigger_presets/${createdPresetId}`)
          .set('Authorization', `Bearer ${devAdminToken}`);
      }
    });
  });
});
