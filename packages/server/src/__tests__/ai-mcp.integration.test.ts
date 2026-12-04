import { mkdtemp, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMcpStdioBridge } from 'freebase-mcp';
import { startTestPostgres, type TestPostgresInstance } from '@freebase-fun/test-harness';
import {
  createFreebaseServer,
  MAX_MCP_BATCH_SIZE,
  type FreebaseServerInstance,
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
    last_used_at: string | null;
    created_at: string;
    token_hash?: unknown;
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
    annotations?: {
      readOnlyHint?: boolean;
      destructiveHint?: boolean;
    };
  }>;
}

interface McpToolCallEnvelopeResult {
  content: Array<{
    type: 'text';
    text: string;
  }>;
  isError?: boolean;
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

function collectStream(stream: NodeJS.ReadableStream): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    });
    stream.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    stream.on('error', reject);
  });
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

describe('AI Users, Revocable API Tokens & MCP Server End-to-End Integration', () => {
  let pg: TestPostgresInstance;
  let server: FreebaseServerInstance;
  let tempStorageDir = '';

  let adminAccessToken = '';
  let adminUserId = '';

  let humanUserId = '';
  let humanAccessToken = '';
  let humanApiToken = '';

  let aiUserId = '';
  let aiApiToken = '';
  let aiApiTokenId = '';

  let adminPublishedArticleId = '';
  let adminDraftArticleId = '';

  beforeAll(async () => {
    pg = await startTestPostgres();
    tempStorageDir = await mkdtemp(path.join(os.tmpdir(), 'freebase-ai-mcp-storage-'));

    await pg.pool.query(`
      CREATE TABLE articles (
        id bigserial PRIMARY KEY,
        author_user_id uuid,
        title text NOT NULL,
        body text NOT NULL,
        secret_notes text,
        status text NOT NULL DEFAULT 'draft'
      );

      CREATE TABLE article_comments (
        id bigserial PRIMARY KEY,
        article_id bigint NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
        body text NOT NULL
      );

      CREATE INDEX idx_article_comments_article_id
        ON article_comments (article_id);

      CREATE TABLE internal_payroll (
        id bigserial PRIMARY KEY,
        employee_email text NOT NULL,
        salary integer NOT NULL
      );
    `);

    server = await createFreebaseServer({
      env: {
        DATABASE_URL: pg.connectionString,
        BOOTSTRAP_OPEN_ACCESS: 'false',
        ENABLE_SYSTEM_TABLES: 'true',
        LOG_REQUESTS: 'false',
        JWT_SECRET: 'ai-mcp-integration-jwt-secret-32-chars-minimum',
        CURSOR_SECRET: 'ai-mcp-integration-cursor-secret-32-chars-min',
        ADMIN_EMAIL: 'admin@example.com',
        ADMIN_PASSWORD: 'AdminPassword123!',
        STORAGE_DRIVER: 'local',
        STORAGE_LOCAL_DIR: tempStorageDir,
      },
    });

    const loginRes = await request(server.app).post('/system/login').send({
      email: 'admin@example.com',
      password: 'AdminPassword123!',
    });
    expect(loginRes.status).toBe(200);
    const loginData = readBody<ApiItemResponse<LoginPayload>>(loginRes).data;
    adminAccessToken = loginData.access_token;
    adminUserId = loginData.user.id;

    // Seed articles and private payroll rows
    const pubArticleRes = await request(server.app)
      .post('/articles')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        author_user_id: adminUserId,
        title: 'Public Launch Guide',
        body: 'Published content visible to readers and triage AI.',
        secret_notes: 'TOP-SECRET-MARGIN-NOTES',
        status: 'published',
      });
    expect(pubArticleRes.status).toBe(201);
    adminPublishedArticleId =
      readBody<ApiItemResponse<{ id: string }>>(pubArticleRes).data.id;

    const commentRes = await request(server.app)
      .post('/article_comments')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        article_id: adminPublishedArticleId,
        body: 'First public comment',
      });
    expect(commentRes.status).toBe(201);

    const draftArticleRes = await request(server.app)
      .post('/articles')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        author_user_id: adminUserId,
        title: 'Unreleased Roadmap Draft',
        body: 'Admin-only unpublished draft.',
        secret_notes: 'INTERNAL-ONLY-DRAFT',
        status: 'draft',
      });
    expect(draftArticleRes.status).toBe(201);
    adminDraftArticleId =
      readBody<ApiItemResponse<{ id: string }>>(draftArticleRes).data.id;

    const payrollRes = await request(server.app)
      .post('/internal_payroll')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        employee_email: 'ceo@example.com',
        salary: 450000,
      });
    expect(payrollRes.status).toBe(201);
  });

  afterAll(async () => {
    await server.stop();
    await pg.stop();
    if (tempStorageDir) {
      await rm(tempStorageDir, { recursive: true, force: true });
    }
  });

  it('1. creates an "ai" user, assigns role + policy, mints a freebase_... token, conceals token_hash, and updates last_used_at on use', async () => {
    // Create "ai" user
    const createAiRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        email: 'triage-bot@example.com',
        kind: 'ai',
        is_admin: false,
      });
    expect(createAiRes.status).toBe(201);
    const aiUser =
      readBody<ApiItemResponse<{ id: string; kind: string }>>(createAiRes).data;
    expect(aiUser.kind).toBe('ai');
    aiUserId = aiUser.id;

    // AI users cannot sign in via password login even if someone attempts it
    const aiLoginAttempt = await request(server.app).post('/system/login').send({
      email: 'triage-bot@example.com',
      password: 'AnyPassword123!',
    });
    expect(aiLoginAttempt.status).toBe(401);

    // Direct POST /system/api_tokens rejects forged token_prefix/token_hash fields
    const directCreateAttempt = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        user_id: aiUserId,
        name: 'bypass-attempt',
        token_prefix: 'freebase_fake',
        token_hash: 'deadbeef',
      });
    expect(directCreateAttempt.status).toBe(400);
    expect(readBody<ApiErrorResponse>(directCreateAttempt).error.code).toBe(
      'BAD_REQUEST',
    );

    // Create role + read policy (excludes secret_notes on articles, hides internal_payroll)
    const roleRes = await request(server.app)
      .post('/system/roles')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        name: 'triage-ai-role',
        description: 'Read published or own articles and comments',
      });
    expect(roleRes.status).toBe(201);
    const roleId = readBody<ApiItemResponse<{ id: string }>>(roleRes).data.id;

    const readPolicyRes = await request(server.app)
      .post('/system/policies')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        name: 'triage-ai-read-policy',
        rules: [
          {
            table: 'articles',
            action: 'read',
            columns: ['id', 'author_user_id', 'title', 'body', 'status'],
            rowFilter: {
              _or: [
                { status: { _equals: 'published' } },
                { author_user_id: { _equals: '$USER_ID' } },
              ],
            },
          },
          {
            table: 'article_comments',
            action: 'read',
            columns: ['id', 'article_id', 'body'],
          },
        ],
      });
    expect(readPolicyRes.status).toBe(201);
    const readPolicyId = readBody<ApiItemResponse<{ id: string }>>(readPolicyRes).data.id;

    const attachRolePolicyRes = await request(server.app)
      .post('/system/role_policies')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ role_id: roleId, policy_id: readPolicyId });
    expect(attachRolePolicyRes.status).toBe(201);

    const assignUserRoleRes = await request(server.app)
      .post('/system/user_roles')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ user_id: aiUserId, role_id: roleId });
    expect(assignUserRoleRes.status).toBe(201);

    // Also attach a direct policy on system_user_policies allowing own draft article creation & updates
    const writePolicyRes = await request(server.app)
      .post('/system/policies')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        name: 'triage-ai-draft-writer',
        rules: [
          {
            table: 'articles',
            action: 'create',
            columns: ['author_user_id', 'title', 'body', 'status'],
            checkFilter: {
              _and: [
                { author_user_id: { _equals: '$USER_ID' } },
                { status: { _equals: 'draft' } },
              ],
            },
          },
          {
            table: 'articles',
            action: 'update',
            columns: ['title', 'body', 'status'],
            rowFilter: { author_user_id: { _equals: '$USER_ID' } },
            checkFilter: {
              _and: [
                { author_user_id: { _equals: '$USER_ID' } },
                { status: { _equals: 'draft' } },
              ],
            },
          },
        ],
      });
    expect(writePolicyRes.status).toBe(201);
    const writePolicyId =
      readBody<ApiItemResponse<{ id: string }>>(writePolicyRes).data.id;

    const assignDirectPolicyRes = await request(server.app)
      .post('/system/user_policies')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ user_id: aiUserId, policy_id: writePolicyId });
    expect(assignDirectPolicyRes.status).toBe(201);

    // Mint API token for the AI user via POST /system/api_tokens
    const mintRes = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        user_id: aiUserId,
        name: 'cursor-triage-bot',
        expires_in_seconds: 86400,
      });
    expect(mintRes.status).toBe(201);
    const minted = readBody<ApiItemResponse<MintedTokenPayload>>(mintRes).data;

    expect(minted.token.startsWith('freebase_')).toBe(true);
    expect(minted.token.length).toBeGreaterThan(32);
    expect(minted.api_token.user_id).toBe(aiUserId);
    expect(minted.api_token.name).toBe('cursor-triage-bot');
    expect(minted.api_token.token_prefix).toBe(minted.token.slice(0, 12));
    expect(minted.api_token.last_used_at).toBeNull();
    expect(minted.api_token.token_hash).toBeUndefined();

    aiApiToken = minted.token;
    aiApiTokenId = minted.api_token.id;

    // Verify GET /system/api_tokens hides token_hash and blocks explicit projection/filtering of token_hash
    const listTokensBeforeUse = await request(server.app)
      .get('/system/api_tokens')
      .set('Authorization', `Bearer ${adminAccessToken}`);
    expect(listTokensBeforeUse.status).toBe(200);
    const tokenRowsBefore = readBody<ApiListResponse>(listTokensBeforeUse).data;
    const foundBefore = tokenRowsBefore.find((r) => r.id === aiApiTokenId);
    expect(foundBefore).toBeDefined();
    expect(foundBefore?.token_hash).toBeUndefined();
    expect(foundBefore?.last_used_at).toBeNull();

    const explicitHashProjection = await request(server.app)
      .get('/system/api_tokens?select=id,name,token_hash')
      .set('Authorization', `Bearer ${adminAccessToken}`);
    expect(explicitHashProjection.status).toBe(400);
    expect(readBody<ApiErrorResponse>(explicitHashProjection).error.code).toBe(
      'UNKNOWN_COLUMN',
    );

    // Immutable columns on PATCH /system/api_tokens/:id are rejected while renaming succeeds
    const immutablePatch = await request(server.app)
      .patch(`/system/api_tokens/${aiApiTokenId}`)
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ token_prefix: 'freebase_tamper' });
    expect(immutablePatch.status).toBe(422);

    // Use the AI token once and verify last_used_at updates automatically
    const pingMcpRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({ jsonrpc: '2.0', id: 'ping-1', method: 'ping' });
    expect(pingMcpRes.status).toBe(200);
    expect(pingMcpRes.body).toEqual({
      jsonrpc: '2.0',
      id: 'ping-1',
      result: {},
    });

    const getTokenAfterUse = await request(server.app)
      .get(`/system/api_tokens/${aiApiTokenId}`)
      .set('Authorization', `Bearer ${adminAccessToken}`);
    expect(getTokenAfterUse.status).toBe(200);
    const tokenAfter =
      readBody<ApiItemResponse<{ last_used_at: string | null }>>(getTokenAfterUse).data;
    expect(typeof tokenAfter.last_used_at).toBe('string');
  });

  it('2. allows human freebase_... API tokens on REST routes while rejecting anonymous (401) and human tokens (403 FORBIDDEN) on /system/mcp', async () => {
    // Create a human user + self-service token minting & article read policy
    const createHumanRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        email: 'ci-engineer@example.com',
        password: 'HumanPassword123!',
        kind: 'human',
      });
    expect(createHumanRes.status).toBe(201);
    humanUserId = readBody<ApiItemResponse<{ id: string }>>(createHumanRes).data.id;

    const humanPolicyRes = await request(server.app)
      .post('/system/policies')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        name: 'human-script-policy',
        rules: [
          {
            table: 'articles',
            action: 'read',
            columns: ['id', 'title', 'status'],
            rowFilter: { status: { _equals: 'published' } },
          },
          {
            table: 'system_api_tokens',
            action: 'create',
            columns: ['name', 'expires_at'],
            checkFilter: { user_id: { _equals: '$USER_ID' } },
          },
        ],
      });
    expect(humanPolicyRes.status).toBe(201);
    const humanPolicyId =
      readBody<ApiItemResponse<{ id: string }>>(humanPolicyRes).data.id;

    const attachHumanPolicy = await request(server.app)
      .post('/system/user_policies')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ user_id: humanUserId, policy_id: humanPolicyId });
    expect(attachHumanPolicy.status).toBe(201);

    const humanLoginRes = await request(server.app).post('/system/login').send({
      email: 'ci-engineer@example.com',
      password: 'HumanPassword123!',
    });
    expect(humanLoginRes.status).toBe(200);
    humanAccessToken =
      readBody<ApiItemResponse<LoginPayload>>(humanLoginRes).data.access_token;

    // Human mints personal token by omitting user_id
    const humanMintRes = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${humanAccessToken}`)
      .send({ name: 'github-actions-ci' });
    expect(humanMintRes.status).toBe(201);
    humanApiToken =
      readBody<ApiItemResponse<MintedTokenPayload>>(humanMintRes).data.token;

    // Human API token works cleanly on REST GET /articles
    const restArticlesRes = await request(server.app)
      .get('/articles')
      .set('Authorization', `Bearer ${humanApiToken}`);
    expect(restArticlesRes.status).toBe(200);
    const restRows =
      readBody<ApiListResponse<{ id: string; title: string }>>(restArticlesRes).data;
    expect(restRows).toHaveLength(1);
    expect(restRows[0]?.id).toBe(adminPublishedArticleId);

    // Anonymous caller on POST /system/mcp -> 401 UNAUTHORIZED
    const anonMcpRes = await request(server.app)
      .post('/system/mcp')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(anonMcpRes.status).toBe(401);
    expect(readBody<ApiErrorResponse>(anonMcpRes).error.code).toBe('UNAUTHORIZED');

    // Human freebase_... API token on POST /system/mcp -> 403 FORBIDDEN
    const humanTokenMcpRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${humanApiToken}`)
      .send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(humanTokenMcpRes.status).toBe(403);
    expect(readBody<ApiErrorResponse>(humanTokenMcpRes).error.code).toBe('FORBIDDEN');

    // Admin human JWT on POST /system/mcp -> 403 FORBIDDEN (even human admins must use dedicated "ai" accounts)
    const adminJwtMcpRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    expect(adminJwtMcpRes.status).toBe(403);
    expect(readBody<ApiErrorResponse>(adminJwtMcpRes).error.code).toBe('FORBIDDEN');

    // Authenticated AI user on GET /system/mcp -> 405 with Allow: POST, DELETE; DELETE /system/mcp -> 204
    const aiGetMcpRes = await request(server.app)
      .get('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`);
    expect(aiGetMcpRes.status).toBe(405);
    expect(aiGetMcpRes.headers.allow).toBe('POST, DELETE');

    const aiDeleteMcpRes = await request(server.app)
      .delete('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`);
    expect(aiDeleteMcpRes.status).toBe(204);
    expect(aiDeleteMcpRes.text).toBe('');

    // When ENABLE_SYSTEM_TABLES=false, both /system/mcp and /system/api_tokens return 404 NOT_FOUND
    const disabledSystemServer = await createFreebaseServer({
      dbClient: server.dbClient,
      env: {
        DATABASE_URL: pg.connectionString,
        ENABLE_SYSTEM_TABLES: 'false',
        BOOTSTRAP_OPEN_ACCESS: 'false',
        LOG_REQUESTS: 'false',
        JWT_SECRET: 'ai-mcp-integration-jwt-secret-32-chars-minimum',
        CURSOR_SECRET: 'ai-mcp-integration-cursor-secret-32-chars-min',
      },
    });
    try {
      const disabledMcpRes = await request(disabledSystemServer.app)
        .post('/system/mcp')
        .send({ jsonrpc: '2.0', id: 1, method: 'ping' });
      expect(disabledMcpRes.status).toBe(404);

      const disabledMintRes = await request(disabledSystemServer.app)
        .post('/system/api_tokens')
        .send({ name: 'disabled-test' });
      expect(disabledMintRes.status).toBe(404);
    } finally {
      await disabledSystemServer.stop();
    }
  });

  it('3. scopes MCP initialize, tools/list, list_tables, query_records, get_record, and create_record strictly to the AI user policies and checkFilter', async () => {
    // 3a. Protocol version negotiation for both 2025-03-26 and 2024-11-05
    const init2025 = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'cursor', version: '1.0.0' },
        },
      });
    expect(init2025.status).toBe(200);
    expect(
      readBody<JsonRpcSuccessEnvelope<{ protocolVersion: string }>>(init2025).result
        .protocolVersion,
    ).toBe('2025-03-26');

    const init2024 = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 2,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'claude-desktop', version: '1.0.0' },
        },
      });
    expect(init2024.status).toBe(200);
    expect(
      readBody<JsonRpcSuccessEnvelope<{ protocolVersion: string }>>(init2024).result
        .protocolVersion,
    ).toBe('2024-11-05');

    // Notifications return 202 Accepted with empty body
    const initializedNotif = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      });
    expect(initializedNotif.status).toBe(202);
    expect(initializedNotif.text).toBe('');

    // 3b. tools/list includes only permitted tools (no delete tools, no schema builder tools)
    const toolsListRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    expect(toolsListRes.status).toBe(200);
    const listedTools =
      readBody<JsonRpcSuccessEnvelope<McpToolListingResult>>(toolsListRes).result.tools;
    const toolNames = listedTools.map((t) => t.name);

    expect(toolNames).toEqual([
      'list_tables',
      'query_records',
      'get_record',
      'create_record',
      'update_record',
      'run_batch',
    ]);
    expect(toolNames).not.toContain('delete_record');
    expect(toolNames).not.toContain('delete_records_by_filter');
    expect(toolNames).not.toContain('create_table');
    expect(toolNames).not.toContain('inspect_schema');

    // 3c. list_tables returns ONLY articles and article_comments, hiding secret_notes and internal_payroll
    const listTablesCall = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'list_tables', arguments: {} },
      });
    expect(listTablesCall.status).toBe(200);
    const parsedTables = parseToolText<{
      tables: Array<{
        name: string;
        permittedActions: string[];
        readableColumns: Array<{ name: string }>;
        writableColumns: string[];
        primaryKey: string[];
        relations: Array<{ name: string; targetTable?: string }>;
      }>;
    }>(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(listTablesCall));
    expect(parsedTables.isError).toBe(false);
    expect(parsedTables.data.tables.map((t) => t.name)).toEqual([
      'article_comments',
      'articles',
    ]);

    const articlesMeta = parsedTables.data.tables.find((t) => t.name === 'articles');
    expect(articlesMeta?.permittedActions).toEqual(['read', 'create', 'update']);
    expect(articlesMeta?.primaryKey).toEqual(['id']);
    expect(articlesMeta?.readableColumns.map((c) => c.name)).toEqual([
      'id',
      'author_user_id',
      'title',
      'body',
      'status',
    ]);
    expect(articlesMeta?.writableColumns).toEqual([
      'author_user_id',
      'title',
      'body',
      'status',
    ]);
    expect(
      articlesMeta?.relations.some((r) => r.targetTable === 'article_comments'),
    ).toBe(true);

    // 3d. query_records with nested comments and get_record conceal secret_notes, admin drafts, and internal_payroll
    const queryArticlesCall = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'query_records',
          arguments: {
            table: 'articles',
            select: ['id', 'title', 'status', 'article_comments.body'],
            sort: ['-id'],
            count: true,
          },
        },
      });
    expect(queryArticlesCall.status).toBe(200);
    const queried = parseToolText<
      ApiListResponse<{
        id: string;
        title: string;
        secret_notes?: unknown;
        article_comments: Array<{ body: string }>;
      }>
    >(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(queryArticlesCall));
    expect(queried.isError).toBe(false);
    expect(queried.data.data).toHaveLength(1);
    expect(queried.data.data[0]?.id).toBe(adminPublishedArticleId);
    expect(queried.data.data[0]?.secret_notes).toBeUndefined();
    expect(queried.data.data[0]?.article_comments).toEqual([
      { body: 'First public comment' },
    ]);
    expect(queried.data.meta?.total_count).toBe(1);
    expect(queried.data.meta?.next_cursor).toBeNull();

    // query_records with `include` (filter, sort, limit) applies nested modifiers over MCP
    const includeComment1Res = await request(server.app)
      .post('/article_comments')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        article_id: adminPublishedArticleId,
        body: 'Scoped match comment A',
      });
    expect(includeComment1Res.status).toBe(201);
    const includeComment1Id =
      readBody<ApiItemResponse<{ id: string }>>(includeComment1Res).data.id;

    const includeComment2Res = await request(server.app)
      .post('/article_comments')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        article_id: adminPublishedArticleId,
        body: 'Scoped match comment B',
      });
    expect(includeComment2Res.status).toBe(201);
    const includeComment2Id =
      readBody<ApiItemResponse<{ id: string }>>(includeComment2Res).data.id;

    try {
      const includeQueryCall = await request(server.app)
        .post('/system/mcp')
        .set('Authorization', `Bearer ${aiApiToken}`)
        .send({
          jsonrpc: '2.0',
          id: 'include-query-1',
          method: 'tools/call',
          params: {
            name: 'query_records',
            arguments: {
              table: 'articles',
              select: ['id', 'article_comments.id', 'article_comments.body'],
              include: {
                article_comments: {
                  filter: { body: { _contains: 'Scoped match' } },
                  sort: '-id',
                  limit: 1,
                },
              },
            },
          },
        });
      expect(includeQueryCall.status).toBe(200);
      const includeQueried = parseToolText<
        ApiListResponse<{
          id: string;
          article_comments: Array<{ id: string; body: string }>;
        }>
      >(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(includeQueryCall));
      expect(includeQueried.isError).toBe(false);
      expect(includeQueried.data.data).toHaveLength(1);
      expect(includeQueried.data.data[0]?.article_comments).toEqual([
        { id: includeComment2Id, body: 'Scoped match comment B' },
      ]);
    } finally {
      await request(server.app)
        .delete(`/article_comments/${includeComment1Id}`)
        .set('Authorization', `Bearer ${adminAccessToken}`);
      await request(server.app)
        .delete(`/article_comments/${includeComment2Id}`)
        .set('Authorization', `Bearer ${adminAccessToken}`);
    }

    // Legacy MCP argument `fields` on query_records is rejected with BAD_REQUEST
    const legacyFieldsQueryCall = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'legacy-fields-1',
        method: 'tools/call',
        params: {
          name: 'query_records',
          arguments: {
            table: 'articles',
            fields: ['id'],
          },
        },
      });
    expect(legacyFieldsQueryCall.status).toBe(200);
    const legacyFieldsQuery = parseToolText<ApiErrorResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(legacyFieldsQueryCall),
    );
    expect(legacyFieldsQuery.isError).toBe(true);
    expect(legacyFieldsQuery.data.error.code).toBe('BAD_REQUEST');
    expect(legacyFieldsQuery.data.error.message).toContain('select');

    // Aggregate query via query_records
    const aggregateCall = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'agg-1',
        method: 'tools/call',
        params: {
          name: 'query_records',
          arguments: {
            table: 'articles',
            aggregate: { count: ['*'] },
            groupBy: ['status'],
          },
        },
      });
    expect(aggregateCall.status).toBe(200);
    const aggParsed = parseToolText<ApiListResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(aggregateCall),
    );
    expect(aggParsed.isError).toBe(false);
    expect(aggParsed.data.data).toEqual([{ status: 'published', count: { '*': 1 } }]);

    // get_record succeeds on permitted published article, returns NOT_FOUND on admin draft & internal_payroll
    const getAllowedCall = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'get_record',
          arguments: { table: 'articles', id: adminPublishedArticleId },
        },
      });
    const getAllowed = parseToolText<
      ApiItemResponse<{ id: string; secret_notes?: unknown }>
    >(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(getAllowedCall));
    expect(getAllowed.isError).toBe(false);
    expect(getAllowed.data.data.id).toBe(adminPublishedArticleId);
    expect(getAllowed.data.data.secret_notes).toBeUndefined();

    const getHiddenDraftCall = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'get_record',
          arguments: { table: 'articles', id: adminDraftArticleId },
        },
      });
    const getHiddenDraft = parseToolText<ApiErrorResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(getHiddenDraftCall),
    );
    expect(getHiddenDraft.isError).toBe(true);
    expect(getHiddenDraft.data.error.code).toBe('NOT_FOUND');

    const queryPayrollCall = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: {
          name: 'query_records',
          arguments: { table: 'internal_payroll' },
        },
      });
    const queryPayroll = parseToolText<ApiErrorResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(queryPayrollCall),
    );
    expect(queryPayroll.isError).toBe(true);
    expect(queryPayroll.data.error.code).toBe('NOT_FOUND');

    // 3e. create_record enforces checkFilter (rolls back status="published" or wrong author_user_id)
    const createForbiddenPublished = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: {
          name: 'create_record',
          arguments: {
            table: 'articles',
            data: {
              author_user_id: aiUserId,
              title: 'Sneaky Direct Publish',
              body: 'Trying to skip draft review',
              status: 'published',
            },
          },
        },
      });
    const forbiddenPublishedResult = parseToolText<ApiErrorResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(createForbiddenPublished),
    );
    expect(forbiddenPublishedResult.isError).toBe(true);
    expect(forbiddenPublishedResult.data.error.code).toBe('VALIDATION_ERROR');

    // Valid draft owned by AI user succeeds
    const createValidDraft = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'create_record',
          arguments: {
            table: 'articles',
            data: {
              author_user_id: aiUserId,
              title: 'AI Draft Summary',
              body: 'Drafted safely under checkFilter',
              status: 'draft',
            },
          },
        },
      });
    const createdDraft = parseToolText<
      ApiItemResponse<{ id: string; author_user_id: string; status: string }>
    >(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(createValidDraft));
    expect(createdDraft.isError).toBe(false);
    expect(createdDraft.data.data.author_user_id).toBe(aiUserId);
    expect(createdDraft.data.data.status).toBe('draft');
  });

  it('4. enforces confirmDelete: true on delete_record, delete_records_by_filter, and destructive run_batch (including storageAdapter cleanup)', async () => {
    // Upload a file as admin so we can also verify storageAdapter file cleanup on MCP delete
    const uploadRes = await request(server.app)
      .post('/system/files/upload')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .set('Content-Type', 'text/plain')
      .set('X-File-Name', 'mcp-cleanup-check.txt')
      .send('temporary-file-bytes-for-mcp-delete');
    expect(uploadRes.status).toBe(201);
    const uploadedFile =
      readBody<ApiItemResponse<{ id: string; storage_key: string }>>(uploadRes).data;
    const diskFilePath = path.join(tempStorageDir, uploadedFile.storage_key);
    const statBefore = await stat(diskFilePath);
    expect(statBefore.isFile()).toBe(true);

    // Grant AI user delete permission on its own articles, comments, and system_files
    const deletePolicyRes = await request(server.app)
      .post('/system/policies')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        name: 'triage-ai-delete-policy',
        rules: [
          {
            table: 'articles',
            action: 'delete',
            columns: '*',
            rowFilter: { author_user_id: { _equals: '$USER_ID' } },
          },
          {
            table: 'article_comments',
            action: '*',
            columns: '*',
          },
          {
            table: 'system_files',
            action: 'delete',
            columns: '*',
          },
          {
            table: 'system_files',
            action: 'read',
            columns: ['id', 'original_filename'],
          },
        ],
      });
    expect(deletePolicyRes.status).toBe(201);
    const deletePolicyId =
      readBody<ApiItemResponse<{ id: string }>>(deletePolicyRes).data.id;

    const attachDeletePolicy = await request(server.app)
      .post('/system/user_policies')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ user_id: aiUserId, policy_id: deletePolicyId });
    expect(attachDeletePolicy.status).toBe(201);

    // tools/list now dynamically exposes delete_record and delete_records_by_filter with destructiveHint: true
    const toolsListRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({ jsonrpc: '2.0', id: 20, method: 'tools/list' });
    const tools =
      readBody<JsonRpcSuccessEnvelope<McpToolListingResult>>(toolsListRes).result.tools;
    const deleteRecordTool = tools.find((t) => t.name === 'delete_record');
    const deleteByFilterTool = tools.find((t) => t.name === 'delete_records_by_filter');
    expect(deleteRecordTool?.annotations?.destructiveHint).toBe(true);
    expect(deleteByFilterTool?.annotations?.destructiveHint).toBe(true);

    // 4a. delete_record without confirmDelete: true fails safely without deleting file or DB row
    const unconfirmedFileDelete = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: {
          name: 'delete_record',
          arguments: {
            table: 'system_files',
            id: uploadedFile.id,
          },
        },
      });
    const unconfirmedFileResult = parseToolText<ApiErrorResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(unconfirmedFileDelete),
    );
    expect(unconfirmedFileResult.isError).toBe(true);
    expect(unconfirmedFileResult.data.error.code).toBe('BAD_REQUEST');
    expect(unconfirmedFileResult.data.error.message).toContain('confirmDelete: true');
    expect((await stat(diskFilePath)).isFile()).toBe(true);

    // Confirming delete_record deletes the system_files row AND cleans up the file on disk
    const confirmedFileDelete = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 22,
        method: 'tools/call',
        params: {
          name: 'delete_record',
          arguments: {
            table: 'system_files',
            id: uploadedFile.id,
            confirmDelete: true,
          },
        },
      });
    const confirmedFileResult = parseToolText<ApiItemResponse<{ id: string }>>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(confirmedFileDelete),
    );
    expect(confirmedFileResult.isError).toBe(false);
    expect(confirmedFileResult.data.data.id).toBe(uploadedFile.id);
    await expect(stat(diskFilePath)).rejects.toThrow();

    // 4b. Non-destructive run_batch ($ref create) succeeds WITHOUT confirmDelete
    const batchCreateRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 23,
        method: 'tools/call',
        params: {
          name: 'run_batch',
          arguments: {
            operations: [
              {
                action: 'create',
                table: 'articles',
                data: {
                  author_user_id: aiUserId,
                  title: 'Batch Draft 1',
                  body: 'Created in step 0',
                  status: 'draft',
                },
              },
              {
                action: 'create',
                table: 'article_comments',
                data: {
                  article_id: { $ref: 'steps[0].id' },
                  body: 'Linked comment in step 1',
                },
              },
            ],
          },
        },
      });
    const batchCreated = parseToolText<ApiItemResponse<Array<{ id: string }>>>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(batchCreateRes),
    );
    expect(batchCreated.isError).toBe(false);
    expect(batchCreated.data.data).toHaveLength(2);
    const batchArticleId = batchCreated.data.data[0]?.id ?? '';
    const batchCommentId = batchCreated.data.data[1]?.id ?? '';

    // 4c. Destructive run_batch (both nested _delete: true and top-level action: "delete") requires confirmDelete: true
    const unconfirmedNestedBatch = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 24,
        method: 'tools/call',
        params: {
          name: 'run_batch',
          arguments: {
            operations: [
              {
                action: 'update',
                table: 'articles',
                id: batchArticleId,
                data: {
                  title: 'Updated With Nested Delete',
                  article_comments: [{ id: batchCommentId, _delete: true }],
                },
              },
            ],
          },
        },
      });
    const unconfirmedNestedParsed = parseToolText<ApiErrorResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(unconfirmedNestedBatch),
    );
    expect(unconfirmedNestedParsed.isError).toBe(true);
    expect(unconfirmedNestedParsed.data.error.message).toContain('confirmDelete: true');

    const unconfirmedDeleteBatch = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 25,
        method: 'tools/call',
        params: {
          name: 'run_batch',
          arguments: {
            operations: [
              {
                action: 'delete',
                table: 'article_comments',
                id: batchCommentId,
              },
            ],
          },
        },
      });
    const unconfirmedDeleteParsed = parseToolText<ApiErrorResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(unconfirmedDeleteBatch),
    );
    expect(unconfirmedDeleteParsed.isError).toBe(true);
    expect(unconfirmedDeleteParsed.data.error.code).toBe('BAD_REQUEST');

    // Succeeds when confirmDelete: true is supplied
    const confirmedDeleteBatch = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 26,
        method: 'tools/call',
        params: {
          name: 'run_batch',
          arguments: {
            confirmDelete: true,
            operations: [
              {
                action: 'delete',
                table: 'article_comments',
                id: batchCommentId,
              },
            ],
          },
        },
      });
    expect(
      parseToolText(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(confirmedDeleteBatch),
      ).isError,
    ).toBe(false);

    // 4d. delete_records_by_filter requires confirmDelete: true and respects rowFilter (leaves admin articles untouched)
    const unconfirmedFilterDelete = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 27,
        method: 'tools/call',
        params: {
          name: 'delete_records_by_filter',
          arguments: {
            table: 'articles',
            filter: { status: { _equals: 'draft' } },
          },
        },
      });
    expect(
      parseToolText(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(unconfirmedFilterDelete),
      ).isError,
    ).toBe(true);

    const confirmedFilterDelete = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 28,
        method: 'tools/call',
        params: {
          name: 'delete_records_by_filter',
          arguments: {
            table: 'articles',
            filter: { status: { _equals: 'draft' } },
            confirmDelete: true,
          },
        },
      });
    const filterDeleted = parseToolText<{
      data: Array<{ id: string }>;
      meta: { deleted_count: number };
    }>(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(confirmedFilterDelete));
    expect(filterDeleted.isError).toBe(false);
    expect(filterDeleted.data.meta.deleted_count).toBe(2);

    // Admin's unpublished draft still exists intact!
    const verifyAdminDraftRes = await request(server.app)
      .get(`/articles/${adminDraftArticleId}`)
      .set('Authorization', `Bearer ${adminAccessToken}`);
    expect(verifyAdminDraftRes.status).toBe(200);
  });

  it('5. exposes schema builder tools to an admin AI user (is_admin: true) and enforces the row-count brake on delete_table', async () => {
    const createAdminAiRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        email: 'architect-ai@example.com',
        kind: 'ai',
        is_admin: true,
      });
    expect(createAdminAiRes.status).toBe(201);
    const adminAiUserId =
      readBody<ApiItemResponse<{ id: string }>>(createAdminAiRes).data.id;

    const mintAdminAiRes = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        user_id: adminAiUserId,
        name: 'architect-ai-token',
      });
    expect(mintAdminAiRes.status).toBe(201);
    const adminAiToken =
      readBody<ApiItemResponse<MintedTokenPayload>>(mintAdminAiRes).data.token;

    // tools/list includes all 11 admin schema builder tools
    const adminToolsRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({ jsonrpc: '2.0', id: 50, method: 'tools/list' });
    expect(adminToolsRes.status).toBe(200);
    const adminToolNames = readBody<JsonRpcSuccessEnvelope<McpToolListingResult>>(
      adminToolsRes,
    ).result.tools.map((t) => t.name);

    for (const expectedSchemaTool of [
      'inspect_schema',
      'inspect_table',
      'create_table',
      'rename_table',
      'delete_table',
      'add_column',
      'update_column',
      'delete_column',
      'create_relationship',
      'update_relationship',
      'delete_relationship',
    ]) {
      expect(adminToolNames).toContain(expectedSchemaTool);
    }

    // Non-admin AI user is rejected when calling inspect_table (NOT_FOUND)
    const nonAdminInspectTableRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'non-admin-inspect-table',
        method: 'tools/call',
        params: { name: 'inspect_table', arguments: { table: 'system_users' } },
      });
    const nonAdminInspectTableParsed = parseToolText<ApiErrorResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(nonAdminInspectTableRes),
    );
    expect(nonAdminInspectTableParsed.isError).toBe(true);
    expect(nonAdminInspectTableParsed.data.error.code).toBe('NOT_FOUND');

    // Admin AI calling inspect_table on system_users sees isSystem: true on built-in columns
    const inspectSysUsersRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'admin-inspect-system-users',
        method: 'tools/call',
        params: { name: 'inspect_table', arguments: { table: 'system_users' } },
      });
    const inspectSysUsersParsed = parseToolText<
      ApiItemResponse<{
        name: string;
        isSystem: boolean;
        columns: Array<{ name: string; isSystem: boolean }>;
      }>
    >(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(inspectSysUsersRes));
    expect(inspectSysUsersParsed.isError).toBe(false);
    expect(inspectSysUsersParsed.data.data.name).toBe('system_users');
    expect(inspectSysUsersParsed.data.data.isSystem).toBe(true);
    expect(inspectSysUsersParsed.data.data.columns.every((col) => col.isSystem)).toBe(
      true,
    );

    // Admin AI adds custom column `department` on `system_users`, sees it in list_tables & inspect_table,
    // writes/reads it via update_record / get_record, hits RESERVED_COLUMN on built-in `email`, and cleans up `department`
    const addDeptFieldRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'admin-add-dept-field',
        method: 'tools/call',
        params: {
          name: 'add_column',
          arguments: {
            table: 'system_users',
            name: 'department',
            type: 'text',
            nullable: true,
          },
        },
      });
    const addDeptFieldParsed = parseToolText<
      ApiItemResponse<{ name: string; isSystem: boolean }>
    >(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(addDeptFieldRes));
    expect(addDeptFieldParsed.isError).toBe(false);
    expect(addDeptFieldParsed.data.data).toMatchObject({
      name: 'department',
      isSystem: false,
    });

    const listWithDeptRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'admin-list-with-dept',
        method: 'tools/call',
        params: { name: 'list_tables', arguments: {} },
      });
    const listWithDeptParsed = parseToolText<{
      tables: Array<{
        name: string;
        readableColumns: Array<{ name: string }>;
        writableColumns: string[];
      }>;
    }>(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(listWithDeptRes));
    expect(listWithDeptParsed.isError).toBe(false);
    const sysUsersWithDept = listWithDeptParsed.data.tables.find(
      (t) => t.name === 'system_users',
    );
    expect(sysUsersWithDept?.readableColumns.some((c) => c.name === 'department')).toBe(
      true,
    );
    expect(sysUsersWithDept?.writableColumns.includes('department')).toBe(true);

    const inspectWithDeptRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'admin-inspect-with-dept',
        method: 'tools/call',
        params: { name: 'inspect_table', arguments: { table: 'system_users' } },
      });
    const inspectWithDeptParsed = parseToolText<
      ApiItemResponse<{
        columns: Array<{ name: string; isSystem: boolean }>;
      }>
    >(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(inspectWithDeptRes));
    expect(inspectWithDeptParsed.isError).toBe(false);
    expect(
      inspectWithDeptParsed.data.data.columns.find((c) => c.name === 'department'),
    ).toMatchObject({
      name: 'department',
      isSystem: false,
    });

    const updateDeptRecordRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'admin-update-dept-record',
        method: 'tools/call',
        params: {
          name: 'update_record',
          arguments: {
            table: 'system_users',
            id: adminAiUserId,
            data: { department: 'Platform Architecture' },
          },
        },
      });
    const updateDeptRecordParsed = parseToolText<
      ApiItemResponse<{ id: string; department: string | null }>
    >(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(updateDeptRecordRes));
    expect(updateDeptRecordParsed.isError).toBe(false);
    expect(updateDeptRecordParsed.data.data.department).toBe('Platform Architecture');

    const getDeptRecordRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'admin-get-dept-record',
        method: 'tools/call',
        params: {
          name: 'get_record',
          arguments: {
            table: 'system_users',
            id: adminAiUserId,
            select: ['id', 'email', 'department'],
          },
        },
      });
    const getDeptRecordParsed = parseToolText<
      ApiItemResponse<{ id: string; department: string | null }>
    >(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(getDeptRecordRes));
    expect(getDeptRecordParsed.isError).toBe(false);
    expect(getDeptRecordParsed.data.data.department).toBe('Platform Architecture');

    const deleteReservedEmailRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'admin-delete-reserved-email',
        method: 'tools/call',
        params: {
          name: 'delete_column',
          arguments: {
            table: 'system_users',
            column: 'email',
            confirmDelete: true,
          },
        },
      });
    const deleteReservedEmailParsed = parseToolText<ApiErrorResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(deleteReservedEmailRes),
    );
    expect(deleteReservedEmailParsed.isError).toBe(true);
    expect(deleteReservedEmailParsed.data.error.code).toBe('RESERVED_COLUMN');

    const cleanupDeptFieldRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'admin-cleanup-dept-field',
        method: 'tools/call',
        params: {
          name: 'delete_column',
          arguments: {
            table: 'system_users',
            column: 'department',
            confirmDelete: true,
          },
        },
      });
    const cleanupDeptFieldParsed = parseToolText<
      ApiItemResponse<{ deleted: boolean; table: string; column: string }>
    >(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(cleanupDeptFieldRes));
    expect(cleanupDeptFieldParsed.isError).toBe(false);
    expect(cleanupDeptFieldParsed.data.data).toEqual({
      deleted: true,
      table: 'system_users',
      column: 'department',
    });

    // Even for an admin AI user, list_tables never exposes write-only columns (password_hash, token_hash)
    const adminListTablesRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'admin-list-tables',
        method: 'tools/call',
        params: { name: 'list_tables', arguments: {} },
      });
    const adminTablesParsed = parseToolText<{
      tables: Array<{
        name: string;
        readableColumns: Array<{ name: string }>;
        writableColumns: string[];
      }>;
    }>(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(adminListTablesRes));
    expect(adminTablesParsed.isError).toBe(false);
    const sysUsersEntry = adminTablesParsed.data.tables.find(
      (t) => t.name === 'system_users',
    );
    const sysTokensEntry = adminTablesParsed.data.tables.find(
      (t) => t.name === 'system_api_tokens',
    );
    expect(sysUsersEntry?.readableColumns.some((c) => c.name === 'password_hash')).toBe(
      false,
    );
    expect(sysUsersEntry?.writableColumns.includes('password_hash')).toBe(false);
    expect(sysTokensEntry?.readableColumns.some((c) => c.name === 'token_hash')).toBe(
      false,
    );
    expect(sysTokensEntry?.writableColumns.includes('token_hash')).toBe(false);

    // Create parent and child tables + relationship via MCP
    const createProjectsCall = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 51,
        method: 'tools/call',
        params: {
          name: 'create_table',
          arguments: {
            name: 'ai_projects',
            primaryKey: 'uuid',
            columns: [{ name: 'name', type: 'text', nullable: false }],
          },
        },
      });
    expect(
      parseToolText(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(createProjectsCall),
      ).isError,
    ).toBe(false);

    const createTasksCall = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 52,
        method: 'tools/call',
        params: {
          name: 'create_table',
          arguments: {
            name: 'ai_tasks',
            primaryKey: 'bigint',
            columns: [{ name: 'title', type: 'text', nullable: false }],
          },
        },
      });
    expect(
      parseToolText(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(createTasksCall))
        .isError,
    ).toBe(false);

    // Admin AI updates a custom column on `ai_tasks` via update_column and verifies updated column metadata
    const updateTaskColCall = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'admin-update-task-col',
        method: 'tools/call',
        params: {
          name: 'update_column',
          arguments: {
            table: 'ai_tasks',
            column: 'title',
            newName: 'summary',
            nullable: true,
            indexed: true,
          },
        },
      });
    const updateTaskColParsed = parseToolText<
      ApiItemResponse<{
        name: string;
        type: string;
        nullable: boolean;
        indexed: boolean;
        isSystem: boolean;
      }>
    >(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(updateTaskColCall));
    expect(updateTaskColParsed.isError).toBe(false);
    expect(updateTaskColParsed.data.data).toMatchObject({
      name: 'summary',
      type: 'text',
      nullable: true,
      indexed: true,
      isSystem: false,
    });

    const createRelCall = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 53,
        method: 'tools/call',
        params: {
          name: 'create_relationship',
          arguments: {
            kind: 'many-to-one',
            sourceTable: 'ai_tasks',
            sourceColumn: 'project_id',
            targetTable: 'ai_projects',
            onDelete: 'cascade',
          },
        },
      });
    const createdFkParsed = parseToolText<
      ApiItemResponse<{ constraintName: string; onDelete: string }>
    >(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(createRelCall));
    expect(createdFkParsed.isError).toBe(false);
    const fkConstraintName = createdFkParsed.data.data.constraintName;

    // Admin AI updates the FK's onDelete rule and a polymorphic relationship's allowedTables via update_relationship
    const updateFkToRestrictCall = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'admin-update-fk-restrict',
        method: 'tools/call',
        params: {
          name: 'update_relationship',
          arguments: {
            table: 'ai_tasks',
            constraintName: fkConstraintName,
            onDelete: 'restrict',
          },
        },
      });
    const updateFkToRestrictParsed = parseToolText<
      ApiItemResponse<{ kind: string; constraintName: string; onDelete: string }>
    >(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(updateFkToRestrictCall));
    expect(updateFkToRestrictParsed.isError).toBe(false);
    expect(updateFkToRestrictParsed.data.data).toMatchObject({
      kind: 'many-to-one',
      constraintName: fkConstraintName,
      onDelete: 'restrict',
    });

    const createPolyRelCall = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'admin-create-poly-rel',
        method: 'tools/call',
        params: {
          name: 'create_relationship',
          arguments: {
            kind: 'polymorphic',
            name: 'linked_item',
            sourceTable: 'ai_tasks',
            allowedTables: ['ai_projects'],
            nullable: true,
          },
        },
      });
    expect(
      parseToolText(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(createPolyRelCall),
      ).isError,
    ).toBe(false);

    const updatePolyRelCall = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'admin-update-poly-rel',
        method: 'tools/call',
        params: {
          name: 'update_relationship',
          arguments: {
            table: 'ai_tasks',
            constraintName: 'linked_item',
            allowedTables: ['ai_projects', 'articles'],
          },
        },
      });
    const updatePolyRelParsed = parseToolText<
      ApiItemResponse<{ kind: string; name: string; allowedTables: string[] }>
    >(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(updatePolyRelCall));
    expect(updatePolyRelParsed.isError).toBe(false);
    expect(updatePolyRelParsed.data.data).toMatchObject({
      kind: 'polymorphic',
      name: 'linked_item',
      allowedTables: ['ai_projects', 'articles'],
    });

    // Insert a row into ai_projects so the non-empty row-count brake triggers
    const insertProjectCall = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 54,
        method: 'tools/call',
        params: {
          name: 'create_record',
          arguments: {
            table: 'ai_projects',
            data: { name: 'MCP Launch Milestone' },
          },
        },
      });
    expect(
      parseToolText(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(insertProjectCall),
      ).isError,
    ).toBe(false);

    // delete_table WITHOUT confirmDelete: true hits 409 CONFLICT row-count brake!
    const unconfirmedDrop = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 55,
        method: 'tools/call',
        params: {
          name: 'delete_table',
          arguments: {
            table: 'ai_projects',
            cascade: true,
          },
        },
      });
    const unconfirmedDropParsed = parseToolText<ApiErrorResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(unconfirmedDrop),
    );
    expect(unconfirmedDropParsed.isError).toBe(true);
    expect(unconfirmedDropParsed.data.error.code).toBe('CONFLICT');
    expect(unconfirmedDropParsed.data.error.message).toContain('confirmDelete: true');

    // delete_table WITH confirmDelete: true and cascade: true drops cleanly
    const confirmedDrop = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 56,
        method: 'tools/call',
        params: {
          name: 'delete_table',
          arguments: {
            table: 'ai_projects',
            confirmDelete: true,
            cascade: true,
          },
        },
      });
    expect(
      parseToolText(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(confirmedDrop))
        .isError,
    ).toBe(false);

    const dropTasks = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${adminAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 57,
        method: 'tools/call',
        params: {
          name: 'delete_table',
          arguments: {
            table: 'ai_tasks',
          },
        },
      });
    expect(
      parseToolText(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(dropTasks))
        .isError,
    ).toBe(false);
  });

  it('6. pipes freebase-mcp (createMcpStdioBridge) end-to-end against a live http.createServer(server.app) /system/mcp endpoint', async () => {
    const liveHttpServer = http.createServer(server.app);
    await new Promise<void>((resolve) => {
      liveHttpServer.listen(0, '127.0.0.1', () => {
        resolve();
      });
    });

    try {
      const address = liveHttpServer.address();
      if (address === null || typeof address === 'string') {
        throw new Error('Expected TCP AddressInfo for live HTTP server');
      }
      const tcpAddress: AddressInfo = address;
      const liveBaseUrl = `http://127.0.0.1:${tcpAddress.port}`;

      const input = new PassThrough();
      const output = new PassThrough();
      const errorOutput = new PassThrough();

      const stdoutPromise = collectStream(output);
      const stderrPromise = collectStream(errorOutput);

      const bridge = createMcpStdioBridge({
        freebaseUrl: liveBaseUrl,
        apiToken: aiApiToken,
        input,
        output,
        errorOutput,
      });

      const stdioMessages = [
        JSON.stringify({
          jsonrpc: '2.0',
          id: 'stdio-init',
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'cursor-stdio-e2e', version: '1.0.0' },
          },
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 'stdio-tools',
          method: 'tools/list',
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 'stdio-query',
          method: 'tools/call',
          params: {
            name: 'query_records',
            arguments: {
              table: 'articles',
              select: ['id', 'title'],
            },
          },
        }),
        JSON.stringify([
          { jsonrpc: '2.0', method: 'notifications/cancelled' },
          { jsonrpc: '2.0', id: 'stdio-batch-ping', method: 'ping' },
        ]),
      ];

      input.write(`${stdioMessages.join('\n')}\n`);
      input.end();

      await bridge.waitUntilClosed;
      output.end();
      errorOutput.end();

      const rawStdout = await stdoutPromise;
      const rawStderr = await stderrPromise;
      expect(rawStderr).toBe('');

      const lines = rawStdout.trim().split('\n');
      expect(lines).toHaveLength(4);

      const initEnvelope = JSON.parse(lines[0] ?? '{}') as JsonRpcSuccessEnvelope<{
        protocolVersion: string;
      }>;
      expect(initEnvelope.id).toBe('stdio-init');
      expect(initEnvelope.result.protocolVersion).toBe('2025-03-26');

      const toolsEnvelope = JSON.parse(
        lines[1] ?? '{}',
      ) as JsonRpcSuccessEnvelope<McpToolListingResult>;
      expect(toolsEnvelope.id).toBe('stdio-tools');
      expect(toolsEnvelope.result.tools.some((t) => t.name === 'query_records')).toBe(
        true,
      );

      const queryEnvelope = JSON.parse(
        lines[2] ?? '{}',
      ) as JsonRpcEnvelope<McpToolCallEnvelopeResult>;
      const queryParsed =
        parseToolText<ApiListResponse<{ id: string; title: string }>>(queryEnvelope);
      expect(queryParsed.isError).toBe(false);
      expect(queryParsed.data.data).toEqual([
        { id: adminPublishedArticleId, title: 'Public Launch Guide' },
      ]);

      const batchEnvelope = JSON.parse(lines[3] ?? '[]') as Array<JsonRpcSuccessEnvelope>;
      expect(batchEnvelope).toEqual([
        { jsonrpc: '2.0', id: 'stdio-batch-ping', result: {} },
      ]);
    } finally {
      await new Promise<void>((resolve, reject) => {
        liveHttpServer.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });
    }
  });

  it('7. immediately blocks /system/mcp and REST calls (401 UNAUTHORIZED) when a token expires, the AI user is suspended, or the token is revoked', async () => {
    // 7a. Expiring token via expires_in_seconds: 1
    const shortTtlMintRes = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        user_id: aiUserId,
        name: 'ephemeral-1s-token',
        expires_in_seconds: 1,
      });
    expect(shortTtlMintRes.status).toBe(201);
    const shortTtlToken =
      readBody<ApiItemResponse<MintedTokenPayload>>(shortTtlMintRes).data.token;

    // Works before expiry
    const beforeExpiryRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${shortTtlToken}`)
      .send({ jsonrpc: '2.0', id: 70, method: 'ping' });
    expect(beforeExpiryRes.status).toBe(200);

    await waitMs(1_200);

    // Fails immediately after expiry on both MCP and REST
    const afterExpiryMcp = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${shortTtlToken}`)
      .send({ jsonrpc: '2.0', id: 71, method: 'ping' });
    expect(afterExpiryMcp.status).toBe(401);
    expect(readBody<ApiErrorResponse>(afterExpiryMcp).error.code).toBe('UNAUTHORIZED');

    const afterExpiryRest = await request(server.app)
      .get('/articles')
      .set('Authorization', `Bearer ${shortTtlToken}`);
    expect(afterExpiryRest.status).toBe(401);

    // 7b. Suspending the AI user immediately cuts off its active token
    const suspendAiRes = await request(server.app)
      .patch(`/system/users/${aiUserId}`)
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ status: 'suspended' });
    expect(suspendAiRes.status).toBe(200);

    const suspendedMcpRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({ jsonrpc: '2.0', id: 72, method: 'tools/list' });
    expect(suspendedMcpRes.status).toBe(401);
    expect(readBody<ApiErrorResponse>(suspendedMcpRes).error.code).toBe('UNAUTHORIZED');

    const suspendedRestRes = await request(server.app)
      .get('/articles')
      .set('Authorization', `Bearer ${aiApiToken}`);
    expect(suspendedRestRes.status).toBe(401);

    // Reactivate AI user, verify access works again, then permanently revoke token via DELETE /system/api_tokens/:id
    const reactivateAiRes = await request(server.app)
      .patch(`/system/users/${aiUserId}`)
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ status: 'active' });
    expect(reactivateAiRes.status).toBe(200);

    const restoredMcpRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({ jsonrpc: '2.0', id: 73, method: 'ping' });
    expect(restoredMcpRes.status).toBe(200);

    const revokeRes = await request(server.app)
      .delete(`/system/api_tokens/${aiApiTokenId}`)
      .set('Authorization', `Bearer ${adminAccessToken}`);
    expect(revokeRes.status).toBe(200);

    const revokedMcpRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${aiApiToken}`)
      .send({ jsonrpc: '2.0', id: 74, method: 'tools/list' });
    expect(revokedMcpRes.status).toBe(401);
    expect(readBody<ApiErrorResponse>(revokedMcpRes).error.code).toBe('UNAUTHORIZED');

    const revokedRestRes = await request(server.app)
      .get('/articles')
      .set('Authorization', `Bearer ${aiApiToken}`);
    expect(revokedRestRes.status).toBe(401);
  });

  it('8. blocks privilege escalation on POST /system/api_tokens (user_id spoofing) and system_users (is_admin, kind, and admin-row mutations), and enforces immutable/ISO expires_at rules on system_api_tokens', async () => {
    // Create a non-admin user granted broad system_api_tokens + system_users policies WITHOUT checkFilter/rowFilter
    const createSubAdminRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        email: 'moderator@example.com',
        password: 'ModeratorPassword123!',
        kind: 'human',
        is_admin: false,
      });
    expect(createSubAdminRes.status).toBe(201);
    const moderatorId =
      readBody<ApiItemResponse<{ id: string }>>(createSubAdminRes).data.id;

    const permissiveSysPolicyRes = await request(server.app)
      .post('/system/policies')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        name: 'overly-permissive-moderator-policy',
        rules: [
          {
            table: 'system_api_tokens',
            action: '*',
            columns: '*',
          },
          {
            table: 'system_users',
            action: '*',
            columns: '*',
          },
        ],
      });
    expect(permissiveSysPolicyRes.status).toBe(201);
    const permissivePolicyId =
      readBody<ApiItemResponse<{ id: string }>>(permissiveSysPolicyRes).data.id;

    const attachModPolicyRes = await request(server.app)
      .post('/system/user_policies')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ user_id: moderatorId, policy_id: permissivePolicyId });
    expect(attachModPolicyRes.status).toBe(201);

    const modLoginRes = await request(server.app).post('/system/login').send({
      email: 'moderator@example.com',
      password: 'ModeratorPassword123!',
    });
    expect(modLoginRes.status).toBe(200);
    const modJwt = readBody<ApiItemResponse<LoginPayload>>(modLoginRes).data.access_token;

    // 8a. Non-admin CANNOT mint an API token for adminUserId or another user -> 403 FORBIDDEN!
    const spoofAdminMintRes = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${modJwt}`)
      .send({
        user_id: adminUserId,
        name: 'spoof-admin-escalation-attempt',
      });
    expect(spoofAdminMintRes.status).toBe(403);
    expect(readBody<ApiErrorResponse>(spoofAdminMintRes).error.code).toBe('FORBIDDEN');

    const spoofNonexistentUserMintRes = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${modJwt}`)
      .send({
        user_id: '00000000-0000-0000-0000-000000009999',
        name: 'uuid-probe-attempt',
      });
    // Returns identical 403 FORBIDDEN before DB lookup (no UUID existence oracle!)
    expect(spoofNonexistentUserMintRes.status).toBe(403);

    // Passing own user_id succeeds cleanly (including for humanUserId whose policy only lists ['name', 'expires_at'])
    const selfExplicitMintRes = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${humanAccessToken}`)
      .send({
        user_id: humanUserId,
        name: 'explicit-self-id-token',
      });
    expect(selfExplicitMintRes.status).toBe(201);
    const selfMintedTokenId =
      readBody<ApiItemResponse<MintedTokenPayload>>(selfExplicitMintRes).data.api_token
        .id;

    // 8b. Non-admin CANNOT escalate is_admin or kind via POST /system/users or PATCH /system/users/:id
    const escalateCreateAdminRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${modJwt}`)
      .send({
        email: 'rogue-admin@example.com',
        password: 'RoguePassword123!',
        is_admin: true,
      });
    expect(escalateCreateAdminRes.status).toBe(403);
    expect(readBody<ApiErrorResponse>(escalateCreateAdminRes).error.code).toBe(
      'FORBIDDEN',
    );

    const escalateCreateAiRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${modJwt}`)
      .send({
        email: 'rogue-bot@example.com',
        kind: 'ai',
      });
    expect(escalateCreateAiRes.status).toBe(403);
    expect(readBody<ApiErrorResponse>(escalateCreateAiRes).error.code).toBe('FORBIDDEN');

    const escalateSelfAdminRes = await request(server.app)
      .patch(`/system/users/${moderatorId}`)
      .set('Authorization', `Bearer ${modJwt}`)
      .send({ is_admin: true });
    expect(escalateSelfAdminRes.status).toBe(403);

    const escalateSelfAiRes = await request(server.app)
      .patch(`/system/users/${moderatorId}`)
      .set('Authorization', `Bearer ${modJwt}`)
      .send({ kind: 'ai' });
    expect(escalateSelfAiRes.status).toBe(403);

    // Non-admin CANNOT hijack or delete an existing admin user row (concealed as 404 NOT_FOUND!)
    const hijackAdminPasswordRes = await request(server.app)
      .patch(`/system/users/${adminUserId}`)
      .set('Authorization', `Bearer ${modJwt}`)
      .send({ password: 'TakeoverAdminPassword123!' });
    expect(hijackAdminPasswordRes.status).toBe(404);

    const deleteAdminUserRes = await request(server.app)
      .delete(`/system/users/${adminUserId}`)
      .set('Authorization', `Bearer ${modJwt}`);
    expect(deleteAdminUserRes.status).toBe(404);

    // 8c. Immutable columns, ISO-8601 expires_at validation, and nested-create block on system_api_tokens
    for (const immutableBody of [
      { id: '00000000-0000-0000-0000-000000000111' },
      { user_id: adminUserId },
      { token_prefix: 'freebase_spoofed' },
      { token_hash: 'deadbeef' },
      { last_used_at: '2027-01-01T00:00:00.000Z' },
      { created_at: '2027-01-01T00:00:00.000Z' },
    ]) {
      const patchImmutableRes = await request(server.app)
        .patch(`/system/api_tokens/${selfMintedTokenId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send(immutableBody);
      expect(patchImmutableRes.status).toBe(422);
    }

    for (const badExpiresAt of ['not-a-timestamp', 'foo 2099', 'infinity', 12345]) {
      const badExpiresPatchRes = await request(server.app)
        .patch(`/system/api_tokens/${selfMintedTokenId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ expires_at: badExpiresAt });
      expect(badExpiresPatchRes.status).toBe(422);
    }

    const badMintLooseDateRes = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        user_id: aiUserId,
        name: 'bad-v8-date',
        expires_at: 'foo 2099',
      });
    expect(badMintLooseDateRes.status).toBe(400);

    const validExpiresPatchRes = await request(server.app)
      .patch(`/system/api_tokens/${selfMintedTokenId}`)
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ name: 'renamed-ci-token', expires_at: '2028-06-01T00:00:00.000Z' });
    expect(validExpiresPatchRes.status).toBe(200);
    expect(
      readBody<ApiItemResponse<{ name: string; expires_at: string }>>(
        validExpiresPatchRes,
      ).data,
    ).toMatchObject({
      name: 'renamed-ci-token',
      expires_at: '2028-06-01T00:00:00.000Z',
    });

    // Batch direct create and nested O2M create on system_api_tokens are both blocked (400 BAD_REQUEST)
    const batchCreateTokenRes = await request(server.app)
      .post('/system/batch')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        operations: [
          {
            action: 'create',
            table: 'system_api_tokens',
            data: {
              user_id: aiUserId,
              name: 'batch-bypass',
              token_prefix: 'freebase_fake',
              token_hash: 'fakehash',
            },
          },
        ],
      });
    expect(batchCreateTokenRes.status).toBe(400);

    const nestedCreateTokenRes = await request(server.app)
      .patch(`/system/users/${aiUserId}`)
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        system_api_tokens: {
          create: [
            {
              name: 'nested-bypass',
              token_prefix: 'freebase_fake',
              token_hash: 'fakehash',
            },
          ],
        },
      });
    expect(nestedCreateTokenRes.status).toBe(400);
  });

  it('9. enforces confirmDelete: true on nested deletes in update_record/create_record (including M2O update wrappers), conceals secret relations in list_tables, caps MCP batches at 50, and throttles last_used_at writes under concurrent load', async () => {
    // Mint a fresh token for aiUserId
    const freshMintRes = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        user_id: aiUserId,
        name: 'hardened-ai-token',
      });
    expect(freshMintRes.status).toBe(201);
    const freshMinted = readBody<ApiItemResponse<MintedTokenPayload>>(freshMintRes).data;
    const freshToken = freshMinted.token;
    const freshTokenId = freshMinted.api_token.id;

    // 9a. 20 concurrent requests with a brand-new token succeed with zero row-lock contention
    const concurrentBurst = await Promise.all(
      Array.from({ length: 20 }, (_, idx) =>
        request(server.app)
          .post('/system/mcp')
          .set('Authorization', `Bearer ${freshToken}`)
          .send({ jsonrpc: '2.0', id: `burst-${idx}`, method: 'ping' }),
      ),
    );
    for (const res of concurrentBurst) {
      expect(res.status).toBe(200);
    }

    const tokenState1 = await pg.pool.query<{
      xmin: string;
      last_used_at: string | null;
    }>(
      `SELECT xmin::text AS xmin, last_used_at FROM system_api_tokens WHERE id = $1::uuid`,
      [freshTokenId],
    );
    const firstXmin = tokenState1.rows[0]?.xmin;
    const firstLastUsed = tokenState1.rows[0]?.last_used_at;
    expect(typeof firstLastUsed).toBe('string');

    // Immediate subsequent requests within 60s perform ZERO heap/WAL updates (xmin stays identical!)
    const immediateFollowUp = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${freshToken}`)
      .send({ jsonrpc: '2.0', id: 'no-wal-churn', method: 'ping' });
    expect(immediateFollowUp.status).toBe(200);

    const tokenState2 = await pg.pool.query<{
      xmin: string;
      last_used_at: string | null;
    }>(
      `SELECT xmin::text AS xmin, last_used_at FROM system_api_tokens WHERE id = $1::uuid`,
      [freshTokenId],
    );
    expect(tokenState2.rows[0]?.xmin).toBe(firstXmin);
    expect(tokenState2.rows[0]?.last_used_at).toBe(firstLastUsed);

    // Backdating last_used_at past 60s causes the next request to refresh last_used_at cleanly
    await pg.pool.query(
      `UPDATE system_api_tokens SET last_used_at = now() - interval '65 seconds' WHERE id = $1::uuid`,
      [freshTokenId],
    );
    const staleRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${freshToken}`)
      .send({ jsonrpc: '2.0', id: 'refresh-last-used', method: 'ping' });
    expect(staleRes.status).toBe(200);

    const tokenState3 = await pg.pool.query<{ last_used_at: string | null }>(
      `SELECT last_used_at FROM system_api_tokens WHERE id = $1::uuid`,
      [freshTokenId],
    );
    expect(Date.parse(tokenState3.rows[0]?.last_used_at ?? '')).toBeGreaterThan(
      Date.now() - 10_000,
    );

    // 9b. JSON-RPC 2.0 batch limits ([], > 50 items) and explicit id: null vs notification
    const emptyBatchRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${freshToken}`)
      .send([]);
    expect(emptyBatchRes.status).toBe(400);
    expect(readBody<JsonRpcErrorEnvelope>(emptyBatchRes).error.code).toBe(-32600);

    const oversizedBatch = Array.from({ length: MAX_MCP_BATCH_SIZE + 1 }, (_, i) => ({
      jsonrpc: '2.0',
      id: i + 1,
      method: 'ping',
    }));
    const oversizedBatchRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${freshToken}`)
      .send(oversizedBatch);
    expect(oversizedBatchRes.status).toBe(400);
    expect(readBody<JsonRpcErrorEnvelope>(oversizedBatchRes).error.code).toBe(-32600);

    const explicitNullIdRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${freshToken}`)
      .send({ jsonrpc: '2.0', id: null, method: 'ping' });
    expect(explicitNullIdRes.status).toBe(200);
    expect(explicitNullIdRes.body).toEqual({
      jsonrpc: '2.0',
      id: null,
      result: {},
    });

    // 9c. Nested deletes inside update_record (O2M _delete: true, O2M { delete: [...] }, and M2O { update: ... } wrapper) require confirmDelete: true
    const createArticleRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${freshToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'nested-seed-1',
        method: 'tools/call',
        params: {
          name: 'create_record',
          arguments: {
            table: 'articles',
            data: {
              author_user_id: aiUserId,
              title: 'Nested Brake Article',
              body: 'Testing nested delete brake',
              status: 'draft',
              article_comments: [{ body: 'Child 1' }, { body: 'Child 2' }],
            },
          },
        },
      });
    const seededArticle = parseToolText<
      ApiItemResponse<{ id: string; article_comments: Array<{ id: string }> }>
    >(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(createArticleRes));
    expect(seededArticle.isError).toBe(false);
    const parentArticleId = seededArticle.data.data.id;
    const child1Id = seededArticle.data.data.article_comments[0]?.id ?? '';
    const child2Id = seededArticle.data.data.article_comments[1]?.id ?? '';

    // O2M [{ id, _delete: true }] on update_record without confirmDelete -> blocked!
    const unconfirmedO2MArrayDel = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${freshToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'nested-del-1',
        method: 'tools/call',
        params: {
          name: 'update_record',
          arguments: {
            table: 'articles',
            id: parentArticleId,
            data: {
              article_comments: [{ id: child1Id, _delete: true }],
            },
          },
        },
      });
    const unconfirmedO2MArrayParsed = parseToolText<ApiErrorResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(unconfirmedO2MArrayDel),
    );
    expect(unconfirmedO2MArrayParsed.isError).toBe(true);
    expect(unconfirmedO2MArrayParsed.data.error.code).toBe('BAD_REQUEST');
    expect(unconfirmedO2MArrayParsed.data.error.message).toContain('confirmDelete: true');

    // O2M { delete: [id] } on update_record without confirmDelete -> blocked!
    const unconfirmedO2MObjDel = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${freshToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'nested-del-2',
        method: 'tools/call',
        params: {
          name: 'update_record',
          arguments: {
            table: 'articles',
            id: parentArticleId,
            data: {
              article_comments: { delete: [child1Id] },
            },
          },
        },
      });
    expect(
      parseToolText<ApiErrorResponse>(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(unconfirmedO2MObjDel),
      ).isError,
    ).toBe(true);

    // M2O { update: { id, article_comments: [{ id, _delete: true }] } } wrapper without confirmDelete -> blocked!
    const unconfirmedM2OWrapperDel = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${freshToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'nested-del-3',
        method: 'tools/call',
        params: {
          name: 'update_record',
          arguments: {
            table: 'article_comments',
            id: child2Id,
            data: {
              article: {
                update: {
                  id: parentArticleId,
                  article_comments: [{ id: child1Id, _delete: true }],
                },
              },
            },
          },
        },
      });
    const unconfirmedM2OWrapperParsed = parseToolText<ApiErrorResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(unconfirmedM2OWrapperDel),
    );
    expect(unconfirmedM2OWrapperParsed.isError).toBe(true);
    expect(unconfirmedM2OWrapperParsed.data.error.code).toBe('BAD_REQUEST');
    expect(unconfirmedM2OWrapperParsed.data.error.message).toContain(
      'confirmDelete: true',
    );

    // Succeeds when confirmDelete: true is passed on update_record!
    const confirmedNestedUpdate = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${freshToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'nested-del-ok',
        method: 'tools/call',
        params: {
          name: 'update_record',
          arguments: {
            table: 'articles',
            id: parentArticleId,
            confirmDelete: true,
            data: {
              article_comments: { delete: [child1Id] },
            },
          },
        },
      });
    expect(
      parseToolText(
        readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(confirmedNestedUpdate),
      ).isError,
    ).toBe(false);

    // Probing secret table internal_payroll via run_batch without confirmDelete returns NOT_FOUND (identical to nonexistent table!)
    const secretBatchProbe = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${freshToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'secret-batch-probe',
        method: 'tools/call',
        params: {
          name: 'run_batch',
          arguments: {
            operations: [
              {
                action: 'update',
                table: 'internal_payroll',
                id: '1',
                data: { unknown_rel: [{ id: '1', _delete: true }] },
              },
            ],
          },
        },
      });
    const secretProbeParsed = parseToolText<ApiErrorResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(secretBatchProbe),
    );
    expect(secretProbeParsed.isError).toBe(true);
    expect(secretProbeParsed.data.error.code).toBe('NOT_FOUND');

    // 9d. list_tables relation & column concealment (M2O to secret table + polymorphic allowedTables filtering)
    const addSecretFkRes = await request(server.app)
      .post('/system/schema/relationships')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        kind: 'many-to-one',
        sourceTable: 'articles',
        sourceColumn: 'payroll_ref_id',
        targetTable: 'internal_payroll',
        nullable: true,
      });
    expect(addSecretFkRes.status).toBe(201);

    const addPolyRelRes = await request(server.app)
      .post('/system/schema/relationships')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        kind: 'polymorphic',
        name: 'subject',
        sourceTable: 'article_comments',
        allowedTables: ['articles', 'internal_payroll'],
        nullable: true,
      });
    expect(addPolyRelRes.status).toBe(201);

    const listTablesConcealedRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${freshToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'concealed-relations-check',
        method: 'tools/call',
        params: { name: 'list_tables', arguments: {} },
      });
    const concealedTables = parseToolText<{
      tables: Array<{
        name: string;
        relations: Array<{
          kind: string;
          name: string;
          targetTable?: string;
          allowedTables?: string[];
        }>;
      }>;
    }>(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(listTablesConcealedRes));
    expect(concealedTables.isError).toBe(false);

    // Secret table internal_payroll is NEVER mentioned anywhere in list_tables output!
    expect(JSON.stringify(concealedTables.data)).not.toContain('internal_payroll');

    const commentsEntry = concealedTables.data.tables.find(
      (t) => t.name === 'article_comments',
    );
    const subjectRel = commentsEntry?.relations.find((r) => r.name === 'subject');
    expect(subjectRel?.allowedTables).toEqual(['articles']);

    // Also add a polymorphic relation on articles where keyColumn (linked_id) is concealed -> omitted from relations
    const addPartialPolyRes = await request(server.app)
      .post('/system/schema/relationships')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        kind: 'polymorphic',
        name: 'linked',
        sourceTable: 'articles',
        allowedTables: ['article_comments'],
        nullable: true,
      });
    expect(addPartialPolyRes.status).toBe(201);

    const listAfterPartialPoly = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${freshToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'concealed-poly-key-check',
        method: 'tools/call',
        params: { name: 'list_tables', arguments: {} },
      });
    const afterPartialPolyParsed = parseToolText<{
      tables: Array<{
        name: string;
        relations: Array<{ name: string }>;
      }>;
    }>(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(listAfterPartialPoly));
    const articlesEntryAfter = afterPartialPolyParsed.data.tables.find(
      (t) => t.name === 'articles',
    );
    expect(articlesEntryAfter?.relations.some((r) => r.name === 'linked')).toBe(false);
  });

  it('10. verifies CORS preflight/exposed headers, freebase_... OpenAPI scoping, password change/reset session vs API token lifecycle, BOOTSTRAP_OPEN_ACCESS guardrails, schema-manager system_api_tokens blocks, and MCP system_files/system_api_tokens accuracy', async () => {
    // 10a. CORS preflight & exposed headers for MCP Streamable HTTP + File Storage
    const preflightRes = await request(server.app)
      .options('/system/mcp')
      .set('Origin', 'https://cursor-web.example.com')
      .set('Access-Control-Request-Method', 'POST')
      .set(
        'Access-Control-Request-Headers',
        'authorization, content-type, mcp-session-id, mcp-protocol-version, x-file-name, x-file-title, x-file-metadata, x-request-id, range, if-none-match',
      );
    expect(preflightRes.status).toBe(204);
    const allowHeaders = (
      preflightRes.headers['access-control-allow-headers'] ?? ''
    ).toLowerCase();
    for (const expectedHeader of [
      'authorization',
      'content-type',
      'accept',
      'x-request-id',
      'mcp-session-id',
      'mcp-protocol-version',
      'x-file-name',
      'x-file-title',
      'x-file-metadata',
      'range',
      'if-none-match',
    ]) {
      expect(allowHeaders).toContain(expectedHeader);
    }

    // Mint an active AI token for cross-feature checks
    const crossAiMintRes = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        user_id: aiUserId,
        name: 'cross-feature-ai-token',
      });
    expect(crossAiMintRes.status).toBe(201);
    const crossAiToken =
      readBody<ApiItemResponse<MintedTokenPayload>>(crossAiMintRes).data.token;

    // Streamable HTTP POST /system/mcp with Accept: application/json, text/event-stream + MCP headers + CORS Origin
    const streamableHttpRes = await request(server.app)
      .post('/system/mcp')
      .set('Origin', 'https://cursor-web.example.com')
      .set('Accept', 'application/json, text/event-stream')
      .set('Mcp-Session-Id', 'cursor-session-abc')
      .set('MCP-Protocol-Version', '2025-03-26')
      .set('Authorization', `Bearer ${crossAiToken}`)
      .send({ jsonrpc: '2.0', id: 'cors-mcp-1', method: 'ping' });
    expect(streamableHttpRes.status).toBe(200);
    expect(streamableHttpRes.headers['content-type']).toContain('application/json');
    const exposeHeaders = (
      streamableHttpRes.headers['access-control-expose-headers'] ?? ''
    ).toLowerCase();
    for (const expectedExposed of [
      'etag',
      'content-range',
      'accept-ranges',
      'content-disposition',
      'x-request-id',
      'mcp-session-id',
    ]) {
      expect(exposeHeaders).toContain(expectedExposed);
    }

    // 10b. GET /system/openapi.json works cleanly with both human and AI freebase_... API tokens
    const humanOpenApiRes = await request(server.app)
      .get('/system/openapi.json')
      .set('Authorization', `Bearer ${humanApiToken}`);
    expect(humanOpenApiRes.status).toBe(200);
    const humanOpenApi = readBody<{
      paths: Record<string, unknown>;
      components: {
        schemas: Record<string, { properties?: Record<string, unknown> }>;
      };
    }>(humanOpenApiRes);
    expect(humanOpenApi.paths['/articles']).toBeDefined();
    expect(humanOpenApi.paths['/system/api_tokens']).toBeDefined();
    expect(humanOpenApi.paths['/internal_payroll']).toBeUndefined();
    expect(humanOpenApi.paths['/system/mcp']).toBeUndefined();
    expect(
      humanOpenApi.components.schemas.SystemApiTokensRow?.properties?.token_hash,
    ).toBeUndefined();

    const aiOpenApiRes = await request(server.app)
      .get('/system/openapi.json')
      .set('Authorization', `Bearer ${crossAiToken}`);
    expect(aiOpenApiRes.status).toBe(200);
    const aiOpenApi = readBody<{
      paths: Record<string, unknown>;
      components: {
        schemas: Record<string, { properties?: Record<string, unknown> }>;
      };
    }>(aiOpenApiRes);
    expect(aiOpenApi.paths['/system/mcp']).toBeDefined();
    expect(aiOpenApi.paths['/articles']).toBeDefined();
    expect(aiOpenApi.paths['/internal_payroll']).toBeUndefined();
    expect(aiOpenApi.paths['/system/schema']).toBeUndefined();
    expect(
      aiOpenApi.components.schemas.ArticlesRow?.properties?.secret_notes,
    ).toBeUndefined();

    // 10c. Password change (PATCH /system/users/:id) and password reset clear system_sessions while keeping freebase_... API tokens active
    const beforeLoginRes = await request(server.app).post('/system/login').send({
      email: 'ci-engineer@example.com',
      password: 'HumanPassword123!',
    });
    expect(beforeLoginRes.status).toBe(200);
    const sessionRefresh1 =
      readBody<ApiItemResponse<LoginPayload>>(beforeLoginRes).data.refresh_token;

    const patchPasswordRes = await request(server.app)
      .patch(`/system/users/${humanUserId}`)
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ password: 'RotatedHumanPassword456!' });
    expect(patchPasswordRes.status).toBe(200);

    // Refresh session is revoked immediately, while humanApiToken stays valid like a PAT
    const revokedRefresh1 = await request(server.app)
      .post('/system/refresh')
      .send({ refresh_token: sessionRefresh1 });
    expect(revokedRefresh1.status).toBe(401);

    const patStillWorksAfterPatch = await request(server.app)
      .get('/articles')
      .set('Authorization', `Bearer ${humanApiToken}`);
    expect(patStillWorksAfterPatch.status).toBe(200);

    // Log in with new password, then run password-reset confirm and verify the same guarantee
    const secondLoginRes = await request(server.app).post('/system/login').send({
      email: 'ci-engineer@example.com',
      password: 'RotatedHumanPassword456!',
    });
    expect(secondLoginRes.status).toBe(200);
    const sessionRefresh2 =
      readBody<ApiItemResponse<LoginPayload>>(secondLoginRes).data.refresh_token;

    const resetReqRes = await request(server.app)
      .post('/system/password_reset/request')
      .send({ email: 'ci-engineer@example.com' });
    expect(resetReqRes.status).toBe(200);

    const latestMail = server.mailer.sentMessages.at(-1);
    const tokenMatch = latestMail ? /[?&]token=([^&\s]+)/.exec(latestMail.text) : null;
    const rawResetToken = tokenMatch?.[1] ? decodeURIComponent(tokenMatch[1]) : '';
    expect(rawResetToken.length).toBeGreaterThan(10);

    const confirmResetRes = await request(server.app)
      .post('/system/password_reset/confirm')
      .send({
        token: rawResetToken,
        new_password: 'FinalHumanPassword789!',
      });
    expect(confirmResetRes.status).toBe(200);

    const revokedRefresh2 = await request(server.app)
      .post('/system/refresh')
      .send({ refresh_token: sessionRefresh2 });
    expect(revokedRefresh2.status).toBe(401);

    const patStillWorksAfterReset = await request(server.app)
      .get('/articles')
      .set('Authorization', `Bearer ${humanApiToken}`);
    expect(patStillWorksAfterReset.status).toBe(200);

    // 10d. BOOTSTRAP_OPEN_ACCESS=true with ENABLE_SYSTEM_TABLES=false vs ENABLE_SYSTEM_TABLES=true
    const openNoSysServer = await createFreebaseServer({
      dbClient: server.dbClient,
      env: {
        DATABASE_URL: pg.connectionString,
        BOOTSTRAP_OPEN_ACCESS: 'true',
        ENABLE_SYSTEM_TABLES: 'false',
        LOG_REQUESTS: 'false',
        JWT_SECRET: 'ai-mcp-integration-jwt-secret-32-chars-minimum',
        CURSOR_SECRET: 'ai-mcp-integration-cursor-secret-32-chars-min',
      },
    });
    try {
      const mintDisabledRes = await request(openNoSysServer.app)
        .post('/system/api_tokens')
        .send({ name: 'open-no-sys-token' });
      expect(mintDisabledRes.status).toBe(404);

      // Even via POST /system/batch, pre-existing system_* tables stay strictly denied when ENABLE_SYSTEM_TABLES=false
      const batchSysUsersBypassRes = await request(openNoSysServer.app)
        .post('/system/batch')
        .send({
          operations: [
            {
              action: 'create',
              table: 'system_users',
              data: { email: 'bypass@example.com', is_admin: true },
            },
          ],
        });
      expect(batchSysUsersBypassRes.status).toBe(404);
    } finally {
      await openNoSysServer.stop();
    }

    const openWithSysServer = await createFreebaseServer({
      dbClient: server.dbClient,
      env: {
        DATABASE_URL: pg.connectionString,
        BOOTSTRAP_OPEN_ACCESS: 'true',
        ENABLE_SYSTEM_TABLES: 'true',
        LOG_REQUESTS: 'false',
        JWT_SECRET: 'ai-mcp-integration-jwt-secret-32-chars-minimum',
        CURSOR_SECRET: 'ai-mcp-integration-cursor-secret-32-chars-min',
      },
    });
    try {
      const anonMintOpenSysRes = await request(openWithSysServer.app)
        .post('/system/api_tokens')
        .send({ user_id: aiUserId, name: 'anon-open-sys-attempt' });
      expect(anonMintOpenSysRes.status).toBe(404);

      const adminMintOpenSysRes = await request(openWithSysServer.app)
        .post('/system/api_tokens')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: aiUserId, name: 'admin-open-sys-ok' });
      expect(adminMintOpenSysRes.status).toBe(201);
    } finally {
      await openWithSysServer.stop();
    }

    // 10e. GET /system/schema strips token_hash and Schema Builder blocks FK / M2M / polymorphic links to system_api_tokens
    const schemaSnapRes = await request(server.app)
      .get('/system/schema')
      .set('Authorization', `Bearer ${adminAccessToken}`);
    expect(schemaSnapRes.status).toBe(200);
    const schemaSnap = readBody<
      ApiItemResponse<{
        tables: Array<{ name: string; columns: Array<{ name: string }> }>;
      }>
    >(schemaSnapRes).data;
    const snapTokensTable = schemaSnap.tables.find((t) => t.name === 'system_api_tokens');
    expect(snapTokensTable).toBeDefined();
    expect(snapTokensTable?.columns.some((c) => c.name === 'token_hash')).toBe(false);
    expect(snapTokensTable?.columns.some((c) => c.name === 'token_prefix')).toBe(true);

    const inlineFkToTokensRes = await request(server.app)
      .post('/system/schema/tables')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        name: 'illegal_token_refs',
        columns: [
          {
            name: 'api_token_id',
            type: 'uuid',
            references: { table: 'system_api_tokens' },
          },
        ],
      });
    expect(inlineFkToTokensRes.status).toBe(403);
    expect(readBody<ApiErrorResponse>(inlineFkToTokensRes).error.code).toBe(
      'RESERVED_TABLE',
    );

    const m2oToTokensRes = await request(server.app)
      .post('/system/schema/relationships')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        kind: 'many-to-one',
        sourceTable: 'articles',
        sourceColumn: 'token_ref_id',
        targetTable: 'system_api_tokens',
      });
    expect(m2oToTokensRes.status).toBe(403);
    expect(readBody<ApiErrorResponse>(m2oToTokensRes).error.code).toBe('RESERVED_TABLE');

    const m2mToTokensRes = await request(server.app)
      .post('/system/schema/relationships')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        kind: 'many-to-many',
        sourceTable: 'articles',
        targetTable: 'system_api_tokens',
      });
    expect(m2mToTokensRes.status).toBe(403);
    expect(readBody<ApiErrorResponse>(m2mToTokensRes).error.code).toBe('RESERVED_TABLE');

    const polyToTokensRes = await request(server.app)
      .post('/system/schema/relationships')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        kind: 'polymorphic',
        name: 'token_poly',
        sourceTable: 'articles',
        allowedTables: ['article_comments', 'system_api_tokens'],
      });
    expect(polyToTokensRes.status).toBe(403);
    expect(readBody<ApiErrorResponse>(polyToTokensRes).error.code).toBe('RESERVED_TABLE');

    // 10f. MCP system_files & system_api_tokens never claim direct create_record support, and empty filter deletes fail fast
    const uploaderBotRes = await request(server.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        email: 'upload-only-bot@example.com',
        kind: 'ai',
        is_admin: false,
      });
    expect(uploaderBotRes.status).toBe(201);
    const uploaderBotId =
      readBody<ApiItemResponse<{ id: string }>>(uploaderBotRes).data.id;

    const uploadOnlyPolicyRes = await request(server.app)
      .post('/system/policies')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({
        name: 'upload-and-mint-only-ai-policy',
        rules: [
          {
            table: 'system_files',
            action: 'create',
            columns: '*',
          },
          {
            table: 'system_files',
            action: 'read',
            columns: ['id', 'original_filename', 'title'],
          },
          {
            table: 'system_api_tokens',
            action: 'create',
            columns: '*',
          },
        ],
      });
    expect(uploadOnlyPolicyRes.status).toBe(201);
    const uploadOnlyPolicyId =
      readBody<ApiItemResponse<{ id: string }>>(uploadOnlyPolicyRes).data.id;

    await request(server.app)
      .post('/system/user_policies')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ user_id: uploaderBotId, policy_id: uploadOnlyPolicyId })
      .expect(201);

    const uploaderMintRes = await request(server.app)
      .post('/system/api_tokens')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ user_id: uploaderBotId, name: 'uploader-bot-token' });
    expect(uploaderMintRes.status).toBe(201);
    const uploaderBotToken =
      readBody<ApiItemResponse<MintedTokenPayload>>(uploaderMintRes).data.token;

    // tools/list does NOT advertise create_record when the AI user only has create on system_files & system_api_tokens
    const uploaderToolsRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${uploaderBotToken}`)
      .send({ jsonrpc: '2.0', id: 'uploader-tools', method: 'tools/list' });
    const uploaderToolNames = readBody<JsonRpcSuccessEnvelope<McpToolListingResult>>(
      uploaderToolsRes,
    ).result.tools.map((t) => t.name);
    expect(uploaderToolNames).not.toContain('create_record');
    expect(uploaderToolNames).toContain('query_records');

    // list_tables reports ['read'] on system_files (never 'create') and omits system_api_tokens (since only 'create' was granted)
    const uploaderTablesRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${uploaderBotToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'uploader-list-tables',
        method: 'tools/call',
        params: { name: 'list_tables', arguments: {} },
      });
    const uploaderTables = parseToolText<{
      tables: Array<{
        name: string;
        permittedActions: string[];
        writableColumns: string[];
      }>;
    }>(readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(uploaderTablesRes));
    expect(uploaderTables.isError).toBe(false);
    expect(uploaderTables.data.tables).toMatchObject([
      {
        name: 'system_files',
        permittedActions: ['read'],
        writableColumns: [],
      },
    ]);

    // Calling create_record on system_files (even with nested _delete: true and no confirmDelete) rejects immediately with upload guidance
    const directFileCreateMcpRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${uploaderBotToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'direct-file-create',
        method: 'tools/call',
        params: {
          name: 'create_record',
          arguments: {
            table: 'system_files',
            data: {
              title: 'bypass',
              unknown_nested: [{ id: '1', _delete: true }],
            },
          },
        },
      });
    const directFileCreateParsed = parseToolText<ApiErrorResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(directFileCreateMcpRes),
    );
    expect(directFileCreateParsed.isError).toBe(true);
    expect(directFileCreateParsed.data.error.code).toBe('BAD_REQUEST');
    expect(directFileCreateParsed.data.error.message).toContain('/system/files/upload');

    // Calling delete_records_by_filter with empty filter {} rejects immediately before asking for confirmDelete
    const emptyFilterDeleteMcpRes = await request(server.app)
      .post('/system/mcp')
      .set('Authorization', `Bearer ${crossAiToken}`)
      .send({
        jsonrpc: '2.0',
        id: 'empty-filter-del',
        method: 'tools/call',
        params: {
          name: 'delete_records_by_filter',
          arguments: {
            table: 'articles',
            filter: {},
          },
        },
      });
    const emptyFilterParsed = parseToolText<ApiErrorResponse>(
      readBody<JsonRpcEnvelope<McpToolCallEnvelopeResult>>(emptyFilterDeleteMcpRes),
    );
    expect(emptyFilterParsed.isError).toBe(true);
    expect(emptyFilterParsed.data.error.code).toBe('BAD_REQUEST');
    expect(emptyFilterParsed.data.error.message).toContain('non-empty filter');
  });
});
