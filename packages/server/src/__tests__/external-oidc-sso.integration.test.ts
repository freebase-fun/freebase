import { createHmac, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { startTestPostgres, type TestPostgresInstance } from '@freebase-fun/test-harness';
import {
  createFreebaseServer,
  JWKS_ROTATION_COOLDOWN_MS,
  WEBSOCKET_CLOSE_UNAUTHORIZED,
  type FreebaseServerInstance,
  type OidcAsymmetricAlg,
  type WebSocketServerMessage,
} from '../index.js';

const CLERK_ISSUER = 'https://ample-jay-12.clerk.accounts.dev';
const OKTA_ISSUER = 'https://acme.okta.com/oauth2/default';
const AUTH0_ISSUER = 'https://acme.auth0.com';
const EXPECTED_AUDIENCE = 'api://acme';
const INTERNAL_JWT_SECRET = 'oidc-sso-internal-jwt-secret-0123456789abcdef';
const INTERNAL_CURSOR_SECRET = 'oidc-sso-internal-cursor-secret-0123456789ab';

describe('External OIDC & Enterprise SSO (Clerk, Okta, Auth0, Entra) Integration', () => {
  let pg: TestPostgresInstance;
  let openServer: FreebaseServerInstance;
  let inviteServer: FreebaseServerInstance;
  let openWsUrl = '';
  let storageDir = '';
  let adminToken = '';
  let aliceExistingId = '';

  const clerkRsaKey1 = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const clerkRsaKey2 = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const oktaEs256Key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const auth0EddsaKey = generateKeyPairSync('ed25519');
  const attackerRsaKey = generateKeyPairSync('rsa', { modulusLength: 2048 });

  const clerkJwk1 = {
    ...clerkRsaKey1.publicKey.export({ format: 'jwk' }),
    kid: 'key-1',
    use: 'sig',
    alg: 'RS256',
  };
  const clerkJwk2 = {
    ...clerkRsaKey2.publicKey.export({ format: 'jwk' }),
    kid: 'key-2',
    use: 'sig',
    alg: 'RS256',
  };
  const oktaEs256Jwk = {
    ...oktaEs256Key.publicKey.export({ format: 'jwk' }),
    kid: 'okta-es256-1',
    use: 'sig',
    alg: 'ES256',
  };
  const auth0EddsaJwk = {
    ...auth0EddsaKey.publicKey.export({ format: 'jwk' }),
    kid: 'auth0-eddsa-1',
    use: 'sig',
    alg: 'EdDSA',
  };

  let activeClerkJwks: Record<string, unknown>[] = [clerkJwk1];

  const fetchCounts = {
    clerkDiscovery: 0,
    clerkJwks: 0,
    oktaDiscovery: 0,
    oktaJwks: 0,
    auth0Discovery: 0,
    auth0Jwks: 0,
  };

  const mockOidcFetch: typeof fetch = (input) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (url === `${CLERK_ISSUER}/.well-known/openid-configuration`) {
      fetchCounts.clerkDiscovery += 1;
      return Promise.resolve(
        jsonResponse({
          issuer: CLERK_ISSUER,
          jwks_uri: `${CLERK_ISSUER}/.well-known/jwks.json`,
        }),
      );
    }

    if (url === `${CLERK_ISSUER}/.well-known/jwks.json`) {
      fetchCounts.clerkJwks += 1;
      return Promise.resolve(
        jsonResponse({
          keys: activeClerkJwks,
        }),
      );
    }

    if (url === `${OKTA_ISSUER}/.well-known/openid-configuration`) {
      fetchCounts.oktaDiscovery += 1;
      return Promise.resolve(
        jsonResponse({
          issuer: OKTA_ISSUER,
          jwks_uri: `${OKTA_ISSUER}/v1/keys`,
        }),
      );
    }

    if (url === `${OKTA_ISSUER}/v1/keys`) {
      fetchCounts.oktaJwks += 1;
      return Promise.resolve(
        jsonResponse({
          keys: [oktaEs256Jwk],
        }),
      );
    }

    if (url === `${AUTH0_ISSUER}/.well-known/openid-configuration`) {
      fetchCounts.auth0Discovery += 1;
      return Promise.resolve(
        jsonResponse({
          issuer: `${AUTH0_ISSUER}/`,
          jwks_uri: `${AUTH0_ISSUER}/.well-known/jwks.json`,
        }),
      );
    }

    if (url === `${AUTH0_ISSUER}/.well-known/jwks.json`) {
      fetchCounts.auth0Jwks += 1;
      return Promise.resolve(
        jsonResponse({
          keys: [auth0EddsaJwk],
        }),
      );
    }

    return Promise.reject(new Error(`Unexpected OIDC fetch URL in test: ${url}`));
  };

  beforeAll(async () => {
    pg = await startTestPostgres();
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'freebase-oidc-sso-'));

    await pg.pool.query(`
      CREATE TABLE projects (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        owner_id uuid NOT NULL
      );
      CREATE INDEX idx_projects_owner_id ON projects (owner_id);
    `);

    openServer = await createFreebaseServer({
      config: {
        databaseUrl: pg.connectionString,
        jwtSecret: INTERNAL_JWT_SECRET,
        cursorSecret: INTERNAL_CURSOR_SECRET,
        adminEmail: 'admin@acme.dev',
        adminPassword: 'admin-strong-password-123',
        authSignupMode: 'open',
        authDefaultRole: 'member',
        authExternalIssuers: [`${CLERK_ISSUER}/`],
        storageDriver: 'local',
        storageLocalDir: storageDir,
        triggersWorkerEnabled: false,
        logRequests: false,
      },
      oidcFetchImpl: mockOidcFetch,
    });

    const openPort = await openServer.start(0);
    openWsUrl = `ws://127.0.0.1:${openPort}/system/websockets`;

    const adminLoginRes = await request(openServer.app)
      .post('/system/login')
      .send({ email: 'admin@acme.dev', password: 'admin-strong-password-123' });
    expect(adminLoginRes.status).toBe(200);
    adminToken = readBody<ApiItemResponse<LoginPayload>>(adminLoginRes).data.access_token;

    // Seed `member` role with $USER_ID rowFilter & checkFilter on `projects`
    const roleRes = await request(openServer.app)
      .post('/system/roles')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'member', description: 'Authenticated member role' });
    expect(roleRes.status).toBe(201);
    const memberRoleId = readBody<ApiItemResponse<{ id: string }>>(roleRes).data.id;

    const policyRes = await request(openServer.app)
      .post('/system/policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'member-own-projects',
        rules: [
          {
            table: 'projects',
            action: 'read',
            columns: '*',
            rowFilter: { owner_id: { _equals: '$USER_ID' } },
          },
          {
            table: 'projects',
            action: 'create',
            columns: '*',
            checkFilter: { owner_id: { _equals: '$USER_ID' } },
          },
        ],
      });
    expect(policyRes.status).toBe(201);
    const memberPolicyId = readBody<ApiItemResponse<{ id: string }>>(policyRes).data.id;

    const rolePolicyRes = await request(openServer.app)
      .post('/system/role_policies')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role_id: memberRoleId, policy_id: memberPolicyId });
    expect(rolePolicyRes.status).toBe(201);

    // Enable live WebSocket subscriptions on `projects`
    const tablesRes = await request(openServer.app)
      .get('/system/tables')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(tablesRes.status).toBe(200);
    const projectsTableRow = readBody<ApiListResponse<{ id: string; name: string }>>(
      tablesRes,
    ).data.find((t) => t.name === 'projects');
    if (!projectsTableRow) {
      throw new Error('Expected projects row in /system/tables');
    }
    const enableWsRes = await request(openServer.app)
      .patch(`/system/tables/${projectsTableRow.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ websockets_enabled: true });
    expect(enableWsRes.status).toBe(200);

    // Seed invited password user `alice@acme.dev` and attach `member` role
    const aliceRes = await request(openServer.app)
      .post('/system/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'alice@acme.dev',
        password: 'alice-strong-password-123',
        kind: 'human',
      });
    expect(aliceRes.status).toBe(201);
    aliceExistingId = readBody<ApiItemResponse<{ id: string }>>(aliceRes).data.id;

    const aliceRoleRes = await request(openServer.app)
      .post('/system/user_roles')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ user_id: aliceExistingId, role_id: memberRoleId });
    expect(aliceRoleRes.status).toBe(201);

    // Second server instance in `invite_only` mode with AUTH_EXTERNAL_AUDIENCE for Enterprise SSO
    inviteServer = await createFreebaseServer({
      config: {
        databaseUrl: pg.connectionString,
        jwtSecret: INTERNAL_JWT_SECRET,
        cursorSecret: INTERNAL_CURSOR_SECRET,
        authSignupMode: 'invite_only',
        authExternalIssuers: [OKTA_ISSUER, AUTH0_ISSUER, CLERK_ISSUER],
        authExternalAudience: [EXPECTED_AUDIENCE],
        storageDriver: 'local',
        storageLocalDir: storageDir,
        triggersWorkerEnabled: false,
        logRequests: false,
      },
      oidcFetchImpl: mockOidcFetch,
    });
  }, 60_000);

  afterAll(async () => {
    await inviteServer.stop();
    await openServer.stop();
    await pg.stop();
    if (storageDir.length > 0) {
      await rm(storageDir, { recursive: true, force: true });
    }
  });

  it('1. auto-provisions Clerk blank-email RS256 user in open mode with AUTH_DEFAULT_ROLE and caches JWKS across calls', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const clerkToken = signExternalJwt({
      alg: 'RS256',
      kid: 'key-1',
      privateKey: clerkRsaKey1.privateKey,
      payload: {
        iss: CLERK_ISSUER,
        sub: 'user_clerk_1',
        iat: nowSec,
        exp: nowSec + 600,
      },
    });

    expect(fetchCounts.clerkDiscovery).toBe(0);
    expect(fetchCounts.clerkJwks).toBe(0);

    // Initial GET /projects triggers discovery + JWKS fetch once and auto-provisions user + member role
    const initialListRes = await request(openServer.app)
      .get('/projects')
      .set('Authorization', `Bearer ${clerkToken}`);
    expect(initialListRes.status).toBe(200);
    expect(readBody<ApiListResponse>(initialListRes).data).toEqual([]);
    expect(fetchCounts.clerkDiscovery).toBe(1);
    expect(fetchCounts.clerkJwks).toBe(1);

    // Verify system_identities and system_users row in Postgres
    const identityQuery = await pg.pool.query<{
      user_id: string;
      provider: string;
      provider_user_id: string;
      email: string | null;
      password_hash: string | null;
      kind: string;
      status: string;
    }>(
      `
        SELECT
          i.user_id,
          i.provider,
          i.provider_user_id,
          u.email,
          u.password_hash,
          u.kind,
          u.status
        FROM system_identities i
        INNER JOIN system_users u ON u.id = i.user_id
        WHERE i.provider = $1 AND i.provider_user_id = $2
      `,
      [`oidc:${CLERK_ISSUER}`, 'user_clerk_1'],
    );
    expect(identityQuery.rows).toHaveLength(1);
    const provisioned = identityQuery.rows[0];
    if (!provisioned) {
      throw new Error('Expected provisioned Clerk identity row');
    }
    expect(provisioned.email).toBeNull();
    expect(provisioned.password_hash).toBeNull();
    expect(provisioned.kind).toBe('human');
    expect(provisioned.status).toBe('active');

    const clerkUserId = provisioned.user_id;

    // POST /projects under $USER_ID checkFilter succeeds for own user_id and rejects spoofed owner_id
    const spoofedCreate = await request(openServer.app)
      .post('/projects')
      .set('Authorization', `Bearer ${clerkToken}`)
      .send({ name: 'Spoofed Project', owner_id: aliceExistingId });
    expect(spoofedCreate.status).toBe(422);

    const validCreate = await request(openServer.app)
      .post('/projects')
      .set('Authorization', `Bearer ${clerkToken}`)
      .send({ name: 'Clerk Project Alpha', owner_id: clerkUserId });
    expect(validCreate.status).toBe(201);

    // Subsequent GET /projects reuses exact same user_id and hits in-memory JWKS cache (zero extra HTTP fetches)
    const secondListRes = await request(openServer.app)
      .get('/projects')
      .set('Authorization', `Bearer ${clerkToken}`);
    expect(secondListRes.status).toBe(200);
    const listedProjects =
      readBody<ApiListResponse<{ name: string; owner_id: string }>>(secondListRes).data;
    expect(listedProjects).toHaveLength(1);
    expect(listedProjects[0]?.name).toBe('Clerk Project Alpha');
    expect(listedProjects[0]?.owner_id).toBe(clerkUserId);

    expect(fetchCounts.clerkDiscovery).toBe(1);
    expect(fetchCounts.clerkJwks).toBe(1);

    const userCountQuery = await pg.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM system_identities WHERE provider = $1 AND provider_user_id = $2`,
      [`oidc:${CLERK_ISSUER}`, 'user_clerk_1'],
    );
    expect(userCountQuery.rows[0]?.count).toBe('1');
  });

  it('2. verifies ES256 & EdDSA SSO tokens, enforces AUTH_EXTERNAL_AUDIENCE, auto-links invited users, and rejects attacks', async () => {
    const nowSec = Math.floor(Date.now() / 1000);

    // Alice signs in via Okta ES256 token with verified email + matching audience
    const oktaAliceToken = signExternalJwt({
      alg: 'ES256',
      kid: 'okta-es256-1',
      privateKey: oktaEs256Key.privateKey,
      payload: {
        iss: OKTA_ISSUER,
        sub: '00u_okta_alice_99',
        aud: EXPECTED_AUDIENCE,
        email: 'Alice@Acme.dev',
        email_verified: true,
        iat: nowSec,
        nbf: nowSec + 15, // Within 30s clock-skew allowance!
        exp: nowSec + 600,
      },
    });

    const createAliceProject = await request(inviteServer.app)
      .post('/projects')
      .set('Authorization', `Bearer ${oktaAliceToken}`)
      .send({ name: 'Alice Okta SSO Project', owner_id: aliceExistingId });
    expect(createAliceProject.status).toBe(201);

    // Alice's password login continues to work and resolves to the exact same system_users.id
    const passwordLoginRes = await request(inviteServer.app)
      .post('/system/login')
      .send({ email: 'alice@acme.dev', password: 'alice-strong-password-123' });
    expect(passwordLoginRes.status).toBe(200);
    expect(readBody<ApiItemResponse<LoginPayload>>(passwordLoginRes).data.user.id).toBe(
      aliceExistingId,
    );

    // Trailing-slash Auth0 issuer (`https://acme.auth0.com/`) + EdDSA + array `aud` also links to Alice
    const auth0EddsaToken = signExternalJwt({
      alg: 'EdDSA',
      kid: 'auth0-eddsa-1',
      privateKey: auth0EddsaKey.privateKey,
      payload: {
        iss: `${AUTH0_ISSUER}/`,
        sub: 'auth0|alice_eddsa',
        aud: ['https://acme.auth0.com/userinfo', EXPECTED_AUDIENCE],
        email: 'alice@acme.dev',
        email_verified: true,
        iat: nowSec,
        exp: nowSec + 600,
      },
    });

    const auth0ListRes = await request(inviteServer.app)
      .get('/projects')
      .set('Authorization', `Bearer ${auth0EddsaToken}`);
    expect(auth0ListRes.status).toBe(200);
    const aliceProjects =
      readBody<ApiListResponse<{ name: string; owner_id: string }>>(auth0ListRes).data;
    expect(aliceProjects).toHaveLength(1);
    expect(aliceProjects[0]?.name).toBe('Alice Okta SSO Project');

    // Verify both Okta and Auth0 identities point to aliceExistingId
    const aliceIdentities = await pg.pool.query<{ provider: string; user_id: string }>(
      `SELECT provider, user_id FROM system_identities WHERE user_id = $1 ORDER BY provider ASC`,
      [aliceExistingId],
    );
    expect(aliceIdentities.rows).toEqual([
      { provider: `oidc:${AUTH0_ISSUER}`, user_id: aliceExistingId },
      { provider: `oidc:${OKTA_ISSUER}`, user_id: aliceExistingId },
    ]);

    // Wrong `aud` -> 401
    const wrongAudToken = signExternalJwt({
      alg: 'ES256',
      kid: 'okta-es256-1',
      privateKey: oktaEs256Key.privateKey,
      payload: {
        iss: OKTA_ISSUER,
        sub: '00u_okta_alice_99',
        aud: 'api://wrong-service',
        email: 'alice@acme.dev',
        email_verified: true,
        exp: nowSec + 600,
      },
    });
    expect(
      (
        await request(inviteServer.app)
          .get('/projects')
          .set('Authorization', `Bearer ${wrongAudToken}`)
      ).status,
    ).toBe(401);

    // Unverified email (`email_verified: false`) -> 401
    const unverifiedEmailToken = signExternalJwt({
      alg: 'ES256',
      kid: 'okta-es256-1',
      privateKey: oktaEs256Key.privateKey,
      payload: {
        iss: OKTA_ISSUER,
        sub: '00u_unverified_attacker',
        aud: EXPECTED_AUDIENCE,
        email: 'alice@acme.dev',
        email_verified: false,
        exp: nowSec + 600,
      },
    });
    expect(
      (
        await request(inviteServer.app)
          .get('/projects')
          .set('Authorization', `Bearer ${unverifiedEmailToken}`)
      ).status,
    ).toBe(401);

    // Blank/missing email in `invite_only` mode -> 401
    const blankEmailInviteOnlyToken = signExternalJwt({
      alg: 'RS256',
      kid: 'key-1',
      privateKey: clerkRsaKey1.privateKey,
      payload: {
        iss: CLERK_ISSUER,
        sub: 'user_clerk_uninvited_no_email',
        aud: EXPECTED_AUDIENCE,
        exp: nowSec + 600,
      },
    });
    expect(
      (
        await request(inviteServer.app)
          .get('/projects')
          .set('Authorization', `Bearer ${blankEmailInviteOnlyToken}`)
      ).status,
    ).toBe(401);

    // Unknown email in `invite_only` mode -> 401
    const unknownEmailInviteOnlyToken = signExternalJwt({
      alg: 'ES256',
      kid: 'okta-es256-1',
      privateKey: oktaEs256Key.privateKey,
      payload: {
        iss: OKTA_ISSUER,
        sub: '00u_stranger',
        aud: EXPECTED_AUDIENCE,
        email: 'stranger@acme.dev',
        email_verified: true,
        exp: nowSec + 600,
      },
    });
    expect(
      (
        await request(inviteServer.app)
          .get('/projects')
          .set('Authorization', `Bearer ${unknownEmailInviteOnlyToken}`)
      ).status,
    ).toBe(401);

    // Untrusted `iss` -> 401 without touching network
    const untrustedIssToken = signExternalJwt({
      alg: 'ES256',
      kid: 'okta-es256-1',
      privateKey: oktaEs256Key.privateKey,
      payload: {
        iss: 'https://evil-idp.example.com',
        sub: '00u_evil',
        aud: EXPECTED_AUDIENCE,
        email: 'alice@acme.dev',
        email_verified: true,
        exp: nowSec + 600,
      },
    });
    expect(
      (
        await request(inviteServer.app)
          .get('/projects')
          .set('Authorization', `Bearer ${untrustedIssToken}`)
      ).status,
    ).toBe(401);

    // Expired `exp` -> 401
    const expiredToken = signExternalJwt({
      alg: 'ES256',
      kid: 'okta-es256-1',
      privateKey: oktaEs256Key.privateKey,
      payload: {
        iss: OKTA_ISSUER,
        sub: '00u_okta_alice_99',
        aud: EXPECTED_AUDIENCE,
        exp: nowSec - 1,
      },
    });
    expect(
      (
        await request(inviteServer.app)
          .get('/projects')
          .set('Authorization', `Bearer ${expiredToken}`)
      ).status,
    ).toBe(401);

    // Future `nbf` beyond 30s skew -> 401
    const futureNbfToken = signExternalJwt({
      alg: 'ES256',
      kid: 'okta-es256-1',
      privateKey: oktaEs256Key.privateKey,
      payload: {
        iss: OKTA_ISSUER,
        sub: '00u_okta_alice_99',
        aud: EXPECTED_AUDIENCE,
        nbf: nowSec + 120,
        exp: nowSec + 600,
      },
    });
    expect(
      (
        await request(inviteServer.app)
          .get('/projects')
          .set('Authorization', `Bearer ${futureNbfToken}`)
      ).status,
    ).toBe(401);

    // Wrong cryptographic signature -> 401
    const wrongSigToken = signExternalJwt({
      alg: 'RS256',
      kid: 'key-1',
      privateKey: attackerRsaKey.privateKey,
      payload: {
        iss: CLERK_ISSUER,
        sub: 'user_clerk_1',
        aud: EXPECTED_AUDIENCE,
        exp: nowSec + 600,
      },
    });
    expect(
      (
        await request(inviteServer.app)
          .get('/projects')
          .set('Authorization', `Bearer ${wrongSigToken}`)
      ).status,
    ).toBe(401);

    // Algorithm-confusion attack (`alg: 'HS256'` signed with Clerk RSA public key PEM) -> 401
    const publicKeyPem = clerkRsaKey1.publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString();
    const hsConfusionHeader = encodeBase64UrlJson({
      alg: 'HS256',
      typ: 'JWT',
      kid: 'key-1',
    });
    const hsConfusionPayload = encodeBase64UrlJson({
      iss: CLERK_ISSUER,
      sub: 'user_clerk_1',
      aud: EXPECTED_AUDIENCE,
      exp: nowSec + 600,
    });
    const hsConfusionSig = createHmac('sha256', publicKeyPem)
      .update(`${hsConfusionHeader}.${hsConfusionPayload}`)
      .digest('base64url');
    const hsConfusionToken = `${hsConfusionHeader}.${hsConfusionPayload}.${hsConfusionSig}`;
    expect(
      (
        await request(inviteServer.app)
          .get('/projects')
          .set('Authorization', `Bearer ${hsConfusionToken}`)
      ).status,
    ).toBe(401);

    // `alg: 'none'` attack -> 401
    const noneHeader = encodeBase64UrlJson({ alg: 'none', typ: 'JWT' });
    const noneToken = `${noneHeader}.${hsConfusionPayload}.aaa`;
    expect(
      (
        await request(inviteServer.app)
          .get('/projects')
          .set('Authorization', `Bearer ${noneToken}`)
      ).status,
    ).toBe(401);
  });

  it('3. refreshes JWKS once on newly rotated kid and enforces 30s cooldown against unknown-kid spam', async () => {
    const realNow = Date.now.bind(Date);
    const nowSpy = vi
      .spyOn(Date, 'now')
      .mockImplementation(() => realNow() + JWKS_ROTATION_COOLDOWN_MS + 1_000);

    try {
      const nowSec = Math.floor(Date.now() / 1000);
      const discoveryBefore = fetchCounts.clerkDiscovery;
      const jwksBefore = fetchCounts.clerkJwks;

      // Rotate Clerk's published JWKS to include `key-2`
      activeClerkJwks = [clerkJwk1, clerkJwk2];

      const rotatedToken = signExternalJwt({
        alg: 'RS256',
        kid: 'key-2',
        privateKey: clerkRsaKey2.privateKey,
        payload: {
          iss: CLERK_ISSUER,
          sub: 'user_clerk_1',
          iat: nowSec,
          exp: nowSec + 600,
        },
      });

      const rotatedRes = await request(openServer.app)
        .get('/projects')
        .set('Authorization', `Bearer ${rotatedToken}`);
      expect(rotatedRes.status).toBe(200);
      expect(fetchCounts.clerkDiscovery).toBe(discoveryBefore);
      expect(fetchCounts.clerkJwks).toBe(jwksBefore + 1);

      // Spamming unknown `kid`s within the 30s cooldown fails immediately with 401 and ZERO extra JWKS fetches
      const jwksAfterRotation = fetchCounts.clerkJwks;
      for (const fakeKid of ['unknown-kid-a', 'unknown-kid-b', 'unknown-kid-c']) {
        const spamToken = signExternalJwt({
          alg: 'RS256',
          kid: fakeKid,
          privateKey: attackerRsaKey.privateKey,
          payload: {
            iss: CLERK_ISSUER,
            sub: 'user_clerk_1',
            exp: nowSec + 600,
          },
        });
        const spamRes = await request(openServer.app)
          .get('/projects')
          .set('Authorization', `Bearer ${spamToken}`);
        expect(spamRes.status).toBe(401);
      }

      expect(fetchCounts.clerkJwks).toBe(jwksAfterRotation);
      expect(fetchCounts.clerkDiscovery).toBe(discoveryBefore);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('4. authenticates live WebSockets with external Clerk tokens, enforces exp unless refreshed, and cuts off immediately on user suspension', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const wsClerkSub = 'user_clerk_ws_live';

    const initialToken = signExternalJwt({
      alg: 'RS256',
      kid: 'key-2',
      privateKey: clerkRsaKey2.privateKey,
      payload: {
        iss: CLERK_ISSUER,
        sub: wsClerkSub,
        iat: nowSec,
        exp: nowSec + 600,
      },
    });

    // Connect over WebSocket using Authorization header with Clerk RS256 token
    const wsClient = await WsTestClient.connect(openWsUrl, {
      Authorization: `Bearer ${initialToken}`,
    });

    try {
      wsClient.send({
        type: 'subscribe',
        id: 'sub-own-projects',
        table: 'projects',
      });
      const subAck = await wsClient.waitForMessage(
        (m) => m.type === 'subscribed' && m.id === 'sub-own-projects',
      );
      expect(subAck.type).toBe('subscribed');

      // Look up provisioned user ID for wsClerkSub
      const wsUserLookup = await pg.pool.query<{ user_id: string }>(
        `SELECT user_id FROM system_identities WHERE provider = $1 AND provider_user_id = $2`,
        [`oidc:${CLERK_ISSUER}`, wsClerkSub],
      );
      const wsClerkUserId = wsUserLookup.rows[0]?.user_id;
      expect(wsClerkUserId).toBeDefined();
      if (!wsClerkUserId) {
        throw new Error('Expected provisioned WebSocket Clerk user');
      }

      // Row created for a DIFFERENT user (Alice) must NOT be delivered due to $USER_ID read policy
      const alicePostRes = await request(openServer.app)
        .post('/projects')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Alice Private WS Project', owner_id: aliceExistingId });
      expect(alicePostRes.status).toBe(201);
      await wsClient.assertNoEventWithin(120);

      // Row created for wsClerkUserId IS delivered live over WebSocket!
      const ownPostRes = await request(openServer.app)
        .post('/projects')
        .set('Authorization', `Bearer ${initialToken}`)
        .send({ name: 'Clerk Live WS Project', owner_id: wsClerkUserId });
      expect(ownPostRes.status).toBe(201);

      const liveEvent = await wsClient.waitForMessage(
        (m) => m.type === 'event' && m.id === 'sub-own-projects',
      );
      expect(liveEvent).toMatchObject({
        type: 'event',
        id: 'sub-own-projects',
        table: 'projects',
        action: 'create',
        data: {
          name: 'Clerk Live WS Project',
          owner_id: wsClerkUserId,
        },
      });

      // Short-lived token refreshed BEFORE expiry keeps socket alive past original exp
      const shortExpSec = Math.ceil(Date.now() / 1000) + 1;
      const shortLivedToken = signExternalJwt({
        alg: 'RS256',
        kid: 'key-2',
        privateKey: clerkRsaKey2.privateKey,
        payload: {
          iss: CLERK_ISSUER,
          sub: wsClerkSub,
          exp: shortExpSec,
        },
      });
      wsClient.send({ type: 'auth', token: shortLivedToken });
      const shortAuthAck = await wsClient.waitForMessage((m) => m.type === 'auth');
      expect(shortAuthAck).toEqual({
        type: 'auth',
        status: 'ok',
        user_id: wsClerkUserId,
      });

      const refreshedToken = signExternalJwt({
        alg: 'RS256',
        kid: 'key-2',
        privateKey: clerkRsaKey2.privateKey,
        payload: {
          iss: CLERK_ISSUER,
          sub: wsClerkSub,
          exp: Math.floor(Date.now() / 1000) + 600,
        },
      });
      wsClient.send({ type: 'auth', token: refreshedToken });
      const refreshAck = await wsClient.waitForMessage((m) => m.type === 'auth');
      expect(refreshAck).toEqual({
        type: 'auth',
        status: 'ok',
        user_id: wsClerkUserId,
      });

      // Wait past shortExpSec — socket must still be open because it was refreshed!
      const waitPastShortExpMs = Math.max(250, shortExpSec * 1000 - Date.now() + 250);
      await new Promise((resolve) => setTimeout(resolve, waitPastShortExpMs));
      expect(wsClient.closeInfo).toBeNull();

      // Separate short-lived WebSocket NOT refreshed closes automatically on exp!
      const unrefreshedExpSec = Math.ceil(Date.now() / 1000) + 1;
      const unrefreshedToken = signExternalJwt({
        alg: 'RS256',
        kid: 'key-2',
        privateKey: clerkRsaKey2.privateKey,
        payload: {
          iss: CLERK_ISSUER,
          sub: wsClerkSub,
          exp: unrefreshedExpSec,
        },
      });
      const expiringClient = await WsTestClient.connect(openWsUrl, {
        Authorization: `Bearer ${unrefreshedToken}`,
      });
      const expiryClose = await expiringClient.waitForClose(4000);
      expect(expiryClose.code).toBe(WEBSOCKET_CLOSE_UNAUTHORIZED);

      // Suspending wsClerkUserId immediately closes active wsClient AND rejects next REST call with 401!
      const suspendRes = await request(openServer.app)
        .patch(`/system/users/${wsClerkUserId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'suspended' });
      expect(suspendRes.status).toBe(200);

      const suspendClose = await wsClient.waitForClose(4000);
      expect(suspendClose.code).toBe(WEBSOCKET_CLOSE_UNAUTHORIZED);

      const restAfterSuspend = await request(openServer.app)
        .get('/projects')
        .set('Authorization', `Bearer ${refreshedToken}`);
      expect(restAfterSuspend.status).toBe(401);
    } finally {
      await wsClient.close();
    }
  });
});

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

function signExternalJwt(params: {
  alg: Extract<OidcAsymmetricAlg, 'RS256' | 'ES256' | 'EdDSA'>;
  kid?: string;
  privateKey: KeyObject;
  payload: Record<string, unknown>;
}): string {
  const header: Record<string, unknown> = {
    alg: params.alg,
    typ: 'JWT',
    ...(params.kid !== undefined ? { kid: params.kid } : {}),
  };
  const encodedHeader = encodeBase64UrlJson(header);
  const encodedPayload = encodeBase64UrlJson(params.payload);
  const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`, 'utf8');

  let sig: Buffer;
  if (params.alg === 'RS256') {
    sig = sign('sha256', signingInput, params.privateKey);
  } else if (params.alg === 'ES256') {
    sig = sign('sha256', signingInput, {
      key: params.privateKey,
      dsaEncoding: 'ieee-p1363',
    });
  } else {
    sig = sign(null, signingInput, params.privateKey);
  }

  return `${encodedHeader}.${encodedPayload}.${sig.toString('base64url')}`;
}

function encodeBase64UrlJson(obj: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function readBody<T>(res: { body: T }): T {
  return res.body;
}

interface ApiItemResponse<T = Record<string, unknown>> {
  data: T;
}

interface ApiListResponse<T = Record<string, unknown>> {
  data: T[];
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
