import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestPostgres, type TestPostgresInstance } from '@freebase-fun/test-harness';
import {
  createFreebaseServer,
  createMailer,
  OAUTH_STATE_COOKIE_NAME,
  type FreebaseServerInstance,
  type EmailMessage,
  type Mailer,
} from '../index.js';

interface ApiItemResponse<T = Record<string, unknown>> {
  data: T;
}

interface ApiListResponse<T = Record<string, unknown>> {
  data: T[];
}

interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
  };
}

interface LoginPayload {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user: {
    id: string;
    email: string | null;
    kind: 'human' | 'ai';
    is_admin: boolean;
  };
}

interface MockExternalState {
  googleProfile: {
    sub: string;
    email?: string;
    email_verified?: boolean;
  };
  googleFailTokenExchange: boolean;
  githubUser: {
    id: number;
    login: string;
    email?: string | null;
  };
  githubEmails: Array<{
    email: string;
    primary: boolean;
    verified: boolean;
  }>;
  lastCodeVerifier: string | null;
}

function readBody<T>(res: { body: T }): T {
  return res.body;
}

function createCapturingMailer(captured: EmailMessage[]): Mailer {
  const base = createMailer({
    emailTransport: 'log',
    emailFrom: 'noreply@freebase.test',
    smtpPort: 587,
    smtpSecure: false,
  });

  return {
    ...base,
    send(msg: EmailMessage): Promise<void> {
      captured.push({ ...msg });
      return Promise.resolve();
    },
  };
}

