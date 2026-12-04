import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { startTestPostgres, type TestPostgresInstance } from '@freebase-fun/test-harness';
import {
  createFreebaseServer,
  createMailgunEmailProvider,
  createPostmarkEmailProvider,
  createResendEmailProvider,
  createSendGridEmailProvider,
  verifySignedWebhookSignature,
  type FreebaseServerInstance,
  type ManagedSchemaSnapshot,
  type QueuedEmailSummary,
  type SystemEmailEnvelopeRow,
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
  };
}

interface SystemTableRecord {
  id: string;
  name: string;
  websockets_enabled: boolean;
}

interface OpenApiSchemaObject {
  properties?: Record<string, Record<string, unknown>>;
  required?: string[];
}

interface OpenApiDocument {
  openapi: string;
  paths: Record<string, Record<string, unknown>>;
  components?: {
    schemas?: Record<string, OpenApiSchemaObject>;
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

interface RawDbEmailRow {
  id: string;
  status: string;
  to_address: string;
  to_addresses: string[];
  from_address: string | null;
  reply_to: string | null;
  cc_addresses: string[] | null;
  bcc_addresses: string[] | null;
  subject: string;
  text_body: string | null;
  html_body: string | null;
  template_id: string | null;
  template_data: Record<string, unknown> | null;
  attachment_file_ids: string[] | null;
  idempotency_key: string | null;
  provider: string | null;
  provider_message_id: string | null;
  sent_by_user_id: string | null;
  attempts: number;
  next_run_at: Date | string;
  locked_at: Date | string | null;
  last_error: string | null;
  sent_at: Date | string | null;
  created_at: Date | string;
}

function readBody<T>(res: { body: T }): T {
  return res.body;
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

async function pollUntil<T>(
  fn: () => Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs = 5_000,
  intervalMs = 15,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastValue = await fn();
  while (!predicate(lastValue)) {
    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out after ${timeoutMs}ms waiting for condition; last value: ${JSON.stringify(lastValue)}`,
      );
    }
    await waitMs(intervalMs);
    lastValue = await fn();
  }
  return lastValue;
}

async function connectWsAndReadOnce(
  url: string,
  headers: Record<string, string>,
  outboundPayload: Record<string, unknown>,
): Promise<WebSocketServerMessage> {
  const ws = new WebSocket(url, { headers });

  try {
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

    const msgPromise = new Promise<WebSocketServerMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for WebSocket server message'));
      }, 4_000);

      ws.once('message', (raw) => {
        clearTimeout(timer);
        const text = Buffer.isBuffer(raw)
          ? raw.toString('utf8')
          : Array.isArray(raw)
            ? Buffer.concat(raw).toString('utf8')
            : Buffer.from(raw).toString('utf8');
        resolve(JSON.parse(text) as WebSocketServerMessage);
      });

      ws.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    ws.send(JSON.stringify(outboundPayload));
    return await msgPromise;
  } finally {
    ws.close();
  }
}

describe('Email Basic Service, Queue Guardrails, Provider Retries & MCP End-to-End Integration', () => {
  let pg: TestPostgresInstance;
  let server: FreebaseServerInstance;
  let boundPort = 0;

  let adminAccessToken = '';
  let adminUserId = '';

  let unprivilegedAccessToken = '';

  let senderUserId = '';
  let senderAccessToken = '';
  let senderApiToken = '';

  beforeAll(async () => {
    pg = await startTestPostgres();

    await pg.pool.query(`
      CREATE TABLE notes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        title text NOT NULL
      );
    `);

    server = await createFreebaseServer({
      config: {
        databaseUrl: pg.connectionString,
        enableSystemTables: true,
        bootstrapOpenAccess: false,
        adminEmail: 'email-admin@example.com',
        adminPassword: 'AdminPassword123!',
        emailTransport: 'log',
        emailFrom: 'noreply@freebase.example',
        passwordResetUrlBase: 'https://app.freebase.example/reset-password',
        logRequests: false,
      },
    });

    boundPort = await server.start(0);

    const loginRes = await request(server.app).post('/system/login').send({
      email: 'email-admin@example.com',
      password: 'AdminPassword123!',
    });
    expect(loginRes.status).toBe(200);
    const loginData = readBody<ApiItemResponse<LoginPayload>>(loginRes).data;
    adminAccessToken = loginData.access_token;
    adminUserId = loginData.user.id;

    // Create a signed-in human user WITHOUT any policy on system_emails
    const unprivCreate = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        email: 'unpriv@example.com',
        password: 'UnprivPassword123!',
        kind: 'human',
        is_admin: false,
        status: 'active',
      });
    expect(unprivCreate.status).toBe(201);

    const unprivLogin = await request(server.app).post('/system/login').send({
      email: 'unpriv@example.com',
      password: 'UnprivPassword123!',
    });
    expect(unprivLogin.status).toBe(200);
    unprivilegedAccessToken =
      readBody<ApiItemResponse<LoginPayload>>(unprivLogin).data.access_token;

    // Create a human user WITH create permission on system_emails scoped by checkFilter
    const senderCreate = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        email: 'sender@example.com',
        password: 'SenderPassword123!',
        kind: 'human',
        is_admin: false,
        status: 'active',
      });
    expect(senderCreate.status).toBe(201);
    senderUserId = readBody<ApiItemResponse<{ id: string }>>(senderCreate).data.id;

    const policyRes = await request(server.app)
      .post('/system/policies')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        name: 'allowed-domain-email-sender',
        description: 'Can send emails only to @allowed.example recipients',
        rules: [
          {
            table: 'system_emails',
            action: 'create',
            columns: '*',
            checkFilter: {
              to_address: { _endsWith: '@allowed.example' },
            },
          },
        ],
      });
    expect(policyRes.status).toBe(201);
    const policyId = readBody<ApiItemResponse<{ id: string }>>(policyRes).data.id;

    const attachRes = await request(server.app)
      .post('/system/user_policies')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        user_id: senderUserId,
        policy_id: policyId,
      });
    expect(attachRes.status).toBe(201);

    const senderLogin = await request(server.app).post('/system/login').send({
      email: 'sender@example.com',
      password: 'SenderPassword123!',
    });
    expect(senderLogin.status).toBe(200);
    senderAccessToken =
      readBody<ApiItemResponse<LoginPayload>>(senderLogin).data.access_token;

    const mintSenderToken = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ user_id: senderUserId, name: 'sender-personal-token' });
    expect(mintSenderToken.status).toBe(201);
    senderApiToken =
      readBody<ApiItemResponse<MintedTokenPayload>>(mintSenderToken).data.token;
  });

  afterAll(async () => {
    try {
      await (server as FreebaseServerInstance | undefined)?.stop();
    } finally {
      await (pg as TestPostgresInstance | undefined)?.stop();
    }
  });

  async function getRawDbEmail(emailId: string): Promise<RawDbEmailRow | undefined> {
    const res = await pg.pool.query<RawDbEmailRow>(
      `SELECT
         id,
         status,
         to_address,
         to_addresses,
         from_address,
         reply_to,
         cc_addresses,
         bcc_addresses,
         subject,
         text_body,
         html_body,
         template_id,
         template_data,
         attachment_file_ids,
         idempotency_key,
         provider,
         provider_message_id,
         sent_by_user_id,
         attempts,
         next_run_at,
         locked_at,
         last_error,
         sent_at,
         created_at
       FROM system_emails
       WHERE id = $1::uuid`,
      [emailId],
    );
    return res.rows[0];
  }

  describe('1. Schema Bootstrap & Introspection Health', () => {
    it('bootstraps system_emails outside system_tables/WebSockets, emits zero MISSING_FK_INDEX warnings, and conceals text_body & html_body in /system/schema and /system/openapi.json', async () => {
      // 1a. Physical table exists in PostgreSQL with expected columns & indexes
      const colRes = await pg.pool.query<{ column_name: string }>(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'system_emails'
         ORDER BY ordinal_position ASC`,
      );
      expect(colRes.rows.map((r) => r.column_name)).toEqual([
        'id',
        'status',
        'to_address',
        'to_addresses',
        'from_address',
        'reply_to',
        'cc_addresses',
        'bcc_addresses',
        'subject',
        'text_body',
        'html_body',
        'template_id',
        'template_data',
        'attachment_file_ids',
        'idempotency_key',
        'request_hash',
        'provider',
        'provider_message_id',
        'sent_by_user_id',
        'attempts',
        'next_run_at',
        'locked_at',
        'last_error',
        'sent_at',
        'created_at',
      ]);

      // 1b. system_emails is NOT synced into system_tables (no WebSockets sync row)
      const rawSysTables = await pg.pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM system_tables WHERE name = 'system_emails'`,
      );
      expect(rawSysTables.rows[0]?.count).toBe('0');

      const getTablesRes = await request(server.app)
        .get('/system/tables?limit=100')
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(getTablesRes.status).toBe(200);
      const tableNames = readBody<ApiListResponse<SystemTableRecord>>(
        getTablesRes,
      ).data.map((t) => t.name);
      expect(tableNames).toContain('notes');
      expect(tableNames).not.toContain('system_emails');

      // Subscribing to system_emails over WebSockets returns NOT_FOUND even when global WebSockets are enabled
      const enableWsRes = await request(server.app)
        .patch('/system/settings')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ websockets_enabled: true });
      expect(enableWsRes.status).toBe(200);

      const wsMsg = await connectWsAndReadOnce(
        `ws://127.0.0.1:${boundPort}/system/websockets`,
        { Authorization: `Bearer ${adminAccessToken}` },
        {
          type: 'subscribe',
          id: 'sub-system-emails',
          table: 'system_emails',
        },
      );
      expect(wsMsg).toEqual({
        type: 'error',
        id: 'sub-system-emails',
        code: 'NOT_FOUND',
        message: 'Resource not found',
      });

      // 1c. GET /system/schema emits zero MISSING_FK_INDEX warnings on system_emails AND conceals text_body & html_body
      const schemaRes = await request(server.app)
        .get('/system/schema')
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(schemaRes.status).toBe(200);
      const snapshot = readBody<ApiItemResponse<ManagedSchemaSnapshot>>(schemaRes).data;

      const emailFkWarnings = snapshot.warnings.filter((w) => {
        const code: string = w.code;
        return code === 'MISSING_FK_INDEX' && w.table === 'system_emails';
      });
      expect(emailFkWarnings).toEqual([]);

      const allSystemFkWarnings = snapshot.warnings.filter((w) => {
        const code: string = w.code;
        return code === 'MISSING_FK_INDEX' && w.table.startsWith('system_');
      });
      expect(allSystemFkWarnings).toEqual([]);

      const emailsTable = snapshot.tables.find((t) => t.name === 'system_emails');
      expect(emailsTable).toBeDefined();
      const exposedColumnNames = emailsTable?.columns.map((c) => c.name) ?? [];
      expect(exposedColumnNames).not.toContain('text_body');
      expect(exposedColumnNames).not.toContain('html_body');
      expect(exposedColumnNames).not.toContain('template_data');
      expect(exposedColumnNames).not.toContain('request_hash');
      expect(exposedColumnNames).toEqual([
        'id',
        'status',
        'to_address',
        'to_addresses',
        'from_address',
        'reply_to',
        'cc_addresses',
        'bcc_addresses',
        'subject',
        'template_id',
        'attachment_file_ids',
        'idempotency_key',
        'provider',
        'provider_message_id',
        'sent_by_user_id',
        'attempts',
        'next_run_at',
        'locked_at',
        'last_error',
        'sent_at',
        'created_at',
      ]);

      const sentByFk = emailsTable?.foreignKeys.find((fk) =>
        fk.columns.includes('sent_by_user_id'),
      );
      expect(sentByFk).toMatchObject({
        columns: ['sent_by_user_id'],
        referencedTable: 'system_users',
        referencedColumns: ['id'],
        hasCoveringIndex: true,
        onDelete: 'set_null',
      });

      // 1d. Caller-scoped OpenAPI conceals text_body/html_body and scopes /system/emails/send
      const adminOpenApiRes = await request(server.app)
        .get('/system/openapi.json')
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(adminOpenApiRes.status).toBe(200);
      const adminOpenApi = readBody<OpenApiDocument>(adminOpenApiRes);
      expect(adminOpenApi.paths['/system/emails/send']?.post).toBeDefined();
      const emailsRowProps =
        adminOpenApi.components?.schemas?.SystemEmailsRow?.properties ?? {};
      expect(emailsRowProps.text_body).toBeUndefined();
      expect(emailsRowProps.html_body).toBeUndefined();
      expect(emailsRowProps.template_data).toBeUndefined();
      expect(emailsRowProps.request_hash).toBeUndefined();
      expect(emailsRowProps.to_address).toBeDefined();

      const senderOpenApiRes = await request(server.app)
        .get('/system/openapi.json')
        .set('Authorization', `Bearer ${senderAccessToken}`);
      expect(senderOpenApiRes.status).toBe(200);
      const senderOpenApi = readBody<OpenApiDocument>(senderOpenApiRes);
      expect(senderOpenApi.paths['/system/emails/send']?.post).toBeDefined();
      expect(senderOpenApi.paths['/system/emails']).toBeUndefined();

      const unprivOpenApiRes = await request(server.app)
        .get('/system/openapi.json')
        .set('Authorization', `Bearer ${unprivilegedAccessToken}`);
      expect(unprivOpenApiRes.status).toBe(200);
      const unprivOpenApi = readBody<OpenApiDocument>(unprivOpenApiRes);
      expect(unprivOpenApi.paths['/system/emails/send']).toBeUndefined();
      expect(unprivOpenApi.paths['/system/emails']).toBeUndefined();
    });
  });

  describe('2. Access Control, Policy checkFilter & Payload Validation on POST /system/emails/send', () => {
    it('returns 404 NOT_FOUND to anonymous callers and signed-in users without policy (even with invalid body or BOOTSTRAP_OPEN_ACCESS=true)', async () => {
      // Anonymous caller with empty invalid body {} -> 404 NOT_FOUND (never leaks validation error!)
      const anonEmptyRes = await request(server.app).post('/system/emails/send').send({});
      expect(anonEmptyRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(anonEmptyRes).error.code).toBe('NOT_FOUND');

      // Anonymous caller with valid-looking payload -> 404 NOT_FOUND
      const anonValidRes = await request(server.app).post('/system/emails/send').send({
        to: 'alex@allowed.example',
        subject: 'Hello',
        text: 'Body',
      });
      expect(anonValidRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(anonValidRes).error.code).toBe('NOT_FOUND');

      // Signed-in human user without create policy -> 404 NOT_FOUND (even with invalid body {})
      const unprivEmptyRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${unprivilegedAccessToken}`)
        .send({});
      expect(unprivEmptyRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(unprivEmptyRes).error.code).toBe('NOT_FOUND');

      const unprivValidRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${unprivilegedAccessToken}`)
        .send({
          to: 'alex@allowed.example',
          subject: 'Hello',
          text: 'Body',
        });
      expect(unprivValidRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(unprivValidRes).error.code).toBe('NOT_FOUND');

      // Even when BOOTSTRAP_OPEN_ACCESS=true, system_emails remains protected against anonymous & unprivileged callers
      const openBootstrapServer = await createFreebaseServer({
        dbClient: server.dbClient,
        config: {
          databaseUrl: pg.connectionString,
          enableSystemTables: true,
          bootstrapOpenAccess: true,
          jwtSecret: server.config.jwtSecret,
          cursorSecret: server.config.cursorSecret,
          emailTransport: 'log',
          logRequests: false,
        },
      });

      try {
        const openAnonRes = await request(openBootstrapServer.app)
          .post('/system/emails/send')
          .send({ to: 'alex@allowed.example', subject: 'Open?', text: 'No' });
        expect(openAnonRes.status).toBe(404);

        const openUnprivRes = await request(openBootstrapServer.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${unprivilegedAccessToken}`)
          .send({ to: 'alex@allowed.example', subject: 'Open?', text: 'No' });
        expect(openUnprivRes.status).toBe(404);
      } finally {
        await openBootstrapServer.stop();
      }
    });

    it('enforces policy checkFilter on POST /system/emails/send: 202 Accepted for allowed domain, 403 FORBIDDEN with clean rollback for disallowed domain', async () => {
      // Allowed recipient via human JWT -> 202 Accepted
      const allowedRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${senderAccessToken}`)
        .send({
          to: 'alex@allowed.example',
          subject: 'Your receipt is ready',
          text: 'Thanks for your order!',
        });
      expect(allowedRes.status).toBe(202);
      const queued = readBody<ApiItemResponse<QueuedEmailSummary>>(allowedRes).data;
      expect(queued).toMatchObject({
        status: 'pending',
        to_address: 'alex@allowed.example',
        subject: 'Your receipt is ready',
      });
      expect(typeof queued.id).toBe('string');
      expect(typeof queued.created_at).toBe('string');

      // Allowed recipient via human personal API token (freebase_...) -> 202 Accepted
      const tokenAllowedRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${senderApiToken}`)
        .send({
          to: 'billing@allowed.example',
          subject: 'Invoice paid',
          html: '<p>Paid in full</p>',
        });
      expect(tokenAllowedRes.status).toBe(202);
      const tokenQueued =
        readBody<ApiItemResponse<QueuedEmailSummary>>(tokenAllowedRes).data;

      // Wait for background worker to finish delivering both queued emails
      await pollUntil(
        () => getRawDbEmail(queued.id),
        (row) => row?.status === 'sent',
      );
      await pollUntil(
        () => getRawDbEmail(tokenQueued.id),
        (row) => row?.status === 'sent',
      );

      // Verify sent_by_user_id equals senderUserId in GET /system/emails
      const adminListRes = await request(server.app)
        .get(
          `/system/emails?filter=${encodeURIComponent(
            JSON.stringify({ id: { _in: [queued.id, tokenQueued.id] } }),
          )}`,
        )
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(adminListRes.status).toBe(200);
      const listed = readBody<ApiListResponse<SystemEmailEnvelopeRow>>(adminListRes).data;
      expect(listed).toHaveLength(2);
      for (const item of listed) {
        expect(item.sent_by_user_id).toBe(senderUserId);
        expect(item.status).toBe('sent');
      }

      // Disallowed recipient violating checkFilter -> 403 FORBIDDEN and zero row in system_emails
      const forbiddenRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${senderAccessToken}`)
        .send({
          to: 'mallory@evil.example',
          subject: 'Exfiltrate data',
          text: 'Should roll back completely',
        });
      expect(forbiddenRes.status).toBe(403);
      expect(readBody<ApiErrorResponse>(forbiddenRes).error.code).toBe('FORBIDDEN');

      const malloryCheck = await pg.pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM system_emails WHERE to_address = 'mallory@evil.example'`,
      );
      expect(malloryCheck.rows[0]?.count).toBe('0');
    });

    it('validates email payloads strictly for authorized callers (400 for non-object, 422 for bad fields/newlines/missing body)', async () => {
      // Non-object JSON array body -> 400 BAD_REQUEST
      const arrayBodyRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${senderAccessToken}`)
        .set('Content-Type', 'application/json')
        .send('["not", "an", "object"]');
      expect(arrayBodyRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(arrayBodyRes).error.code).toBe('BAD_REQUEST');

      // Missing both text and html -> 422 VALIDATION_ERROR
      const missingBodyRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${senderAccessToken}`)
        .send({
          to: 'alex@allowed.example',
          subject: 'No body at all',
        });
      expect(missingBodyRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(missingBodyRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      // Both text and html empty "" -> 422 VALIDATION_ERROR
      const emptyBodyRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${senderAccessToken}`)
        .send({
          to: 'alex@allowed.example',
          subject: 'Empty strings',
          text: '',
          html: '',
        });
      expect(emptyBodyRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(emptyBodyRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      // Newline \n or \r in subject -> 422 VALIDATION_ERROR
      for (const badSubject of [
        'Line one\nBcc: attacker@evil.example',
        'Carriage\rReturn',
        '   ',
      ]) {
        const badSubjectRes = await request(server.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${senderAccessToken}`)
          .send({
            to: 'alex@allowed.example',
            subject: badSubject,
            text: 'Valid body',
          });
        expect(badSubjectRes.status).toBe(422);
        expect(readBody<ApiErrorResponse>(badSubjectRes).error.code).toBe(
          'VALIDATION_ERROR',
        );
      }

      // Invalid `to` addresses (malformed, comma-separated list, header injection) -> 422 VALIDATION_ERROR
      for (const badTo of [
        'not-an-email',
        'a@b.com, c@d.com',
        'a@b.com\r\nBcc: x@y.com',
        '',
      ]) {
        const badToRes = await request(server.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${senderAccessToken}`)
          .send({
            to: badTo,
            subject: 'Valid subject',
            text: 'Valid body',
          });
        expect(badToRes.status).toBe(422);
        expect(readBody<ApiErrorResponse>(badToRes).error.code).toBe('VALIDATION_ERROR');
      }

      // Unknown properties (e.g. headers or customExtraField) -> 422 VALIDATION_ERROR
      for (const extraPayload of [
        {
          to: 'alex@allowed.example',
          subject: 'Hi',
          text: 'Body',
          headers: { 'X-Custom': 'nope' },
        },
        {
          to: 'alex@allowed.example',
          subject: 'Hi',
          text: 'Body',
          customExtraField: 'unexpected',
        },
      ]) {
        const unknownPropRes = await request(server.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${senderAccessToken}`)
          .send(extraPayload);
        expect(unknownPropRes.status).toBe(422);
        expect(readBody<ApiErrorResponse>(unknownPropRes).error.code).toBe(
          'VALIDATION_ERROR',
        );
      }
    });
  });

  describe('3. Background Queue Delivery, Envelope Logging, & Wiping the Letter (text_body / html_body)', () => {
    it('delivers queued email with text & html, conceals text_body/html_body from all API queries (even while pending), and wipes both to NULL in Postgres once sent', async () => {
      // 3a. Verify even while a row is 'pending' in Postgres with populated bodies, API conceals text_body & html_body
      const pendingInsert = await pg.pool.query<{ id: string }>(
        `INSERT INTO system_emails (status, to_address, subject, text_body, html_body, next_run_at)
         VALUES ('pending', 'future@example.com', 'Future Delivery', 'PENDING_SECRET_TEXT_123', '<p>PENDING_SECRET_HTML_123</p>', now() + interval '1 hour')
         RETURNING id`,
      );
      const pendingId = pendingInsert.rows[0]?.id ?? '';
      expect(pendingId.length).toBeGreaterThan(0);

      try {
        const getPendingRes = await request(server.app)
          .get(`/system/emails/${pendingId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(getPendingRes.status).toBe(200);
        const pendingEnvelope = readBody<ApiItemResponse>(getPendingRes).data;
        expect(pendingEnvelope.status).toBe('pending');
        expect(pendingEnvelope.text_body).toBeUndefined();
        expect(pendingEnvelope.html_body).toBeUndefined();
        expect(JSON.stringify(getPendingRes.body)).not.toContain('PENDING_SECRET_');
      } finally {
        await pg.pool.query(`DELETE FROM system_emails WHERE id = $1::uuid`, [pendingId]);
      }

      // 3b. Queue real email with secret token in both text and html
      const secretToken = 'SUPER_SECRET_LETTER_TOKEN_998877';
      const sendRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          to: 'vip@example.com',
          subject: 'Sensitive Magic Link',
          text: `Plain text link: ${secretToken}`,
          html: `<p>HTML link: <strong>${secretToken}</strong></p>`,
        });
      expect(sendRes.status).toBe(202);
      const emailId = readBody<ApiItemResponse<QueuedEmailSummary>>(sendRes).data.id;

      // Wait for delivery via 'log' provider
      const deliveredDbRow = await pollUntil(
        () => getRawDbEmail(emailId),
        (row) => row?.status === 'sent',
      );
      expect(deliveredDbRow).toBeDefined();

      // Verify provider received the full text & html prior to database wipe
      const recordedMsg = server.mailer.sentMessages.find(
        (m) => m.to === 'vip@example.com' && m.subject === 'Sensitive Magic Link',
      );
      expect(recordedMsg).toEqual({
        from: 'noreply@freebase.example',
        to: 'vip@example.com',
        subject: 'Sensitive Magic Link',
        text: `Plain text link: ${secretToken}`,
        html: `<p>HTML link: <strong>${secretToken}</strong></p>`,
      });

      // Verify raw PostgreSQL wiped BOTH text_body and html_body to NULL!
      const rawBodyCheck = await pg.pool.query<{
        text_body: string | null;
        html_body: string | null;
        status: string;
        attempts: number;
        sent_at: Date | string | null;
      }>(
        `SELECT text_body, html_body, status, attempts, sent_at
         FROM system_emails
         WHERE id = $1::uuid`,
        [emailId],
      );
      expect(rawBodyCheck.rows[0]).toMatchObject({
        text_body: null,
        html_body: null,
        status: 'sent',
        attempts: 1,
      });
      expect(rawBodyCheck.rows[0]?.sent_at).not.toBeNull();

      // Verify GET /system/emails and GET /system/emails/:id return envelope metadata and NEVER include text_body or html_body
      const byIdRes = await request(server.app)
        .get(`/system/emails/${emailId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(byIdRes.status).toBe(200);
      const byIdData = readBody<ApiItemResponse>(byIdRes).data;
      expect(byIdData).toMatchObject({
        id: emailId,
        status: 'sent',
        to_address: 'vip@example.com',
        subject: 'Sensitive Magic Link',
        sent_by_user_id: adminUserId,
        attempts: 1,
        locked_at: null,
        last_error: null,
      });
      expect(typeof byIdData.sent_at).toBe('string');
      expect(typeof byIdData.next_run_at).toBe('string');
      expect(typeof byIdData.created_at).toBe('string');
      expect('text_body' in byIdData).toBe(false);
      expect('html_body' in byIdData).toBe(false);
      expect(JSON.stringify(byIdRes.body)).not.toContain(secretToken);

      const listRes = await request(server.app)
        .get(
          `/system/emails?filter=${encodeURIComponent(
            JSON.stringify({ id: { _equals: emailId } }),
          )}`,
        )
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(listRes.status).toBe(200);
      const listData = readBody<ApiListResponse>(listRes).data;
      expect(listData).toHaveLength(1);
      expect('text_body' in (listData[0] ?? {})).toBe(false);
      expect('html_body' in (listData[0] ?? {})).toBe(false);

      // Verify ?select=, ?filter=, and ?sort= referencing text_body or html_body all return 400 UNKNOWN_COLUMN
      const badQueries = [
        '/system/emails?select=text_body',
        '/system/emails?select=id,html_body',
        `/system/emails?filter=${encodeURIComponent(JSON.stringify({ text_body: { _isNull: false } }))}`,
        `/system/emails?filter=${encodeURIComponent(JSON.stringify({ html_body: { _contains: 'link' } }))}`,
        '/system/emails?sort=html_body',
        '/system/emails?sort=-text_body',
      ];

      for (const url of badQueries) {
        const res = await request(server.app)
          .get(url)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(res.status).toBe(400);
        expect(readBody<ApiErrorResponse>(res).error.code).toBe('UNKNOWN_COLUMN');
      }

      // 3c. Deleting a user preserves their historical envelope log with sent_by_user_id = null (ON DELETE SET NULL)
      const tempUserRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: 'ephemeral-sender@example.com',
          password: 'TempPassword123!',
          kind: 'human',
          is_admin: false,
          status: 'active',
        });
      expect(tempUserRes.status).toBe(201);
      const tempUserId = readBody<ApiItemResponse<{ id: string }>>(tempUserRes).data.id;

      const seededUserEmail = await pg.pool.query<{ id: string }>(
        `INSERT INTO system_emails (status, to_address, subject, sent_by_user_id)
         VALUES ('sent', 'audit@example.com', 'Audit Trail Retained', $1::uuid)
         RETURNING id`,
        [tempUserId],
      );
      const auditEmailId = seededUserEmail.rows[0]?.id ?? '';

      const delUserRes = await request(server.app)
        .delete(`/system/users/${tempUserId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(delUserRes.status).toBe(200);

      const retainedRes = await request(server.app)
        .get(`/system/emails/${auditEmailId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(retainedRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<SystemEmailEnvelopeRow>>(retainedRes).data,
      ).toMatchObject({
        id: auditEmailId,
        status: 'sent',
        sent_by_user_id: null,
      });
    });
  });

  describe('4. Built-in Auth Password Reset Queues into system_emails & Wipes Reset Token', () => {
    it('queues password reset email into system_emails with sent_by_user_id = null, delivers it, and wipes text_body & html_body to NULL in Postgres', async () => {
      const resetReqRes = await request(server.app)
        .post('/system/password_reset/request')
        .send({ email: 'unpriv@example.com' });
      expect(resetReqRes.status).toBe(200);
      expect(readBody<ApiItemResponse<{ success: boolean }>>(resetReqRes).data).toEqual({
        success: true,
      });

      // Verify envelope row in GET /system/emails
      const filter = encodeURIComponent(
        JSON.stringify({
          _and: [
            { to_address: { _equals: 'unpriv@example.com' } },
            { subject: { _equals: 'Reset your password' } },
          ],
        }),
      );
      const listRes = await request(server.app)
        .get(`/system/emails?filter=${filter}`)
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(listRes.status).toBe(200);
      const rows = readBody<ApiListResponse<SystemEmailEnvelopeRow>>(listRes).data;
      expect(rows).toHaveLength(1);
      const resetEnvelope = rows[0];
      if (!resetEnvelope) {
        throw new Error('Expected password reset envelope row');
      }

      expect(resetEnvelope).toMatchObject({
        status: 'sent',
        sent_by_user_id: null,
        to_address: 'unpriv@example.com',
        subject: 'Reset your password',
        attempts: 1,
        locked_at: null,
        last_error: null,
      });
      expect(typeof resetEnvelope.sent_at).toBe('string');

      // Verify raw PostgreSQL has NULL for both text_body and html_body (zero leaked reset token in DB!)
      const rawResetRow = await getRawDbEmail(resetEnvelope.id);
      expect(rawResetRow).toBeDefined();
      expect(rawResetRow?.text_body).toBeNull();
      expect(rawResetRow?.html_body).toBeNull();
      expect(rawResetRow?.sent_by_user_id).toBeNull();

      // Sanity-check that the delivered email actually contained a working reset link
      const deliveredReset = server.mailer.sentMessages.find(
        (m) => m.to === 'unpriv@example.com' && m.subject === 'Reset your password',
      );
      expect(deliveredReset?.text).toContain(
        'https://app.freebase.example/reset-password?token=',
      );
    });
  });

  describe('5. Smart Retries vs Permanent Rejections, Stale Lock Crash Recovery & Resend / Webhook Providers', () => {
    it('handles Resend & Webhook transient retries (503/429 -> 200 with secret redaction), permanent 4xx rejections on attempt 1, 5-attempt exhaustion, and stale lock crash recovery', async () => {
      const resendTestApiKey = 're_secret_test_key_123';

      interface CapturedHttpCall {
        path: string;
        authHeader: string | undefined;
        body: Record<string, unknown>;
      }

      const capturedCalls: CapturedHttpCall[] = [];
      const recipientBehavior = new Map<
        string,
        (callNumber: number) => { status: number; body: Record<string, unknown> }
      >();

      const mockHttpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
        });
        req.on('end', () => {
          const rawBody = Buffer.concat(chunks).toString('utf8');
          const parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
          const path = req.url ?? '/';
          const authHeader =
            typeof req.headers.authorization === 'string'
              ? req.headers.authorization
              : undefined;

          capturedCalls.push({
            path,
            authHeader,
            body: parsedBody,
          });

          const rawTo = parsedBody.to;
          const recipient =
            typeof rawTo === 'string'
              ? rawTo
              : Array.isArray(rawTo) && typeof rawTo[0] === 'string'
                ? rawTo[0]
                : '';

          const recipientCallCount = capturedCalls.filter((c) => {
            const cTo = c.body.to;
            const cRecipient =
              typeof cTo === 'string'
                ? cTo
                : Array.isArray(cTo) && typeof cTo[0] === 'string'
                  ? cTo[0]
                  : '';
            return c.path === path && cRecipient === recipient;
          }).length;

          const handler = recipientBehavior.get(`${path}:${recipient}`);
          const outcome = handler
            ? handler(recipientCallCount)
            : { status: 200, body: { id: 're_default_ok' } };

          res.writeHead(outcome.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(outcome.body));
        });
      });

      await new Promise<void>((resolve) => {
        mockHttpServer.listen(0, '127.0.0.1', () => {
          resolve();
        });
      });

      const mockAddr = mockHttpServer.address();
      const mockPort = mockAddr && typeof mockAddr === 'object' ? mockAddr.port : 0;
      const mockBaseUrl = `http://127.0.0.1:${mockPort}`;

      // Pause primary server's 'log' worker BEFORE spinning up Resend/Webhook servers on the shared DB
      await server.emailService?.stop();

      const resendServer = await createFreebaseServer({
        dbClient: server.dbClient,
        config: {
          databaseUrl: pg.connectionString,
          enableSystemTables: true,
          bootstrapOpenAccess: false,
          jwtSecret: server.config.jwtSecret,
          cursorSecret: server.config.cursorSecret,
          emailTransport: 'resend',
          emailFrom: 'alerts@freebase.example',
          emailApiKey: resendTestApiKey,
          logRequests: false,
        },
      });

      resendServer.mailer.registry?.register(
        createResendEmailProvider({
          apiKey: resendTestApiKey,
          baseUrl: `${mockBaseUrl}/resend`,
        }),
      );

      const webhookServer = await createFreebaseServer({
        dbClient: server.dbClient,
        config: {
          databaseUrl: pg.connectionString,
          enableSystemTables: true,
          bootstrapOpenAccess: false,
          jwtSecret: server.config.jwtSecret,
          cursorSecret: server.config.cursorSecret,
          emailTransport: 'webhook',
          emailFrom: 'hooks@freebase.example',
          emailWebhookUrl: `${mockBaseUrl}/webhook`,
          logRequests: false,
        },
      });

      await webhookServer.emailService?.stop();

      try {
        // ---------------------------------------------------------------------------
        // 5a. Transient failure (503) -> keeps body in DB & redacts API key -> fast-forward -> 200 OK wipes body!
        // ---------------------------------------------------------------------------
        recipientBehavior.set('/resend/emails:transient@example.com', (attempt) => {
          if (attempt === 1) {
            return {
              status: 503,
              body: {
                message: `Upstream gateway timeout using key ${resendTestApiKey}`,
              },
            };
          }
          return { status: 200, body: { id: 're_recovered_200' } };
        });

        const transientSendRes = await request(resendServer.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            to: 'transient@example.com',
            subject: 'Retryable Alert',
            text: 'TRANSIENT_SECRET_BODY_TEXT',
            html: '<p>TRANSIENT_SECRET_BODY_HTML</p>',
          });
        expect(transientSendRes.status).toBe(202);
        const transientId =
          readBody<ApiItemResponse<QueuedEmailSummary>>(transientSendRes).data.id;

        // Wait for attempt #1 to fail with 503 and transition back to 'pending' with backoff
        const afterFirstFail = await pollUntil(
          () => getRawDbEmail(transientId),
          (row) => row !== undefined && row.attempts === 1 && row.status === 'pending',
        );
        expect(afterFirstFail).toBeDefined();
        expect(afterFirstFail?.status).toBe('pending');
        expect(afterFirstFail?.attempts).toBe(1);
        expect(afterFirstFail?.locked_at).toBeNull();
        expect(afterFirstFail?.last_error).toContain('503');
        expect(afterFirstFail?.last_error).toContain('[REDACTED]');
        expect(afterFirstFail?.last_error).not.toContain(resendTestApiKey);
        // Body MUST still be preserved in raw Postgres while waiting for retry!
        expect(afterFirstFail?.text_body).toBe('TRANSIENT_SECRET_BODY_TEXT');
        expect(afterFirstFail?.html_body).toBe('<p>TRANSIENT_SECRET_BODY_HTML</p>');
        expect(new Date(afterFirstFail?.next_run_at ?? 0).getTime()).toBeGreaterThan(
          Date.now() - 500,
        );

        // Fast-forward next_run_at = now() in Postgres so we don't sleep 2+ seconds, then wake worker
        await pg.pool.query(
          `UPDATE system_emails SET next_run_at = now() - interval '1 second' WHERE id = $1::uuid`,
          [transientId],
        );
        resendServer.emailService?.wake();

        const afterRecovery = await pollUntil(
          () => getRawDbEmail(transientId),
          (row) => row?.status === 'sent',
        );
        expect(afterRecovery).toMatchObject({
          status: 'sent',
          attempts: 2,
          locked_at: null,
          last_error: null,
          text_body: null,
          html_body: null,
        });
        expect(afterRecovery?.sent_at).not.toBeNull();

        // Verify Resend wire format (Authorization header + array `to`)
        const resendTransientCalls = capturedCalls.filter(
          (c) =>
            c.path === '/resend/emails' &&
            Array.isArray(c.body.to) &&
            c.body.to[0] === 'transient@example.com',
        );
        expect(resendTransientCalls).toHaveLength(2);
        expect(resendTransientCalls[1]).toEqual({
          path: '/resend/emails',
          authHeader: `Bearer ${resendTestApiKey}`,
          body: {
            from: 'alerts@freebase.example',
            to: ['transient@example.com'],
            subject: 'Retryable Alert',
            text: 'TRANSIENT_SECRET_BODY_TEXT',
            html: '<p>TRANSIENT_SECRET_BODY_HTML</p>',
          },
        });

        // Also verify 429 Too Many Requests is treated as transient and recovers cleanly on retry
        recipientBehavior.set('/resend/emails:ratelimited@example.com', (attempt) =>
          attempt === 1
            ? { status: 429, body: { message: 'Rate limit exceeded' } }
            : { status: 200, body: { id: 're_429_ok' } },
        );
        const rateLimitSendRes = await request(resendServer.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            to: 'ratelimited@example.com',
            subject: 'Rate Limited Notice',
            text: 'RATE_LIMIT_BODY',
          });
        const rateLimitId =
          readBody<ApiItemResponse<QueuedEmailSummary>>(rateLimitSendRes).data.id;

        await pollUntil(
          () => getRawDbEmail(rateLimitId),
          (row) => row !== undefined && row.attempts === 1 && row.status === 'pending',
        );
        await pg.pool.query(
          `UPDATE system_emails SET next_run_at = now() - interval '1 second' WHERE id = $1::uuid`,
          [rateLimitId],
        );
        await resendServer.emailService?.processDueEmailsOnce();

        const after429Recovery = await pollUntil(
          () => getRawDbEmail(rateLimitId),
          (row) => row?.status === 'sent',
        );
        expect(after429Recovery).toMatchObject({
          status: 'sent',
          attempts: 2,
          last_error: null,
          text_body: null,
          html_body: null,
        });

        // ---------------------------------------------------------------------------
        // 5b. Permanent rejection (422 & 400) -> fails immediately on attempts = 1 and wipes body!
        // ---------------------------------------------------------------------------
        recipientBehavior.set('/resend/emails:rejected422@example.com', () => ({
          status: 422,
          body: {
            message: `Invalid domain for token ${resendTestApiKey}`,
          },
        }));

        const perm422Res = await request(resendServer.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            to: 'rejected422@example.com',
            subject: 'Permanent Rejection 422',
            text: 'PERMANENT_422_SECRET_TEXT',
            html: '<p>PERMANENT_422_SECRET_HTML</p>',
          });
        expect(perm422Res.status).toBe(202);
        const perm422Id =
          readBody<ApiItemResponse<QueuedEmailSummary>>(perm422Res).data.id;

        const failed422Row = await pollUntil(
          () => getRawDbEmail(perm422Id),
          (row) => row?.status === 'failed',
        );
        expect(failed422Row).toMatchObject({
          status: 'failed',
          attempts: 1,
          locked_at: null,
          sent_at: null,
          text_body: null,
          html_body: null,
        });
        expect(failed422Row?.last_error).toContain('422');
        expect(failed422Row?.last_error).toContain('[REDACTED]');
        expect(failed422Row?.last_error).not.toContain(resendTestApiKey);

        // Even if worker runs another pass, a failed permanent rejection is NEVER retried
        await resendServer.emailService?.processDueEmailsOnce();
        const resend422Calls = capturedCalls.filter(
          (c) =>
            c.path === '/resend/emails' &&
            Array.isArray(c.body.to) &&
            c.body.to[0] === 'rejected422@example.com',
        );
        expect(resend422Calls).toHaveLength(1);

        // ---------------------------------------------------------------------------
        // 5c. Max attempts exhaustion (500 on attempt 5) -> status = 'failed', attempts = 5, wipes body!
        // ---------------------------------------------------------------------------
        recipientBehavior.set('/resend/emails:exhausted@example.com', () => ({
          status: 500,
          body: { message: 'Persistent upstream outage' },
        }));

        const seedAttempt4 = await pg.pool.query<{ id: string }>(
          `INSERT INTO system_emails (
             status,
             to_address,
             subject,
             text_body,
             html_body,
             attempts,
             next_run_at
           )
           VALUES (
             'pending',
             'exhausted@example.com',
             'Final Attempt Test',
             'EXHAUSTED_SECRET_TEXT',
             '<p>EXHAUSTED_SECRET_HTML</p>',
             4,
             now() - interval '1 second'
           )
           RETURNING id`,
        );
        const exhaustedId = seedAttempt4.rows[0]?.id ?? '';

        await resendServer.emailService?.processDueEmailsOnce();

        const exhaustedRow = await pollUntil(
          () => getRawDbEmail(exhaustedId),
          (row) => row?.status === 'failed',
        );
        expect(exhaustedRow).toMatchObject({
          status: 'failed',
          attempts: 5,
          locked_at: null,
          sent_at: null,
          text_body: null,
          html_body: null,
        });
        expect(exhaustedRow?.last_error).toContain('500');

        // ---------------------------------------------------------------------------
        // 5d. Stale lock crash recovery: stuck 'sending' row with locked_at = now() - 5 minutes
        // ---------------------------------------------------------------------------
        recipientBehavior.set('/resend/emails:crashed-worker@example.com', () => ({
          status: 200,
          body: { id: 're_reclaimed_ok' },
        }));

        const staleInsert = await pg.pool.query<{ id: string }>(
          `INSERT INTO system_emails (
             status,
             to_address,
             subject,
             text_body,
             html_body,
             attempts,
             locked_at,
             next_run_at
           )
           VALUES (
             'sending',
             'crashed-worker@example.com',
             'Stuck In Sending',
             'CRASHED_SECRET_TEXT',
             '<p>CRASHED_SECRET_HTML</p>',
             1,
             now() - interval '5 minutes',
             now() - interval '5 minutes'
           )
           RETURNING id`,
        );
        const staleId = staleInsert.rows[0]?.id ?? '';

        resendServer.emailService?.wake();

        const reclaimedRow = await pollUntil(
          () => getRawDbEmail(staleId),
          (row) => row?.status === 'sent',
        );
        expect(reclaimedRow).toMatchObject({
          status: 'sent',
          attempts: 2,
          locked_at: null,
          last_error: null,
          text_body: null,
          html_body: null,
        });
        expect(reclaimedRow?.sent_at).not.toBeNull();

        // ---------------------------------------------------------------------------
        // 5e. Webhook transport end-to-end (400 permanent failure vs 200 delivery)
        // ---------------------------------------------------------------------------
        await resendServer.emailService?.stop();

        recipientBehavior.set('/webhook:webhook-400@example.com', () => ({
          status: 400,
          body: { message: 'Webhook rejected bad recipient' },
        }));
        recipientBehavior.set('/webhook:webhook-ok@example.com', () => ({
          status: 200,
          body: { delivered: true },
        }));

        const whFailSeed = await pg.pool.query<{ id: string }>(
          `INSERT INTO system_emails (status, to_address, subject, text_body, html_body, next_run_at)
           VALUES ('pending', 'webhook-400@example.com', 'Webhook Reject', 'WH_SECRET_400', '<p>WH_SECRET_400</p>', now() - interval '1 second')
           RETURNING id`,
        );
        const whOkSeed = await pg.pool.query<{ id: string }>(
          `INSERT INTO system_emails (status, to_address, subject, text_body, html_body, next_run_at)
           VALUES ('pending', 'webhook-ok@example.com', 'Webhook Deliver', 'WH_SECRET_OK', '<p>WH_SECRET_OK</p>', now() - interval '1 second')
           RETURNING id`,
        );

        await webhookServer.emailService?.processDueEmailsOnce();

        const whFailRow = await getRawDbEmail(whFailSeed.rows[0]?.id ?? '');
        expect(whFailRow).toMatchObject({
          status: 'failed',
          attempts: 1,
          text_body: null,
          html_body: null,
        });
        expect(whFailRow?.last_error).toContain('400');

        const whOkRow = await getRawDbEmail(whOkSeed.rows[0]?.id ?? '');
        expect(whOkRow).toMatchObject({
          status: 'sent',
          attempts: 1,
          text_body: null,
          html_body: null,
        });

        const whOkCall = capturedCalls.find(
          (c) => c.path === '/webhook' && c.body.to === 'webhook-ok@example.com',
        );
        expect(whOkCall?.body).toEqual({
          from: 'hooks@freebase.example',
          to: 'webhook-ok@example.com',
          subject: 'Webhook Deliver',
          text: 'WH_SECRET_OK',
          html: '<p>WH_SECRET_OK</p>',
        });
      } finally {
        await resendServer.stop();
        await webhookServer.stop();
        server.emailService?.start();
        await new Promise<void>((resolve, reject) => {
          mockHttpServer.close((err) => {
            if (err) {
              reject(err);
            } else {
              resolve();
            }
          });
        });
      }
    });
  });

  describe('6. Queue Table Guardrails (/system/emails, /system/batch)', () => {
    it('blocks direct POST/PATCH/batch writes to system_emails and enforces 409 CONFLICT on DELETE when status="sending" while allowing DELETE on finished rows', async () => {
      // Seed one 'sent' row, one 'failed' row, and one active 'sending' row (fresh locked_at = now())
      const seeded = await pg.pool.query<{ id: string; status: string }>(
        `INSERT INTO system_emails (status, to_address, subject, locked_at)
         VALUES
           ('sent', 'done-sent@example.com', 'Finished Sent', NULL),
           ('failed', 'done-failed@example.com', 'Finished Failed', NULL),
           ('sending', 'active-sending@example.com', 'In Flight Now', now())
         RETURNING id, status`,
      );
      const sentId = seeded.rows.find((r) => r.status === 'sent')?.id ?? '';
      const failedId = seeded.rows.find((r) => r.status === 'failed')?.id ?? '';
      const sendingId = seeded.rows.find((r) => r.status === 'sending')?.id ?? '';

      try {
        // 6a. Direct POST /system/emails -> 404 for unauthorized user, 400 BAD_REQUEST for admin
        const unauthPostRes = await request(server.app)
          .post('/system/emails')
          .set('Authorization', `Bearer ${unprivilegedAccessToken}`)
          .send({ to_address: 'x@example.com', subject: 'Direct insert' });
        expect(unauthPostRes.status).toBe(404);
        expect(readBody<ApiErrorResponse>(unauthPostRes).error.code).toBe('NOT_FOUND');

        const adminPostRes = await request(server.app)
          .post('/system/emails')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({ to_address: 'x@example.com', subject: 'Direct insert' });
        expect(adminPostRes.status).toBe(400);
        expect(readBody<ApiErrorResponse>(adminPostRes).error.code).toBe('BAD_REQUEST');

        // 6b. Direct PATCH /system/emails/:id and PATCH /system/emails?filter=... -> 404 for unauthorized, 400 for admin
        const unauthPatchIdRes = await request(server.app)
          .patch(`/system/emails/${sentId}`)
          .set('Authorization', `Bearer ${unprivilegedAccessToken}`)
          .send({ status: 'pending' });
        expect(unauthPatchIdRes.status).toBe(404);

        const adminPatchIdRes = await request(server.app)
          .patch(`/system/emails/${sentId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({ status: 'pending' });
        expect(adminPatchIdRes.status).toBe(400);
        expect(readBody<ApiErrorResponse>(adminPatchIdRes).error.code).toBe(
          'BAD_REQUEST',
        );

        const filterQuery = encodeURIComponent(
          JSON.stringify({ id: { _equals: sentId } }),
        );
        const unauthPatchFilterRes = await request(server.app)
          .patch(`/system/emails?filter=${filterQuery}`)
          .set('Authorization', `Bearer ${unprivilegedAccessToken}`)
          .send({ status: 'pending' });
        expect(unauthPatchFilterRes.status).toBe(404);

        const adminPatchFilterRes = await request(server.app)
          .patch(`/system/emails?filter=${filterQuery}`)
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({ status: 'pending' });
        expect(adminPatchFilterRes.status).toBe(400);
        expect(readBody<ApiErrorResponse>(adminPatchFilterRes).error.code).toBe(
          'BAD_REQUEST',
        );

        // 6c. POST /system/batch attempting create or update on system_emails -> 400 BAD_REQUEST (and rolls back earlier ops!)
        const batchCreateRes = await request(server.app)
          .post('/system/batch')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            operations: [
              {
                action: 'create',
                table: 'notes',
                data: { title: 'Should Rollback On Email Guardrail' },
              },
              {
                action: 'create',
                table: 'system_emails',
                data: { to_address: 'batch@example.com', subject: 'Illegal' },
              },
            ],
          });
        expect(batchCreateRes.status).toBe(400);
        expect(readBody<ApiErrorResponse>(batchCreateRes).error.code).toBe('BAD_REQUEST');

        const rolledBackNoteCheck = await pg.pool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM notes WHERE title = 'Should Rollback On Email Guardrail'`,
        );
        expect(rolledBackNoteCheck.rows[0]?.count).toBe('0');

        const batchUpdateRes = await request(server.app)
          .post('/system/batch')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            operations: [
              {
                action: 'update',
                table: 'system_emails',
                id: sentId,
                data: { status: 'pending' },
              },
            ],
          });
        expect(batchUpdateRes.status).toBe(400);
        expect(readBody<ApiErrorResponse>(batchUpdateRes).error.code).toBe('BAD_REQUEST');

        // 6d. DELETE /system/emails/:id and DELETE /system/emails?filter=...
        // Unauthorized caller -> 404 NOT_FOUND
        const unauthDeleteRes = await request(server.app)
          .delete(`/system/emails/${sentId}`)
          .set('Authorization', `Bearer ${unprivilegedAccessToken}`);
        expect(unauthDeleteRes.status).toBe(404);

        // Deleting a 'sending' row by ID -> 409 CONFLICT
        const deleteSendingByIdRes = await request(server.app)
          .delete(`/system/emails/${sendingId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(deleteSendingByIdRes.status).toBe(409);
        expect(readBody<ApiErrorResponse>(deleteSendingByIdRes).error).toMatchObject({
          code: 'CONFLICT',
          message: 'Cannot delete an email that is currently sending',
        });

        // Deleting via filter when matching set includes a 'sending' row -> 409 CONFLICT (all-or-nothing!)
        const mixedFilter = encodeURIComponent(
          JSON.stringify({ id: { _in: [sentId, sendingId] } }),
        );
        const deleteSendingByFilterRes = await request(server.app)
          .delete(`/system/emails?filter=${mixedFilter}`)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(deleteSendingByFilterRes.status).toBe(409);
        expect(readBody<ApiErrorResponse>(deleteSendingByFilterRes).error).toMatchObject({
          code: 'CONFLICT',
          message: 'Cannot delete an email that is currently sending',
        });

        // Verify sentId was NOT deleted when the mixed filter failed with 409
        expect(await getRawDbEmail(sentId)).toBeDefined();
        expect(await getRawDbEmail(sendingId)).toBeDefined();

        // Deleting a 'sent' row by ID -> 200 OK
        const deleteSentRes = await request(server.app)
          .delete(`/system/emails/${sentId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(deleteSentRes.status).toBe(200);
        const deletedRecord = readBody<ApiItemResponse>(deleteSentRes).data;
        expect(deletedRecord.id).toBe(sentId);
        expect('text_body' in deletedRecord).toBe(false);
        expect('html_body' in deletedRecord).toBe(false);
        expect(await getRawDbEmail(sentId)).toBeUndefined();

        // Deleting a 'failed' row by filter -> 200 OK
        const failedFilter = encodeURIComponent(
          JSON.stringify({ id: { _equals: failedId } }),
        );
        const deleteFailedRes = await request(server.app)
          .delete(`/system/emails?filter=${failedFilter}`)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(deleteFailedRes.status).toBe(200);
        expect(await getRawDbEmail(failedId)).toBeUndefined();
      } finally {
        await pg.pool.query(`DELETE FROM system_emails WHERE id = ANY($1::uuid[])`, [
          [sentId, failedId, sendingId].filter((id) => id.length > 0),
        ]);
      }
    });
  });

  describe('7. MCP send_email Tool & Concealment (/system/mcp)', () => {
    it('conceals send_email from unauthorized AI bots, exposes ONLY send_email (without create_record/update_record) to email-only AI bots, sets sent_by_user_id = aiBot.id, and blocks direct table writes', async () => {
      // 7a. Create AI bot WITHOUT create permission on system_emails
      const noEmailBotRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          kind: 'ai',
          is_admin: false,
          status: 'active',
        });
      expect(noEmailBotRes.status).toBe(201);
      const noEmailBotId =
        readBody<ApiItemResponse<{ id: string }>>(noEmailBotRes).data.id;

      const noEmailTokenRes = await request(server.app)
        .post('/system/api_tokens')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: noEmailBotId, name: 'no-email-bot-token' });
      expect(noEmailTokenRes.status).toBe(201);
      const noEmailBotToken =
        readBody<ApiItemResponse<MintedTokenPayload>>(noEmailTokenRes).data.token;

      // tools/list for AI bot WITHOUT create on system_emails omits send_email
      const noEmailListRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${noEmailBotToken}`)
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      expect(noEmailListRes.status).toBe(200);
      const noEmailToolNames = readBody<JsonRpcSuccessEnvelope<McpToolListingResult>>(
        noEmailListRes,
      ).result.tools.map((t) => t.name);
      expect(noEmailToolNames).not.toContain('send_email');

      // Calling send_email as AI bot WITHOUT create on system_emails -> isError: true, NOT_FOUND (even with empty args {})
      const noEmailCallRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${noEmailBotToken}`)
        .send({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'send_email',
            arguments: {},
          },
        });
      expect(noEmailCallRes.status).toBe(200);
      const noEmailCallParsed = parseToolText<ApiErrorResponse>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(noEmailCallRes),
      );
      expect(noEmailCallParsed.isError).toBe(true);
      expect(noEmailCallParsed.data.error.code).toBe('NOT_FOUND');

      // 7b. Create AI bot WITH ONLY create on system_emails (scoped to @example.com)
      const emailBotRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          kind: 'ai',
          is_admin: false,
          status: 'active',
        });
      expect(emailBotRes.status).toBe(201);
      const emailBotId = readBody<ApiItemResponse<{ id: string }>>(emailBotRes).data.id;

      const emailBotPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'ai-send-email-only',
          rules: [
            {
              table: 'system_emails',
              action: 'create',
              columns: '*',
              checkFilter: {
                to_address: { _endsWith: '@example.com' },
              },
            },
          ],
        });
      expect(emailBotPolicyRes.status).toBe(201);
      const emailBotPolicyId =
        readBody<ApiItemResponse<{ id: string }>>(emailBotPolicyRes).data.id;

      const attachBotPolicyRes = await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: emailBotId, policy_id: emailBotPolicyId });
      expect(attachBotPolicyRes.status).toBe(201);

      const emailBotTokenRes = await request(server.app)
        .post('/system/api_tokens')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: emailBotId, name: 'email-bot-token' });
      expect(emailBotTokenRes.status).toBe(201);
      const emailBotToken =
        readBody<ApiItemResponse<MintedTokenPayload>>(emailBotTokenRes).data.token;

      // tools/list includes send_email, and does NOT include create_record or update_record!
      const emailBotListRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${emailBotToken}`)
        .send({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
      expect(emailBotListRes.status).toBe(200);
      const emailBotTools =
        readBody<JsonRpcSuccessEnvelope<McpToolListingResult>>(emailBotListRes).result
          .tools;
      const emailBotToolNames = emailBotTools.map((t) => t.name);
      expect(emailBotToolNames).toContain('send_email');
      expect(emailBotToolNames).not.toContain('create_record');
      expect(emailBotToolNames).not.toContain('update_record');
      expect(emailBotToolNames).not.toContain('delete_record');
      expect(emailBotToolNames).not.toContain('query_records');
      expect(emailBotToolNames).not.toContain('get_record');

      const sendEmailToolDef = emailBotTools.find((t) => t.name === 'send_email');
      expect(sendEmailToolDef?.inputSchema).toMatchObject({
        type: 'object',
        required: ['to'],
      });

      // Calling send_email queues and delivers the email with sent_by_user_id = emailBotId
      const sendToolRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${emailBotToken}`)
        .send({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'send_email',
            arguments: {
              to: 'customer@example.com',
              subject: 'Hello from AI',
              text: 'Hi there! AI_MCP_SECRET_TOKEN',
            },
          },
        });
      expect(sendToolRes.status).toBe(200);
      const sendToolParsed = parseToolText<ApiItemResponse<QueuedEmailSummary>>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(sendToolRes),
      );
      expect(sendToolParsed.isError).toBe(false);
      expect(sendToolParsed.data.data).toMatchObject({
        status: 'pending',
        to_address: 'customer@example.com',
        subject: 'Hello from AI',
      });

      const aiEmailId = sendToolParsed.data.data.id;
      const deliveredAiRow = await pollUntil(
        () => getRawDbEmail(aiEmailId),
        (row) => row?.status === 'sent',
      );
      expect(deliveredAiRow).toMatchObject({
        status: 'sent',
        sent_by_user_id: emailBotId,
        to_address: 'customer@example.com',
        subject: 'Hello from AI',
        text_body: null,
        html_body: null,
      });

      // Policy checkFilter also applies on MCP send_email -> FORBIDDEN + rollback
      const blockedToolRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${emailBotToken}`)
        .send({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: {
            name: 'send_email',
            arguments: {
              to: 'attacker@evil.org',
              subject: 'Blocked',
              text: 'Blocked body',
            },
          },
        });
      expect(blockedToolRes.status).toBe(200);
      const blockedParsed = parseToolText<ApiErrorResponse>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(blockedToolRes),
      );
      expect(blockedParsed.isError).toBe(true);
      expect(blockedParsed.data.error.code).toBe('FORBIDDEN');

      // Calling create_record, update_record, or run_batch (create) on system_emails fails for both restricted AI and admin AI
      const adminAiRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          kind: 'ai',
          is_admin: true,
          status: 'active',
        });
      expect(adminAiRes.status).toBe(201);
      const adminAiId = readBody<ApiItemResponse<{ id: string }>>(adminAiRes).data.id;

      const adminAiTokenRes = await request(server.app)
        .post('/system/api_tokens')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: adminAiId, name: 'admin-ai-token' });
      expect(adminAiTokenRes.status).toBe(201);
      const adminAiToken =
        readBody<ApiItemResponse<MintedTokenPayload>>(adminAiTokenRes).data.token;

      for (const { token, expectedUpdateCode } of [
        { token: emailBotToken, expectedUpdateCode: 'NOT_FOUND' },
        { token: adminAiToken, expectedUpdateCode: 'BAD_REQUEST' },
      ]) {
        const directCreateMcp = await request(server.app)
          .post('/system/mcp')
          .set('Authorization', `Bearer ${token}`)
          .send({
            jsonrpc: '2.0',
            id: 10,
            method: 'tools/call',
            params: {
              name: 'create_record',
              arguments: {
                table: 'system_emails',
                data: { to_address: 'direct@example.com', subject: 'Nope' },
              },
            },
          });
        const createParsed = parseToolText<ApiErrorResponse>(
          readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(directCreateMcp),
        );
        expect(createParsed.isError).toBe(true);
        expect(createParsed.data.error.code).toBe('BAD_REQUEST');

        const directUpdateMcp = await request(server.app)
          .post('/system/mcp')
          .set('Authorization', `Bearer ${token}`)
          .send({
            jsonrpc: '2.0',
            id: 11,
            method: 'tools/call',
            params: {
              name: 'update_record',
              arguments: {
                table: 'system_emails',
                id: aiEmailId,
                data: { status: 'pending' },
              },
            },
          });
        const updateParsed = parseToolText<ApiErrorResponse>(
          readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(directUpdateMcp),
        );
        expect(updateParsed.isError).toBe(true);
        expect(updateParsed.data.error.code).toBe(expectedUpdateCode);

        const batchCreateMcp = await request(server.app)
          .post('/system/mcp')
          .set('Authorization', `Bearer ${token}`)
          .send({
            jsonrpc: '2.0',
            id: 12,
            method: 'tools/call',
            params: {
              name: 'run_batch',
              arguments: {
                operations: [
                  {
                    action: 'create',
                    table: 'system_emails',
                    data: { to_address: 'batch@example.com', subject: 'Nope' },
                  },
                ],
              },
            },
          });
        const batchParsed = parseToolText<ApiErrorResponse>(
          readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(batchCreateMcp),
        );
        expect(batchParsed.isError).toBe(true);
        expect(batchParsed.data.error.code).toBe('BAD_REQUEST');
      }

      // Unprivileged AI bot (without create on system_emails) gets NOT_FOUND on create_record / run_batch
      const noPermBatchMcp = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${noEmailBotToken}`)
        .send({
          jsonrpc: '2.0',
          id: 13,
          method: 'tools/call',
          params: {
            name: 'run_batch',
            arguments: {
              operations: [
                {
                  action: 'create',
                  table: 'system_emails',
                  data: { to_address: 'batch@example.com', subject: 'Nope' },
                },
              ],
            },
          },
        });
      const noPermBatchParsed = parseToolText<ApiErrorResponse>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(noPermBatchMcp),
      );
      expect(noPermBatchParsed.isError).toBe(true);
      expect(noPermBatchParsed.data.error.code).toBe('NOT_FOUND');

      // Admin AI bot calling list_tables & query_records on system_emails never sees text_body or html_body
      const listTablesRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${adminAiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 14,
          method: 'tools/call',
          params: {
            name: 'list_tables',
            arguments: { includeSystemTables: true },
          },
        });
      const listTablesParsed = parseToolText<{
        tables: Array<{
          name: string;
          readableColumns: Array<{ name: string }>;
          writableColumns: string[];
        }>;
      }>(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(listTablesRes));
      expect(listTablesParsed.isError).toBe(false);
      const mcpEmailsTable = listTablesParsed.data.tables.find(
        (t) => t.name === 'system_emails',
      );
      expect(mcpEmailsTable).toBeDefined();
      const mcpColNames = mcpEmailsTable?.readableColumns.map((c) => c.name) ?? [];
      expect(mcpColNames).not.toContain('text_body');
      expect(mcpColNames).not.toContain('html_body');
      expect(mcpColNames).not.toContain('template_data');
      expect(mcpColNames).not.toContain('request_hash');
      expect(mcpEmailsTable?.writableColumns).toEqual([]);

      const queryMcpRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${adminAiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 15,
          method: 'tools/call',
          params: {
            name: 'query_records',
            arguments: {
              table: 'system_emails',
              filter: { id: { _equals: aiEmailId } },
            },
          },
        });
      const queryMcpParsed = parseToolText<ApiListResponse>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(queryMcpRes),
      );
      expect(queryMcpParsed.isError).toBe(false);
      expect(queryMcpParsed.data.data).toHaveLength(1);
      expect('text_body' in (queryMcpParsed.data.data[0] ?? {})).toBe(false);
      expect('html_body' in (queryMcpParsed.data.data[0] ?? {})).toBe(false);
      expect('template_data' in (queryMcpParsed.data.data[0] ?? {})).toBe(false);
      expect('request_hash' in (queryMcpParsed.data.data[0] ?? {})).toBe(false);
    });

    it('supports MCP send_email end-to-end with pro fields (templateId, templateData, idempotencyKey, replyTo) and conceals template_data & request_hash in list_tables and query_records', async () => {
      const proAiBotRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          kind: 'ai',
          is_admin: true,
          status: 'active',
        });
      expect(proAiBotRes.status).toBe(201);
      const proAiBotId = readBody<ApiItemResponse<{ id: string }>>(proAiBotRes).data.id;

      const proAiTokenRes = await request(server.app)
        .post('/system/api_tokens')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: proAiBotId, name: 'pro-ai-email-token' });
      expect(proAiTokenRes.status).toBe(201);
      const proAiToken =
        readBody<ApiItemResponse<MintedTokenPayload>>(proAiTokenRes).data.token;

      const mcpIdemKey = 'mcp-pro-send-idem-2026-12';
      const sendProRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${proAiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 101,
          method: 'tools/call',
          params: {
            name: 'send_email',
            arguments: {
              to: 'mcp-pro-recipient@example.com',
              replyTo: 'replies@freebase.example',
              templateId: 'mcp_welcome_pro_v1',
              templateData: {
                firstName: 'Ada',
                secretInviteCode: 'MCP_PRO_TEMPLATE_SECRET_777',
              },
              idempotencyKey: mcpIdemKey,
            },
          },
        });
      expect(sendProRes.status).toBe(200);
      const sendProParsed = parseToolText<ApiItemResponse<QueuedEmailSummary>>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(sendProRes),
      );
      expect(sendProParsed.isError).toBe(false);
      expect(sendProParsed.data.data).toMatchObject({
        status: 'pending',
        to_address: 'mcp-pro-recipient@example.com',
        template_id: 'mcp_welcome_pro_v1',
        idempotency_key: mcpIdemKey,
      });
      const mcpProEmailId = sendProParsed.data.data.id;

      // Exact replay via MCP send_email deduplicates to the same email id
      const replayProRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${proAiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 102,
          method: 'tools/call',
          params: {
            name: 'send_email',
            arguments: {
              to: 'mcp-pro-recipient@example.com',
              replyTo: 'replies@freebase.example',
              templateId: 'mcp_welcome_pro_v1',
              templateData: {
                firstName: 'Ada',
                secretInviteCode: 'MCP_PRO_TEMPLATE_SECRET_777',
              },
              idempotencyKey: mcpIdemKey,
            },
          },
        });
      expect(replayProRes.status).toBe(200);
      const replayProParsed = parseToolText<ApiItemResponse<QueuedEmailSummary>>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(replayProRes),
      );
      expect(replayProParsed.isError).toBe(false);
      expect(replayProParsed.data.data.id).toBe(mcpProEmailId);

      // Payload mismatch with same idempotencyKey via MCP returns CONFLICT
      const mismatchProRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${proAiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 103,
          method: 'tools/call',
          params: {
            name: 'send_email',
            arguments: {
              to: 'mcp-pro-recipient@example.com',
              replyTo: 'different-reply@freebase.example',
              templateId: 'mcp_welcome_pro_v1',
              templateData: {
                firstName: 'Ada',
                secretInviteCode: 'MCP_PRO_TEMPLATE_SECRET_777',
              },
              idempotencyKey: mcpIdemKey,
            },
          },
        });
      expect(mismatchProRes.status).toBe(200);
      const mismatchProParsed = parseToolText<ApiErrorResponse>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(mismatchProRes),
      );
      expect(mismatchProParsed.isError).toBe(true);
      expect(mismatchProParsed.data.error.code).toBe('CONFLICT');

      // Wait for delivery and confirm pro fields were delivered and template_data wiped in Postgres
      const deliveredProRow = await pollUntil(
        () => getRawDbEmail(mcpProEmailId),
        (row) => row?.status === 'sent',
      );
      expect(deliveredProRow).toMatchObject({
        id: mcpProEmailId,
        status: 'sent',
        sent_by_user_id: proAiBotId,
        to_address: 'mcp-pro-recipient@example.com',
        reply_to: 'replies@freebase.example',
        template_id: 'mcp_welcome_pro_v1',
        template_data: null,
        idempotency_key: mcpIdemKey,
      });

      const deliveredProMsg = server.mailer.sentMessages.find(
        (m) =>
          m.idempotencyKey === mcpIdemKey && m.to === 'mcp-pro-recipient@example.com',
      );
      expect(deliveredProMsg).toMatchObject({
        to: 'mcp-pro-recipient@example.com',
        replyTo: 'replies@freebase.example',
        templateId: 'mcp_welcome_pro_v1',
        templateData: {
          firstName: 'Ada',
          secretInviteCode: 'MCP_PRO_TEMPLATE_SECRET_777',
        },
        idempotencyKey: mcpIdemKey,
      });

      // MCP list_tables conceals template_data and request_hash on system_emails
      const listTablesProRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${proAiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 104,
          method: 'tools/call',
          params: {
            name: 'list_tables',
            arguments: { includeSystemTables: true },
          },
        });
      const listTablesProParsed = parseToolText<{
        tables: Array<{
          name: string;
          readableColumns: Array<{ name: string }>;
        }>;
      }>(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(listTablesProRes));
      expect(listTablesProParsed.isError).toBe(false);
      const emailsMeta = listTablesProParsed.data.tables.find(
        (t) => t.name === 'system_emails',
      );
      const readableNames = emailsMeta?.readableColumns.map((c) => c.name) ?? [];
      expect(readableNames).toContain('template_id');
      expect(readableNames).toContain('idempotency_key');
      expect(readableNames).toContain('reply_to');
      expect(readableNames).not.toContain('template_data');
      expect(readableNames).not.toContain('request_hash');

      // MCP query_records conceals template_data & request_hash and rejects selecting them
      const queryProRes = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${proAiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 105,
          method: 'tools/call',
          params: {
            name: 'query_records',
            arguments: {
              table: 'system_emails',
              filter: { id: { _equals: mcpProEmailId } },
            },
          },
        });
      const queryProParsed = parseToolText<ApiListResponse>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(queryProRes),
      );
      expect(queryProParsed.isError).toBe(false);
      expect(queryProParsed.data.data).toHaveLength(1);
      const queriedRow = queryProParsed.data.data[0] ?? {};
      expect(queriedRow).toMatchObject({
        id: mcpProEmailId,
        reply_to: 'replies@freebase.example',
        template_id: 'mcp_welcome_pro_v1',
        idempotency_key: mcpIdemKey,
      });
      expect('template_data' in queriedRow).toBe(false);
      expect('request_hash' in queriedRow).toBe(false);

      for (const concealedCol of ['template_data', 'request_hash'] as const) {
        const selectConcealedRes = await request(server.app)
          .post('/system/mcp')
          .set('Authorization', `Bearer ${proAiToken}`)
          .send({
            jsonrpc: '2.0',
            id: 106,
            method: 'tools/call',
            params: {
              name: 'query_records',
              arguments: {
                table: 'system_emails',
                select: ['id', concealedCol],
              },
            },
          });
        const selectConcealedParsed = parseToolText<ApiErrorResponse>(
          readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(selectConcealedRes),
        );
        expect(selectConcealedParsed.isError).toBe(true);
        expect(selectConcealedParsed.data.error.code).toBe('UNKNOWN_COLUMN');
      }
    });
  });

  describe('8. Security & Concurrency Audit Edge Cases (Auth, Field Policies, Nested O2M, Triggers & 50-Email Burst)', () => {
    it('rejects expired tokens and suspended users with 401 UNAUTHORIZED on POST /system/emails/send', async () => {
      // Create active user with create policy on system_emails, mint short-TTL token, then suspend user
      const tempUserRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: 'suspended-sender@example.com',
          password: 'SuspendedPassword123!',
          kind: 'human',
          is_admin: false,
          status: 'active',
        });
      expect(tempUserRes.status).toBe(201);
      const tempUserId = readBody<ApiItemResponse<{ id: string }>>(tempUserRes).data.id;

      const loginRes = await request(server.app).post('/system/login').send({
        email: 'suspended-sender@example.com',
        password: 'SuspendedPassword123!',
      });
      expect(loginRes.status).toBe(200);
      const activeJwt =
        readBody<ApiItemResponse<LoginPayload>>(loginRes).data.access_token;

      // Seed an already-expired API token in Postgres
      const expiredRawToken = 'freebase_expired_email_audit_token_1234567890abcdef';
      const { createHash } = await import('node:crypto');
      const expiredHash = createHash('sha256')
        .update(expiredRawToken, 'utf8')
        .digest('hex');
      await pg.pool.query(
        `INSERT INTO system_api_tokens (user_id, name, token_prefix, token_hash, expires_at)
         VALUES ($1::uuid, 'expired-audit-token', 'freebase_expired', $2, now() - interval '5 minutes')`,
        [tempUserId, expiredHash],
      );

      const expiredCall = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${expiredRawToken}`)
        .send({
          to: 'alex@allowed.example',
          subject: 'Expired Token Attempt',
          text: 'Should be 401',
        });
      expect(expiredCall.status).toBe(401);
      expect(readBody<ApiErrorResponse>(expiredCall).error.code).toBe('UNAUTHORIZED');

      // Suspend the user -> their previously minted valid JWT immediately gets 401 UNAUTHORIZED
      const suspendRes = await request(server.app)
        .patch(`/system/users/${tempUserId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ status: 'suspended' });
      expect(suspendRes.status).toBe(200);

      const suspendedCall = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${activeJwt}`)
        .send({
          to: 'alex@allowed.example',
          subject: 'Suspended User Attempt',
          text: 'Should be 401',
        });
      expect(suspendedCall.status).toBe(401);
      expect(readBody<ApiErrorResponse>(suspendedCall).error.code).toBe('UNAUTHORIZED');
    });

    it('enforces field-scoped create policies (plain-text only vs partial fields) on POST /system/emails/send', async () => {
      const textOnlyUserRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: 'text-only-sender@example.com',
          password: 'TextOnlyPassword123!',
          kind: 'human',
          is_admin: false,
          status: 'active',
        });
      expect(textOnlyUserRes.status).toBe(201);
      const textOnlyUserId =
        readBody<ApiItemResponse<{ id: string }>>(textOnlyUserRes).data.id;

      const textOnlyPolRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'plain-text-email-only-policy',
          rules: [
            {
              table: 'system_emails',
              action: 'create',
              columns: ['to_address', 'subject', 'text_body'],
            },
          ],
        });
      expect(textOnlyPolRes.status).toBe(201);
      const textOnlyPolId =
        readBody<ApiItemResponse<{ id: string }>>(textOnlyPolRes).data.id;

      await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: textOnlyUserId, policy_id: textOnlyPolId });

      const loginRes = await request(server.app).post('/system/login').send({
        email: 'text-only-sender@example.com',
        password: 'TextOnlyPassword123!',
      });
      const textOnlyToken =
        readBody<ApiItemResponse<LoginPayload>>(loginRes).data.access_token;

      // HTML payload rejected with 422 VALIDATION_ERROR because html_body is not in columns
      const htmlAttempt = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${textOnlyToken}`)
        .send({
          to: 'reader@example.com',
          subject: 'Sneaky HTML',
          html: '<b>Disallowed HTML</b>',
        });
      expect(htmlAttempt.status).toBe(422);
      expect(readBody<ApiErrorResponse>(htmlAttempt).error).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { table: 'system_emails', field: 'html_body' },
      });

      // Plain-text payload succeeds with 202 Accepted
      const textAttempt = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${textOnlyToken}`)
        .send({
          to: 'reader@example.com',
          subject: 'Allowed Plain Text',
          text: 'Plain text body only',
        });
      expect(textAttempt.status).toBe(202);
      const queuedId = readBody<ApiItemResponse<QueuedEmailSummary>>(textAttempt).data.id;
      await pollUntil(
        () => getRawDbEmail(queuedId),
        (row) => row?.status === 'sent',
      );
    });

    it('enforces guardrails on nested O2M writes via system_users.system_emails and never leaks bodies in data triggers', async () => {
      // Seed one 'sent' row and one 'sending' row owned by senderUserId, plus a 'pending' row with secret bodies
      const seeded = await pg.pool.query<{ id: string; status: string }>(
        `INSERT INTO system_emails (status, to_address, subject, text_body, html_body, sent_by_user_id, locked_at, next_run_at)
         VALUES
           ('sent', 'o2m-sent@example.com', 'O2M Sent', NULL, NULL, $1::uuid, NULL, now()),
           ('sending', 'o2m-sending@example.com', 'O2M Sending', 'IN_FLIGHT_SECRET', '<p>IN_FLIGHT_SECRET</p>', $1::uuid, now(), now()),
           ('pending', 'trg-pending@example.com', 'Trigger Delete Test', 'TRIGGER_SECRET_TEXT_777', '<p>TRIGGER_SECRET_HTML_777</p>', $1::uuid, NULL, now() + interval '1 hour')
         RETURNING id, status`,
        [senderUserId],
      );
      const o2mSentId = seeded.rows.find((r) => r.status === 'sent')?.id ?? '';
      const o2mSendingId = seeded.rows.find((r) => r.status === 'sending')?.id ?? '';
      const trgPendingId = seeded.rows.find((r) => r.status === 'pending')?.id ?? '';

      let leakTriggerId = '';
      let envelopeTriggerId = '';

      try {
        // 1. Nested O2M create on PATCH /system/users/:id -> 400 BAD_REQUEST and rolls back!
        const o2mCreateRes = await request(server.app)
          .patch(`/system/users/${senderUserId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            system_emails: {
              create: [{ to_address: 'illegal@example.com', subject: 'Nested Create' }],
            },
          });
        expect(o2mCreateRes.status).toBe(400);
        expect(readBody<ApiErrorResponse>(o2mCreateRes).error.code).toBe('BAD_REQUEST');

        // 2. Nested O2M update on PATCH /system/users/:id -> 400 BAD_REQUEST!
        const o2mUpdateRes = await request(server.app)
          .patch(`/system/users/${senderUserId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            system_emails: {
              update: [{ id: o2mSentId, subject: 'Mutated Subject' }],
            },
          });
        expect(o2mUpdateRes.status).toBe(400);
        expect(readBody<ApiErrorResponse>(o2mUpdateRes).error.code).toBe('BAD_REQUEST');

        // 3. Nested O2M delete on 'sending' row -> 409 CONFLICT!
        const o2mDeleteSendingRes = await request(server.app)
          .patch(`/system/users/${senderUserId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            system_emails: {
              delete: [o2mSendingId],
            },
          });
        expect(o2mDeleteSendingRes.status).toBe(409);
        expect(readBody<ApiErrorResponse>(o2mDeleteSendingRes).error.code).toBe(
          'CONFLICT',
        );

        // 4. Nested O2M delete on 'sent' row -> 200 OK!
        const o2mDeleteSentRes = await request(server.app)
          .patch(`/system/users/${senderUserId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            system_emails: {
              delete: [o2mSentId],
            },
          });
        expect(o2mDeleteSentRes.status).toBe(200);
        expect(await getRawDbEmail(o2mSentId)).toBeUndefined();

        // 5. Data triggers on system_emails delete:
        //    - A trigger filtering on concealed text_body NEVER matches (even with _not/_isNull)
        //    - An unfiltered trigger receives envelope metadata ONLY, never text_body or html_body!
        await server.triggerService?.stop();

        const leakTrgInsert = await pg.pool.query<{ id: string }>(
          `INSERT INTO system_triggers (name, enabled, kind, table_name, actions, filter, run_as, target_url, signing_secret)
           VALUES ('probe-email-body', true, 'data', 'system_emails', ARRAY['delete'], $1::jsonb, 'actor', 'http://127.0.0.1:9/noop', 'secret_signing_key_123456')
           RETURNING id`,
          [JSON.stringify({ _not: { text_body: { _isNull: true } } })],
        );
        leakTriggerId = leakTrgInsert.rows[0]?.id ?? '';

        const envTrgInsert = await pg.pool.query<{ id: string }>(
          `INSERT INTO system_triggers (name, enabled, kind, table_name, actions, run_as, target_url, signing_secret)
           VALUES ('audit-email-delete', true, 'data', 'system_emails', ARRAY['delete'], 'none', 'http://127.0.0.1:9/noop', 'secret_signing_key_123456')
           RETURNING id`,
        );
        envelopeTriggerId = envTrgInsert.rows[0]?.id ?? '';

        await server.refreshSchema();

        const deletePendingRes = await request(server.app)
          .delete(`/system/emails/${trgPendingId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(deletePendingRes.status).toBe(200);
        expect(JSON.stringify(deletePendingRes.body)).not.toContain('TRIGGER_SECRET_');

        const leakJobsRes = await pg.pool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM system_jobs WHERE trigger_id = $1::uuid`,
          [leakTriggerId],
        );
        expect(leakJobsRes.rows[0]?.count).toBe('0');

        const envJobsRes = await pg.pool.query<{ payload: Record<string, unknown> }>(
          `SELECT payload FROM system_jobs WHERE trigger_id = $1::uuid`,
          [envelopeTriggerId],
        );
        expect(envJobsRes.rows).toHaveLength(1);
        const rawJobPayloadJson = JSON.stringify(envJobsRes.rows[0]?.payload ?? {});
        expect(rawJobPayloadJson).toContain('trg-pending@example.com');
        expect(rawJobPayloadJson).not.toContain('TRIGGER_SECRET_');
        expect(rawJobPayloadJson).not.toContain('text_body');
        expect(rawJobPayloadJson).not.toContain('html_body');
      } finally {
        if (leakTriggerId || envelopeTriggerId) {
          await pg.pool.query(`DELETE FROM system_triggers WHERE id = ANY($1::uuid[])`, [
            [leakTriggerId, envelopeTriggerId].filter((id) => id.length > 0),
          ]);
        }
        await pg.pool.query(`DELETE FROM system_emails WHERE id = ANY($1::uuid[])`, [
          [o2mSentId, o2mSendingId, trgPendingId].filter((id) => id.length > 0),
        ]);
        if (server.config.triggersWorkerEnabled) {
          server.triggerService?.start();
        }
      }
    });

    it('drains 50 concurrent POST /system/emails/send requests rapidly via coalesced wake() without losing messages', async () => {
      const burstResponses = await Promise.all(
        Array.from({ length: 50 }, (_, idx) =>
          request(server.app)
            .post('/system/emails/send')
            .set('Authorization', `Bearer ${adminAccessToken}`)
            .send({
              to: `concurrent-${idx}@example.com`,
              subject: `Concurrent Burst #${idx}`,
              text: `Burst body #${idx}`,
            }),
        ),
      );

      const burstIds = burstResponses.map((res) => {
        expect(res.status).toBe(202);
        return readBody<ApiItemResponse<QueuedEmailSummary>>(res).data.id;
      });
      expect(new Set(burstIds).size).toBe(50);

      await pollUntil(
        async () => {
          const res = await pg.pool.query<{ sent_count: string }>(
            `SELECT count(*)::text AS sent_count
             FROM system_emails
             WHERE id = ANY($1::uuid[])
               AND status = 'sent'
               AND text_body IS NULL
               AND html_body IS NULL`,
            [burstIds],
          );
          return Number(res.rows[0]?.sent_count ?? '0');
        },
        (count) => count === 50,
      );
    });
  });

  describe('9. Email Pro Integrations (HTTPS Providers, Signed Webhooks, Idempotency, Templates, Attachments & Branded Auth Emails)', () => {
    it('delivers across Postmark, SendGrid, Mailgun, AWS SES, and Resend HTTPS providers and persists provider + provider_message_id on system_emails', async () => {
      interface CapturedProviderHttpCall {
        method: string;
        path: string;
        headers: Record<string, string | string[] | undefined>;
        rawBody: string;
      }

      const capturedCalls: CapturedProviderHttpCall[] = [];

      const mockHttpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
        });
        req.on('end', () => {
          const rawBody = Buffer.concat(chunks).toString('utf8');
          const urlPath = req.url ?? '/';
          capturedCalls.push({
            method: req.method ?? 'GET',
            path: urlPath,
            headers: req.headers,
            rawBody,
          });

          if (urlPath === '/email') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ MessageID: 'pm_msg_1001' }));
            return;
          }

          if (urlPath === '/v3/mail/send') {
            res.writeHead(202, { 'X-Message-Id': 'sg_msg_2002' });
            res.end();
            return;
          }

          if (urlPath === '/v3/mg.example.com/messages') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ id: '<mg_msg_3003@mg.example.com>' }));
            return;
          }

          if (urlPath === '/v2/email/outbound-emails') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ MessageId: 'ses_msg_4004' }));
            return;
          }

          if (urlPath === '/emails') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ id: 're_msg_5005' }));
            return;
          }

          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Unexpected path ${urlPath}` }));
        });
      });

      await new Promise<void>((resolve) => {
        mockHttpServer.listen(0, '127.0.0.1', () => {
          resolve();
        });
      });

      const mockAddr = mockHttpServer.address();
      const mockPort = mockAddr && typeof mockAddr === 'object' ? mockAddr.port : 0;
      const mockBaseUrl = `http://127.0.0.1:${mockPort}`;

      await server.emailService?.stop();

      try {
        // 1. Postmark (/email -> { MessageID })
        {
          const postmarkServer = await createFreebaseServer({
            dbClient: server.dbClient,
            config: {
              databaseUrl: pg.connectionString,
              enableSystemTables: true,
              bootstrapOpenAccess: false,
              jwtSecret: server.config.jwtSecret,
              cursorSecret: server.config.cursorSecret,
              emailTransport: 'postmark',
              emailFrom: 'postmark@freebase.example',
              emailApiKey: 'pm_server_token_test_123',
              postmarkMessageStream: 'outbound',
              triggersWorkerEnabled: false,
              logRequests: false,
            },
          });
          postmarkServer.mailer.registry?.register(
            createPostmarkEmailProvider({
              apiKey: 'pm_server_token_test_123',
              messageStream: 'outbound',
              baseUrl: mockBaseUrl,
            }),
          );

          try {
            const sendRes = await request(postmarkServer.app)
              .post('/system/emails/send')
              .set('Authorization', `Bearer ${adminAccessToken}`)
              .send({
                to: 'pm-user@example.com',
                subject: 'Postmark Hello',
                text: 'Postmark plain body',
                html: '<p>Postmark html body</p>',
              });
            expect(sendRes.status).toBe(202);
            const emailId =
              readBody<ApiItemResponse<QueuedEmailSummary>>(sendRes).data.id;

            const dbRow = await pollUntil(
              () => getRawDbEmail(emailId),
              (row) => row?.status === 'sent',
            );
            expect(dbRow).toMatchObject({
              status: 'sent',
              provider: 'postmark',
              provider_message_id: 'pm_msg_1001',
              text_body: null,
              html_body: null,
            });

            const getRes = await request(postmarkServer.app)
              .get(`/system/emails/${emailId}`)
              .set('Authorization', `Bearer ${adminAccessToken}`);
            expect(getRes.status).toBe(200);
            expect(
              readBody<ApiItemResponse<SystemEmailEnvelopeRow>>(getRes).data,
            ).toMatchObject({
              id: emailId,
              provider: 'postmark',
              provider_message_id: 'pm_msg_1001',
            });

            const pmCall = capturedCalls.find((c) => c.path === '/email');
            expect(pmCall).toBeDefined();
            expect(pmCall?.headers['x-postmark-server-token']).toBe(
              'pm_server_token_test_123',
            );
            expect(JSON.parse(pmCall?.rawBody ?? '{}')).toMatchObject({
              From: 'postmark@freebase.example',
              To: 'pm-user@example.com',
              Subject: 'Postmark Hello',
              TextBody: 'Postmark plain body',
              HtmlBody: '<p>Postmark html body</p>',
              MessageStream: 'outbound',
            });
          } finally {
            await postmarkServer.stop();
          }
        }

        // 2. SendGrid (/v3/mail/send -> 202 + X-Message-Id header)
        {
          const sendGridServer = await createFreebaseServer({
            dbClient: server.dbClient,
            config: {
              databaseUrl: pg.connectionString,
              enableSystemTables: true,
              bootstrapOpenAccess: false,
              jwtSecret: server.config.jwtSecret,
              cursorSecret: server.config.cursorSecret,
              emailTransport: 'sendgrid',
              emailFrom: 'SendGrid Sender <sg@freebase.example>',
              emailApiKey: 'SG.test_api_key_456',
              triggersWorkerEnabled: false,
              logRequests: false,
            },
          });
          sendGridServer.mailer.registry?.register(
            createSendGridEmailProvider({
              apiKey: 'SG.test_api_key_456',
              baseUrl: mockBaseUrl,
            }),
          );

          try {
            const sendRes = await request(sendGridServer.app)
              .post('/system/emails/send')
              .set('Authorization', `Bearer ${adminAccessToken}`)
              .send({
                to: 'sg-user@example.com',
                subject: 'SendGrid Hello',
                text: 'SendGrid plain body',
              });
            expect(sendRes.status).toBe(202);
            const emailId =
              readBody<ApiItemResponse<QueuedEmailSummary>>(sendRes).data.id;

            const dbRow = await pollUntil(
              () => getRawDbEmail(emailId),
              (row) => row?.status === 'sent',
            );
            expect(dbRow).toMatchObject({
              status: 'sent',
              provider: 'sendgrid',
              provider_message_id: 'sg_msg_2002',
            });

            const getRes = await request(sendGridServer.app)
              .get(`/system/emails/${emailId}`)
              .set('Authorization', `Bearer ${adminAccessToken}`);
            expect(getRes.status).toBe(200);
            expect(
              readBody<ApiItemResponse<SystemEmailEnvelopeRow>>(getRes).data,
            ).toMatchObject({
              id: emailId,
              provider: 'sendgrid',
              provider_message_id: 'sg_msg_2002',
            });

            const sgCall = capturedCalls.find((c) => c.path === '/v3/mail/send');
            expect(sgCall).toBeDefined();
            expect(sgCall?.headers.authorization).toBe('Bearer SG.test_api_key_456');
            expect(JSON.parse(sgCall?.rawBody ?? '{}')).toMatchObject({
              from: { name: 'SendGrid Sender', email: 'sg@freebase.example' },
              personalizations: [{ to: [{ email: 'sg-user@example.com' }] }],
              subject: 'SendGrid Hello',
              content: [{ type: 'text/plain', value: 'SendGrid plain body' }],
            });
          } finally {
            await sendGridServer.stop();
          }
        }

        // 3. Mailgun (/v3/mg.example.com/messages -> { id })
        {
          const mailgunServer = await createFreebaseServer({
            dbClient: server.dbClient,
            config: {
              databaseUrl: pg.connectionString,
              enableSystemTables: true,
              bootstrapOpenAccess: false,
              jwtSecret: server.config.jwtSecret,
              cursorSecret: server.config.cursorSecret,
              emailTransport: 'mailgun',
              emailFrom: 'mg@mg.example.com',
              emailApiKey: 'key-mailgun-test-789',
              mailgunDomain: 'mg.example.com',
              triggersWorkerEnabled: false,
              logRequests: false,
            },
          });
          mailgunServer.mailer.registry?.register(
            createMailgunEmailProvider({
              apiKey: 'key-mailgun-test-789',
              domain: 'mg.example.com',
              baseUrl: mockBaseUrl,
            }),
          );

          try {
            const sendRes = await request(mailgunServer.app)
              .post('/system/emails/send')
              .set('Authorization', `Bearer ${adminAccessToken}`)
              .send({
                to: 'mg-user@example.com',
                subject: 'Mailgun Hello',
                text: 'Mailgun plain body',
              });
            expect(sendRes.status).toBe(202);
            const emailId =
              readBody<ApiItemResponse<QueuedEmailSummary>>(sendRes).data.id;

            const dbRow = await pollUntil(
              () => getRawDbEmail(emailId),
              (row) => row?.status === 'sent',
            );
            expect(dbRow).toMatchObject({
              status: 'sent',
              provider: 'mailgun',
              provider_message_id: '<mg_msg_3003@mg.example.com>',
            });

            const getRes = await request(mailgunServer.app)
              .get(`/system/emails/${emailId}`)
              .set('Authorization', `Bearer ${adminAccessToken}`);
            expect(getRes.status).toBe(200);
            expect(
              readBody<ApiItemResponse<SystemEmailEnvelopeRow>>(getRes).data,
            ).toMatchObject({
              id: emailId,
              provider: 'mailgun',
              provider_message_id: '<mg_msg_3003@mg.example.com>',
            });

            const mgCall = capturedCalls.find(
              (c) => c.path === '/v3/mg.example.com/messages',
            );
            expect(mgCall).toBeDefined();
            const expectedBasic = Buffer.from(
              'api:key-mailgun-test-789',
              'utf8',
            ).toString('base64');
            expect(mgCall?.headers.authorization).toBe(`Basic ${expectedBasic}`);
            expect(mgCall?.rawBody).toContain('mg-user@example.com');
            expect(mgCall?.rawBody).toContain('Mailgun Hello');
            expect(mgCall?.rawBody).toContain('Mailgun plain body');
          } finally {
            await mailgunServer.stop();
          }
        }

        // 4. AWS SES (/v2/email/outbound-emails -> SigV4 + { MessageId })
        {
          const sesServer = await createFreebaseServer({
            dbClient: server.dbClient,
            config: {
              databaseUrl: pg.connectionString,
              enableSystemTables: true,
              bootstrapOpenAccess: false,
              jwtSecret: server.config.jwtSecret,
              cursorSecret: server.config.cursorSecret,
              emailTransport: 'ses',
              emailFrom: 'ses@freebase.example',
              sesRegion: 'us-east-1',
              sesAccessKeyId: 'AKIAEXAMPLETEST12345',
              sesSecretAccessKey: 'ses_secret_access_key_test_999',
              sesEndpoint: mockBaseUrl,
              triggersWorkerEnabled: false,
              logRequests: false,
            },
          });

          try {
            const sendRes = await request(sesServer.app)
              .post('/system/emails/send')
              .set('Authorization', `Bearer ${adminAccessToken}`)
              .send({
                to: 'ses-user@example.com',
                subject: 'SES SigV4 Hello',
                text: 'SES plain body',
              });
            expect(sendRes.status).toBe(202);
            const emailId =
              readBody<ApiItemResponse<QueuedEmailSummary>>(sendRes).data.id;

            const dbRow = await pollUntil(
              () => getRawDbEmail(emailId),
              (row) => row?.status === 'sent',
            );
            expect(dbRow).toMatchObject({
              status: 'sent',
              provider: 'ses',
              provider_message_id: 'ses_msg_4004',
            });

            const getRes = await request(sesServer.app)
              .get(`/system/emails/${emailId}`)
              .set('Authorization', `Bearer ${adminAccessToken}`);
            expect(getRes.status).toBe(200);
            expect(
              readBody<ApiItemResponse<SystemEmailEnvelopeRow>>(getRes).data,
            ).toMatchObject({
              id: emailId,
              provider: 'ses',
              provider_message_id: 'ses_msg_4004',
            });

            const sesCall = capturedCalls.find(
              (c) => c.path === '/v2/email/outbound-emails',
            );
            expect(sesCall).toBeDefined();
            const authHeader =
              typeof sesCall?.headers.authorization === 'string'
                ? sesCall.headers.authorization
                : '';
            expect(authHeader.startsWith('AWS4-HMAC-SHA256 ')).toBe(true);
            expect(authHeader).toContain('/us-east-1/ses/aws4_request');
            expect(JSON.parse(sesCall?.rawBody ?? '{}')).toMatchObject({
              FromEmailAddress: 'ses@freebase.example',
              Destination: { ToAddresses: ['ses-user@example.com'] },
              Content: {
                Simple: {
                  Subject: { Data: 'SES SigV4 Hello', Charset: 'UTF-8' },
                  Body: { Text: { Data: 'SES plain body', Charset: 'UTF-8' } },
                },
              },
            });
          } finally {
            await sesServer.stop();
          }
        }

        // 5. Resend (/emails -> Idempotency-Key header + { id })
        {
          const resendServer = await createFreebaseServer({
            dbClient: server.dbClient,
            config: {
              databaseUrl: pg.connectionString,
              enableSystemTables: true,
              bootstrapOpenAccess: false,
              jwtSecret: server.config.jwtSecret,
              cursorSecret: server.config.cursorSecret,
              emailTransport: 'resend',
              emailFrom: 'resend@freebase.example',
              emailApiKey: 're_pro_test_key_001',
              triggersWorkerEnabled: false,
              logRequests: false,
            },
          });
          resendServer.mailer.registry?.register(
            createResendEmailProvider({
              apiKey: 're_pro_test_key_001',
              baseUrl: mockBaseUrl,
            }),
          );

          try {
            const sendRes = await request(resendServer.app)
              .post('/system/emails/send')
              .set('Authorization', `Bearer ${adminAccessToken}`)
              .send({
                to: 'resend-pro@example.com',
                subject: 'Resend Pro Hello',
                text: 'Resend plain body',
                idempotencyKey: 'resend-header-idem-key-001',
              });
            expect(sendRes.status).toBe(202);
            const emailId =
              readBody<ApiItemResponse<QueuedEmailSummary>>(sendRes).data.id;

            const dbRow = await pollUntil(
              () => getRawDbEmail(emailId),
              (row) => row?.status === 'sent',
            );
            expect(dbRow).toMatchObject({
              status: 'sent',
              provider: 'resend',
              provider_message_id: 're_msg_5005',
              idempotency_key: 'resend-header-idem-key-001',
            });

            const getRes = await request(resendServer.app)
              .get(`/system/emails/${emailId}`)
              .set('Authorization', `Bearer ${adminAccessToken}`);
            expect(getRes.status).toBe(200);
            expect(
              readBody<ApiItemResponse<SystemEmailEnvelopeRow>>(getRes).data,
            ).toMatchObject({
              id: emailId,
              provider: 'resend',
              provider_message_id: 're_msg_5005',
              idempotency_key: 'resend-header-idem-key-001',
            });

            const resendCall = capturedCalls.find((c) => c.path === '/emails');
            expect(resendCall).toBeDefined();
            expect(resendCall?.headers.authorization).toBe('Bearer re_pro_test_key_001');
            expect(resendCall?.headers['idempotency-key']).toBe(
              'resend-header-idem-key-001',
            );
            expect(JSON.parse(resendCall?.rawBody ?? '{}')).toMatchObject({
              from: 'resend@freebase.example',
              to: ['resend-pro@example.com'],
              subject: 'Resend Pro Hello',
              text: 'Resend plain body',
            });
          } finally {
            await resendServer.stop();
          }
        }
      } finally {
        server.emailService?.start();
        await new Promise<void>((resolve, reject) => {
          mockHttpServer.close((err) => {
            if (err) {
              reject(err);
            } else {
              resolve();
            }
          });
        });
      }
    });

    it('signs outbound webhook email requests with X-Freebase-Event / X-Freebase-Signature / X-Freebase-Signature-256 and stores returned id as provider_message_id', async () => {
      const signingSecret = 'whsec_email_pro_signing_secret_2026';

      interface CapturedSignedWebhook {
        path: string;
        headers: Record<string, string | string[] | undefined>;
        rawBody: string;
      }

      const received: CapturedSignedWebhook[] = [];

      const mockWebhookServer = createServer(
        (req: IncomingMessage, res: ServerResponse) => {
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
          });
          req.on('end', () => {
            received.push({
              path: req.url ?? '/',
              headers: req.headers,
              rawBody: Buffer.concat(chunks).toString('utf8'),
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ id: 'wh_msg_42' }));
          });
        },
      );

      await new Promise<void>((resolve) => {
        mockWebhookServer.listen(0, '127.0.0.1', () => {
          resolve();
        });
      });

      const addr = mockWebhookServer.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      const webhookUrl = `http://127.0.0.1:${port}/signed-email-hook`;

      await server.emailService?.stop();

      const signedWebhookServer = await createFreebaseServer({
        dbClient: server.dbClient,
        config: {
          databaseUrl: pg.connectionString,
          enableSystemTables: true,
          bootstrapOpenAccess: false,
          jwtSecret: server.config.jwtSecret,
          cursorSecret: server.config.cursorSecret,
          emailTransport: 'webhook',
          emailFrom: 'signed-hooks@freebase.example',
          emailWebhookUrl: webhookUrl,
          emailWebhookSecret: signingSecret,
          triggersWorkerEnabled: false,
          logRequests: false,
        },
      });

      try {
        const sendRes = await request(signedWebhookServer.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            to: 'signed-recipient@example.com',
            subject: 'Signed Webhook Email',
            text: 'Authenticated webhook body',
          });
        expect(sendRes.status).toBe(202);
        const emailId = readBody<ApiItemResponse<QueuedEmailSummary>>(sendRes).data.id;

        const dbRow = await pollUntil(
          () => getRawDbEmail(emailId),
          (row) => row?.status === 'sent',
        );
        expect(dbRow).toMatchObject({
          status: 'sent',
          provider: 'webhook',
          provider_message_id: 'wh_msg_42',
          text_body: null,
        });

        const getRes = await request(signedWebhookServer.app)
          .get(`/system/emails/${emailId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(getRes.status).toBe(200);
        expect(
          readBody<ApiItemResponse<SystemEmailEnvelopeRow>>(getRes).data,
        ).toMatchObject({
          id: emailId,
          provider: 'webhook',
          provider_message_id: 'wh_msg_42',
        });

        expect(received).toHaveLength(1);
        const hookCall = received[0];
        if (!hookCall) {
          throw new Error('Expected signed webhook request');
        }
        expect(hookCall.path).toBe('/signed-email-hook');
        expect(hookCall.headers['x-freebase-event']).toBe('email.send');

        const sigHeader =
          typeof hookCall.headers['x-freebase-signature'] === 'string'
            ? hookCall.headers['x-freebase-signature']
            : '';
        const sig256Header =
          typeof hookCall.headers['x-freebase-signature-256'] === 'string'
            ? hookCall.headers['x-freebase-signature-256']
            : '';

        expect(sigHeader.length).toBeGreaterThan(0);
        expect(sig256Header).toBe(
          createHmac('sha256', signingSecret)
            .update(hookCall.rawBody, 'utf8')
            .digest('hex'),
        );
        expect(
          verifySignedWebhookSignature({
            rawBody: hookCall.rawBody,
            signatureHeader: sigHeader,
            signingSecret,
          }),
        ).toBe(true);
        expect(
          verifySignedWebhookSignature({
            rawBody: `${hookCall.rawBody}tampered`,
            signatureHeader: sigHeader,
            signingSecret,
          }),
        ).toBe(false);
        expect(
          verifySignedWebhookSignature({
            rawBody: hookCall.rawBody,
            signatureHeader: sigHeader,
            signingSecret: 'wrong_secret',
          }),
        ).toBe(false);
      } finally {
        await signedWebhookServer.stop();
        server.emailService?.start();
        await new Promise<void>((resolve, reject) => {
          mockWebhookServer.close((err) => {
            if (err) {
              reject(err);
            } else {
              resolve();
            }
          });
        });
      }
    });

    it('supports from, replyTo, multi-recipient to, cc, bcc, and per-sender idempotencyKey deduplication', async () => {
      const sharedIdemKey = 'invoice-2026-12-shared-idem-key';

      const firstRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          from: 'Billing Team <billing@freebase.example>',
          replyTo: 'support@freebase.example',
          to: ['primary-rec@example.com', 'secondary-rec@example.com'],
          cc: ['cc-one@example.com', 'cc-two@example.com'],
          bcc: ['bcc-audit@example.com'],
          subject: 'Monthly Invoice Ready',
          text: 'Your December invoice is ready.',
          idempotencyKey: sharedIdemKey,
        });
      expect(firstRes.status).toBe(202);
      const firstSummary = readBody<ApiItemResponse<QueuedEmailSummary>>(firstRes).data;
      expect(firstSummary).toMatchObject({
        to_address: 'primary-rec@example.com',
        to_addresses: ['primary-rec@example.com', 'secondary-rec@example.com'],
        subject: 'Monthly Invoice Ready',
        idempotency_key: sharedIdemKey,
      });

      const deliveredFirst = await pollUntil(
        () => getRawDbEmail(firstSummary.id),
        (row) => row?.status === 'sent',
      );
      expect(deliveredFirst).toMatchObject({
        status: 'sent',
        to_address: 'primary-rec@example.com',
        to_addresses: ['primary-rec@example.com', 'secondary-rec@example.com'],
        from_address: 'Billing Team <billing@freebase.example>',
        reply_to: 'support@freebase.example',
        cc_addresses: ['cc-one@example.com', 'cc-two@example.com'],
        bcc_addresses: ['bcc-audit@example.com'],
        idempotency_key: sharedIdemKey,
        sent_by_user_id: adminUserId,
      });

      const envelopeRes = await request(server.app)
        .get(`/system/emails/${firstSummary.id}`)
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(envelopeRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<SystemEmailEnvelopeRow>>(envelopeRes).data,
      ).toMatchObject({
        id: firstSummary.id,
        from_address: 'Billing Team <billing@freebase.example>',
        reply_to: 'support@freebase.example',
        to_address: 'primary-rec@example.com',
        to_addresses: ['primary-rec@example.com', 'secondary-rec@example.com'],
        cc_addresses: ['cc-one@example.com', 'cc-two@example.com'],
        bcc_addresses: ['bcc-audit@example.com'],
        idempotency_key: sharedIdemKey,
      });

      const deliveredMessagesForAdminKey = (): number =>
        server.mailer.sentMessages.filter(
          (m) => m.idempotencyKey === sharedIdemKey && m.to === 'primary-rec@example.com',
        ).length;
      expect(deliveredMessagesForAdminKey()).toBe(1);

      const firstSentMsg = server.mailer.sentMessages.find(
        (m) => m.idempotencyKey === sharedIdemKey && m.to === 'primary-rec@example.com',
      );
      expect(firstSentMsg).toMatchObject({
        from: 'Billing Team <billing@freebase.example>',
        replyTo: 'support@freebase.example',
        to: 'primary-rec@example.com',
        toAddresses: ['primary-rec@example.com', 'secondary-rec@example.com'],
        cc: ['cc-one@example.com', 'cc-two@example.com'],
        bcc: ['bcc-audit@example.com'],
        subject: 'Monthly Invoice Ready',
        text: 'Your December invoice is ready.',
        idempotencyKey: sharedIdemKey,
      });

      // Re-sending with the exact same idempotencyKey as the SAME user returns 202 with exact same id
      // and does NOT create a second DB row or trigger a second delivery
      const duplicateRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          from: 'Billing Team <billing@freebase.example>',
          replyTo: 'support@freebase.example',
          to: ['primary-rec@example.com', 'secondary-rec@example.com'],
          cc: ['cc-one@example.com', 'cc-two@example.com'],
          bcc: ['bcc-audit@example.com'],
          subject: 'Monthly Invoice Ready',
          text: 'Your December invoice is ready.',
          idempotencyKey: sharedIdemKey,
        });
      expect(duplicateRes.status).toBe(202);
      expect(readBody<ApiItemResponse<QueuedEmailSummary>>(duplicateRes).data.id).toBe(
        firstSummary.id,
      );

      await waitMs(100);
      expect(deliveredMessagesForAdminKey()).toBe(1);

      const adminKeyCountRes = await pg.pool.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM system_emails
         WHERE idempotency_key = $1 AND sent_by_user_id = $2::uuid`,
        [sharedIdemKey, adminUserId],
      );
      expect(adminKeyCountRes.rows[0]?.count).toBe('1');

      // Sending with the SAME idempotencyKey as a DIFFERENT authorized user creates a separate row
      const otherUserRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${senderAccessToken}`)
        .send({
          to: 'colleague@allowed.example',
          subject: 'Different Sender Same Key',
          text: 'Scoped per sender',
          idempotencyKey: sharedIdemKey,
        });
      expect(otherUserRes.status).toBe(202);
      const otherSummary =
        readBody<ApiItemResponse<QueuedEmailSummary>>(otherUserRes).data;
      expect(otherSummary.id).not.toBe(firstSummary.id);

      const deliveredOther = await pollUntil(
        () => getRawDbEmail(otherSummary.id),
        (row) => row?.status === 'sent',
      );
      expect(deliveredOther).toMatchObject({
        id: otherSummary.id,
        status: 'sent',
        idempotency_key: sharedIdemKey,
        sent_by_user_id: senderUserId,
      });

      const totalKeyCountRes = await pg.pool.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM system_emails
         WHERE idempotency_key = $1`,
        [sharedIdemKey],
      );
      expect(totalKeyCountRes.rows[0]?.count).toBe('2');
    });

    it('delivers hosted provider templates without subject/text/html, conceals template_data from all queries, and wipes template_data to NULL after delivery', async () => {
      const receivedTemplatePayloads: Array<Record<string, unknown>> = [];

      const mockTemplateServer = createServer(
        (req: IncomingMessage, res: ServerResponse) => {
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
          });
          req.on('end', () => {
            receivedTemplatePayloads.push(
              JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<
                string,
                unknown
              >,
            );
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ id: 'tpl_msg_777' }));
          });
        },
      );

      await new Promise<void>((resolve) => {
        mockTemplateServer.listen(0, '127.0.0.1', () => {
          resolve();
        });
      });

      const addr = mockTemplateServer.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;

      await server.emailService?.stop();

      const tplServer = await createFreebaseServer({
        dbClient: server.dbClient,
        config: {
          databaseUrl: pg.connectionString,
          enableSystemTables: true,
          bootstrapOpenAccess: false,
          jwtSecret: server.config.jwtSecret,
          cursorSecret: server.config.cursorSecret,
          emailTransport: 'webhook',
          emailFrom: 'templates@freebase.example',
          emailWebhookUrl: `http://127.0.0.1:${port}/template-hook`,
          triggersWorkerEnabled: false,
          logRequests: false,
        },
      });
      // Pause worker so we can verify concealment while status='pending' before delivery
      await tplServer.emailService?.stop();

      try {
        const sendRes = await request(tplServer.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            to: 'tpl-user@example.com',
            templateId: 'welcome-pro-v2',
            templateData: {
              firstName: 'Ada',
              inviteSecret: 'SECRET_TEMPLATE_DATA_998877',
            },
          });
        expect(sendRes.status).toBe(202);
        const queued = readBody<ApiItemResponse<QueuedEmailSummary>>(sendRes).data;
        expect(queued.template_id).toBe('welcome-pro-v2');

        // While pending, raw Postgres stores template_data, but REST API conceals it completely
        const pendingRaw = await getRawDbEmail(queued.id);
        expect(pendingRaw?.status).toBe('pending');
        expect(pendingRaw?.template_id).toBe('welcome-pro-v2');
        expect(pendingRaw?.template_data).toEqual({
          firstName: 'Ada',
          inviteSecret: 'SECRET_TEMPLATE_DATA_998877',
        });

        const pendingGetRes = await request(tplServer.app)
          .get(`/system/emails/${queued.id}`)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(pendingGetRes.status).toBe(200);
        const pendingData = readBody<ApiItemResponse>(pendingGetRes).data;
        expect(pendingData.template_id).toBe('welcome-pro-v2');
        expect('template_data' in pendingData).toBe(false);
        expect(JSON.stringify(pendingGetRes.body)).not.toContain(
          'SECRET_TEMPLATE_DATA_998877',
        );

        // Selecting, filtering, or sorting on template_data is rejected with 400 UNKNOWN_COLUMN
        const badTemplateQueries = [
          '/system/emails?select=id,template_data',
          `/system/emails?filter=${encodeURIComponent(JSON.stringify({ template_data: { _isNull: false } }))}`,
          '/system/emails?sort=template_data',
        ];
        for (const queryUrl of badTemplateQueries) {
          const badRes = await request(tplServer.app)
            .get(queryUrl)
            .set('Authorization', `Bearer ${adminAccessToken}`);
          expect(badRes.status).toBe(400);
          expect(readBody<ApiErrorResponse>(badRes).error.code).toBe('UNKNOWN_COLUMN');
        }

        // Trigger delivery and verify provider receives templateId + templateData
        await tplServer.emailService?.processDueEmailsOnce();

        expect(receivedTemplatePayloads).toHaveLength(1);
        expect(receivedTemplatePayloads[0]).toMatchObject({
          from: 'templates@freebase.example',
          to: 'tpl-user@example.com',
          templateId: 'welcome-pro-v2',
          templateData: {
            firstName: 'Ada',
            inviteSecret: 'SECRET_TEMPLATE_DATA_998877',
          },
        });

        // After delivery, Postgres template_data is wiped to NULL while template_id remains
        const sentRaw = await getRawDbEmail(queued.id);
        expect(sentRaw).toMatchObject({
          status: 'sent',
          template_id: 'welcome-pro-v2',
          template_data: null,
          provider: 'webhook',
          provider_message_id: 'tpl_msg_777',
        });

        const sentGetRes = await request(tplServer.app)
          .get(`/system/emails/${queued.id}`)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(sentGetRes.status).toBe(200);
        const sentEnvelope =
          readBody<ApiItemResponse<SystemEmailEnvelopeRow>>(sentGetRes).data;
        expect(sentEnvelope.template_id).toBe('welcome-pro-v2');
        expect('template_data' in sentEnvelope).toBe(false);
      } finally {
        await tplServer.stop();
        server.emailService?.start();
        await new Promise<void>((resolve, reject) => {
          mockTemplateServer.close((err) => {
            if (err) {
              reject(err);
            } else {
              resolve();
            }
          });
        });
      }
    });

    it('attaches system_files bytes to outbound emails and returns 404 NOT_FOUND when caller lacks read permission on the file', async () => {
      const tmpStorageDir = await mkdtemp(
        path.join(os.tmpdir(), 'freebase-email-attach-'),
      );
      const receivedAttachPayloads: Array<Record<string, unknown>> = [];

      const mockAttachServer = createServer(
        (req: IncomingMessage, res: ServerResponse) => {
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
          });
          req.on('end', () => {
            receivedAttachPayloads.push(
              JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<
                string,
                unknown
              >,
            );
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ id: 'att_msg_888' }));
          });
        },
      );

      await new Promise<void>((resolve) => {
        mockAttachServer.listen(0, '127.0.0.1', () => {
          resolve();
        });
      });

      const addr = mockAttachServer.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;

      await server.emailService?.stop();

      const attachServer = await createFreebaseServer({
        dbClient: server.dbClient,
        config: {
          databaseUrl: pg.connectionString,
          enableSystemTables: true,
          bootstrapOpenAccess: false,
          jwtSecret: server.config.jwtSecret,
          cursorSecret: server.config.cursorSecret,
          storageDriver: 'local',
          storageLocalDir: tmpStorageDir,
          emailTransport: 'webhook',
          emailFrom: 'files@freebase.example',
          emailWebhookUrl: `http://127.0.0.1:${port}/attach-hook`,
          triggersWorkerEnabled: false,
          logRequests: false,
        },
      });

      try {
        const pdfBytes = Buffer.from([
          0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x00, 0x01, 0xff, 0x0a,
        ]);

        const uploadRes = await request(attachServer.app)
          .post('/system/files/upload')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .attach('file', pdfBytes, {
            filename: 'invoice-q4.pdf',
            contentType: 'application/pdf',
          });
        expect(uploadRes.status).toBe(201);
        const uploadedFileId =
          readBody<ApiItemResponse<{ id: string }>>(uploadRes).data.id;

        // Admin attaches the file and sends email
        const adminSendRes = await request(attachServer.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            to: 'accounting@example.com',
            subject: 'Q4 Invoice Attached',
            text: 'See attached PDF.',
            attachments: [uploadedFileId],
          });
        expect(adminSendRes.status).toBe(202);
        const emailId =
          readBody<ApiItemResponse<QueuedEmailSummary>>(adminSendRes).data.id;

        const delivered = await pollUntil(
          () => getRawDbEmail(emailId),
          (row) => row?.status === 'sent',
        );
        expect(delivered).toMatchObject({
          status: 'sent',
          attachment_file_ids: [uploadedFileId],
          provider: 'webhook',
          provider_message_id: 'att_msg_888',
        });

        const getRes = await request(attachServer.app)
          .get(`/system/emails/${emailId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(getRes.status).toBe(200);
        expect(
          readBody<ApiItemResponse<SystemEmailEnvelopeRow>>(getRes).data
            .attachment_file_ids,
        ).toEqual([uploadedFileId]);

        expect(receivedAttachPayloads).toHaveLength(1);
        const payload = receivedAttachPayloads[0] as {
          attachments?: Array<{
            filename: string;
            contentType: string;
            contentBase64: string;
          }>;
        };
        expect(payload.attachments).toHaveLength(1);
        const receivedAtt = payload.attachments?.[0];
        expect(receivedAtt?.filename).toBe('invoice-q4.pdf');
        expect(receivedAtt?.contentType).toBe('application/pdf');
        expect(
          Buffer.from(receivedAtt?.contentBase64 ?? '', 'base64').equals(pdfBytes),
        ).toBe(true);

        // Non-admin user with create on system_emails but NO read on system_files gets 404 NOT_FOUND
        const unauthorizedAttachRes = await request(attachServer.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${senderAccessToken}`)
          .send({
            to: 'colleague@allowed.example',
            subject: 'Unauthorized File Attach',
            text: 'Should be concealed as 404',
            attachments: [uploadedFileId],
          });
        expect(unauthorizedAttachRes.status).toBe(404);
        expect(readBody<ApiErrorResponse>(unauthorizedAttachRes).error.code).toBe(
          'NOT_FOUND',
        );

        const rejectedCountRes = await pg.pool.query<{ count: string }>(
          `SELECT count(*)::text AS count
           FROM system_emails
           WHERE to_address = 'colleague@allowed.example'
             AND subject = 'Unauthorized File Attach'`,
        );
        expect(rejectedCountRes.rows[0]?.count).toBe('0');
      } finally {
        await attachServer.stop();
        server.emailService?.start();
        await new Promise<void>((resolve, reject) => {
          mockAttachServer.close((err) => {
            if (err) {
              reject(err);
            } else {
              resolve();
            }
          });
        });
        await rm(tmpStorageDir, { recursive: true, force: true });
      }
    });

    it('renders branded password reset & magic link emails (custom subject/text/html with HTML escaping AND hosted templateId mode with DB wipe)', async () => {
      const extractToken = (urlOrText: string): string => {
        const match = /[?&]token=([^\s&"'<>]+)/.exec(urlOrText);
        const token = match?.[1];
        if (!token) {
          throw new Error(`Expected token query parameter in: ${urlOrText}`);
        }
        return decodeURIComponent(token);
      };

      const customUserEmail = 'branded-custom@example.com';
      const hostedUserEmail = 'branded-hosted@example.com';

      for (const email of [customUserEmail, hostedUserEmail]) {
        const createUserRes = await request(server.app)
          .post('/system/users')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            email,
            password: 'InitialBrandedPassword123!',
            kind: 'human',
            is_admin: false,
            status: 'active',
          });
        expect(createUserRes.status).toBe(201);
      }

      await server.emailService?.stop();

      try {
        // 6a. Custom EMAIL_PASSWORD_RESET_* and EMAIL_MAGIC_LINK_* subject/text/html
        const customAuthServer = await createFreebaseServer({
          dbClient: server.dbClient,
          config: {
            databaseUrl: pg.connectionString,
            enableSystemTables: true,
            bootstrapOpenAccess: false,
            jwtSecret: server.config.jwtSecret,
            cursorSecret: server.config.cursorSecret,
            emailTransport: 'log',
            emailFrom: 'brand@freebase.example',
            passwordResetUrlBase: 'https://app.freebase.example/reset?source=web',
            passwordResetTtlSeconds: 1800,
            magicLinkUrlBase: 'https://app.freebase.example/magic?next=dashboard',
            magicLinkTtlSeconds: 900,
            emailPasswordResetSubject: 'Acme Brand: Reset your password',
            emailPasswordResetText:
              'Reset for {{email}} (valid {{expires_in_minutes}}m): {{url}}',
            emailPasswordResetHtml:
              '<p>Reset for {{email}} ({{expires_in_minutes}}m): <a href="{{url}}">Reset Now</a></p>',
            emailMagicLinkSubject: 'Acme Brand: Magic sign-in',
            emailMagicLinkText:
              'Sign in {{email}} (valid {{expires_in_minutes}}m): {{url}}',
            emailMagicLinkHtml:
              '<p>Sign in {{email}} ({{expires_in_minutes}}m): <a href="{{url}}">Sign In</a></p>',
            triggersWorkerEnabled: false,
            logRequests: false,
          },
        });

        try {
          // Branded password reset
          const resetReqRes = await request(customAuthServer.app)
            .post('/system/password_reset/request')
            .send({ email: customUserEmail });
          expect(resetReqRes.status).toBe(200);

          const resetMsg = customAuthServer.mailer.sentMessages.find(
            (m) =>
              m.to === customUserEmail && m.subject === 'Acme Brand: Reset your password',
          );
          expect(resetMsg).toBeDefined();
          expect(resetMsg?.text).toContain(
            `Reset for ${customUserEmail} (valid 30m): https://app.freebase.example/reset?source=web&token=`,
          );
          // HTML escapes '&' in the substituted URL to '&amp;'
          expect(resetMsg?.html).toContain(
            `<p>Reset for ${customUserEmail} (30m): <a href="https://app.freebase.example/reset?source=web&amp;token=`,
          );

          const resetToken = extractToken(resetMsg?.text ?? '');
          const confirmRes = await request(customAuthServer.app)
            .post('/system/password_reset/confirm')
            .send({
              token: resetToken,
              new_password: 'NewBrandedPassword456!',
            });
          expect(confirmRes.status).toBe(200);

          const newPasswordLoginRes = await request(customAuthServer.app)
            .post('/system/login')
            .send({
              email: customUserEmail,
              password: 'NewBrandedPassword456!',
            });
          expect(newPasswordLoginRes.status).toBe(200);

          // Branded magic link
          const magicReqRes = await request(customAuthServer.app)
            .post('/system/magic_link/request')
            .send({ email: customUserEmail });
          expect(magicReqRes.status).toBe(200);

          const magicMsg = customAuthServer.mailer.sentMessages.find(
            (m) => m.to === customUserEmail && m.subject === 'Acme Brand: Magic sign-in',
          );
          expect(magicMsg).toBeDefined();
          expect(magicMsg?.text).toContain(
            `Sign in ${customUserEmail} (valid 15m): https://app.freebase.example/magic?next=dashboard&token=`,
          );
          expect(magicMsg?.html).toContain(
            `<p>Sign in ${customUserEmail} (15m): <a href="https://app.freebase.example/magic?next=dashboard&amp;token=`,
          );

          const magicToken = extractToken(magicMsg?.text ?? '');
          const magicLoginRes = await request(customAuthServer.app)
            .post('/system/login')
            .send({ provider: 'magic_link', token: magicToken });
          expect(magicLoginRes.status).toBe(200);
          expect(
            readBody<ApiItemResponse<LoginPayload>>(magicLoginRes).data.user.email,
          ).toBe(customUserEmail);
        } finally {
          await customAuthServer.stop();
        }

        // 6b. Hosted template mode (EMAIL_PASSWORD_RESET_TEMPLATE_ID & EMAIL_MAGIC_LINK_TEMPLATE_ID)
        const receivedAuthTemplateCalls: Array<Record<string, unknown>> = [];
        const mockAuthTemplateServer = createServer(
          (req: IncomingMessage, res: ServerResponse) => {
            const chunks: Buffer[] = [];
            req.on('data', (chunk: Buffer) => {
              chunks.push(chunk);
            });
            req.on('end', () => {
              receivedAuthTemplateCalls.push(
                JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<
                  string,
                  unknown
                >,
              );
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ id: 'auth_tpl_msg_999' }));
            });
          },
        );

        await new Promise<void>((resolve) => {
          mockAuthTemplateServer.listen(0, '127.0.0.1', () => {
            resolve();
          });
        });

        const addr = mockAuthTemplateServer.address();
        const port = addr && typeof addr === 'object' ? addr.port : 0;

        const hostedAuthServer = await createFreebaseServer({
          dbClient: server.dbClient,
          config: {
            databaseUrl: pg.connectionString,
            enableSystemTables: true,
            bootstrapOpenAccess: false,
            jwtSecret: server.config.jwtSecret,
            cursorSecret: server.config.cursorSecret,
            emailTransport: 'webhook',
            emailFrom: 'hosted-auth@freebase.example',
            emailWebhookUrl: `http://127.0.0.1:${port}/auth-tpl`,
            passwordResetUrlBase: 'https://app.freebase.example/reset-hosted',
            passwordResetTtlSeconds: 2400,
            magicLinkUrlBase: 'https://app.freebase.example/magic-hosted',
            magicLinkTtlSeconds: 600,
            emailPasswordResetTemplateId: 'tpl_password_reset_v1',
            emailMagicLinkTemplateId: 'tpl_magic_link_v1',
            triggersWorkerEnabled: false,
            logRequests: false,
          },
        });

        try {
          // Hosted template password reset
          const hostedResetReq = await request(hostedAuthServer.app)
            .post('/system/password_reset/request')
            .send({ email: hostedUserEmail });
          expect(hostedResetReq.status).toBe(200);

          const resetTemplatePayload = receivedAuthTemplateCalls.find(
            (p) => p.templateId === 'tpl_password_reset_v1',
          );
          expect(resetTemplatePayload).toBeDefined();
          const resetTemplateData = resetTemplatePayload?.templateData as {
            url?: string;
            expiresInMinutes?: number;
            email?: string;
          };
          expect(resetTemplateData).toMatchObject({
            expiresInMinutes: 40,
            email: hostedUserEmail,
          });
          expect(resetTemplateData.url).toContain(
            'https://app.freebase.example/reset-hosted?token=',
          );

          // Confirm password reset token from hosted template actually works
          const hostedResetConfirm = await request(hostedAuthServer.app)
            .post('/system/password_reset/confirm')
            .send({
              token: extractToken(resetTemplateData.url ?? ''),
              new_password: 'HostedNewPassword789!',
            });
          expect(hostedResetConfirm.status).toBe(200);

          // Verify Postgres wiped template_data to NULL immediately after delivery
          const resetDbRes = await pg.pool.query<{
            status: string;
            template_id: string | null;
            template_data: unknown;
          }>(
            `SELECT status, template_id, template_data
             FROM system_emails
             WHERE to_address = $1 AND template_id = 'tpl_password_reset_v1'`,
            [hostedUserEmail],
          );
          expect(resetDbRes.rows).toHaveLength(1);
          expect(resetDbRes.rows[0]).toEqual({
            status: 'sent',
            template_id: 'tpl_password_reset_v1',
            template_data: null,
          });

          // Hosted template magic link
          const hostedMagicReq = await request(hostedAuthServer.app)
            .post('/system/magic_link/request')
            .send({ email: hostedUserEmail });
          expect(hostedMagicReq.status).toBe(200);

          const magicTemplatePayload = receivedAuthTemplateCalls.find(
            (p) => p.templateId === 'tpl_magic_link_v1',
          );
          expect(magicTemplatePayload).toBeDefined();
          const magicTemplateData = magicTemplatePayload?.templateData as {
            url?: string;
            expiresInMinutes?: number;
            email?: string;
          };
          expect(magicTemplateData).toMatchObject({
            expiresInMinutes: 10,
            email: hostedUserEmail,
          });
          expect(magicTemplateData.url).toContain(
            'https://app.freebase.example/magic-hosted?token=',
          );

          // Confirm magic link token from hosted template actually logs in
          const hostedMagicLogin = await request(hostedAuthServer.app)
            .post('/system/login')
            .send({
              provider: 'magic_link',
              token: extractToken(magicTemplateData.url ?? ''),
            });
          expect(hostedMagicLogin.status).toBe(200);
          expect(
            readBody<ApiItemResponse<LoginPayload>>(hostedMagicLogin).data.user.email,
          ).toBe(hostedUserEmail);

          // Verify Postgres wiped template_data to NULL immediately after delivery
          const magicDbRes = await pg.pool.query<{
            status: string;
            template_id: string | null;
            template_data: unknown;
          }>(
            `SELECT status, template_id, template_data
             FROM system_emails
             WHERE to_address = $1 AND template_id = 'tpl_magic_link_v1'`,
            [hostedUserEmail],
          );
          expect(magicDbRes.rows).toHaveLength(1);
          expect(magicDbRes.rows[0]).toEqual({
            status: 'sent',
            template_id: 'tpl_magic_link_v1',
            template_data: null,
          });
        } finally {
          await hostedAuthServer.stop();
          await new Promise<void>((resolve, reject) => {
            mockAuthTemplateServer.close((err) => {
              if (err) {
                reject(err);
              } else {
                resolve();
              }
            });
          });
        }
      } finally {
        server.emailService?.start();
      }
    });
  });

  describe('10. Cleanup Security Fixes & Edge Cases', () => {
    it('conceals request_hash on GET /system/emails (omitted from payloads and rejected on select/filter/sort)', async () => {
      const sendRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          to: 'conceal-hash@example.com',
          subject: 'Request Hash Concealment',
          text: 'Verify request_hash is write-only.',
          idempotencyKey: 'conceal-request-hash-key-1',
        });
      expect(sendRes.status).toBe(202);
      const emailId = readBody<ApiItemResponse<QueuedEmailSummary>>(sendRes).data.id;

      // Confirm Postgres actually persisted a 64-char sha256 hex request_hash
      const rawHashRes = await pg.pool.query<{ request_hash: string | null }>(
        `SELECT request_hash FROM system_emails WHERE id = $1::uuid`,
        [emailId],
      );
      const storedHash = rawHashRes.rows[0]?.request_hash;
      expect(typeof storedHash).toBe('string');
      expect(storedHash).toMatch(/^[0-9a-f]{64}$/);

      // GET /system/emails/:id omits request_hash
      const getItemRes = await request(server.app)
        .get(`/system/emails/${emailId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(getItemRes.status).toBe(200);
      const itemData = readBody<ApiItemResponse>(getItemRes).data;
      expect('request_hash' in itemData).toBe(false);
      expect(JSON.stringify(getItemRes.body)).not.toContain(storedHash ?? '');

      // GET /system/emails list omits request_hash
      const listRes = await request(server.app)
        .get(
          `/system/emails?filter=${encodeURIComponent(JSON.stringify({ id: { _equals: emailId } }))}`,
        )
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(listRes.status).toBe(200);
      const listRows = readBody<ApiListResponse>(listRes).data;
      expect(listRows).toHaveLength(1);
      expect('request_hash' in (listRows[0] ?? {})).toBe(false);
      expect(JSON.stringify(listRes.body)).not.toContain(storedHash ?? '');

      // Selecting, filtering, or sorting by request_hash is rejected with 400 UNKNOWN_COLUMN
      const forbiddenQueries = [
        '/system/emails?select=request_hash',
        '/system/emails?select=id,request_hash',
        `/system/emails/${emailId}?select=id,request_hash`,
        `/system/emails?filter=${encodeURIComponent(JSON.stringify({ request_hash: { _isNull: false } }))}`,
        '/system/emails?sort=request_hash',
      ];
      for (const queryUrl of forbiddenQueries) {
        const badRes = await request(server.app)
          .get(queryUrl)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(badRes.status).toBe(400);
        expect(readBody<ApiErrorResponse>(badRes).error.code).toBe('UNKNOWN_COLUMN');
      }
    });

    it('returns 409 CONFLICT on idempotencyKey payload mismatch and still enforces checkFilter on replay', async () => {
      // Part 1: Payload mismatch (different subject, recipient, or body) returns 409 CONFLICT
      const mismatchKey = 'idem-payload-mismatch-2026-12';
      const basePayload = {
        to: 'orig-recipient@example.com',
        subject: 'Original Subject',
        text: 'Original body text.',
        idempotencyKey: mismatchKey,
      };

      const initialRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send(basePayload);
      expect(initialRes.status).toBe(202);
      const initialId = readBody<ApiItemResponse<QueuedEmailSummary>>(initialRes).data.id;

      const mismatchVariants = [
        { ...basePayload, subject: 'Mutated Subject' },
        { ...basePayload, to: 'different-recipient@example.com' },
        { ...basePayload, text: 'Mutated body text.' },
      ];
      for (const variant of mismatchVariants) {
        const conflictRes = await request(server.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send(variant);
        expect(conflictRes.status).toBe(409);
        expect(readBody<ApiErrorResponse>(conflictRes).error).toMatchObject({
          code: 'CONFLICT',
          details: { field: 'idempotencyKey' },
        });
      }

      // Exact replay still succeeds with the original id, and only 1 row exists in DB
      const exactReplayRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send(basePayload);
      expect(exactReplayRes.status).toBe(202);
      expect(readBody<ApiItemResponse<QueuedEmailSummary>>(exactReplayRes).data.id).toBe(
        initialId,
      );

      const countRes = await pg.pool.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM system_emails
         WHERE idempotency_key = $1 AND sent_by_user_id = $2::uuid`,
        [mismatchKey, adminUserId],
      );
      expect(countRes.rows[0]?.count).toBe('1');

      // Part 2: Idempotency replay still enforces checkFilter after user's policy is tightened
      const replayUserCreate = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: 'replay-policy-user@example.com',
          password: 'ReplayUserPassword123!',
          kind: 'human',
          is_admin: false,
          status: 'active',
        });
      expect(replayUserCreate.status).toBe(201);
      const replayUserId =
        readBody<ApiItemResponse<{ id: string }>>(replayUserCreate).data.id;

      const replayPolicyCreate = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'replay-tightenable-email-policy',
          rules: [
            {
              table: 'system_emails',
              action: 'create',
              columns: '*',
              checkFilter: {
                to_address: { _endsWith: '@allowed.example' },
              },
            },
          ],
        });
      expect(replayPolicyCreate.status).toBe(201);
      const replayPolicyId =
        readBody<ApiItemResponse<{ id: string }>>(replayPolicyCreate).data.id;

      const attachReplayPolicy = await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: replayUserId, policy_id: replayPolicyId });
      expect(attachReplayPolicy.status).toBe(201);

      const replayLogin = await request(server.app).post('/system/login').send({
        email: 'replay-policy-user@example.com',
        password: 'ReplayUserPassword123!',
      });
      expect(replayLogin.status).toBe(200);
      const replayUserToken =
        readBody<ApiItemResponse<LoginPayload>>(replayLogin).data.access_token;

      const replayPayload = {
        to: 'member@allowed.example',
        subject: 'Tightened Replay Check',
        text: 'Allowed on first send.',
        idempotencyKey: 'replay-checkfilter-key-1',
      };

      const firstSendRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${replayUserToken}`)
        .send(replayPayload);
      expect(firstSendRes.status).toBe(202);

      // Tighten policy so @allowed.example is no longer permitted (only @vip.allowed.example)
      const tightenRes = await request(server.app)
        .patch(`/system/policies/${replayPolicyId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          rules: [
            {
              table: 'system_emails',
              action: 'create',
              columns: '*',
              checkFilter: {
                to_address: { _endsWith: '@vip.allowed.example' },
              },
            },
          ],
        });
      expect(tightenRes.status).toBe(200);

      // Replaying the exact same idempotencyKey + payload now fails with 403 FORBIDDEN
      const blockedReplayRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${replayUserToken}`)
        .send(replayPayload);
      expect(blockedReplayRes.status).toBe(403);
      expect(readBody<ApiErrorResponse>(blockedReplayRes).error.code).toBe('FORBIDDEN');

      // Sending to the newly allowed subdomain still succeeds
      const allowedNewRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${replayUserToken}`)
        .send({
          to: 'lead@vip.allowed.example',
          subject: 'VIP Allowed',
          text: 'Matches tightened policy.',
          idempotencyKey: 'replay-checkfilter-key-2',
        });
      expect(allowedNewRes.status).toBe(202);
      const allowedNewId =
        readBody<ApiItemResponse<QueuedEmailSummary>>(allowedNewRes).data.id;
      const deliveredAllowedNew = await pollUntil(
        () => getRawDbEmail(allowedNewId),
        (row) => row?.status === 'sent',
      );
      expect(deliveredAllowedNew?.status).toBe('sent');
    });

    it('wipes template_data to NULL in Postgres on permanent delivery failure (status = failed, attempts = 1)', async () => {
      const mockRejectServer = createServer(
        (req: IncomingMessage, res: ServerResponse) => {
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
          });
          req.on('end', () => {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                error: 'Invalid template payload containing PERM_FAIL_TPL_SECRET_999',
              }),
            );
          });
        },
      );

      await new Promise<void>((resolve) => {
        mockRejectServer.listen(0, '127.0.0.1', () => {
          resolve();
        });
      });

      const addr = mockRejectServer.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;

      await server.emailService?.stop();

      const failTplServer = await createFreebaseServer({
        dbClient: server.dbClient,
        config: {
          databaseUrl: pg.connectionString,
          enableSystemTables: true,
          bootstrapOpenAccess: false,
          jwtSecret: server.config.jwtSecret,
          cursorSecret: server.config.cursorSecret,
          emailTransport: 'webhook',
          emailFrom: 'templates@freebase.example',
          emailWebhookUrl: `http://127.0.0.1:${port}/perm-fail`,
          triggersWorkerEnabled: false,
          logRequests: false,
        },
      });
      await failTplServer.emailService?.stop();

      try {
        const sendRes = await request(failTplServer.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            to: 'perm-fail-tpl@example.com',
            templateId: 'perm-fail-template-v1',
            templateData: {
              recipientName: 'Grace',
              oneTimeSecret: 'PERM_FAIL_TPL_SECRET_999',
            },
          });
        expect(sendRes.status).toBe(202);
        const emailId = readBody<ApiItemResponse<QueuedEmailSummary>>(sendRes).data.id;

        const pendingRow = await getRawDbEmail(emailId);
        expect(pendingRow?.status).toBe('pending');
        expect(pendingRow?.template_data).toEqual({
          recipientName: 'Grace',
          oneTimeSecret: 'PERM_FAIL_TPL_SECRET_999',
        });

        await failTplServer.emailService?.processDueEmailsOnce();

        const failedRow = await getRawDbEmail(emailId);
        expect(failedRow).toMatchObject({
          id: emailId,
          status: 'failed',
          attempts: 1,
          template_id: 'perm-fail-template-v1',
          template_data: null,
          text_body: null,
          html_body: null,
        });
        expect(failedRow?.last_error).toBeTruthy();
        expect(failedRow?.last_error ?? '').not.toContain('PERM_FAIL_TPL_SECRET_999');
        expect(failedRow?.last_error ?? '').toContain('[REDACTED]');

        // Permanent failure does not retry on subsequent ticks
        await failTplServer.emailService?.processDueEmailsOnce();
        const afterSecondTick = await getRawDbEmail(emailId);
        expect(afterSecondTick?.status).toBe('failed');
        expect(afterSecondTick?.attempts).toBe(1);
      } finally {
        await failTplServer.stop();
        server.emailService?.start();
        await new Promise<void>((resolve, reject) => {
          mockRejectServer.close((err) => {
            if (err) {
              reject(err);
            } else {
              resolve();
            }
          });
        });
      }
    });

    it('enforces system_files rowFilter, rejects non-existent file UUIDs with 404, and permanently fails when an attached file row is deleted after enqueue', async () => {
      const tmpStorageDir = await mkdtemp(
        path.join(os.tmpdir(), 'freebase-email-attach-edge-'),
      );
      const receivedPayloads: Array<Record<string, unknown>> = [];

      const mockAttachServer = createServer(
        (req: IncomingMessage, res: ServerResponse) => {
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
          });
          req.on('end', () => {
            receivedPayloads.push(
              JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<
                string,
                unknown
              >,
            );
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ id: 'att_edge_msg_1' }));
          });
        },
      );

      await new Promise<void>((resolve) => {
        mockAttachServer.listen(0, '127.0.0.1', () => {
          resolve();
        });
      });

      const addr = mockAttachServer.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;

      await server.emailService?.stop();

      const attachServer = await createFreebaseServer({
        dbClient: server.dbClient,
        config: {
          databaseUrl: pg.connectionString,
          enableSystemTables: true,
          bootstrapOpenAccess: false,
          jwtSecret: server.config.jwtSecret,
          cursorSecret: server.config.cursorSecret,
          storageDriver: 'local',
          storageLocalDir: tmpStorageDir,
          emailTransport: 'webhook',
          emailFrom: 'files@freebase.example',
          emailWebhookUrl: `http://127.0.0.1:${port}/attach-edge`,
          triggersWorkerEnabled: false,
          logRequests: false,
        },
      });
      await attachServer.emailService?.stop();

      try {
        // Create a non-admin user with create on system_emails and own-file read/create on system_files
        const fileOwnerCreate = await request(attachServer.app)
          .post('/system/users')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            email: 'file-owner-sender@example.com',
            password: 'FileOwnerPassword123!',
            kind: 'human',
            is_admin: false,
            status: 'active',
          });
        expect(fileOwnerCreate.status).toBe(201);
        const fileOwnerId =
          readBody<ApiItemResponse<{ id: string }>>(fileOwnerCreate).data.id;

        const fileOwnerPolicyRes = await request(attachServer.app)
          .post('/system/policies')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            name: 'own-files-and-email-sender',
            rules: [
              {
                table: 'system_emails',
                action: 'create',
                columns: '*',
              },
              {
                table: 'system_files',
                action: 'create',
                columns: '*',
              },
              {
                table: 'system_files',
                action: 'read',
                columns: '*',
                rowFilter: {
                  uploaded_by: { _equals: '$USER_ID' },
                },
              },
            ],
          });
        expect(fileOwnerPolicyRes.status).toBe(201);
        const fileOwnerPolicyId =
          readBody<ApiItemResponse<{ id: string }>>(fileOwnerPolicyRes).data.id;

        const attachOwnerPolicyRes = await request(attachServer.app)
          .post('/system/user_policies')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({ user_id: fileOwnerId, policy_id: fileOwnerPolicyId });
        expect(attachOwnerPolicyRes.status).toBe(201);

        const fileOwnerLogin = await request(attachServer.app)
          .post('/system/login')
          .send({
            email: 'file-owner-sender@example.com',
            password: 'FileOwnerPassword123!',
          });
        expect(fileOwnerLogin.status).toBe(200);
        const fileOwnerToken =
          readBody<ApiItemResponse<LoginPayload>>(fileOwnerLogin).data.access_token;

        // Admin uploads a private file; fileOwner uploads their own file
        const adminFileBytes = Buffer.from('ADMIN_PRIVATE_DOCUMENT', 'utf8');
        const adminUploadRes = await request(attachServer.app)
          .post('/system/files/upload')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .attach('file', adminFileBytes, {
            filename: 'admin-private.txt',
            contentType: 'text/plain',
          });
        expect(adminUploadRes.status).toBe(201);
        const adminFileId =
          readBody<ApiItemResponse<{ id: string }>>(adminUploadRes).data.id;

        const ownerFileBytes = Buffer.from('OWNER_REPORT_CONTENTS', 'utf8');
        const ownerUploadRes = await request(attachServer.app)
          .post('/system/files/upload')
          .set('Authorization', `Bearer ${fileOwnerToken}`)
          .attach('file', ownerFileBytes, {
            filename: 'owner-report.txt',
            contentType: 'text/plain',
          });
        expect(ownerUploadRes.status).toBe(201);
        const ownerFileId =
          readBody<ApiItemResponse<{ id: string }>>(ownerUploadRes).data.id;

        // 1. rowFilter blocks attaching admin's file -> 404 NOT_FOUND
        const attachOtherRes = await request(attachServer.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${fileOwnerToken}`)
          .send({
            to: 'recipient@example.com',
            subject: 'Should Fail RowFilter',
            text: 'Trying to attach admin file.',
            attachments: [adminFileId],
          });
        expect(attachOtherRes.status).toBe(404);
        expect(readBody<ApiErrorResponse>(attachOtherRes).error.code).toBe('NOT_FOUND');

        // 2. rowFilter allows attaching the user's own file -> 202 Accepted and delivers bytes
        const attachOwnRes = await request(attachServer.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${fileOwnerToken}`)
          .send({
            to: 'recipient@example.com',
            subject: 'Own File Attached',
            text: 'Attaching my own file.',
            attachments: [ownerFileId],
          });
        expect(attachOwnRes.status).toBe(202);
        const ownEmailId =
          readBody<ApiItemResponse<QueuedEmailSummary>>(attachOwnRes).data.id;

        await attachServer.emailService?.processDueEmailsOnce();

        const ownDelivered = await getRawDbEmail(ownEmailId);
        expect(ownDelivered?.status).toBe('sent');
        expect(receivedPayloads).toHaveLength(1);
        const ownPayload = receivedPayloads[0] as {
          attachments?: Array<{
            filename: string;
            contentType: string;
            contentBase64: string;
          }>;
        };
        expect(ownPayload.attachments).toHaveLength(1);
        expect(ownPayload.attachments?.[0]?.filename).toBe('owner-report.txt');
        expect(
          Buffer.from(ownPayload.attachments?.[0]?.contentBase64 ?? '', 'base64').equals(
            ownerFileBytes,
          ),
        ).toBe(true);

        // 3. Attaching a non-existent system_files UUID as admin returns 404 NOT_FOUND
        const missingUuidRes = await request(attachServer.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            to: 'recipient@example.com',
            subject: 'Non-existent File UUID',
            text: 'Should 404.',
            attachments: ['00000000-0000-4000-8000-999999999999'],
          });
        expect(missingUuidRes.status).toBe(404);
        expect(readBody<ApiErrorResponse>(missingUuidRes).error.code).toBe('NOT_FOUND');

        // 4. Deleting a system_files row after enqueue causes permanent delivery failure (attempts = 1, no retries)
        const ephemeralUploadRes = await request(attachServer.app)
          .post('/system/files/upload')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .attach('file', Buffer.from('EPHEMERAL_FILE_DATA', 'utf8'), {
            filename: 'ephemeral.txt',
            contentType: 'text/plain',
          });
        expect(ephemeralUploadRes.status).toBe(201);
        const ephemeralFileId =
          readBody<ApiItemResponse<{ id: string }>>(ephemeralUploadRes).data.id;

        const queuedEphemeralRes = await request(attachServer.app)
          .post('/system/emails/send')
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({
            to: 'recipient@example.com',
            subject: 'Deleted File Before Delivery',
            text: 'Attachment will be removed before worker runs.',
            attachments: [ephemeralFileId],
          });
        expect(queuedEphemeralRes.status).toBe(202);
        const ephemeralEmailId =
          readBody<ApiItemResponse<QueuedEmailSummary>>(queuedEphemeralRes).data.id;

        const deleteFileRes = await request(attachServer.app)
          .delete(`/system/files/${ephemeralFileId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(deleteFileRes.status).toBe(200);

        await attachServer.emailService?.processDueEmailsOnce();

        const failedEphemeralRow = await getRawDbEmail(ephemeralEmailId);
        expect(failedEphemeralRow).toMatchObject({
          id: ephemeralEmailId,
          status: 'failed',
          attempts: 1,
          text_body: null,
          html_body: null,
        });
        expect(failedEphemeralRow?.last_error ?? '').toContain(ephemeralFileId);

        // Subsequent ticks do not retry permanently failed attachment delivery
        await attachServer.emailService?.processDueEmailsOnce();
        const afterRetryCheck = await getRawDbEmail(ephemeralEmailId);
        expect(afterRetryCheck?.status).toBe('failed');
        expect(afterRetryCheck?.attempts).toBe(1);
      } finally {
        await attachServer.stop();
        server.emailService?.start();
        await new Promise<void>((resolve, reject) => {
          mockAttachServer.close((err) => {
            if (err) {
              reject(err);
            } else {
              resolve();
            }
          });
        });
        await rm(tmpStorageDir, { recursive: true, force: true });
      }
    });

    it('enforces checkFilter on template_id and from_address columns (403 FORBIDDEN on mismatch, 202 on match)', async () => {
      const scopedUserCreate = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: 'pro-checkfilter-sender@example.com',
          password: 'ProCheckFilterPassword123!',
          kind: 'human',
          is_admin: false,
          status: 'active',
        });
      expect(scopedUserCreate.status).toBe(201);
      const scopedUserId =
        readBody<ApiItemResponse<{ id: string }>>(scopedUserCreate).data.id;

      const scopedPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'scoped-template-and-from-policy',
          rules: [
            {
              table: 'system_emails',
              action: 'create',
              columns: '*',
              checkFilter: {
                _and: [
                  { template_id: { _startsWith: 'approved_' } },
                  { from_address: { _equals: 'Billing <billing@freebase.example>' } },
                ],
              },
            },
          ],
        });
      expect(scopedPolicyRes.status).toBe(201);
      const scopedPolicyId =
        readBody<ApiItemResponse<{ id: string }>>(scopedPolicyRes).data.id;

      const attachScopedPolicyRes = await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: scopedUserId, policy_id: scopedPolicyId });
      expect(attachScopedPolicyRes.status).toBe(201);

      const scopedLoginRes = await request(server.app).post('/system/login').send({
        email: 'pro-checkfilter-sender@example.com',
        password: 'ProCheckFilterPassword123!',
      });
      expect(scopedLoginRes.status).toBe(200);
      const scopedToken =
        readBody<ApiItemResponse<LoginPayload>>(scopedLoginRes).data.access_token;

      // Disallowed template_id -> 403 FORBIDDEN + rollback
      const badTplRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${scopedToken}`)
        .send({
          to: 'customer@example.com',
          from: 'Billing <billing@freebase.example>',
          templateId: 'unapproved_promo_v1',
          templateData: { name: 'Alex' },
        });
      expect(badTplRes.status).toBe(403);
      expect(readBody<ApiErrorResponse>(badTplRes).error.code).toBe('FORBIDDEN');

      // Disallowed from_address -> 403 FORBIDDEN + rollback
      const badFromRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${scopedToken}`)
        .send({
          to: 'customer@example.com',
          from: 'Spoofed CEO <ceo@freebase.example>',
          templateId: 'approved_receipt_v1',
          templateData: { name: 'Alex' },
        });
      expect(badFromRes.status).toBe(403);
      expect(readBody<ApiErrorResponse>(badFromRes).error.code).toBe('FORBIDDEN');

      // Confirm rolled-back inserts left 0 rows for this user
      const blockedCountRes = await pg.pool.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM system_emails
         WHERE sent_by_user_id = $1::uuid`,
        [scopedUserId],
      );
      expect(blockedCountRes.rows[0]?.count).toBe('0');

      // Matching template_id AND from_address -> 202 Accepted
      const allowedRes = await request(server.app)
        .post('/system/emails/send')
        .set('Authorization', `Bearer ${scopedToken}`)
        .send({
          to: 'customer@example.com',
          from: 'Billing <billing@freebase.example>',
          templateId: 'approved_receipt_v1',
          templateData: { name: 'Alex' },
        });
      expect(allowedRes.status).toBe(202);
      const allowedSummary =
        readBody<ApiItemResponse<QueuedEmailSummary>>(allowedRes).data;
      expect(allowedSummary.template_id).toBe('approved_receipt_v1');

      const deliveredAllowed = await pollUntil(
        () => getRawDbEmail(allowedSummary.id),
        (row) => row?.status === 'sent',
      );
      expect(deliveredAllowed).toMatchObject({
        status: 'sent',
        from_address: 'Billing <billing@freebase.example>',
        template_id: 'approved_receipt_v1',
        template_data: null,
        sent_by_user_id: scopedUserId,
      });
    });

    it('includes the default plain-text fallback alongside rendered HTML when EMAIL_PASSWORD_RESET_HTML is set without EMAIL_PASSWORD_RESET_TEXT', async () => {
      const htmlOnlyEmail = 'branded-html-only@example.com';
      const createUserRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: htmlOnlyEmail,
          password: 'HtmlOnlyInitialPassword123!',
          kind: 'human',
          is_admin: false,
          status: 'active',
        });
      expect(createUserRes.status).toBe(201);

      await server.emailService?.stop();

      const htmlOnlyServer = await createFreebaseServer({
        dbClient: server.dbClient,
        config: {
          databaseUrl: pg.connectionString,
          enableSystemTables: true,
          bootstrapOpenAccess: false,
          jwtSecret: server.config.jwtSecret,
          cursorSecret: server.config.cursorSecret,
          emailTransport: 'log',
          emailFrom: 'brand@freebase.example',
          passwordResetUrlBase: 'https://app.freebase.example/reset-html?src=web',
          passwordResetTtlSeconds: 1200,
          emailPasswordResetHtml:
            '<h1>Reset</h1><p>For {{email}} ({{expires_in_minutes}}m): <a href="{{url}}">Reset Password</a></p>',
          triggersWorkerEnabled: false,
          logRequests: false,
        },
      });

      try {
        const reqRes = await request(htmlOnlyServer.app)
          .post('/system/password_reset/request')
          .send({ email: htmlOnlyEmail });
        expect(reqRes.status).toBe(200);

        const msg = htmlOnlyServer.mailer.sentMessages.find(
          (m) => m.to === htmlOnlyEmail && m.subject === 'Reset your password',
        );
        expect(msg).toBeDefined();

        // Rendered HTML with HTML-escaped '&amp;token='
        expect(msg?.html).toContain(
          `<h1>Reset</h1><p>For ${htmlOnlyEmail} (20m): <a href="https://app.freebase.example/reset-html?src=web&amp;token=`,
        );

        // Default plain-text fallback is included alongside HTML
        expect(msg?.text).toContain('Use the following link to reset your password:');
        expect(msg?.text).toContain(
          'https://app.freebase.example/reset-html?src=web&token=',
        );
        expect(msg?.text).toContain('This link expires in 20 minutes.');

        // Verify the token from the fallback plain-text body actually resets the password
        const match = /[?&]token=([^\s&"'<>]+)/.exec(msg?.text ?? '');
        const token = match?.[1] ? decodeURIComponent(match[1]) : '';
        expect(token.length).toBeGreaterThan(10);

        const confirmRes = await request(htmlOnlyServer.app)
          .post('/system/password_reset/confirm')
          .send({
            token,
            new_password: 'HtmlOnlyNewPassword456!',
          });
        expect(confirmRes.status).toBe(200);

        const loginRes = await request(htmlOnlyServer.app).post('/system/login').send({
          email: htmlOnlyEmail,
          password: 'HtmlOnlyNewPassword456!',
        });
        expect(loginRes.status).toBe(200);
      } finally {
        await htmlOnlyServer.stop();
        server.emailService?.start();
      }
    });
  });
});
