import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestPostgres, type TestPostgresInstance } from '@freebase-fun/test-harness';
import {
  createFreebaseServer,
  hashPassword,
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
    details?: unknown;
  };
}

interface LoginPayload {
  access_token: string;
  refresh_token: string;
  user: {
    id: string;
    email: string;
    kind: string;
    is_admin: boolean;
  };
}

interface RefreshPayload {
  access_token: string;
  refresh_token: string;
}

interface StringIdRecord {
  id: string;
  [key: string]: unknown;
}

interface IdRecord {
  id: string | number;
  [key: string]: unknown;
}

interface SuccessPayload {
  success: boolean;
}

interface HealthPayload {
  status: string;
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

function readBody<T>(res: { body: T }): T {
  return res.body;
}

describe('Access Control, Auth & Email End-to-End Integration', () => {
  let pg: TestPostgresInstance;
  let server: FreebaseServerInstance;

  let adminAccessToken = '';
  let adminUserId = '';

  let bobAccessToken = '';
  let bobUserId = '';
  let readerRoleId = '';

  let adminPublishedArticleId = '';
  let adminPrivateCommentOnlyArticleId = '';
  let adminDraftArticleId = '';
  let bobPublishedArticleId = '';
  let bobDraftArticleId = '';

  beforeAll(async () => {
    pg = await startTestPostgres();

    await pg.pool.query(`
      CREATE TABLE authors (
        id bigserial PRIMARY KEY,
        user_id uuid NOT NULL,
        display_name text
      );

      CREATE TABLE articles (
        id bigserial PRIMARY KEY,
        author_user_id uuid,
        title text,
        body text,
        secret_notes text,
        status text
      );

      CREATE TABLE article_comments (
        id bigserial PRIMARY KEY,
        article_id bigint REFERENCES articles(id) ON DELETE CASCADE,
        body text,
        is_public boolean
      );

      CREATE INDEX idx_article_comments_article_id
        ON article_comments (article_id);
    `);

    server = await createFreebaseServer({
      config: {
        databaseUrl: pg.connectionString,
        enableSystemTables: true,
        bootstrapOpenAccess: false,
        adminEmail: 'boss@example.com',
        adminPassword: 'super-secret-password',
        emailTransport: 'log',
        logRequests: false,
      },
    });

    await server.refreshSchema();
  });

  afterAll(async () => {
    try {
      await (server as FreebaseServerInstance | undefined)?.stop();
    } finally {
      await (pg as TestPostgresInstance | undefined)?.stop();
    }
  });

  describe('1. System Table Bootstrap, Naming Canon & Internal Concealment', () => {
    it('bootstraps the initial admin account automatically and issues a minimal { sub, iat, exp } JWT', async () => {
      const res = await request(server.app).post('/system/login').send({
        email: 'boss@example.com',
        password: 'super-secret-password',
      });

      expect(res.status).toBe(200);
      const loginData = readBody<ApiItemResponse<LoginPayload>>(res).data;
      expect(typeof loginData.access_token).toBe('string');
      expect(loginData.access_token.length).toBeGreaterThan(20);
      expect(typeof loginData.refresh_token).toBe('string');
      expect(loginData.refresh_token.length).toBeGreaterThan(20);
      expect(loginData.user).toMatchObject({
        email: 'boss@example.com',
        kind: 'human',
        is_admin: true,
      });
      expect(typeof loginData.user.id).toBe('string');

      adminAccessToken = loginData.access_token;
      adminUserId = loginData.user.id;

      const segments = adminAccessToken.split('.');
      expect(segments).toHaveLength(3);
      const payloadSegment = segments[1];
      if (payloadSegment === undefined) {
        throw new Error('Expected JWT payload segment');
      }

      const payload = JSON.parse(
        Buffer.from(payloadSegment, 'base64url').toString('utf8'),
      ) as Record<string, unknown>;

      expect(Object.keys(payload).sort()).toEqual(['exp', 'iat', 'sub']);
      expect(payload.sub).toBe(adminUserId);
      expect(typeof payload.iat).toBe('number');
      expect(typeof payload.exp).toBe('number');
      expect(payload.exp as number).toBeGreaterThan(payload.iat as number);
    });

    it('emits zero MISSING_FK_INDEX warnings across all bootstrapped system_* tables', async () => {
      const refreshRes = await request(server.app)
        .post('/system/schema/refresh')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({});

      expect(refreshRes.status).toBe(200);

      const registry = server.getSchemaRegistry();
      const systemFkWarnings = registry.warnings.filter((warning) => {
        const code: string = warning.code;
        return code === 'MISSING_FK_INDEX' && warning.table.startsWith('system_');
      });
      expect(systemFkWarnings).toEqual([]);

      const expectedBootstrappedTables = [
        'system_users',
        'system_roles',
        'system_policies',
        'system_role_policies',
        'system_user_roles',
        'system_user_policies',
        'system_sessions',
        'system_password_resets',
        'system_identities',
        'system_auth_codes',
      ];

      for (const tableName of expectedBootstrappedTables) {
        const tableSchema = registry.tables.get(tableName);
        expect(tableSchema).toBeDefined();
        if (!tableSchema) {
          throw new Error(`Expected table schema for ${tableName}`);
        }
        for (const fk of tableSchema.foreignKeys) {
          expect(fk.hasCoveringIndex).toBe(true);
        }
      }
    });

    it('exposes admin-accessible /system/* CRUD routes with underscores preserved', async () => {
      const exposedSlugs = [
        'users',
        'roles',
        'policies',
        'user_roles',
        'role_policies',
        'user_policies',
      ];

      for (const slug of exposedSlugs) {
        const res = await request(server.app)
          .get(`/system/${slug}`)
          .set('Authorization', `Bearer ${adminAccessToken}`);

        expect(res.status).toBe(200);
        expect(Array.isArray(readBody<ApiListResponse>(res).data)).toBe(true);
      }

      const usersRes = await request(server.app)
        .get('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(usersRes.status).toBe(200);
      expect(readBody<ApiListResponse>(usersRes).data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: adminUserId,
            email: 'boss@example.com',
            is_admin: true,
          }),
        ]),
      );

      // Hyphenated non-canonical slugs are not mounted
      for (const hyphenSlug of ['user-roles', 'role-policies', 'user-policies']) {
        const res = await request(server.app)
          .get(`/system/${hyphenSlug}`)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(res.status).toBe(404);
        expect(readBody<ApiErrorResponse>(res).error.code).toBe('NOT_FOUND');
      }
    });

    it('conceals internal tables (/system/sessions, /system/password_resets, /system/relations) with 404 NOT_FOUND even for admin', async () => {
      const internalSlugs = ['sessions', 'password_resets', 'relations'];

      for (const slug of internalSlugs) {
        const listRes = await request(server.app)
          .get(`/system/${slug}`)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(listRes.status).toBe(404);
        expect(readBody<ApiErrorResponse>(listRes).error.code).toBe('NOT_FOUND');

        const createRes = await request(server.app)
          .post(`/system/${slug}`)
          .set('Authorization', `Bearer ${adminAccessToken}`)
          .send({});
        expect(createRes.status).toBe(404);
        expect(readBody<ApiErrorResponse>(createRes).error.code).toBe('NOT_FOUND');

        const getByIdRes = await request(server.app)
          .get(`/system/${slug}/00000000-0000-0000-0000-000000000001`)
          .set('Authorization', `Bearer ${adminAccessToken}`);
        expect(getByIdRes.status).toBe(404);
        expect(readBody<ApiErrorResponse>(getByIdRes).error.code).toBe('NOT_FOUND');
      }

      const openApiRes = await request(server.app)
        .get('/system/openapi.json')
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(openApiRes.status).toBe(200);
      const paths = Object.keys(readBody<OpenApiDocument>(openApiRes).paths);
      expect(paths).not.toContain('/system/sessions');
      expect(paths).not.toContain('/system/password_resets');
      expect(paths).not.toContain('/system/relations');
    });
  });

  describe('2. Session Lifecycle & Password Reset Flow', () => {
    it('rejects login with wrong password or nonexistent email with 401 UNAUTHORIZED', async () => {
      const wrongPasswordRes = await request(server.app).post('/system/login').send({
        email: 'boss@example.com',
        password: 'definitely-wrong-password',
      });
      expect(wrongPasswordRes.status).toBe(401);
      expect(readBody<ApiErrorResponse>(wrongPasswordRes).error.code).toBe(
        'UNAUTHORIZED',
      );

      const missingEmailRes = await request(server.app).post('/system/login').send({
        email: 'ghost@example.com',
        password: 'super-secret-password',
      });
      expect(missingEmailRes.status).toBe(401);
      expect(readBody<ApiErrorResponse>(missingEmailRes).error.code).toBe('UNAUTHORIZED');
    });

    it('rotates refresh tokens on /system/refresh, rejects replaying old tokens, and revokes sessions on /system/logout', async () => {
      const loginRes = await request(server.app).post('/system/login').send({
        email: 'boss@example.com',
        password: 'super-secret-password',
      });
      expect(loginRes.status).toBe(200);
      const initialRefreshToken =
        readBody<ApiItemResponse<LoginPayload>>(loginRes).data.refresh_token;

      // Rotate refresh token
      const rotateRes = await request(server.app)
        .post('/system/refresh')
        .send({ refresh_token: initialRefreshToken });
      expect(rotateRes.status).toBe(200);

      const rotateData = readBody<ApiItemResponse<RefreshPayload>>(rotateRes).data;
      const rotatedAccessToken = rotateData.access_token;
      const rotatedRefreshToken = rotateData.refresh_token;
      expect(rotatedRefreshToken).not.toBe(initialRefreshToken);

      // New access token works
      const checkAccessRes = await request(server.app)
        .get('/system/users')
        .set('Authorization', `Bearer ${rotatedAccessToken}`);
      expect(checkAccessRes.status).toBe(200);

      // Replaying the old refresh token fails with 401 UNAUTHORIZED
      const replayOldRes = await request(server.app)
        .post('/system/refresh')
        .send({ refresh_token: initialRefreshToken });
      expect(replayOldRes.status).toBe(401);
      expect(readBody<ApiErrorResponse>(replayOldRes).error.code).toBe('UNAUTHORIZED');

      // Rotating again with the newly issued refresh token works
      const secondRotateRes = await request(server.app)
        .post('/system/refresh')
        .send({ refresh_token: rotatedRefreshToken });
      expect(secondRotateRes.status).toBe(200);
      const activeRefreshToken =
        readBody<ApiItemResponse<RefreshPayload>>(secondRotateRes).data.refresh_token;

      // Logout deletes the session in system_sessions
      const logoutRes = await request(server.app)
        .post('/system/logout')
        .send({ refresh_token: activeRefreshToken });
      expect(logoutRes.status).toBe(200);
      expect(readBody<ApiItemResponse<SuccessPayload>>(logoutRes).data).toEqual({
        success: true,
      });

      // Subsequent /system/refresh with logged-out token fails with 401 UNAUTHORIZED
      const afterLogoutRefreshRes = await request(server.app)
        .post('/system/refresh')
        .send({ refresh_token: activeRefreshToken });
      expect(afterLogoutRefreshRes.status).toBe(401);
      expect(readBody<ApiErrorResponse>(afterLogoutRefreshRes).error.code).toBe(
        'UNAUTHORIZED',
      );
    });

    it('executes password reset end-to-end via mailer, invalidating active sessions and preventing token reuse', async () => {
      const aliceInitialHash = await hashPassword('alice-initial-password');
      const createAliceRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: 'alice@example.com',
          password_hash: aliceInitialHash,
          kind: 'human',
          is_admin: false,
          status: 'active',
        });
      expect(createAliceRes.status).toBe(201);
      const aliceId = readBody<ApiItemResponse<StringIdRecord>>(createAliceRes).data.id;

      // Nonexistent email returns 200 without sending email (no enumeration leak)
      const messagesBefore = server.mailer.sentMessages.length;
      const nonexistentResetRes = await request(server.app)
        .post('/system/password_reset/request')
        .send({ email: 'does-not-exist@example.com' });
      expect(nonexistentResetRes.status).toBe(200);
      expect(readBody<ApiItemResponse<SuccessPayload>>(nonexistentResetRes).data).toEqual(
        {
          success: true,
        },
      );
      expect(server.mailer.sentMessages).toHaveLength(messagesBefore);

      // Login as Alice first so she has an active refresh session
      const aliceLoginBefore = await request(server.app).post('/system/login').send({
        email: 'alice@example.com',
        password: 'alice-initial-password',
      });
      expect(aliceLoginBefore.status).toBe(200);
      const aliceOldRefreshToken =
        readBody<ApiItemResponse<LoginPayload>>(aliceLoginBefore).data.refresh_token;

      const sessionCountBefore = await pg.pool.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM system_sessions WHERE user_id = $1::uuid`,
        [aliceId],
      );
      expect(sessionCountBefore.rows[0]?.cnt).toBe(1);

      // Request password reset for Alice
      const aliceResetReqRes = await request(server.app)
        .post('/system/password_reset/request')
        .send({ email: 'alice@example.com' });
      expect(aliceResetReqRes.status).toBe(200);
      expect(readBody<ApiItemResponse<SuccessPayload>>(aliceResetReqRes).data).toEqual({
        success: true,
      });

      expect(server.mailer.sentMessages).toHaveLength(messagesBefore + 1);
      const sentEmail = server.mailer.sentMessages[server.mailer.sentMessages.length - 1];
      if (!sentEmail) {
        throw new Error('Expected password reset email to be sent');
      }
      expect(sentEmail.to).toBe('alice@example.com');
      expect(sentEmail.subject).toBe('Reset your password');

      const urlMatch = /https?:\/\/\S+/.exec(sentEmail.text);
      expect(urlMatch).not.toBeNull();
      if (!urlMatch) {
        throw new Error('Expected reset URL in email text');
      }
      const resetUrl = new URL(urlMatch[0]);
      const resetToken = resetUrl.searchParams.get('token');
      expect(resetToken).toBeTruthy();

      // Confirm password reset with new_password
      const confirmRes = await request(server.app)
        .post('/system/password_reset/confirm')
        .send({
          token: resetToken,
          new_password: 'alice-brand-new-password',
        });
      expect(confirmRes.status).toBe(200);
      expect(readBody<ApiItemResponse<SuccessPayload>>(confirmRes).data).toEqual({
        success: true,
      });

      // Old refresh token is invalidated (401) and session rows deleted
      const oldSessionRefreshRes = await request(server.app)
        .post('/system/refresh')
        .send({ refresh_token: aliceOldRefreshToken });
      expect(oldSessionRefreshRes.status).toBe(401);
      expect(readBody<ApiErrorResponse>(oldSessionRefreshRes).error.code).toBe(
        'UNAUTHORIZED',
      );

      const sessionCountAfter = await pg.pool.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM system_sessions WHERE user_id = $1::uuid`,
        [aliceId],
      );
      expect(sessionCountAfter.rows[0]?.cnt).toBe(0);

      // Reusing the same reset token a second time is rejected with 400
      const reuseTokenRes = await request(server.app)
        .post('/system/password_reset/confirm')
        .send({
          token: resetToken,
          new_password: 'alice-third-password-attempt',
        });
      expect(reuseTokenRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(reuseTokenRes).error.code).toBe('BAD_REQUEST');

      // Old password no longer works; new_password succeeds
      const loginWithOldPassRes = await request(server.app).post('/system/login').send({
        email: 'alice@example.com',
        password: 'alice-initial-password',
      });
      expect(loginWithOldPassRes.status).toBe(401);
      expect(readBody<ApiErrorResponse>(loginWithOldPassRes).error.code).toBe(
        'UNAUTHORIZED',
      );

      const loginWithNewPassRes = await request(server.app).post('/system/login').send({
        email: 'alice@example.com',
        password: 'alice-brand-new-password',
      });
      expect(loginWithNewPassRes.status).toBe(200);
      expect(
        readBody<ApiItemResponse<LoginPayload>>(loginWithNewPassRes).data.user.id,
      ).toBe(aliceId);
    });
  });

  describe('3. Allow-Only Additive Policies (Roles + Direct Grants)', () => {
    let directUserPolicyGrantId = '';

    beforeAll(async () => {
      // Create user Bob with 0 roles and 0 policies
      const bobPasswordHash = await hashPassword('bob-secure-password');
      const createBobRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: 'bob@example.com',
          password_hash: bobPasswordHash,
          kind: 'human',
          is_admin: false,
          status: 'active',
        });
      expect(createBobRes.status).toBe(201);
      bobUserId = readBody<ApiItemResponse<StringIdRecord>>(createBobRes).data.id;

      const bobLoginRes = await request(server.app).post('/system/login').send({
        email: 'bob@example.com',
        password: 'bob-secure-password',
      });
      expect(bobLoginRes.status).toBe(200);
      bobAccessToken =
        readBody<ApiItemResponse<LoginPayload>>(bobLoginRes).data.access_token;

      // Seed authors & articles via Admin REST API
      await request(server.app)
        .post('/authors')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: adminUserId, display_name: 'Boss Editor' });

      await request(server.app)
        .post('/authors')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: bobUserId, display_name: 'Bob Writer' });

      const adminPubRes = await request(server.app)
        .post('/articles')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          author_user_id: adminUserId,
          title: 'Admin Published Announcement',
          body: 'Admin published body content',
          secret_notes: 'Internal admin notes on announcement',
          status: 'published',
        });
      expect(adminPubRes.status).toBe(201);
      adminPublishedArticleId = String(
        readBody<ApiItemResponse<IdRecord>>(adminPubRes).data.id,
      );

      const adminDraftRes = await request(server.app)
        .post('/articles')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          author_user_id: adminUserId,
          title: 'Admin Confidential Draft',
          body: 'Unreleased strategy draft',
          secret_notes: 'Classified boardroom notes',
          status: 'draft',
        });
      expect(adminDraftRes.status).toBe(201);
      adminDraftArticleId = String(
        readBody<ApiItemResponse<IdRecord>>(adminDraftRes).data.id,
      );

      const bobPubRes = await request(server.app)
        .post('/articles')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          author_user_id: bobUserId,
          title: 'Bob Published Tutorial',
          body: 'Bob public tutorial body',
          secret_notes: 'Bob private editor note on tutorial',
          status: 'published',
        });
      expect(bobPubRes.status).toBe(201);
      bobPublishedArticleId = String(
        readBody<ApiItemResponse<IdRecord>>(bobPubRes).data.id,
      );

      const bobDraftRes = await request(server.app)
        .post('/articles')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          author_user_id: bobUserId,
          title: 'Bob Personal Draft',
          body: 'Bob work-in-progress draft body',
          secret_notes: 'Reviewer eyes only',
          status: 'draft',
        });
      expect(bobDraftRes.status).toBe(201);
      bobDraftArticleId = String(
        readBody<ApiItemResponse<IdRecord>>(bobDraftRes).data.id,
      );
    });

    it('denies unauthenticated callers and zero-grant users with 404 NOT_FOUND while keeping health and openapi public', async () => {
      // Unauthenticated caller
      for (const path of [
        '/articles',
        `/articles/${adminPublishedArticleId}`,
        '/system/users',
        '/system/jobs',
        '/system/triggers',
      ]) {
        const res = await request(server.app).get(path);
        expect(res.status).toBe(404);
        expect(readBody<ApiErrorResponse>(res).error.code).toBe('NOT_FOUND');
      }

      const anonRefreshSchema = await request(server.app)
        .post('/system/schema/refresh')
        .send({});
      expect(anonRefreshSchema.status).toBe(404);
      expect(readBody<ApiErrorResponse>(anonRefreshSchema).error.code).toBe('NOT_FOUND');

      const anonHealth = await request(server.app).get('/system/health');
      expect(anonHealth.status).toBe(200);
      expect(readBody<ApiItemResponse<HealthPayload>>(anonHealth).data.status).toBe('ok');

      const anonOpenApi = await request(server.app).get('/system/openapi.json');
      expect(anonOpenApi.status).toBe(200);
      expect(readBody<OpenApiDocument>(anonOpenApi).openapi).toBe('3.1.0');

      // Newly created user Bob (0 roles, 0 policies)
      for (const path of [
        '/articles',
        `/articles/${adminPublishedArticleId}`,
        '/system/users',
        '/system/jobs',
        '/system/triggers',
      ]) {
        const res = await request(server.app)
          .get(path)
          .set('Authorization', `Bearer ${bobAccessToken}`);
        expect(res.status).toBe(404);
        expect(readBody<ApiErrorResponse>(res).error.code).toBe('NOT_FOUND');
      }

      const bobRefreshSchema = await request(server.app)
        .post('/system/schema/refresh')
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({});
      expect(bobRefreshSchema.status).toBe(404);
      expect(readBody<ApiErrorResponse>(bobRefreshSchema).error.code).toBe('NOT_FOUND');

      const bobHealth = await request(server.app)
        .get('/system/health')
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(bobHealth.status).toBe(200);

      const bobOpenApi = await request(server.app)
        .get('/system/openapi.json')
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(bobOpenApi.status).toBe(200);
    });

    it('merges role policies and direct user policies additively (OR rowFilters, UNION allowedColumns) and hides disallowed columns', async () => {
      // 1. Create role `reader`
      const roleRes = await request(server.app)
        .post('/system/roles')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'reader',
          description: 'Reads published article headlines',
        });
      expect(roleRes.status).toBe(201);
      readerRoleId = readBody<ApiItemResponse<StringIdRecord>>(roleRes).data.id;

      // 2. Create policy for published articles (excludes body & secret_notes)
      const pubPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'reader-published-articles',
          rules: [
            {
              table: 'articles',
              action: 'read',
              columns: ['id', 'title', 'status', 'author_user_id'],
              rowFilter: { status: { _equals: 'published' } },
            },
          ],
        });
      expect(pubPolicyRes.status).toBe(201);
      const pubPolicyId = readBody<ApiItemResponse<StringIdRecord>>(pubPolicyRes).data.id;

      // 3. Link policy -> role and role -> Bob
      const rolePolicyRes = await request(server.app)
        .post('/system/role_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          role_id: readerRoleId,
          policy_id: pubPolicyId,
        });
      expect(rolePolicyRes.status).toBe(201);

      const userRoleRes = await request(server.app)
        .post('/system/user_roles')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          user_id: bobUserId,
          role_id: readerRoleId,
        });
      expect(userRoleRes.status).toBe(201);

      // 4. Create direct user policy for own articles (includes body, still excludes secret_notes)
      const ownPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'author-own-articles',
          rules: [
            {
              table: 'articles',
              action: 'read',
              columns: ['id', 'title', 'body', 'status', 'author_user_id'],
              rowFilter: { author_user_id: { _equals: '$USER_ID' } },
            },
          ],
        });
      expect(ownPolicyRes.status).toBe(201);
      const ownPolicyId = readBody<ApiItemResponse<StringIdRecord>>(ownPolicyRes).data.id;

      const userPolicyRes = await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          user_id: bobUserId,
          policy_id: ownPolicyId,
        });
      expect(userPolicyRes.status).toBe(201);
      directUserPolicyGrantId =
        readBody<ApiItemResponse<StringIdRecord>>(userPolicyRes).data.id;

      // 5. Verify additive union on wildcard `*`
      const listRes = await request(server.app)
        .get('/articles')
        .query({ select: '*', sort: 'id' })
        .set('Authorization', `Bearer ${bobAccessToken}`);

      expect(listRes.status).toBe(200);
      const rows = readBody<ApiListResponse<IdRecord>>(listRes).data;
      const returnedIds = rows.map((r) => String(r.id));

      // Bob sees Admin's published article, his own published article, AND his own draft article,
      // while Admin's draft article is excluded.
      expect(returnedIds).toEqual([
        adminPublishedArticleId,
        bobPublishedArticleId,
        bobDraftArticleId,
      ]);

      for (const row of rows) {
        expect(row).not.toHaveProperty('secret_notes');
        expect(Object.keys(row).sort()).toEqual([
          'author_user_id',
          'body',
          'id',
          'status',
          'title',
        ]);
      }

      // Explicitly requesting secret_notes fails with 400 UNKNOWN_COLUMN
      const forbiddenFieldRes = await request(server.app)
        .get('/articles')
        .query({ select: 'id,secret_notes' })
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(forbiddenFieldRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(forbiddenFieldRes).error.code).toBe(
        'UNKNOWN_COLUMN',
      );
    });

    it('enforces immediate revocation on the very next request with the same JWT while preserving role grants', async () => {
      const revokeRes = await request(server.app)
        .delete(`/system/user_policies/${directUserPolicyGrantId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(revokeRes.status).toBe(200);

      // Immediate next request with the exact same JWT (`bobAccessToken`)
      const listAfterRevokeRes = await request(server.app)
        .get('/articles')
        .query({ sort: 'id' })
        .set('Authorization', `Bearer ${bobAccessToken}`);

      expect(listAfterRevokeRes.status).toBe(200);
      const rows = readBody<ApiListResponse<IdRecord>>(listAfterRevokeRes).data;
      const returnedIds = rows.map((r) => String(r.id));

      // Bob's draft is immediately hidden; his `reader` role still grants published articles
      expect(returnedIds).toEqual([adminPublishedArticleId, bobPublishedArticleId]);

      // `body` was only granted by the revoked direct policy, so it is no longer exposed on `*`
      for (const row of rows) {
        expect(row).not.toHaveProperty('body');
        expect(row).not.toHaveProperty('secret_notes');
        expect(Object.keys(row).sort()).toEqual([
          'author_user_id',
          'id',
          'status',
          'title',
        ]);
      }

      // Explicitly requesting `body` now returns 400 UNKNOWN_COLUMN
      const bodyFieldRes = await request(server.app)
        .get('/articles')
        .query({ select: 'id,body' })
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(bodyFieldRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(bodyFieldRes).error.code).toBe('UNKNOWN_COLUMN');

      // Direct GET on Bob's draft now returns 404 NOT_FOUND
      const bobDraftGetRes = await request(server.app)
        .get(`/articles/${bobDraftArticleId}`)
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(bobDraftGetRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(bobDraftGetRes).error.code).toBe('NOT_FOUND');
    });
  });

  describe('4. Permissions at Every Nesting Level, Linked Filters & "Not Allowed == Not Found"', () => {
    beforeAll(async () => {
      // Create another published article that has ONLY a private comment
      const privOnlyArticleRes = await request(server.app)
        .post('/articles')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          author_user_id: adminUserId,
          title: 'Article With Moderated Comments',
          body: 'Published article body',
          secret_notes: 'Hidden notes',
          status: 'published',
        });
      expect(privOnlyArticleRes.status).toBe(201);
      adminPrivateCommentOnlyArticleId = String(
        readBody<ApiItemResponse<IdRecord>>(privOnlyArticleRes).data.id,
      );

      // Seed public and private comments
      const pubCommentRes = await request(server.app)
        .post('/article_comments')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          article_id: adminPublishedArticleId,
          body: 'Visible public applause!',
          is_public: true,
        });
      expect(pubCommentRes.status).toBe(201);

      const privCommentOnFirstRes = await request(server.app)
        .post('/article_comments')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          article_id: adminPublishedArticleId,
          body: 'top-secret-private-comment on announcement',
          is_public: false,
        });
      expect(privCommentOnFirstRes.status).toBe(201);

      const privCommentOnlyRes = await request(server.app)
        .post('/article_comments')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          article_id: adminPrivateCommentOnlyArticleId,
          body: 'top-secret-private-comment exclusive',
          is_public: false,
        });
      expect(privCommentOnlyRes.status).toBe(201);

      // Grant Bob read on `article_comments` ONLY where is_public = true
      const commentsPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'read-public-article-comments',
          rules: [
            {
              table: 'article_comments',
              action: 'read',
              columns: ['id', 'article_id', 'body'],
              rowFilter: { is_public: { _equals: true } },
            },
          ],
        });
      expect(commentsPolicyRes.status).toBe(201);

      const attachCommentsPolicyRes = await request(server.app)
        .post('/system/role_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          role_id: readerRoleId,
          policy_id: readBody<ApiItemResponse<StringIdRecord>>(commentsPolicyRes).data.id,
        });
      expect(attachCommentsPolicyRes.status).toBe(201);
    });

    it('excludes private comments inside nested relation arrays and hides disallowed nested columns', async () => {
      const nestedRes = await request(server.app)
        .get('/articles')
        .query({
          select: 'id,title,article_comments.id,article_comments.body',
          sort: 'id',
        })
        .set('Authorization', `Bearer ${bobAccessToken}`);

      expect(nestedRes.status).toBe(200);
      const articles = readBody<
        ApiListResponse<{
          id: string;
          title: string;
          article_comments: Array<{ id: string; body: string }>;
        }>
      >(nestedRes).data;

      const announcement = articles.find((a) => a.id === adminPublishedArticleId);
      expect(announcement).toBeDefined();
      expect(announcement?.article_comments).toHaveLength(1);
      expect(announcement?.article_comments[0]?.body).toBe('Visible public applause!');

      const privOnlyArticle = articles.find(
        (a) => a.id === adminPrivateCommentOnlyArticleId,
      );
      expect(privOnlyArticle).toBeDefined();
      expect(privOnlyArticle?.article_comments).toEqual([]);

      // Requesting unpermitted nested column `is_public` fails with 400 UNKNOWN_COLUMN
      const unpermittedNestedColRes = await request(server.app)
        .get('/articles')
        .query({ select: 'id,article_comments.is_public' })
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(unpermittedNestedColRes.status).toBe(400);
      expect(readBody<ApiErrorResponse>(unpermittedNestedColRes).error.code).toBe(
        'UNKNOWN_COLUMN',
      );
    });

    it('prevents linked relational filters from matching or leaking existence of private comments', async () => {
      const privateSearchRes = await request(server.app)
        .get('/articles')
        .query({
          filter: JSON.stringify({
            article_comments: {
              body: { _containsInsensitive: 'top-secret-private-comment' },
            },
          }),
        })
        .set('Authorization', `Bearer ${bobAccessToken}`);

      expect(privateSearchRes.status).toBe(200);
      expect(readBody<ApiListResponse>(privateSearchRes).data).toEqual([]);

      // Sanity check: filtering on public comment content DOES match
      const publicSearchRes = await request(server.app)
        .get('/articles')
        .query({
          filter: JSON.stringify({
            article_comments: {
              body: { _containsInsensitive: 'Visible public applause' },
            },
          }),
        })
        .set('Authorization', `Bearer ${bobAccessToken}`);

      expect(publicSearchRes.status).toBe(200);
      const publicSearchRows = readBody<ApiListResponse<IdRecord>>(publicSearchRes).data;
      expect(publicSearchRows).toHaveLength(1);
      expect(String(publicSearchRows[0]?.id)).toBe(adminPublishedArticleId);
    });

    it('returns the exact same 404 NOT_FOUND status and error code on another user draft as on a nonexistent ID', async () => {
      const missingRes = await request(server.app)
        .get('/articles/999999')
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(missingRes.status).toBe(404);
      const missingBody = readBody<ApiErrorResponse>(missingRes);
      expect(missingBody.error.code).toBe('NOT_FOUND');
      expect(typeof missingBody.error.message).toBe('string');
      expect(Object.keys(missingBody)).toEqual(['error']);

      const getOtherDraftRes = await request(server.app)
        .get(`/articles/${adminDraftArticleId}`)
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(getOtherDraftRes.status).toBe(missingRes.status);
      expect(readBody<ApiErrorResponse>(getOtherDraftRes)).toEqual(missingBody);

      const patchOtherDraftRes = await request(server.app)
        .patch(`/articles/${adminDraftArticleId}`)
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({ title: 'Unauthorized Edit' });
      expect(patchOtherDraftRes.status).toBe(missingRes.status);
      expect(readBody<ApiErrorResponse>(patchOtherDraftRes)).toEqual(missingBody);

      const deleteOtherDraftRes = await request(server.app)
        .delete(`/articles/${adminDraftArticleId}`)
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(deleteOtherDraftRes.status).toBe(missingRes.status);
      expect(readBody<ApiErrorResponse>(deleteOtherDraftRes)).toEqual(missingBody);
    });
  });

  describe('5. Write Permissions & After-Save checkFilter Rollback', () => {
    let bobCreatedDraftId = '';

    beforeAll(async () => {
      const writePolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'bob-manage-own-drafts',
          rules: [
            {
              table: 'articles',
              action: 'read',
              columns: ['id', 'author_user_id', 'title', 'body', 'status', 'created_at'],
              rowFilter: { author_user_id: { _equals: '$USER_ID' } },
            },
            {
              table: 'articles',
              action: 'create',
              columns: ['title', 'body', 'status', 'author_user_id'],
              rowFilter: { author_user_id: { _equals: '$USER_ID' } },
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
              columns: ['title', 'body', 'status', 'author_user_id'],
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

      const grantWriteRes = await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          user_id: bobUserId,
          policy_id: readBody<ApiItemResponse<StringIdRecord>>(writePolicyRes).data.id,
        });
      expect(grantWriteRes.status).toBe(201);
    });

    it('allows Bob to create his own draft article (201) when checkFilter passes', async () => {
      const createRes = await request(server.app)
        .post('/articles')
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({
          author_user_id: bobUserId,
          title: 'Bob Freshly Authored Draft',
          body: 'Initial draft body written by Bob',
          status: 'draft',
        });

      expect(createRes.status).toBe(201);
      const createdArticle = readBody<ApiItemResponse<IdRecord>>(createRes).data;
      expect(createdArticle).toMatchObject({
        author_user_id: bobUserId,
        title: 'Bob Freshly Authored Draft',
        status: 'draft',
      });
      expect(createdArticle).not.toHaveProperty('secret_notes');
      bobCreatedDraftId = String(createdArticle.id);

      const dbRow = await pg.pool.query<{
        title: string;
        body: string;
        status: string;
        author_user_id: string;
      }>(
        `SELECT title, body, status, author_user_id FROM articles WHERE id = $1::bigint`,
        [bobCreatedDraftId],
      );
      expect(dbRow.rows[0]).toEqual({
        title: 'Bob Freshly Authored Draft',
        body: 'Initial draft body written by Bob',
        status: 'draft',
        author_user_id: bobUserId,
      });
    });

    it('rolls back with 422 VALIDATION_ERROR when Bob attempts to create an article with status="published" or another author_user_id', async () => {
      const beforeCountRes = await pg.pool.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM articles`,
      );
      const beforeCount = beforeCountRes.rows[0]?.cnt;
      expect(typeof beforeCount).toBe('number');

      // Attempt 1: status = 'published' violates checkFilter
      const createPublishedRes = await request(server.app)
        .post('/articles')
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({
          author_user_id: bobUserId,
          title: 'Self-Published Bypass Attempt',
          body: 'Should roll back',
          status: 'published',
        });
      expect(createPublishedRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(createPublishedRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      // Attempt 2: author_user_id = adminUserId violates checkFilter
      const createSpoofedAuthorRes = await request(server.app)
        .post('/articles')
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({
          author_user_id: adminUserId,
          title: 'Impersonated Admin Draft',
          body: 'Should also roll back',
          status: 'draft',
        });
      expect(createSpoofedAuthorRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(createSpoofedAuthorRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      const afterCountRes = await pg.pool.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM articles`,
      );
      expect(afterCountRes.rows[0]?.cnt).toBe(beforeCount);
    });

    it('rolls back with 422 VALIDATION_ERROR when Bob PATCHes his own draft to status="published", leaving it as "draft" in Postgres', async () => {
      // Valid update to his own draft succeeds first
      const validPatchRes = await request(server.app)
        .patch(`/articles/${bobCreatedDraftId}`)
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({
          title: 'Bob Revised Draft Title',
        });
      expect(validPatchRes.status).toBe(200);
      expect(readBody<ApiItemResponse<{ title: string }>>(validPatchRes).data.title).toBe(
        'Bob Revised Draft Title',
      );

      // Promoting status to 'published' violates after-save checkFilter and rolls back
      const publishPatchRes = await request(server.app)
        .patch(`/articles/${bobCreatedDraftId}`)
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({
          status: 'published',
        });
      expect(publishPatchRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(publishPatchRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      const dbCheck = await pg.pool.query<{ status: string; title: string }>(
        `SELECT status, title FROM articles WHERE id = $1::bigint`,
        [bobCreatedDraftId],
      );
      expect(dbCheck.rows[0]).toEqual({
        status: 'draft',
        title: 'Bob Revised Draft Title',
      });

      // Even WITH update permission on articles, PATCHing another user's draft still returns 404 NOT_FOUND
      const patchAdminDraftRes = await request(server.app)
        .patch(`/articles/${adminDraftArticleId}`)
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({ title: 'Still Hidden By Row Filter' });
      expect(patchAdminDraftRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(patchAdminDraftRes).error.code).toBe('NOT_FOUND');
    });

    it('rejects writing disallowed column secret_notes on both POST and PATCH with 422 VALIDATION_ERROR', async () => {
      const beforeCountRes = await pg.pool.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM articles`,
      );
      const beforeCount = beforeCountRes.rows[0]?.cnt;
      expect(typeof beforeCount).toBe('number');

      const createDisallowedColRes = await request(server.app)
        .post('/articles')
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({
          author_user_id: bobUserId,
          title: 'Sneaky Secret Write',
          status: 'draft',
          secret_notes: 'Unauthorized secret',
        });
      expect(createDisallowedColRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(createDisallowedColRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      const patchDisallowedColRes = await request(server.app)
        .patch(`/articles/${bobCreatedDraftId}`)
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({
          secret_notes: 'Unauthorized secret patch',
        });
      expect(patchDisallowedColRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(patchDisallowedColRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      const afterCheck = await pg.pool.query<{
        cnt: number;
      }>(`SELECT count(*)::int AS cnt FROM articles`);
      expect(afterCheck.rows[0]?.cnt).toBe(beforeCount);

      const secretNotesCheck = await pg.pool.query<{
        secret_notes: string | null;
      }>(`SELECT secret_notes FROM articles WHERE id = $1::bigint`, [bobCreatedDraftId]);
      expect(secretNotesCheck.rows[0]?.secret_notes).toBeNull();
    });

    it('atomically rolls back earlier steps in POST /system/batch when a later step fails checkFilter', async () => {
      const beforeCountRes = await pg.pool.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM articles`,
      );
      const beforeCount = beforeCountRes.rows[0]?.cnt;
      expect(typeof beforeCount).toBe('number');

      const batchRes = await request(server.app)
        .post('/system/batch')
        .set('Authorization', `Bearer ${bobAccessToken}`)
        .send({
          operations: [
            {
              action: 'create',
              table: 'articles',
              data: {
                author_user_id: bobUserId,
                title: 'Valid Step 0 Draft',
                body: 'Should roll back when step 1 fails',
                status: 'draft',
              },
            },
            {
              action: 'create',
              table: 'articles',
              data: {
                author_user_id: bobUserId,
                title: 'Invalid Step 1 Self-Publish',
                body: 'Violates checkFilter',
                status: 'published',
              },
            },
          ],
        });

      expect(batchRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(batchRes).error.code).toBe('VALIDATION_ERROR');

      const afterCountRes = await pg.pool.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM articles`,
      );
      expect(afterCountRes.rows[0]?.cnt).toBe(beforeCount);

      const leakedStep0 = await pg.pool.query(
        `SELECT id FROM articles WHERE title = 'Valid Step 0 Draft'`,
      );
      expect(leakedStep0.rows).toHaveLength(0);
    });
  });

  describe('6. Tampered JWTs, User Suspension, AI Accounts, Public Role & Webhook Email', () => {
    it('rejects malformed or tampered Bearer tokens with 401 UNAUTHORIZED', async () => {
      const malformedRes = await request(server.app)
        .get('/articles')
        .set('Authorization', 'Bearer not-a-valid-jwt');
      expect(malformedRes.status).toBe(401);
      expect(readBody<ApiErrorResponse>(malformedRes).error.code).toBe('UNAUTHORIZED');

      const [h = '', _p, s = ''] = bobAccessToken.split('.');
      const forgedPayload = Buffer.from(
        JSON.stringify({
          sub: adminUserId,
          iat: Math.floor(Date.now() / 1000),
          exp: Math.floor(Date.now() / 1000) + 900,
        }),
        'utf8',
      ).toString('base64url');

      const tamperedRes = await request(server.app)
        .get('/system/users')
        .set('Authorization', `Bearer ${h}.${forgedPayload}.${s}`);
      expect(tamperedRes.status).toBe(401);
      expect(readBody<ApiErrorResponse>(tamperedRes).error.code).toBe('UNAUTHORIZED');
    });

    it('immediately locks out suspended users on existing JWTs, refresh tokens, and login, and blocks AI password login', async () => {
      const charlieHash = await hashPassword('charlie-password-123');
      const createCharlieRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: 'charlie@example.com',
          password_hash: charlieHash,
          kind: 'human',
          is_admin: false,
          status: 'active',
        });
      expect(createCharlieRes.status).toBe(201);
      const charlieId =
        readBody<ApiItemResponse<StringIdRecord>>(createCharlieRes).data.id;

      const charlieLoginRes = await request(server.app).post('/system/login').send({
        email: 'charlie@example.com',
        password: 'charlie-password-123',
      });
      expect(charlieLoginRes.status).toBe(200);
      const charlieLoginData =
        readBody<ApiItemResponse<LoginPayload>>(charlieLoginRes).data;
      const charlieJwt = charlieLoginData.access_token;
      const charlieRefresh = charlieLoginData.refresh_token;

      // Suspend Charlie via Admin REST API
      const suspendRes = await request(server.app)
        .patch(`/system/users/${charlieId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ status: 'suspended' });
      expect(suspendRes.status).toBe(200);

      // Existing unexpired JWT is immediately rejected on the next request
      const jwtAfterSuspendRes = await request(server.app)
        .get('/system/health')
        .set('Authorization', `Bearer ${charlieJwt}`);
      expect(jwtAfterSuspendRes.status).toBe(401);
      expect(readBody<ApiErrorResponse>(jwtAfterSuspendRes).error.code).toBe(
        'UNAUTHORIZED',
      );

      // Refresh token rotation is rejected for suspended user
      const refreshAfterSuspendRes = await request(server.app)
        .post('/system/refresh')
        .send({ refresh_token: charlieRefresh });
      expect(refreshAfterSuspendRes.status).toBe(401);
      expect(readBody<ApiErrorResponse>(refreshAfterSuspendRes).error.code).toBe(
        'UNAUTHORIZED',
      );

      // Login is rejected for suspended user
      const loginAfterSuspendRes = await request(server.app).post('/system/login').send({
        email: 'charlie@example.com',
        password: 'charlie-password-123',
      });
      expect(loginAfterSuspendRes.status).toBe(401);
      expect(readBody<ApiErrorResponse>(loginAfterSuspendRes).error.code).toBe(
        'UNAUTHORIZED',
      );

      // AI principal (`kind: 'ai'`) cannot authenticate via password login or trigger password reset emails
      const aiHash = await hashPassword('ai-agent-secret-123');
      const createAiRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: 'agent@example.com',
          password_hash: aiHash,
          kind: 'ai',
          is_admin: false,
          status: 'active',
        });
      expect(createAiRes.status).toBe(201);

      const aiLoginRes = await request(server.app).post('/system/login').send({
        email: 'agent@example.com',
        password: 'ai-agent-secret-123',
      });
      expect(aiLoginRes.status).toBe(401);
      expect(readBody<ApiErrorResponse>(aiLoginRes).error.code).toBe('UNAUTHORIZED');

      const sentBefore = server.mailer.sentMessages.length;
      const aiResetRes = await request(server.app)
        .post('/system/password_reset/request')
        .send({ email: 'agent@example.com' });
      expect(aiResetRes.status).toBe(200);
      expect(server.mailer.sentMessages).toHaveLength(sentBefore);
    });

    it('grants anonymous and authenticated callers access via the built-in "public" role name and revokes immediately', async () => {
      // Before `public` role grant, anonymous caller gets 404 on /authors
      const anonBeforeRes = await request(server.app).get('/authors');
      expect(anonBeforeRes.status).toBe(404);

      const pubRoleRes = await request(server.app)
        .post('/system/roles')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ name: 'public', description: 'Unauthenticated & baseline access' });
      expect(pubRoleRes.status).toBe(201);
      const publicRoleId = readBody<ApiItemResponse<StringIdRecord>>(pubRoleRes).data.id;

      const authorsPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'public-read-authors',
          rules: [
            {
              table: 'authors',
              action: 'read',
              columns: ['id', 'display_name'],
            },
          ],
        });
      expect(authorsPolicyRes.status).toBe(201);

      const linkRes = await request(server.app)
        .post('/system/role_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          role_id: publicRoleId,
          policy_id: readBody<ApiItemResponse<StringIdRecord>>(authorsPolicyRes).data.id,
        });
      expect(linkRes.status).toBe(201);
      const rolePolicyLinkId = readBody<ApiItemResponse<StringIdRecord>>(linkRes).data.id;

      // Both anonymous and Bob now see /authors (with user_id hidden)
      const anonAfterRes = await request(server.app).get('/authors');
      expect(anonAfterRes.status).toBe(200);
      const anonAuthors = readBody<ApiListResponse>(anonAfterRes).data;
      expect(anonAuthors.length).toBeGreaterThanOrEqual(2);
      expect(anonAuthors[0]).not.toHaveProperty('user_id');

      const bobAuthorsRes = await request(server.app)
        .get('/authors')
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(bobAuthorsRes.status).toBe(200);
      expect(readBody<ApiListResponse>(bobAuthorsRes).data.length).toBeGreaterThanOrEqual(
        2,
      );

      // Revoking the role_policies link immediately restores 404 NOT_FOUND
      const unlinkRes = await request(server.app)
        .delete(`/system/role_policies/${rolePolicyLinkId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(unlinkRes.status).toBe(200);

      const anonRevokedRes = await request(server.app).get('/authors');
      expect(anonRevokedRes.status).toBe(404);
      expect(readBody<ApiErrorResponse>(anonRevokedRes).error.code).toBe('NOT_FOUND');
    });

    it('never leaks unreadable columns when a user has a write-only policy without read permission', async () => {
      const writeOnlyPolicyRes = await request(server.app)
        .post('/system/policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          name: 'authors-write-only-bio',
          rules: [
            {
              table: 'authors',
              action: 'create',
              columns: ['user_id', 'display_name'],
            },
          ],
        });
      expect(writeOnlyPolicyRes.status).toBe(201);
      const policyId =
        readBody<ApiItemResponse<StringIdRecord>>(writeOnlyPolicyRes).data.id;

      const grantRes = await request(server.app)
        .post('/system/user_policies')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({ user_id: bobUserId, policy_id: policyId });
      expect(grantRes.status).toBe(201);
      const grantId = readBody<ApiItemResponse<StringIdRecord>>(grantRes).data.id;

      try {
        const createAuthorRes = await request(server.app)
          .post('/authors')
          .set('Authorization', `Bearer ${bobAccessToken}`)
          .send({ user_id: bobUserId, display_name: 'Write Only Author' });

        expect(createAuthorRes.status).toBe(201);
        expect(readBody<ApiItemResponse>(createAuthorRes).data).toEqual({});
      } finally {
        await request(server.app)
          .delete(`/system/user_policies/${grantId}`)
          .set('Authorization', `Bearer ${adminAccessToken}`);
      }
    });

    it('delivers password-reset payloads end-to-end when configured with emailTransport="webhook"', async () => {
      const receivedPayloads: Array<Record<string, unknown>> = [];

      const webhookServer = createServer((req: IncomingMessage, res: ServerResponse) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
        });
        req.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          receivedPayloads.push(JSON.parse(raw) as Record<string, unknown>);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        });
      });

      await new Promise<void>((resolve) => {
        webhookServer.listen(0, '127.0.0.1', () => {
          resolve();
        });
      });

      const addr = webhookServer.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;

      const webhookFreebase = await createFreebaseServer({
        config: {
          databaseUrl: pg.connectionString,
          enableSystemTables: true,
          bootstrapOpenAccess: false,
          emailTransport: 'webhook',
          emailFrom: 'security@freebase.example',
          emailWebhookUrl: `http://127.0.0.1:${port}/hooks/email`,
          passwordResetUrlBase: 'https://app.freebase.example/reset',
          logRequests: false,
        },
      });

      try {
        const resetRes = await request(webhookFreebase.app)
          .post('/system/password_reset/request')
          .send({ email: 'bob@example.com' });

        expect(resetRes.status).toBe(200);
        expect(readBody<ApiItemResponse<SuccessPayload>>(resetRes).data).toEqual({
          success: true,
        });
        expect(receivedPayloads).toHaveLength(1);
        const firstPayload = receivedPayloads[0];
        expect(firstPayload).toMatchObject({
          from: 'security@freebase.example',
          to: 'bob@example.com',
          subject: 'Reset your password',
        });
        expect(typeof firstPayload?.text).toBe('string');
        expect(firstPayload?.text).toContain('https://app.freebase.example/reset?token=');
      } finally {
        await webhookFreebase.stop();
        await new Promise<void>((resolve, reject) => {
          webhookServer.close((err) => {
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

  describe('7. Caller-Scoped OpenAPI & Server-Hashed Passwords on /system/users', () => {
    it('scopes GET /system/openapi.json paths and component schemas to anonymous, restricted user (Bob), and Admin', async () => {
      // 1. Anonymous caller sees health and auth routes, and ZERO hidden user/system tables or refresh/batch
      const anonRes = await request(server.app).get('/system/openapi.json');
      expect(anonRes.status).toBe(200);
      const anonDoc = readBody<OpenApiDocument>(anonRes);
      expect(anonDoc.openapi).toBe('3.1.0');
      expect(anonDoc.paths['/system/health']?.get).toBeDefined();
      expect(anonDoc.paths['/system/openapi.json']?.get).toBeDefined();
      expect(anonDoc.paths['/system/login']?.post).toBeDefined();

      expect(anonDoc.paths['/articles']).toBeUndefined();
      expect(anonDoc.paths['/articles/{id}']).toBeUndefined();
      expect(anonDoc.paths['/article_comments']).toBeUndefined();
      expect(anonDoc.paths['/comments']).toBeUndefined();
      expect(anonDoc.paths['/authors']).toBeUndefined();
      expect(anonDoc.paths['/system/users']).toBeUndefined();
      expect(anonDoc.paths['/system/users/{id}']).toBeUndefined();
      expect(anonDoc.paths['/system/schema/refresh']).toBeUndefined();
      expect(anonDoc.paths['/system/batch']).toBeUndefined();

      const anonSchemas = anonDoc.components?.schemas ?? {};
      expect(anonSchemas.ArticlesRow).toBeUndefined();
      expect(anonSchemas.ArticlesWriteInput).toBeUndefined();
      expect(anonSchemas.ArticleCommentsRow).toBeUndefined();
      expect(anonSchemas.AuthorsRow).toBeUndefined();
      expect(anonSchemas.SystemUsersRow).toBeUndefined();
      expect(anonSchemas.SystemUsersWriteInput).toBeUndefined();

      // 2. Restricted user (Bob) sees /articles with ONLY permitted columns (secret_notes omitted)
      //    and does NOT see /system/users or /system/schema/refresh
      const bobRes = await request(server.app)
        .get('/system/openapi.json')
        .set('Authorization', `Bearer ${bobAccessToken}`);
      expect(bobRes.status).toBe(200);
      const bobDoc = readBody<OpenApiDocument>(bobRes);
      expect(bobDoc.openapi).toBe('3.1.0');

      expect(bobDoc.paths['/articles']?.get).toBeDefined();
      expect(bobDoc.paths['/articles']?.post).toBeDefined();
      expect(bobDoc.paths['/articles']?.delete).toBeUndefined();
      expect(bobDoc.paths['/articles/{id}']?.get).toBeDefined();
      expect(bobDoc.paths['/articles/{id}']?.patch).toBeDefined();
      expect(bobDoc.paths['/articles/{id}']?.delete).toBeUndefined();

      expect(bobDoc.paths['/system/users']).toBeUndefined();
      expect(bobDoc.paths['/system/users/{id}']).toBeUndefined();
      expect(bobDoc.paths['/system/schema/refresh']).toBeUndefined();

      const bobSchemas = bobDoc.components?.schemas ?? {};
      expect(bobSchemas.ArticlesRow?.properties?.id).toBeDefined();
      expect(bobSchemas.ArticlesRow?.properties?.title).toBeDefined();
      expect(bobSchemas.ArticlesRow?.properties?.body).toBeDefined();
      expect(bobSchemas.ArticlesRow?.properties?.secret_notes).toBeUndefined();
      expect(bobSchemas.ArticlesWriteInput?.properties?.title).toBeDefined();
      expect(bobSchemas.ArticlesWriteInput?.properties?.secret_notes).toBeUndefined();
      expect(bobSchemas.SystemUsersRow).toBeUndefined();
      expect(bobSchemas.SystemUsersWriteInput).toBeUndefined();

      // 3. Admin sees /articles (with secret_notes), /system/users (with password in WriteInput,
      //    and NOT password_hash in Row), and /system/schema/refresh
      const adminRes = await request(server.app)
        .get('/system/openapi.json')
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(adminRes.status).toBe(200);
      const adminDoc = readBody<OpenApiDocument>(adminRes);
      expect(adminDoc.openapi).toBe('3.1.0');

      expect(adminDoc.paths['/articles']?.get).toBeDefined();
      expect(adminDoc.paths['/articles']?.delete).toBeDefined();
      expect(adminDoc.paths['/system/users']?.get).toBeDefined();
      expect(adminDoc.paths['/system/users']?.post).toBeDefined();
      expect(adminDoc.paths['/system/users']?.delete).toBeDefined();
      expect(adminDoc.paths['/system/schema/refresh']?.post).toBeDefined();

      const adminSchemas = adminDoc.components?.schemas ?? {};
      expect(adminSchemas.ArticlesRow?.properties?.secret_notes).toBeDefined();
      expect(adminSchemas.ArticlesWriteInput?.properties?.secret_notes).toBeDefined();
      expect(adminSchemas.SystemUsersWriteInput?.properties?.password).toMatchObject({
        minLength: 8,
        maxLength: 256,
      });
      expect(adminSchemas.SystemUsersRow?.properties?.password_hash).toBeUndefined();
      expect(adminSchemas.SystemUsersRow?.properties?.password).toBeUndefined();
    });

    it('hashes plaintext password server-side on /system/users, revokes prior refresh sessions on password PATCH, and rejects weak passwords or raw password_hash', async () => {
      // Remove suspended charlie@example.com from earlier test via collection DELETE /system/users?filter=...
      const cleanupCharlieRes = await request(server.app)
        .delete('/system/users')
        .query({
          filter: JSON.stringify({ email: { _equals: 'charlie@example.com' } }),
        })
        .set('Authorization', `Bearer ${adminAccessToken}`);
      expect(cleanupCharlieRes.status).toBe(200);
      expect(readBody<ApiListResponse>(cleanupCharlieRes).meta).toEqual({
        deleted_count: 1,
      });

      // 1. Admin POST /system/users with plaintext `password` -> 201 (neither password nor password_hash returned)
      const createCharlieRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: 'charlie@example.com',
          password: 'CharliePlainPassword123!',
          kind: 'human',
          status: 'active',
        });
      expect(createCharlieRes.status).toBe(201);
      const createdCharlie =
        readBody<ApiItemResponse<StringIdRecord>>(createCharlieRes).data;
      const charlieId = createdCharlie.id;
      expect(createdCharlie).not.toHaveProperty('password');
      expect(createdCharlie).not.toHaveProperty('password_hash');

      const storedHashCheck = await pg.pool.query<{ password_hash: string | null }>(
        `SELECT password_hash FROM system_users WHERE id = $1::uuid`,
        [charlieId],
      );
      expect(storedHashCheck.rows[0]?.password_hash).toMatch(
        /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/,
      );

      // Immediate POST /system/login with plaintext password succeeds
      const initialLoginRes = await request(server.app).post('/system/login').send({
        email: 'charlie@example.com',
        password: 'CharliePlainPassword123!',
      });
      expect(initialLoginRes.status).toBe(200);
      const priorRefreshToken =
        readBody<ApiItemResponse<LoginPayload>>(initialLoginRes).data.refresh_token;

      // 2. Admin PATCH /system/users/:id with new plaintext password revokes prior refresh_token
      const patchPasswordRes = await request(server.app)
        .patch(`/system/users/${charlieId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          password: 'NewCharliePassword456!',
        });
      expect(patchPasswordRes.status).toBe(200);
      const patchedCharlie =
        readBody<ApiItemResponse<StringIdRecord>>(patchPasswordRes).data;
      expect(patchedCharlie).not.toHaveProperty('password');
      expect(patchedCharlie).not.toHaveProperty('password_hash');

      const revokedRefreshRes = await request(server.app)
        .post('/system/refresh')
        .send({ refresh_token: priorRefreshToken });
      expect(revokedRefreshRes.status).toBe(401);
      expect(readBody<ApiErrorResponse>(revokedRefreshRes).error.code).toBe(
        'UNAUTHORIZED',
      );

      const oldPasswordLoginRes = await request(server.app).post('/system/login').send({
        email: 'charlie@example.com',
        password: 'CharliePlainPassword123!',
      });
      expect(oldPasswordLoginRes.status).toBe(401);

      const newPasswordLoginRes = await request(server.app).post('/system/login').send({
        email: 'charlie@example.com',
        password: 'NewCharliePassword456!',
      });
      expect(newPasswordLoginRes.status).toBe(200);

      // 3. Reject short < 8 char password (422 VALIDATION_ERROR) and unhashed raw string in password_hash (422 VALIDATION_ERROR)
      const shortCreateRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: 'shortpass@example.com',
          password: 'short7!',
          kind: 'human',
          status: 'active',
        });
      expect(shortCreateRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(shortCreateRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      const shortPatchRes = await request(server.app)
        .patch(`/system/users/${charlieId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          password: 'short7!',
        });
      expect(shortPatchRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(shortPatchRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      const rawHashCreateRes = await request(server.app)
        .post('/system/users')
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          email: 'rawhash@example.com',
          password_hash: 'PlaintextPretendingToBeAHash123!',
          kind: 'human',
          status: 'active',
        });
      expect(rawHashCreateRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(rawHashCreateRes).error.code).toBe(
        'VALIDATION_ERROR',
      );

      const rawHashPatchRes = await request(server.app)
        .patch(`/system/users/${charlieId}`)
        .set('Authorization', `Bearer ${adminAccessToken}`)
        .send({
          password_hash: 'PlaintextPretendingToBeAHash123!',
        });
      expect(rawHashPatchRes.status).toBe(422);
      expect(readBody<ApiErrorResponse>(rawHashPatchRes).error.code).toBe(
        'VALIDATION_ERROR',
      );
    });
  });
});