async function waitForEmailTo(
  captured: EmailMessage[],
  targetEmail: string,
  minCount = 1,
): Promise<EmailMessage> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const matches = captured.filter(
      (item) => item.to.toLowerCase() === targetEmail.toLowerCase(),
    );
    const latest = matches[matches.length - 1];
    if (matches.length >= minCount && latest) {
      return latest;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for magic-link email to ${targetEmail}`);
}

function extractTokenFromEmail(text: string): string {
  const match = /[?&]token=([^\s&]+)/.exec(text);
  const raw = match?.[1];
  if (!raw) {
    throw new Error(`Expected ?token=... in email text: ${text}`);
  }
  return decodeURIComponent(raw);
}

function extractCookiePair(setCookieHeader: string | string[] | undefined): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : typeof setCookieHeader === 'string'
      ? [setCookieHeader]
      : [];
  const stateCookie = list.find((entry) =>
    entry.startsWith(`${OAUTH_STATE_COOKIE_NAME}=`),
  );
  if (!stateCookie) {
    throw new Error(`Missing ${OAUTH_STATE_COOKIE_NAME} Set-Cookie header`);
  }
  const semiIdx = stateCookie.indexOf(';');
  return semiIdx > 0 ? stateCookie.slice(0, semiIdx) : stateCookie;
}

describe('Passwordless & Social Sign-In End-to-End Integration', () => {
  let pg: TestPostgresInstance;
  let inviteServer: FreebaseServerInstance;
  let openServer: FreebaseServerInstance;
  const inviteEmails: EmailMessage[] = [];
  const openEmails: EmailMessage[] = [];

  const mockState: MockExternalState = {
    googleProfile: {
      sub: 'google-sub-1001',
      email: 'sam@acme.dev',
      email_verified: true,
    },
    googleFailTokenExchange: false,
    githubUser: {
      id: 778899,
      login: 'sam-octocat',
      email: null, // private public profile email!
    },
    githubEmails: [
      { email: 'unverified@acme.dev', primary: false, verified: false },
      { email: 'sam@acme.dev', primary: true, verified: true },
    ],
    lastCodeVerifier: null,
  };

  let expectedCodeChallenge: string | null = null;

  const mockOAuthFetch: typeof fetch = (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (url === 'https://oauth2.googleapis.com/token') {
      if (mockState.googleFailTokenExchange) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }),
        );
      }
      const rawBody = typeof init?.body === 'string' ? init.body : '';
      const params = new URLSearchParams(rawBody);
      const verifier = params.get('code_verifier');
      mockState.lastCodeVerifier = verifier;
      if (expectedCodeChallenge && verifier) {
        const computed = createHash('sha256')
          .update(verifier, 'utf8')
          .digest('base64url');
        if (computed !== expectedCodeChallenge) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'pkce_mismatch' }), { status: 400 }),
          );
        }
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            access_token: 'mock-google-access-token',
            token_type: 'Bearer',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    }

    if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
      return Promise.resolve(
        new Response(JSON.stringify(mockState.googleProfile), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }

    if (url === 'https://github.com/login/oauth/access_token') {
      const rawBody = typeof init?.body === 'string' ? init.body : '{}';
      const parsed = JSON.parse(rawBody) as { code_verifier?: string };
      mockState.lastCodeVerifier = parsed.code_verifier ?? null;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            access_token: 'mock-github-access-token',
            token_type: 'bearer',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    }

    if (url === 'https://api.github.com/user') {
      return Promise.resolve(
        new Response(JSON.stringify(mockState.githubUser), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }

    if (url === 'https://api.github.com/user/emails') {
      return Promise.resolve(
        new Response(JSON.stringify(mockState.githubEmails), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }

    return Promise.reject(new Error(`Unexpected outbound fetch URL in test: ${url}`));
  };

  let adminToken = '';
  let samUserId = '';
  let memberRoleId = '';

  beforeAll(async () => {
    pg = await startTestPostgres();

    await pg.pool.query(`
      CREATE TABLE notes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        title text NOT NULL,
        owner_id uuid NOT NULL
      );
      CREATE INDEX idx_notes_owner_id ON notes (owner_id);
    `);

    inviteServer = await createFreebaseServer({
      config: {
        databaseUrl: pg.connectionString,
        jwtSecret: 'test-passwordless-jwt-secret-0123456789abcdef',
        cursorSecret: 'test-passwordless-cursor-secret-0123456789ab',
        adminEmail: 'admin@acme.dev',
        adminPassword: 'admin-strong-password-123',
        authSignupMode: 'invite_only',
        authRedirectUrls: [
          'https://app.acme.dev/auth/callback',
          'https://app.acme.dev/login',
        ],
        magicLinkUrlBase: 'https://app.acme.dev/magic',
        freebasePublicUrl: 'https://api.acme.dev',
        googleClientId: 'google-client-id-test',
        googleClientSecret: 'google-client-secret-test',
        githubClientId: 'github-client-id-test',
        githubClientSecret: 'github-client-secret-test',
        triggersWorkerEnabled: false,
        logRequests: false,
      },
      mailer: createCapturingMailer(inviteEmails),
      oauthFetchImpl: mockOAuthFetch,
    });

    const adminLoginRes = await request(inviteServer.app)
      .post('/system/login')
      .send({ email: 'admin@acme.dev', password: 'admin-strong-password-123' });
    expect(adminLoginRes.status).toBe(200);
    adminToken = readBody<ApiItemResponse<LoginPayload>>(adminLoginRes).data.access_token;

    // Create `member` role + policy on `notes`
    const roleRes = await request(inviteServer.app)
      .post('/system/roles')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'member', description: 'Default member role' });
    expect(roleRes.status).toBe(201);
    memberRoleId = readBody<ApiItemResponse<{ id: string }>>(roleRes).data.id;

    const policyRes = await request(inviteServer.app)
      .post('/system/policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'member-notes',
        rules: [
          {
            table: 'notes',
            action: '*',
            columns: ['id', 'title', 'owner_id'],
            rowFilter: { owner_id: { _equals: '$USER_ID' } },
          },
        ],
      });
    expect(policyRes.status).toBe(201);
    const policyId = readBody<ApiItemResponse<{ id: string }>>(policyRes).data.id;

    const rpRes = await request(inviteServer.app)
      .post('/system/role_policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role_id: memberRoleId, policy_id: policyId });
    expect(rpRes.status).toBe(201);

    // Seed existing human user `sam@acme.dev` WITH a password and `member` role
    const samRes = await request(inviteServer.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'sam@acme.dev',
        password: 'sam-initial-password-123',
        kind: 'human',
      });
    expect(samRes.status).toBe(201);
    samUserId = readBody<ApiItemResponse<{ id: string }>>(samRes).data.id;

    await request(inviteServer.app)
      .post('/system/user_roles')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: samUserId, role_id: memberRoleId })
      .expect(201);

    // Seed an `ai` user to ensure human sign-in flows never authenticate AI bots
    await request(inviteServer.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'bot@acme.dev',
        kind: 'ai',
      })
      .expect(201);

    openServer = await createFreebaseServer({
      config: {
        databaseUrl: pg.connectionString,
        jwtSecret: 'test-passwordless-jwt-secret-0123456789abcdef',
        cursorSecret: 'test-passwordless-cursor-secret-0123456789ab',
        authSignupMode: 'open',
        authDefaultRole: 'member',
        authRedirectUrls: ['https://app.acme.dev/auth/callback'],
        magicLinkUrlBase: 'https://app.acme.dev/magic',
        freebasePublicUrl: 'https://api.acme.dev',
        googleClientId: 'google-client-id-test',
        googleClientSecret: 'google-client-secret-test',
        githubClientId: 'github-client-id-test',
        githubClientSecret: 'github-client-secret-test',
        triggersWorkerEnabled: false,
        logRequests: false,
      },
      mailer: createCapturingMailer(openEmails),
      oauthFetchImpl: mockOAuthFetch,
    });
  }, 60_000);

  afterAll(async () => {
    await openServer.stop();
    await inviteServer.stop();
    await pg.stop();
  });

  it('conceals internal system_identities and system_auth_codes tables off the wire (404 even for admins)', async () => {
    for (const internalSlug of ['identities', 'auth_codes']) {
      const getRes = await request(inviteServer.app)
        .get(`/system/${internalSlug}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(getRes.status).toBe(404);
    }

    const tablesRes = await request(inviteServer.app)
      .get('/system/tables')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(tablesRes.status).toBe(200);
    const syncedNames = readBody<ApiListResponse<{ name: string }>>(tablesRes).data.map(
      (r) => r.name,
    );
    expect(syncedNames).not.toContain('system_identities');
    expect(syncedNames).not.toContain('system_auth_codes');
  });

  it('signs in invited users via single-use magic links queued in system_emails while ignoring unknown/AI accounts cleanly', async () => {
    // Disallowed redirect_to is rejected upfront with 400 (including bare trailing '#')
    const badRedirectRes = await request(inviteServer.app)
      .post('/system/magic_link/request')
      .send({
        email: 'sam@acme.dev',
        redirect_to: 'https://evil.example.com/steal',
      });
    expect(badRedirectRes.status).toBe(400);

    const trailingHashRedirectRes = await request(inviteServer.app)
      .post('/system/magic_link/request')
      .send({
        email: 'sam@acme.dev',
        redirect_to: 'https://app.acme.dev/login#',
      });
    expect(trailingHashRedirectRes.status).toBe(400);

    // Unknown email in invite_only mode returns 200 { success: true } without queueing an email
    const beforeUnknownCount = inviteEmails.length;
    const unknownRes = await request(inviteServer.app)
      .post('/system/magic_link/request')
      .send({ email: 'stranger@acme.dev' });
    expect(unknownRes.status).toBe(200);
    expect(readBody<ApiItemResponse<{ success: boolean }>>(unknownRes).data).toEqual({
      success: true,
    });

    // AI user also returns 200 { success: true } without queueing a magic link
    const aiRes = await request(inviteServer.app)
      .post('/system/magic_link/request')
      .send({ email: 'bot@acme.dev' });
    expect(aiRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 80));
    expect(inviteEmails.length).toBe(beforeUnknownCount);

    // Valid invited user queues magic link via system_emails
    const reqRes = await request(inviteServer.app)
      .post('/system/magic_link/request')
      .send({
        email: 'SAM@ACME.DEV',
        redirect_to: 'https://app.acme.dev/login',
      });
    expect(reqRes.status).toBe(200);

    const delivered = await waitForEmailTo(inviteEmails, 'sam@acme.dev', 1);
    expect(delivered.text).toContain('https://app.acme.dev/login?token=');
    const magicToken = extractTokenFromEmail(delivered.text);

    // 60-second cooldown: immediate second request for the same email sends zero duplicate email
    const countAfterFirstMagicLink = inviteEmails.length;
    const cooldownRes = await request(inviteServer.app)
      .post('/system/magic_link/request')
      .send({ email: 'sam@acme.dev' });
    expect(cooldownRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 80));
    expect(inviteEmails.length).toBe(countAfterFirstMagicLink);

    // Envelope log in system_emails wiped text_body after delivery
    const logsRes = await request(inviteServer.app)
      .get('/system/emails')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(logsRes.status).toBe(200);
    const logs = readBody<ApiListResponse>(logsRes).data;
    expect(logs.some((row) => row.to_address === 'sam@acme.dev')).toBe(true);

    // First POST /system/login burns the magic link and issues standard JWT + refresh session
    const loginRes = await request(inviteServer.app)
      .post('/system/login')
      .send({ provider: 'magic_link', token: magicToken });
    expect(loginRes.status).toBe(200);
    const session = readBody<ApiItemResponse<LoginPayload>>(loginRes).data;
    expect(session.user.id).toBe(samUserId);
    expect(session.user.email).toBe('sam@acme.dev');

    // Token works under Sam's policies right away
    const createNoteRes = await request(inviteServer.app)
      .post('/notes')
      .set('Authorization', `Bearer ${session.access_token}`)
      .send({ title: 'Signed in via magic link', owner_id: samUserId });
    expect(createNoteRes.status).toBe(201);

    // Replaying the burned magic link fails with 401
    const replayRes = await request(inviteServer.app)
      .post('/system/login')
      .send({ provider: 'magic_link', token: magicToken });
    expect(replayRes.status).toBe(401);

    // Suspending a user after minting a magic link blocks POST /system/login with 401 UNAUTHORIZED
    await request(inviteServer.app)
      .post('/system/magic_link/request')
      .send({ email: 'sam@acme.dev' })
      .expect(200);
    const secondDelivered = await waitForEmailTo(inviteEmails, 'sam@acme.dev', 2);
    const suspendedMagicToken = extractTokenFromEmail(secondDelivered.text);

    await request(inviteServer.app)
      .patch(`/system/users/${samUserId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'suspended' })
      .expect(200);

    const suspendedMagicLogin = await request(inviteServer.app)
      .post('/system/login')
      .send({ provider: 'magic_link', token: suspendedMagicToken });
    expect(suspendedMagicLogin.status).toBe(401);
    expect(readBody<ApiErrorResponse>(suspendedMagicLogin).error.code).toBe(
      'UNAUTHORIZED',
    );

    await request(inviteServer.app)
      .patch(`/system/users/${samUserId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'active' })
      .expect(200);

    // Changing a user's email invalidates any previously issued magic link for that user
    const erinCreateRes = await request(inviteServer.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'erin@acme.dev',
        password: 'erin-initial-password-123',
        kind: 'human',
      });
    expect(erinCreateRes.status).toBe(201);
    const erinUserId = readBody<ApiItemResponse<{ id: string }>>(erinCreateRes).data.id;

    await request(inviteServer.app)
      .post('/system/magic_link/request')
      .send({ email: 'erin@acme.dev' })
      .expect(200);
    const erinDelivered = await waitForEmailTo(inviteEmails, 'erin@acme.dev', 1);
    const erinStaleMagicToken = extractTokenFromEmail(erinDelivered.text);

    await request(inviteServer.app)
      .patch(`/system/users/${erinUserId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'erin-renamed@acme.dev' })
      .expect(200);

    const staleEmailMagicLogin = await request(inviteServer.app)
      .post('/system/login')
      .send({ provider: 'magic_link', token: erinStaleMagicToken });
    expect(staleEmailMagicLogin.status).toBe(401);
    expect(readBody<ApiErrorResponse>(staleEmailMagicLogin).error.code).toBe(
      'UNAUTHORIZED',
    );

    // Defense-in-depth: even if email changes directly in SQL, stale magic-link email mismatch fails with 401
    await request(inviteServer.app)
      .post('/system/magic_link/request')
      .send({ email: 'erin-renamed@acme.dev' })
      .expect(200);
    const erinRenamedDelivered = await waitForEmailTo(
      inviteEmails,
      'erin-renamed@acme.dev',
      1,
    );
    const erinSqlDriftToken = extractTokenFromEmail(erinRenamedDelivered.text);

    await pg.pool.query(`UPDATE system_users SET email = $1 WHERE id = $2::uuid`, [
      'erin-sql-drift@acme.dev',
      erinUserId,
    ]);

    const driftMagicLogin = await request(inviteServer.app)
      .post('/system/login')
      .send({ provider: 'magic_link', token: erinSqlDriftToken });
    expect(driftMagicLogin.status).toBe(401);
  });

  it('auto-links Google and GitHub (including private primary verified email) to the same existing user without breaking password login', async () => {
    // 1. Start Google OAuth redirect
    const startGoogle = await request(inviteServer.app).get(
      '/system/oauth/google?redirect_to=https://app.acme.dev/auth/callback',
    );
    expect(startGoogle.status).toBe(302);
    const googleAuthUrl = new URL(startGoogle.headers.location ?? '');
    expect(googleAuthUrl.origin).toBe('https://accounts.google.com');
    expect(googleAuthUrl.searchParams.get('redirect_uri')).toBe(
      'https://api.acme.dev/system/oauth/google/callback',
    );
    expect(googleAuthUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expectedCodeChallenge = googleAuthUrl.searchParams.get('code_challenge');
    const googleState = googleAuthUrl.searchParams.get('state') ?? '';
    const googleCookie = extractCookiePair(startGoogle.headers['set-cookie']);

    // 2. Complete Google callback -> redirects with 60s ?code=...
    const googleCb = await request(inviteServer.app)
      .get(
        `/system/oauth/google/callback?code=mock-google-auth-code&state=${encodeURIComponent(googleState)}`,
      )
      .set('Cookie', googleCookie);
    expect(googleCb.status).toBe(302);
    const frontendGoogleRedirect = new URL(googleCb.headers.location ?? '');
    expect(frontendGoogleRedirect.origin + frontendGoogleRedirect.pathname).toBe(
      'https://app.acme.dev/auth/callback',
    );
    const googleHandoffCode = frontendGoogleRedirect.searchParams.get('code') ?? '';
    expect(googleHandoffCode.length).toBeGreaterThan(20);
    expectedCodeChallenge = null;

    // 3. Exchange 60s handoff code via POST /system/login -> lands on Sam's existing account!
    const googleLogin = await request(inviteServer.app)
      .post('/system/login')
      .send({ provider: 'oauth', code: googleHandoffCode });
    expect(googleLogin.status).toBe(200);
    const googleSession = readBody<ApiItemResponse<LoginPayload>>(googleLogin).data;
    expect(googleSession.user.id).toBe(samUserId);

    // Replaying the 60s handoff code fails immediately (401)
    const replayCode = await request(inviteServer.app)
      .post('/system/login')
      .send({ provider: 'oauth', code: googleHandoffCode });
    expect(replayCode.status).toBe(401);

    // Sam's original password STILL works after auto-linking!
    const passwordLogin = await request(inviteServer.app)
      .post('/system/login')
      .send({ email: 'sam@acme.dev', password: 'sam-initial-password-123' });
    expect(passwordLogin.status).toBe(200);
    expect(readBody<ApiItemResponse<LoginPayload>>(passwordLogin).data.user.id).toBe(
      samUserId,
    );

    // 4. Now sign in with GitHub (private profile email, verified primary email in /user/emails)
    const startGithub = await request(inviteServer.app).get('/system/oauth/github');
    expect(startGithub.status).toBe(302);
    const githubAuthUrl = new URL(startGithub.headers.location ?? '');
    expect(githubAuthUrl.origin).toBe('https://github.com');
    const githubState = githubAuthUrl.searchParams.get('state') ?? '';
    const githubCookie = extractCookiePair(startGithub.headers['set-cookie']);

    const githubCb = await request(inviteServer.app)
      .get(
        `/system/oauth/github/callback?code=mock-github-auth-code&state=${encodeURIComponent(githubState)}`,
      )
      .set('Cookie', githubCookie);
    expect(githubCb.status).toBe(302);
    const githubHandoffCode =
      new URL(githubCb.headers.location ?? '').searchParams.get('code') ?? '';

    const githubLogin = await request(inviteServer.app)
      .post('/system/login')
      .send({ provider: 'oauth', code: githubHandoffCode });
    expect(githubLogin.status).toBe(200);
    expect(readBody<ApiItemResponse<LoginPayload>>(githubLogin).data.user.id).toBe(
      samUserId,
    );

    // Verify Postgres holds 2 system_identities rows for Sam and ZERO duplicate system_users rows
    const idRows = await pg.pool.query<{ provider: string; provider_user_id: string }>(
      `SELECT provider, provider_user_id
       FROM system_identities
       WHERE user_id = $1::uuid
       ORDER BY provider ASC`,
      [samUserId],
    );
    expect(idRows.rows).toEqual([
      { provider: 'github', provider_user_id: '778899' },
      { provider: 'google', provider_user_id: 'google-sub-1001' },
    ]);

    // 5. Even if Sam later changes his email in system_users, linked Google sub STILL resolves Sam!
    await request(inviteServer.app)
      .patch(`/system/users/${samUserId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'sam-renamed@acme.dev' })
      .expect(200);

    const reloginStart = await request(inviteServer.app).get('/system/oauth/google');
    const reloginState =
      new URL(reloginStart.headers.location ?? '').searchParams.get('state') ?? '';
    const reloginCookie = extractCookiePair(reloginStart.headers['set-cookie']);
    const reloginCb = await request(inviteServer.app)
      .get(
        `/system/oauth/google/callback?code=mock-google-code-2&state=${encodeURIComponent(reloginState)}`,
      )
      .set('Cookie', reloginCookie);
    const reloginHandoff =
      new URL(reloginCb.headers.location ?? '').searchParams.get('code') ?? '';
    const reloginRes = await request(inviteServer.app)
      .post('/system/login')
      .send({ provider: 'oauth', code: reloginHandoff });
    expect(reloginRes.status).toBe(200);
    expect(readBody<ApiItemResponse<LoginPayload>>(reloginRes).data.user).toMatchObject({
      id: samUserId,
      email: 'sam-renamed@acme.dev',
    });

    // Restore Sam's email for clean clarity
    await request(inviteServer.app)
      .patch(`/system/users/${samUserId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'sam@acme.dev' })
      .expect(200);

    // 6. Suspending a user after minting a 60s OAuth handoff code blocks POST /system/login with 401 UNAUTHORIZED
    const preSuspendStart = await request(inviteServer.app).get('/system/oauth/google');
    const preSuspendState =
      new URL(preSuspendStart.headers.location ?? '').searchParams.get('state') ?? '';
    const preSuspendCookie = extractCookiePair(preSuspendStart.headers['set-cookie']);
    const preSuspendCb = await request(inviteServer.app)
      .get(
        `/system/oauth/google/callback?code=mock-google-code-3&state=${encodeURIComponent(preSuspendState)}`,
      )
      .set('Cookie', preSuspendCookie);
    expect(preSuspendCb.status).toBe(302);
    const suspendedHandoffCode =
      new URL(preSuspendCb.headers.location ?? '').searchParams.get('code') ?? '';

    await request(inviteServer.app)
      .patch(`/system/users/${samUserId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'suspended' })
      .expect(200);

    const suspendedOAuthLogin = await request(inviteServer.app)
      .post('/system/login')
      .send({ provider: 'oauth', code: suspendedHandoffCode });
    expect(suspendedOAuthLogin.status).toBe(401);
    expect(readBody<ApiErrorResponse>(suspendedOAuthLogin).error.code).toBe(
      'UNAUTHORIZED',
    );

    await request(inviteServer.app)
      .patch(`/system/users/${samUserId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'active' })
      .expect(200);
  });

  it('rejects unconfigured providers, unverified emails, unknown invite-only OAuth logins, tampered state cookies, and disallowed redirects safely', async () => {
    // Unconfigured / unknown OAuth provider -> 404 NOT_FOUND
    const unknownProviderRes = await request(inviteServer.app).get('/system/oauth/apple');
    expect(unknownProviderRes.status).toBe(404);
    expect(readBody<ApiErrorResponse>(unknownProviderRes).error.code).toBe('NOT_FOUND');

    const unknownCallbackRes = await request(inviteServer.app).get(
      '/system/oauth/apple/callback',
    );
    expect(unknownCallbackRes.status).toBe(404);
    expect(readBody<ApiErrorResponse>(unknownCallbackRes).error.code).toBe('NOT_FOUND');

    // Disallowed redirect_to on OAuth start -> 400
    const badRedirect = await request(inviteServer.app).get(
      '/system/oauth/google?redirect_to=https://attacker.example/cb',
    );
    expect(badRedirect.status).toBe(400);

    // Missing or tampered state cookie on callback -> 400 (never open-redirects!)
    const missingCookieCb = await request(inviteServer.app).get(
      '/system/oauth/google/callback?code=abc&state=fake',
    );
    expect(missingCookieCb.status).toBe(400);
    expect(readBody<ApiErrorResponse>(missingCookieCb).error.code).toBe('BAD_REQUEST');

    // Unverified Google email -> bounces cleanly with ?error=access_denied (never auto-links!)
    mockState.googleProfile = {
      sub: 'google-attacker-9999',
      email: 'admin@acme.dev',
      email_verified: false,
    };

    const unverifiedStart = await request(inviteServer.app).get('/system/oauth/google');
    const unverifiedState =
      new URL(unverifiedStart.headers.location ?? '').searchParams.get('state') ?? '';
    const unverifiedCookie = extractCookiePair(unverifiedStart.headers['set-cookie']);

    const unverifiedCb = await request(inviteServer.app)
      .get(
        `/system/oauth/google/callback?code=code-unverified&state=${encodeURIComponent(unverifiedState)}`,
      )
      .set('Cookie', unverifiedCookie);
    expect(unverifiedCb.status).toBe(302);
    expect(unverifiedCb.headers.location).toBe(
      'https://app.acme.dev/auth/callback?error=access_denied',
    );

    // Unknown verified email in invite_only mode -> bounces cleanly with ?error=access_denied
    mockState.googleProfile = {
      sub: 'google-uninvited-2222',
      email: 'uninvited@acme.dev',
      email_verified: true,
    };

    const uninvitedStart = await request(inviteServer.app).get('/system/oauth/google');
    const uninvitedState =
      new URL(uninvitedStart.headers.location ?? '').searchParams.get('state') ?? '';
    const uninvitedCookie = extractCookiePair(uninvitedStart.headers['set-cookie']);

    const uninvitedCb = await request(inviteServer.app)
      .get(
        `/system/oauth/google/callback?code=code-uninvited&state=${encodeURIComponent(uninvitedState)}`,
      )
      .set('Cookie', uninvitedCookie);
    expect(uninvitedCb.status).toBe(302);
    expect(uninvitedCb.headers.location).toBe(
      'https://app.acme.dev/auth/callback?error=access_denied',
    );
  });

  it('auto-registers new users with AUTH_DEFAULT_ROLE in open sign-up mode (deferring magic-link user creation until click) and fires login auth triggers', async () => {
    // Register an `auth` trigger on `login` to verify passwordless & social logins fire auth triggers
    const triggerRes = await request(inviteServer.app)
      .post('/system/triggers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'audit-auth-logins',
        kind: 'auth',
        actions: ['login'],
        run_as: 'none',
        target_url: 'https://hooks.acme.dev/auth-events',
        signing_secret: 'whsec_test_passwordless_trigger_secret_12345',
      });
    expect(triggerRes.status).toBe(201);
    const triggerId = readBody<ApiItemResponse<{ id: string }>>(triggerRes).data.id;

    // 1. Open sign-up via Magic Link: requesting does NOT create a system_users row before click!
    const mlReq = await request(openServer.app)
      .post('/system/magic_link/request')
      .send({ email: 'newbie@acme.dev' });
    expect(mlReq.status).toBe(200);

    const preRedeemCheck = await pg.pool.query(
      `SELECT id FROM system_users WHERE LOWER(email) = 'newbie@acme.dev'`,
    );
    expect(preRedeemCheck.rows).toHaveLength(0);

    const newbieMail = await waitForEmailTo(openEmails, 'newbie@acme.dev', 1);
    const newbieToken = extractTokenFromEmail(newbieMail.text);

    // Redeeming the link creates the active human user AND assigns AUTH_DEFAULT_ROLE (`member`)
    const mlLogin = await request(openServer.app)
      .post('/system/login')
      .send({ provider: 'magic_link', token: newbieToken });
    expect(mlLogin.status).toBe(200);
    const newbieSession = readBody<ApiItemResponse<LoginPayload>>(mlLogin).data;
    expect(newbieSession.user.email).toBe('newbie@acme.dev');
    expect(newbieSession.user.is_admin).toBe(false);

    // New user immediately has `member` role permissions on `/notes`
    const newbieNoteRes = await request(openServer.app)
      .post('/notes')
      .set('Authorization', `Bearer ${newbieSession.access_token}`)
      .send({
        title: 'First note from open magic-link signup',
        owner_id: newbieSession.user.id,
      });
    expect(newbieNoteRes.status).toBe(201);

    // 2. Open sign-up via Google OAuth: creates user, links identity, assigns `member`, fires login trigger
    mockState.googleProfile = {
      sub: 'google-open-signup-5555',
      email: 'oauth-newbie@acme.dev',
      email_verified: true,
    };

    const gStart = await request(openServer.app).get('/system/oauth/google');
    const gState = new URL(gStart.headers.location ?? '').searchParams.get('state') ?? '';
    const gCookie = extractCookiePair(gStart.headers['set-cookie']);

    const gCb = await request(openServer.app)
      .get(
        `/system/oauth/google/callback?code=open-google-code&state=${encodeURIComponent(gState)}`,
      )
      .set('Cookie', gCookie);
    expect(gCb.status).toBe(302);
    const gCode = new URL(gCb.headers.location ?? '').searchParams.get('code') ?? '';

    const gLogin = await request(openServer.app)
      .post('/system/login')
      .send({ provider: 'oauth', code: gCode });
    expect(gLogin.status).toBe(200);
    const oauthNewbieSession = readBody<ApiItemResponse<LoginPayload>>(gLogin).data;
    expect(oauthNewbieSession.user.email).toBe('oauth-newbie@acme.dev');

    const oauthNoteRes = await request(openServer.app)
      .post('/notes')
      .set('Authorization', `Bearer ${oauthNewbieSession.access_token}`)
      .send({
        title: 'First note from Google open signup',
        owner_id: oauthNewbieSession.user.id,
      });
    expect(oauthNoteRes.status).toBe(201);

    // Verify `auth.login` trigger jobs were recorded in Postgres for both logins
    const triggerJobs = await pg.pool.query<{
      actor_user_id: string;
      event_type: string;
    }>(`SELECT actor_user_id, event_type FROM system_jobs WHERE trigger_id = $1::uuid`, [
      triggerId,
    ]);
    const triggeredUsers = new Set(triggerJobs.rows.map((r) => r.actor_user_id));
    expect(triggeredUsers.has(newbieSession.user.id)).toBe(true);
    expect(triggeredUsers.has(oauthNewbieSession.user.id)).toBe(true);
    expect(triggerJobs.rows.every((r) => r.event_type === 'auth.login')).toBe(true);
  });

  it('supports concurrent multi-tab OAuth flows completed out of order and honors X-Forwarded-Proto when FREEBASE_PUBLIC_URL is unset', async () => {
    mockState.googleProfile = {
      sub: 'google-sub-1001',
      email: 'sam@acme.dev',
      email_verified: true,
    };

    // Tab 1 starts Google OAuth
    const tab1Start = await request(inviteServer.app).get(
      '/system/oauth/google?redirect_to=https://app.acme.dev/auth/callback',
    );
    expect(tab1Start.status).toBe(302);
    const tab1State =
      new URL(tab1Start.headers.location ?? '').searchParams.get('state') ?? '';
    const cookieAfterTab1 = extractCookiePair(tab1Start.headers['set-cookie']);

    // Tab 2 starts GitHub OAuth in the same browser session (sending Tab 1's cookie)
    const tab2Start = await request(inviteServer.app)
      .get('/system/oauth/github?redirect_to=https://app.acme.dev/login')
      .set('Cookie', cookieAfterTab1);
    expect(tab2Start.status).toBe(302);
    const tab2State =
      new URL(tab2Start.headers.location ?? '').searchParams.get('state') ?? '';
    const combinedCookie = extractCookiePair(tab2Start.headers['set-cookie']);

    // A bogus callback state fails with 400 WITHOUT wiping active sibling entries
    const badStateCb = await request(inviteServer.app)
      .get('/system/oauth/google/callback?code=bad&state=nonexistent-state')
      .set('Cookie', combinedCookie);
    expect(badStateCb.status).toBe(400);
    expect(badStateCb.headers['set-cookie']).toBeUndefined();

    // Out-of-order completion: Tab 1 (older flow) completes FIRST while Tab 2 remains active
    const tab1Cb = await request(inviteServer.app)
      .get(
        `/system/oauth/google/callback?code=tab1-google-code&state=${encodeURIComponent(tab1State)}`,
      )
      .set('Cookie', combinedCookie);
    expect(tab1Cb.status).toBe(302);
    const tab1SetCookieRaw = Array.isArray(tab1Cb.headers['set-cookie'])
      ? tab1Cb.headers['set-cookie'].join('; ')
      : (tab1Cb.headers['set-cookie'] ?? '');
    expect(tab1SetCookieRaw).not.toContain('Max-Age=0');
    const cookieAfterTab1Callback = extractCookiePair(tab1Cb.headers['set-cookie']);
    const tab1HandoffCode =
      new URL(tab1Cb.headers.location ?? '').searchParams.get('code') ?? '';

    const tab1Login = await request(inviteServer.app)
      .post('/system/login')
      .send({ provider: 'oauth', code: tab1HandoffCode });
    expect(tab1Login.status).toBe(200);
    expect(readBody<ApiItemResponse<LoginPayload>>(tab1Login).data.user.id).toBe(
      samUserId,
    );

    // Tab 2 completes SECOND using the updated cookie; last entry clears cookie with Max-Age=0
    const tab2Cb = await request(inviteServer.app)
      .get(
        `/system/oauth/github/callback?code=tab2-github-code&state=${encodeURIComponent(tab2State)}`,
      )
      .set('Cookie', cookieAfterTab1Callback);
    expect(tab2Cb.status).toBe(302);
    const tab2SetCookieRaw = Array.isArray(tab2Cb.headers['set-cookie'])
      ? tab2Cb.headers['set-cookie'].join('; ')
      : (tab2Cb.headers['set-cookie'] ?? '');
    expect(tab2SetCookieRaw).toContain('Max-Age=0');
    const tab2Redirect = new URL(tab2Cb.headers.location ?? '');
    expect(tab2Redirect.origin + tab2Redirect.pathname).toBe(
      'https://app.acme.dev/login',
    );
    const tab2HandoffCode = tab2Redirect.searchParams.get('code') ?? '';

    const tab2Login = await request(inviteServer.app)
      .post('/system/login')
      .send({ provider: 'oauth', code: tab2HandoffCode });
    expect(tab2Login.status).toBe(200);
    expect(readBody<ApiItemResponse<LoginPayload>>(tab2Login).data.user.id).toBe(
      samUserId,
    );

    // Server without FREEBASE_PUBLIC_URL honors X-Forwarded-Proto: https and validates Host header
    const proxyServer = await createFreebaseServer({
      dbClient: inviteServer.dbClient,
      config: {
        databaseUrl: pg.connectionString,
        jwtSecret: 'test-passwordless-jwt-secret-0123456789abcdef',
        cursorSecret: 'test-passwordless-cursor-secret-0123456789ab',
        authRedirectUrls: ['https://app.acme.dev/auth/callback'],
        googleClientId: 'google-client-id-test',
        googleClientSecret: 'google-client-secret-test',
        triggersWorkerEnabled: false,
        logRequests: false,
      },
      oauthFetchImpl: mockOAuthFetch,
    });

    try {
      const forwardedStart = await request(proxyServer.app)
        .get('/system/oauth/google')
        .set('Host', 'edge.acme.dev')
        .set('X-Forwarded-Proto', 'https, http');
      expect(forwardedStart.status).toBe(302);
      const forwardedAuthUrl = new URL(forwardedStart.headers.location ?? '');
      expect(forwardedAuthUrl.searchParams.get('redirect_uri')).toBe(
        'https://edge.acme.dev/system/oauth/google/callback',
      );
      const forwardedCookieRaw = Array.isArray(forwardedStart.headers['set-cookie'])
        ? forwardedStart.headers['set-cookie'].join('; ')
        : (forwardedStart.headers['set-cookie'] ?? '');
      expect(forwardedCookieRaw).toContain('Secure');

      const malformedHostStart = await request(proxyServer.app)
        .get('/system/oauth/google')
        .set('Host', 'evil.acme.dev/injected\\path')
        .set('X-Forwarded-Proto', 'https');
      expect(malformedHostStart.status).toBe(302);
      const fallbackAuthUrl = new URL(malformedHostStart.headers.location ?? '');
      expect(fallbackAuthUrl.searchParams.get('redirect_uri')).toBe(
        'https://localhost:3000/system/oauth/google/callback',
      );
    } finally {
      await proxyServer.stop();
    }
  });
});
