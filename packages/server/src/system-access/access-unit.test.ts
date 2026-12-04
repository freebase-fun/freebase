import { constants, createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createAccessGate } from '../access/access-gate.js';
import { createAnonymousActor } from '../auth/request-actor.js';
import { loadServerConfig, SERVER_CONFIG_SPECS } from '../config/server-config.js';
import type { DatabaseClient } from '../db/database-types.js';
import { createMailer } from '../email/mailer.js';
import { AppError } from '../errors/app-error.js';
import { createMcpServer } from '../mcp/mcp-server.js';
import type { SchemaRegistry } from '../schema/schema-types.js';
import { verifyWebSocketBearerToken } from '../websockets/websocket-auth.js';
import {
  createBearerTokenVerifier,
  extractBearerTokenFromHeader,
  extractUnverifiedJwtExpirationMs,
} from './bearer-token-verifier.js';
import {
  appendQueryParamToUrl,
  normalizeAndValidateEmail,
  resolveAllowedMagicLinkRedirectUrl,
  resolveAllowedOAuthRedirectUrl,
} from './identity-resolver.js';
import { MAX_SAFE_EXP_SECONDS, signAccessToken, verifyAccessToken } from './jwt.js';
import {
  createExternalOidcTokenVerifier,
  JWKS_CACHE_TTL_MS,
  MAX_OIDC_RESPONSE_BYTES,
} from './oidc-token-verifier.js';
import { hashPassword, verifyPassword } from './password-hash.js';

describe('password-hash (scrypt)', () => {
  it('hashes passwords in scrypt$<saltHex>$<derivedHex> format with a 16-byte random salt', async () => {
    const first = await hashPassword('CorrectHorseBatteryStaple!');
    const second = await hashPassword('CorrectHorseBatteryStaple!');

    expect(first).not.toBe(second);

    const parts = first.split('$');
    expect(parts).toHaveLength(3);
    expect(parts[0]).toBe('scrypt');
    expect(parts[1]).toMatch(/^[0-9a-f]{32}$/);
    expect(parts[2]).toMatch(/^[0-9a-f]{128}$/);
  });

  it('verifies matching passwords and rejects non-matching passwords', async () => {
    const stored = await hashPassword('s3cr3t-p@ssw0rd-🚀');

    await expect(verifyPassword('s3cr3t-p@ssw0rd-🚀', stored)).resolves.toBe(true);
    await expect(verifyPassword('s3cr3t-p@ssw0rd-wrong', stored)).resolves.toBe(false);
    await expect(verifyPassword('', stored)).resolves.toBe(false);
  });

  it('safely returns false on malformed or tampered stored hashes', async () => {
    const valid = await hashPassword('hunter22');
    const [prefix, saltHex, derivedHex] = valid.split('$');
    if (!prefix || !saltHex || !derivedHex) {
      throw new Error('Expected 3-segment scrypt hash');
    }
    const flippedLastChar =
      derivedHex.slice(0, -1) + (derivedHex.endsWith('0') ? '1' : '0');
    const tampered = `${prefix}$${saltHex}$${flippedLastChar}`;

    await expect(verifyPassword('hunter22', tampered)).resolves.toBe(false);
    await expect(verifyPassword('hunter22', '')).resolves.toBe(false);
    await expect(verifyPassword('hunter22', 'bcrypt$deadbeef$cafebabe')).resolves.toBe(
      false,
    );
    await expect(verifyPassword('hunter22', 'scrypt$xyz$1234')).resolves.toBe(false);
    await expect(verifyPassword('hunter22', 'scrypt$abc$1234')).resolves.toBe(false);
  });

  it('enforces the 256-byte UTF-8 password cap in hashPassword and verifyPassword', async () => {
    const exact256Bytes = 'a'.repeat(256);
    const exactHash = await hashPassword(exact256Bytes);
    await expect(verifyPassword(exact256Bytes, exactHash)).resolves.toBe(true);

    const ascii257Bytes = 'a'.repeat(257);
    await expect(hashPassword(ascii257Bytes)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 422,
    });
    await expect(verifyPassword(ascii257Bytes, exactHash)).resolves.toBe(false);

    // 65 4-byte UTF-8 emojis = 65 characters (< 256 chars) but 260 UTF-8 bytes (> 256 bytes)
    const multibyte260Bytes = '🚀'.repeat(65);
    await expect(hashPassword(multibyte260Bytes)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 422,
    });
    await expect(verifyPassword(multibyte260Bytes, exactHash)).resolves.toBe(false);
  });
});

describe('jwt (RFC 7519 HS256)', () => {
  const secret = 'test-jwt-secret-with-high-entropy-0123456789';
  const userId = '550e8400-e29b-41d4-a716-446655440000';

  it('signs minimal HS256 tokens holding ONLY { sub, iat, exp } and verifies them', () => {
    const now = 1_750_000_000;
    const token = signAccessToken(userId, secret, 900, now);

    const segments = token.split('.');
    expect(segments).toHaveLength(3);
    const [headerB64, payloadB64] = segments;
    if (!headerB64 || !payloadB64) {
      throw new Error('Expected JWT header and payload segments');
    }

    const decodedHeader = JSON.parse(
      Buffer.from(headerB64, 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    const decodedPayload = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8'),
    ) as Record<string, unknown>;

    expect(decodedHeader).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(Object.keys(decodedPayload).sort()).toEqual(['exp', 'iat', 'sub']);
    expect(decodedPayload).toEqual({
      sub: userId,
      iat: now,
      exp: now + 900,
    });

    const verified = verifyAccessToken(token, secret, now + 899);
    expect(verified).toEqual({
      userId,
      iat: now,
      exp: now + 900,
    });
  });

  it('rejects expired tokens at or after exp with UNAUTHORIZED', () => {
    const now = 1_750_000_000;
    const token = signAccessToken(userId, secret, 900, now);

    expect(() => verifyAccessToken(token, secret, now + 900)).toThrowError(AppError);

    let expiredErr: unknown;
    try {
      verifyAccessToken(token, secret, now + 901);
    } catch (err) {
      expiredErr = err;
    }
    expect(expiredErr).toBeInstanceOf(AppError);
    expect(expiredErr).toMatchObject({
      code: 'UNAUTHORIZED',
      status: 401,
    });
  });

  it('rejects tampered payloads, wrong secrets, alg=none attacks, and malformed tokens', () => {
    const now = 1_750_000_000;
    const token = signAccessToken(userId, secret, 900, now);
    const [headerSeg, _payloadSeg, sigSeg] = token.split('.');

    // Wrong secret
    expect(() => verifyAccessToken(token, 'different-secret', now)).toThrowError(
      AppError,
    );

    // Tampered payload with original signature
    const escalatedPayload = Buffer.from(
      JSON.stringify({
        sub: '00000000-0000-0000-0000-000000000001',
        iat: now,
        exp: now + 900,
      }),
      'utf8',
    ).toString('base64url');
    expect(() =>
      verifyAccessToken(`${headerSeg}.${escalatedPayload}.${sigSeg}`, secret, now),
    ).toThrowError(AppError);

    // alg: "none" attack
    const noneHeader = Buffer.from(
      JSON.stringify({ alg: 'none', typ: 'JWT' }),
      'utf8',
    ).toString('base64url');
    expect(() =>
      verifyAccessToken(`${noneHeader}.${escalatedPayload}.`, secret, now),
    ).toThrowError(AppError);

    // Valid HMAC signature over non-HS256 header
    const wrongAlgHeader = Buffer.from(
      JSON.stringify({ alg: 'HS512', typ: 'JWT' }),
      'utf8',
    ).toString('base64url');
    const wrongAlgSig = createHmac('sha256', secret)
      .update(`${wrongAlgHeader}.${escalatedPayload}`)
      .digest('base64url');
    expect(() =>
      verifyAccessToken(
        `${wrongAlgHeader}.${escalatedPayload}.${wrongAlgSig}`,
        secret,
        now,
      ),
    ).toThrowError(AppError);

    // Empty sub signed with valid secret
    const emptySubToken = signAccessToken('', secret, 900, now);
    expect(() => verifyAccessToken(emptySubToken, secret, now)).toThrowError(AppError);

    // Header crit extension rejected even with valid HMAC signature
    const critHeader = Buffer.from(
      JSON.stringify({ alg: 'HS256', typ: 'JWT', crit: ['exp'] }),
      'utf8',
    ).toString('base64url');
    const validPayload = Buffer.from(
      JSON.stringify({ sub: userId, iat: now, exp: now + 900 }),
      'utf8',
    ).toString('base64url');
    const critSig = createHmac('sha256', secret)
      .update(`${critHeader}.${validPayload}`)
      .digest('base64url');
    expect(() =>
      verifyAccessToken(`${critHeader}.${validPayload}.${critSig}`, secret, now),
    ).toThrowError(AppError);

    // exp exceeding MAX_SAFE_EXP_SECONDS rejected even with valid HMAC signature
    const unsafeExpPayload = Buffer.from(
      JSON.stringify({ sub: userId, iat: now, exp: MAX_SAFE_EXP_SECONDS + 1 }),
      'utf8',
    ).toString('base64url');
    const unsafeExpHeader = Buffer.from(
      JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
      'utf8',
    ).toString('base64url');
    const unsafeExpSig = createHmac('sha256', secret)
      .update(`${unsafeExpHeader}.${unsafeExpPayload}`)
      .digest('base64url');
    expect(() =>
      verifyAccessToken(
        `${unsafeExpHeader}.${unsafeExpPayload}.${unsafeExpSig}`,
        secret,
        now,
      ),
    ).toThrowError(AppError);

    // Structural malformations
    expect(() => verifyAccessToken('', secret, now)).toThrowError(AppError);
    expect(() => verifyAccessToken('only.two', secret, now)).toThrowError(AppError);
    expect(() => verifyAccessToken('a.b.c.d', secret, now)).toThrowError(AppError);
  });
});

describe('mailer', () => {
  it('records log transport messages up to 100 entries without leaking body tokens to stdout', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const mailer = createMailer({
        emailTransport: 'log',
        emailFrom: 'noreply@example.com',
        smtpPort: 587,
        smtpSecure: false,
      });

      for (let i = 0; i < 105; i += 1) {
        await mailer.send({
          to: `user${i}@example.com`,
          subject: 'Reset your password',
          text: `Secret token: super-secret-reset-token-${i}`,
        });
      }

      expect(mailer.sentMessages).toHaveLength(100);
      expect(mailer.sentMessages[0]?.to).toBe('user5@example.com');
      expect(mailer.sentMessages[99]?.to).toBe('user104@example.com');

      const loggedOutput = infoSpy.mock.calls.map((args) => args.join(' ')).join('\n');
      expect(loggedOutput).not.toContain('super-secret-reset-token');
    } finally {
      infoSpy.mockRestore();
    }
  });

  it('does not retain sentMessages in memory when emailTransport !== "log"', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    try {
      const webhookMailer = createMailer({
        emailTransport: 'webhook',
        emailFrom: 'noreply@example.com',
        emailWebhookUrl: 'https://hooks.example.com/email',
        smtpPort: 587,
        smtpSecure: false,
      });

      await webhookMailer.send({
        to: 'alice@example.com',
        subject: 'Reset your password',
        text: 'Reset token: secret-token',
      });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(webhookMailer.sentMessages).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('createAccessGate bootstrapOpenAccess guardrails', () => {
  it('denies system_* tables even when bootstrapOpenAccess is true and policyProvider is undefined', async () => {
    const gate = createAccessGate({ bootstrapOpenAccess: true });
    const anon = createAnonymousActor();

    const userTableDecision = await gate.authorizeTableAction(anon, 'posts', 'create');
    expect(userTableDecision.allowed).toBe(true);

    for (const sysTable of ['system_users', 'system_api_tokens', 'system_files']) {
      const sysDecision = await gate.authorizeTableAction(anon, sysTable, 'read');
      expect(sysDecision.allowed).toBe(false);
    }
  });
});

describe('passwordless & OAuth config and redirect allowlists', () => {
  const baseEnv = { DATABASE_URL: 'postgres://localhost:5432/test' };

  it('defaults AUTH_SIGNUP_MODE to invite_only and validates OAuth client/redirect pairings', () => {
    const defaults = loadServerConfig(baseEnv);
    expect(defaults.authSignupMode).toBe('invite_only');
    expect(defaults.authDefaultRole).toBeUndefined();
    expect(defaults.authRedirectUrls).toEqual([]);
    expect(defaults.magicLinkTtlSeconds).toBe(900);
    expect(defaults.magicLinkUrlBase).toBe('http://localhost:3000/login');

    expect(() =>
      loadServerConfig({ ...baseEnv, AUTH_SIGNUP_MODE: 'invalid_mode' }),
    ).toThrow(/AUTH_SIGNUP_MODE/);

    expect(() => loadServerConfig({ ...baseEnv, GOOGLE_CLIENT_ID: 'gid-only' })).toThrow(
      /GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/,
    );

    expect(() =>
      loadServerConfig({ ...baseEnv, GITHUB_CLIENT_SECRET: 'gh-secret-only' }),
    ).toThrow(/GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET/);

    expect(() =>
      loadServerConfig({
        ...baseEnv,
        GOOGLE_CLIENT_ID: 'gid',
        GOOGLE_CLIENT_SECRET: 'gsecret',
      }),
    ).toThrow(/AUTH_REDIRECT_URLS/);

    const validOAuth = loadServerConfig({
      ...baseEnv,
      AUTH_SIGNUP_MODE: 'open',
      AUTH_DEFAULT_ROLE: 'member',
      AUTH_REDIRECT_URLS:
        'https://app.example.com/auth/callback, http://localhost:5173/login',
      GOOGLE_CLIENT_ID: 'gid',
      GOOGLE_CLIENT_SECRET: 'gsecret',
    });
    expect(validOAuth.authSignupMode).toBe('open');
    expect(validOAuth.authDefaultRole).toBe('member');
    expect(validOAuth.authRedirectUrls).toEqual([
      'https://app.example.com/auth/callback',
      'http://localhost:5173/login',
    ]);
  });

  it('blocks open-redirect URLs, embedded credentials, and URL hashes while allowing exact configured callbacks', () => {
    const cfg = {
      magicLinkUrlBase: 'https://app.example.com/magic',
      authRedirectUrls: [
        'https://app.example.com/callback',
        'http://localhost:5173/auth',
      ],
    };

    expect(resolveAllowedMagicLinkRedirectUrl(undefined, cfg)).toBe(
      'https://app.example.com/magic',
    );
    expect(
      resolveAllowedMagicLinkRedirectUrl('https://app.example.com/callback/', cfg),
    ).toBe('https://app.example.com/callback/');
    expect(() =>
      resolveAllowedMagicLinkRedirectUrl('https://evil.example.com/callback', cfg),
    ).toThrow(/AUTH_REDIRECT_URLS/);

    expect(resolveAllowedOAuthRedirectUrl(undefined, cfg)).toBe(
      'https://app.example.com/callback',
    );
    expect(resolveAllowedOAuthRedirectUrl('http://localhost:5173/auth', cfg)).toBe(
      'http://localhost:5173/auth',
    );
    expect(() =>
      resolveAllowedOAuthRedirectUrl('https://app.example.com/callback#leak', cfg),
    ).toThrow(/hash/);
    expect(() =>
      resolveAllowedOAuthRedirectUrl('https://app.example.com/callback#', cfg),
    ).toThrow(/hash/);
    expect(() =>
      resolveAllowedMagicLinkRedirectUrl('https://app.example.com/callback#', cfg),
    ).toThrow(/hash/);
    expect(() =>
      resolveAllowedOAuthRedirectUrl('https://app.example.com\\callback', cfg),
    ).toThrow(/backslash/);
    expect(() =>
      loadServerConfig({
        ...baseEnv,
        MAGIC_LINK_URL_BASE: 'https://app.example.com/magic#',
      }),
    ).toThrow(/hash/);
    expect(() =>
      loadServerConfig({
        ...baseEnv,
        AUTH_REDIRECT_URLS: 'https://app.example.com/callback\\evil',
      }),
    ).toThrow(/backslash/);
    expect(() => resolveAllowedOAuthRedirectUrl('javascript:alert(1)', cfg)).toThrow(
      /http/,
    );

    expect(appendQueryParamToUrl('https://app.example.com/login?', 'token', 'abc')).toBe(
      'https://app.example.com/login?token=abc',
    );
    expect(
      appendQueryParamToUrl('https://app.example.com/login?next=%2Fhome', 'token', 'abc'),
    ).toBe('https://app.example.com/login?next=%2Fhome&token=abc');

    const freebasePublicSpec = SERVER_CONFIG_SPECS.find(
      (s) => s.configKey === 'freebasePublicUrl',
    );
    expect(freebasePublicSpec?.description).toContain('/system/oauth/:provider/callback');
    const emailFromSpec = SERVER_CONFIG_SPECS.find((s) => s.configKey === 'emailFrom');
    expect(emailFromSpec?.description).toContain(
      'password reset, magic-link sign-in, and transactional emails',
    );
    const signupModeSpec = SERVER_CONFIG_SPECS.find(
      (s) => s.configKey === 'authSignupMode',
    );
    expect(signupModeSpec?.description).toContain(
      'magic-link, social, and external OIDC sign-in',
    );

    expect(normalizeAndValidateEmail('  Sam@Example.com  ')).toBe('sam@example.com');
    expect(() => normalizeAndValidateEmail('not-an-email')).toThrow(/email/);
  });
});

describe('shared bearer-token-verifier & websocket-auth delegation', () => {
  it('extracts Bearer tokens strictly and rejects malformed Authorization headers', () => {
    expect(extractBearerTokenFromHeader(undefined)).toBeNull();
    expect(extractBearerTokenFromHeader('')).toBeNull();
    expect(extractBearerTokenFromHeader('   ')).toBeNull();
    expect(extractBearerTokenFromHeader([])).toBeNull();
    expect(extractBearerTokenFromHeader(['   '])).toBeNull();

    expect(extractBearerTokenFromHeader('Bearer tok_123')).toBe('tok_123');
    expect(extractBearerTokenFromHeader('  bearer   tok_456  ')).toBe('tok_456');
    expect(extractBearerTokenFromHeader(['Bearer tok_789'])).toBe('tok_789');

    expect(() => extractBearerTokenFromHeader('Basic dXNlcjpwYXNz')).toThrowError(
      AppError,
    );
    expect(() => extractBearerTokenFromHeader('Bearer')).toThrowError(AppError);
    expect(() => extractBearerTokenFromHeader('Bearer a b')).toThrowError(AppError);
    expect(() =>
      extractBearerTokenFromHeader(['Bearer tok_1', 'Bearer tok_2']),
    ).toThrowError(AppError);
  });

  it('extracts unverified JWT exp in ms for RS256/custom tokens and supports externalTokenVerifier hook', async () => {
    const expSeconds = 1_800_000_000;
    const rs256Header = Buffer.from(
      JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'key-1' }),
      'utf8',
    ).toString('base64url');
    const rs256Payload = Buffer.from(
      JSON.stringify({
        iss: 'https://clerk.example.com',
        sub: 'user_ext_123',
        exp: expSeconds,
      }),
      'utf8',
    ).toString('base64url');
    const fakeSignature = Buffer.from('rsa-signature-bytes', 'utf8').toString(
      'base64url',
    );
    const externalJwt = `${rs256Header}.${rs256Payload}.${fakeSignature}`;

    expect(extractUnverifiedJwtExpirationMs(externalJwt)).toBe(expSeconds * 1000);
    expect(extractUnverifiedJwtExpirationMs('opaque-custom-token')).toBeNull();
    expect(extractUnverifiedJwtExpirationMs('not.valid.json')).toBeNull();

    const unsafeExpPayload = Buffer.from(
      JSON.stringify({ sub: 'user_ext_123', exp: MAX_SAFE_EXP_SECONDS + 1 }),
      'utf8',
    ).toString('base64url');
    expect(
      extractUnverifiedJwtExpirationMs(
        `${rs256Header}.${unsafeExpPayload}.${fakeSignature}`,
      ),
    ).toBeNull();

    const stubDb = {
      withTimeout: vi.fn(),
    } as unknown as DatabaseClient;

    const externalVerifySpy = vi.fn().mockResolvedValue({
      actor: {
        userId: '550e8400-e29b-41d4-a716-446655440000',
        isAdmin: false,
        roleIds: [],
        userKind: 'human',
      },
      expiresAtMs: expSeconds * 1000,
      apiTokenId: null,
    });

    const verifier = createBearerTokenVerifier({
      dbClient: stubDb,
      databaseSchema: 'public',
      jwtSecret: 'hs256-internal-secret-0123456789abcdef',
      externalTokenVerifier: {
        verifyExternalToken: externalVerifySpy,
      },
    });

    const verifiedExternal = await verifier.verifyBearerToken(externalJwt);
    expect(externalVerifySpy).toHaveBeenCalledTimes(1);
    expect(externalVerifySpy).toHaveBeenCalledWith(externalJwt);
    expect(verifiedExternal).toEqual({
      actor: {
        userId: '550e8400-e29b-41d4-a716-446655440000',
        isAdmin: false,
        roleIds: [],
        userKind: 'human',
      },
      expiresAtMs: expSeconds * 1000,
      apiTokenId: null,
    });

    // Short/malformed freebase_ API tokens fail directly without invoking externalTokenVerifier
    await expect(verifier.verifyBearerToken('freebase_short')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(externalVerifySpy).toHaveBeenCalledTimes(1);

    // Invalid/expired built-in HS256 JWTs fail fast in memory WITHOUT invoking externalTokenVerifier
    const expiredHs256 = signAccessToken(
      '550e8400-e29b-41d4-a716-446655440000',
      'hs256-internal-secret-0123456789abcdef',
      60,
      1_700_000_000,
    );
    await expect(verifier.verifyBearerToken(expiredHs256)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    const wrongSecretHs256 = signAccessToken(
      '550e8400-e29b-41d4-a716-446655440000',
      'wrong-secret-0123456789abcdef',
      900,
      Math.floor(Date.now() / 1000),
    );
    await expect(verifier.verifyBearerToken(wrongSecretHs256)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(externalVerifySpy).toHaveBeenCalledTimes(1);

    // Custom authResolver on WebSockets extracts exp from RS256 payload cleanly
    const wsVerified = await verifyWebSocketBearerToken(externalJwt, {
      dbClient: stubDb,
      config: {
        databaseSchema: 'public',
        jwtSecret: 'hs256-internal-secret-0123456789abcdef',
        enableSystemTables: true,
      },
      customAuthResolver: {
        resolveActor: () => ({
          userId: '550e8400-e29b-41d4-a716-446655440000',
          isAdmin: false,
          roleIds: [],
          userKind: 'human',
        }),
      },
    });
    expect(wsVerified.expiresAtMs).toBe(expSeconds * 1000);
    expect(wsVerified.apiTokenId).toBeNull();
    expect(wsVerified.actor.userId).toBe('550e8400-e29b-41d4-a716-446655440000');
  });
});

describe('external OIDC config & createExternalOidcTokenVerifier unit guardrails', () => {
  const baseEnv = { DATABASE_URL: 'postgres://localhost:5432/test' };

  it('validates and canonicalizes AUTH_EXTERNAL_ISSUERS and AUTH_EXTERNAL_AUDIENCE across dev and production', () => {
    const defaults = loadServerConfig(baseEnv);
    expect(defaults.authExternalIssuers).toEqual([]);
    expect(defaults.authExternalAudience).toEqual([]);

    const parsed = loadServerConfig({
      ...baseEnv,
      AUTH_EXTERNAL_ISSUERS:
        ' https://acme.auth0.com/ , https://acme.auth0.com , http://127.0.0.1:4000/oidc/// ',
      AUTH_EXTERNAL_AUDIENCE: ' api://acme , https://api.acme.dev , api://acme ',
    });
    expect(parsed.authExternalIssuers).toEqual([
      'https://acme.auth0.com',
      'http://127.0.0.1:4000/oidc',
    ]);
    expect(parsed.authExternalAudience).toEqual(['api://acme', 'https://api.acme.dev']);

    // Disallow credentials, query strings, hash fragments, backslashes, and non-http(s) schemes
    expect(() =>
      loadServerConfig({
        ...baseEnv,
        AUTH_EXTERNAL_ISSUERS: 'https://user:pass@acme.auth0.com',
      }),
    ).toThrow(/credentials/);
    expect(() =>
      loadServerConfig({
        ...baseEnv,
        AUTH_EXTERNAL_ISSUERS: 'https://acme.auth0.com?tenant=1',
      }),
    ).toThrow(/query/);
    expect(() =>
      loadServerConfig({
        ...baseEnv,
        AUTH_EXTERNAL_ISSUERS: 'https://acme.auth0.com?',
      }),
    ).toThrow(/query/);
    expect(() =>
      loadServerConfig({
        ...baseEnv,
        AUTH_EXTERNAL_ISSUERS: 'https://acme.auth0.com#frag',
      }),
    ).toThrow(/hash/);
    expect(() =>
      loadServerConfig({
        ...baseEnv,
        AUTH_EXTERNAL_ISSUERS: 'https://acme.auth0.com\\evil',
      }),
    ).toThrow(/backslash/);
    expect(() =>
      loadServerConfig({
        ...baseEnv,
        AUTH_EXTERNAL_ISSUERS: 'ftp://acme.auth0.com',
      }),
    ).toThrow(/http/);

    // Production requires https:// on AUTH_EXTERNAL_ISSUERS
    const prodEnv = {
      ...baseEnv,
      NODE_ENV: 'production',
      JWT_SECRET: 'prod-jwt-secret-with-more-than-32-characters-entropy',
      CURSOR_SECRET: 'prod-cursor-secret-with-more-than-32-chars-entropy',
    };
    expect(() =>
      loadServerConfig({
        ...prodEnv,
        AUTH_EXTERNAL_ISSUERS: 'http://localhost:4000',
      }),
    ).toThrow(/https:\/\/ in production/);
    expect(
      loadServerConfig({
        ...prodEnv,
        AUTH_EXTERNAL_ISSUERS: 'https://ample-jay-12.clerk.accounts.dev/',
      }).authExternalIssuers,
    ).toEqual(['https://ample-jay-12.clerk.accounts.dev']);
  });

  it('verifies PS256 & ES384, supports single-key unnamed JWKS, blocks SSRF/oversize responses, and refreshes after 1h TTL', async () => {
    const issuer = 'https://sso.acme.test';
    const userId = '550e8400-e29b-41d4-a716-446655440000';
    let fakeNowMs = 1_750_000_000_000;

    const pssRsaKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const es384Key = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });

    // Unnamed single signing key + encryption key (which should be ignored so totalKeys === 1!)
    const unnamedRsaJwk = {
      ...pssRsaKey.publicKey.export({ format: 'jwk' }),
      use: 'sig',
    };
    const encRsaJwk = {
      ...pssRsaKey.publicKey.export({ format: 'jwk' }),
      kid: 'enc-only',
      use: 'enc',
    };
    const malformedJwk = { kty: 'RSA', n: '!!!not-valid-key!!!', kid: 'bad-jwk' };
    const es384Jwk = {
      ...es384Key.publicKey.export({ format: 'jwk' }),
      kid: 'es384-1',
      use: 'sig',
    };

    let currentJwks: unknown[] = [unnamedRsaJwk, encRsaJwk, malformedJwk];
    let currentJwksUri = `${issuer}/jwks`;
    let oversizeDiscovery = false;
    let discoveryFetches = 0;

    const stubDb = {
      withTimeout: vi.fn().mockResolvedValue({
        id: userId,
        is_admin: false,
        status: 'active',
        kind: 'human',
      }),
    } as unknown as DatabaseClient;

    const mockFetch: typeof fetch = (input) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url === `${issuer}/.well-known/openid-configuration`) {
        discoveryFetches += 1;
        if (oversizeDiscovery) {
          const hugePayload = 'x'.repeat(MAX_OIDC_RESPONSE_BYTES + 1024);
          return Promise.resolve(new Response(hugePayload, { status: 200 }));
        }
        return Promise.resolve(
          new Response(JSON.stringify({ issuer, jwks_uri: currentJwksUri }), {
            status: 200,
          }),
        );
      }
      if (url === `${issuer}/jwks`) {
        return Promise.resolve(
          new Response(JSON.stringify({ keys: currentJwks }), { status: 200 }),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch URL: ${url}`));
    };

    const verifier = createExternalOidcTokenVerifier({
      dbClient: stubDb,
      config: {
        databaseSchema: 'public',
        authSignupMode: 'open',
        authExternalIssuers: [issuer],
        authExternalAudience: [],
      },
      fetchImpl: mockFetch,
      nowMs: () => fakeNowMs,
    });

    // PS256 token WITHOUT `kid` succeeds when JWKS has exactly 1 valid signing key
    const pssHeader = Buffer.from(
      JSON.stringify({ alg: 'PS256', typ: 'JWT' }),
      'utf8',
    ).toString('base64url');
    const pssPayload = Buffer.from(
      JSON.stringify({
        iss: issuer,
        sub: 'user_pss_1',
        exp: Math.floor(fakeNowMs / 1000) + 300,
      }),
      'utf8',
    ).toString('base64url');
    const pssSig = sign('sha256', Buffer.from(`${pssHeader}.${pssPayload}`, 'utf8'), {
      key: pssRsaKey.privateKey,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: 32,
    }).toString('base64url');

    const verifiedPss = await verifier.verifyExternalToken(
      `${pssHeader}.${pssPayload}.${pssSig}`,
    );
    expect(verifiedPss.actor.userId).toBe(userId);
    expect(discoveryFetches).toBe(1);

    // Advance past 1-hour JWKS_CACHE_TTL_MS -> triggers fresh discovery; with 2 signing keys, kid-less JWT is rejected!
    fakeNowMs += JWKS_CACHE_TTL_MS + 1000;
    currentJwks = [unnamedRsaJwk, es384Jwk];
    const freshExp = Math.floor(fakeNowMs / 1000) + 300;
    const pssPayloadAfterTtl = Buffer.from(
      JSON.stringify({ iss: issuer, sub: 'user_pss_1', exp: freshExp }),
      'utf8',
    ).toString('base64url');
    const pssSigAfterTtl = sign(
      'sha256',
      Buffer.from(`${pssHeader}.${pssPayloadAfterTtl}`, 'utf8'),
      {
        key: pssRsaKey.privateKey,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: 32,
      },
    ).toString('base64url');
    await expect(
      verifier.verifyExternalToken(
        `${pssHeader}.${pssPayloadAfterTtl}.${pssSigAfterTtl}`,
      ),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(discoveryFetches).toBe(2);

    // ES384 token WITH `kid: 'es384-1'` succeeds against the refreshed multi-key JWKS
    const es384Header = Buffer.from(
      JSON.stringify({ alg: 'ES384', typ: 'JWT', kid: 'es384-1' }),
      'utf8',
    ).toString('base64url');
    const es384Sig = sign(
      'sha384',
      Buffer.from(`${es384Header}.${pssPayloadAfterTtl}`, 'utf8'),
      { key: es384Key.privateKey, dsaEncoding: 'ieee-p1363' },
    ).toString('base64url');
    const verifiedEs384 = await verifier.verifyExternalToken(
      `${es384Header}.${pssPayloadAfterTtl}.${es384Sig}`,
    );
    expect(verifiedEs384.actor.userId).toBe(userId);

    // SSRF guardrails on discovery jwks_uri: http:// downgrade and private metadata IP are rejected!
    fakeNowMs += JWKS_CACHE_TTL_MS + 1000;
    currentJwksUri = 'http://sso.acme.test/jwks';
    const nextExp = Math.floor(fakeNowMs / 1000) + 300;
    const ssrfPayload = Buffer.from(
      JSON.stringify({ iss: issuer, sub: 'user_pss_1', exp: nextExp }),
      'utf8',
    ).toString('base64url');
    const ssrfSig = sign('sha384', Buffer.from(`${es384Header}.${ssrfPayload}`, 'utf8'), {
      key: es384Key.privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
    await expect(
      verifier.verifyExternalToken(`${es384Header}.${ssrfPayload}.${ssrfSig}`),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    currentJwksUri = 'https://169.254.169.254/latest/meta-data/jwks';
    await expect(
      verifier.verifyExternalToken(`${es384Header}.${ssrfPayload}.${ssrfSig}`),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    // Oversize >256KB discovery response is rejected cleanly
    currentJwksUri = `${issuer}/jwks`;
    oversizeDiscovery = true;
    await expect(
      verifier.verifyExternalToken(`${es384Header}.${ssrfPayload}.${ssrfSig}`),
    ).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: 'Invalid or expired access token',
    });
  });

  it('rejects <2048-bit RSA keys, logout+jwt / events cross-JWT confusion, private or alg-mismatched JWKs, trailing-dot & IPv6 SSRF jwks_uri, and mismatched discovery issuer with uniform 401', async () => {
    const issuer = 'https://idp.acme.test';
    const userId = '550e8400-e29b-41d4-a716-446655440000';
    let fakeNowMs = 1_750_000_000_000;

    const weak1024Rsa = generateKeyPairSync('rsa', { modulusLength: 1024 });
    const strong2048Rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });

    const weak1024Jwk = {
      ...weak1024Rsa.publicKey.export({ format: 'jwk' }),
      kid: 'weak-1024',
      use: 'sig',
      alg: 'RS256',
    };
    const privateLeakedJwk = {
      ...strong2048Rsa.privateKey.export({ format: 'jwk' }),
      kid: 'private-d-jwk',
      use: 'sig',
      alg: 'RS256',
    };
    const rs256BoundJwk = {
      ...strong2048Rsa.publicKey.export({ format: 'jwk' }),
      kid: 'rs256-only',
      use: 'sig',
      alg: 'RS256',
    };
    const oversizeKidJwk = {
      ...strong2048Rsa.publicKey.export({ format: 'jwk' }),
      kid: 'k'.repeat(257),
      use: 'sig',
      alg: 'RS256',
    };

    let discoveryDoc: Record<string, unknown> = {
      issuer,
      jwks_uri: `${issuer}/jwks`,
    };
    const currentJwks: unknown[] = [
      weak1024Jwk,
      privateLeakedJwk,
      rs256BoundJwk,
      oversizeKidJwk,
    ];
    let jwksFetchCount = 0;
    let simulateDbTimeout = false;

    const stubDb = {
      withTimeout: vi.fn().mockImplementation(() => {
        if (simulateDbTimeout) {
          const pgTimeout = Object.assign(
            new Error('canceling statement due to statement timeout'),
            {
              code: '57014',
            },
          );
          return Promise.reject(pgTimeout);
        }
        return Promise.resolve({
          id: userId,
          is_admin: false,
          status: 'active',
          kind: 'human',
        });
      }),
    } as unknown as DatabaseClient;

    const mockFetch: typeof fetch = (input) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return Promise.resolve(
          new Response(JSON.stringify(discoveryDoc), { status: 200 }),
        );
      }
      if (url === `${issuer}/jwks`) {
        jwksFetchCount += 1;
        return Promise.resolve(
          new Response(JSON.stringify({ keys: currentJwks }), { status: 200 }),
        );
      }
      return Promise.reject(new Error(`SSRF leak! Unexpected fetch to ${url}`));
    };

    const verifier = createExternalOidcTokenVerifier({
      dbClient: stubDb,
      config: {
        databaseSchema: 'public',
        authSignupMode: 'open',
        authExternalIssuers: [issuer],
        authExternalAudience: [],
      },
      fetchImpl: mockFetch,
      nowMs: () => fakeNowMs,
    });

    const buildRsaToken = (params: {
      alg?: string;
      typ?: unknown;
      kid?: string;
      privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'];
      pss?: boolean;
      extraClaims?: Record<string, unknown>;
    }): string => {
      const nowSec = Math.floor(fakeNowMs / 1000);
      const headerObj: Record<string, unknown> = {
        alg: params.alg ?? 'RS256',
        ...(params.typ !== undefined ? { typ: params.typ } : { typ: 'JWT' }),
        ...(params.kid !== undefined ? { kid: params.kid } : {}),
      };
      const payloadObj: Record<string, unknown> = {
        iss: issuer,
        sub: 'user_sec_1',
        iat: nowSec,
        exp: nowSec + 300,
        ...params.extraClaims,
      };
      const h = Buffer.from(JSON.stringify(headerObj), 'utf8').toString('base64url');
      const p = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
      const inputBuf = Buffer.from(`${h}.${p}`, 'utf8');
      const sig = params.pss
        ? sign('sha256', inputBuf, {
            key: params.privateKey,
            padding: constants.RSA_PKCS1_PSS_PADDING,
            saltLength: 32,
          })
        : sign('sha256', inputBuf, params.privateKey);
      return `${h}.${p}.${sig.toString('base64url')}`;
    };

    // 1. 1024-bit RSA key rejected with 401 UNAUTHORIZED (and cold-cache unknown kid does NOT double-fetch JWKS!)
    const weakToken = buildRsaToken({
      kid: 'weak-1024',
      privateKey: weak1024Rsa.privateKey,
    });
    await expect(verifier.verifyExternalToken(weakToken)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      status: 401,
      message: 'Invalid or expired access token',
    });
    expect(jwksFetchCount).toBe(1);

    // 2. JWK containing private `'d'` field is skipped/rejected with 401
    const privateJwkToken = buildRsaToken({
      kid: 'private-d-jwk',
      privateKey: strong2048Rsa.privateKey,
    });
    await expect(verifier.verifyExternalToken(privateJwkToken)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      status: 401,
      message: 'Invalid or expired access token',
    });
    expect(jwksFetchCount).toBe(1);

    // 3. Mismatched JWK `alg` (`RS256` JWK used with `PS256` token) is rejected with 401, while `RS256` + `at+jwt` succeeds!
    const algMismatchToken = buildRsaToken({
      alg: 'PS256',
      kid: 'rs256-only',
      privateKey: strong2048Rsa.privateKey,
      pss: true,
    });
    await expect(verifier.verifyExternalToken(algMismatchToken)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      status: 401,
      message: 'Invalid or expired access token',
    });

    const validAtJwtToken = buildRsaToken({
      alg: 'RS256',
      typ: 'application/at+jwt',
      kid: 'rs256-only',
      privateKey: strong2048Rsa.privateKey,
    });
    const verifiedAtJwt = await verifier.verifyExternalToken(validAtJwtToken);
    expect(verifiedAtJwt.actor.userId).toBe(userId);

    // 4. Cross-JWT confusion: `typ: "logout+jwt"`, `typ: "secevent+jwt"`, `typ: "dpop+jwt"`, and `events` claim rejected!
    for (const badTyp of [
      'logout+jwt',
      'application/logout+jwt',
      'secevent+jwt',
      'dpop+jwt',
    ]) {
      const confusedTypToken = buildRsaToken({
        typ: badTyp,
        kid: 'rs256-only',
        privateKey: strong2048Rsa.privateKey,
      });
      await expect(verifier.verifyExternalToken(confusedTypToken)).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
        status: 401,
        message: 'Invalid or expired access token',
      });
    }

    const logoutEventsToken = buildRsaToken({
      typ: 'JWT',
      kid: 'rs256-only',
      privateKey: strong2048Rsa.privateKey,
      extraClaims: {
        events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
      },
    });
    await expect(verifier.verifyExternalToken(logoutEventsToken)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      status: 401,
      message: 'Invalid or expired access token',
    });

    // Future `iat` beyond skew, `nbf > exp`, and blank `azp` rejected!
    const nowSec = Math.floor(fakeNowMs / 1000);
    for (const badClaims of [
      { iat: nowSec + 120 },
      { nbf: nowSec - 10, exp: nowSec - 20 },
      { azp: '   ' },
      { azp: 123 },
    ]) {
      const badClaimToken = buildRsaToken({
        kid: 'rs256-only',
        privateKey: strong2048Rsa.privateKey,
        extraClaims: badClaims,
      });
      await expect(verifier.verifyExternalToken(badClaimToken)).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
        status: 401,
      });
    }

    // 5. SSRF `jwks_uri` checks (trailing-dot metadata host, IPv6 hex [::a9fe:a9fe], [::7f00:1], [::ffff:a9fe:a9fe], NAT64 [64:ff9b::a9fe:a9fe]) & mismatched discovery `issuer`!
    const checkDiscoveryFailure = async (nextDiscovery: Record<string, unknown>) => {
      fakeNowMs += JWKS_CACHE_TTL_MS + 1000;
      discoveryDoc = nextDiscovery;
      const tok = buildRsaToken({
        kid: 'rs256-only',
        privateKey: strong2048Rsa.privateKey,
      });
      await expect(verifier.verifyExternalToken(tok)).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
        status: 401,
        message: 'Invalid or expired access token',
      });
    };

    await checkDiscoveryFailure({
      issuer,
      jwks_uri: 'https://metadata.google.internal./jwks',
    });
    await checkDiscoveryFailure({
      issuer,
      jwks_uri: 'https://[::a9fe:a9fe]/jwks',
    });
    await checkDiscoveryFailure({
      issuer,
      jwks_uri: 'https://[::7f00:1]/jwks',
    });
    await checkDiscoveryFailure({
      issuer,
      jwks_uri: 'https://[::ffff:a9fe:a9fe]/jwks',
    });
    await checkDiscoveryFailure({
      issuer,
      jwks_uri: 'https://[64:ff9b::a9fe:a9fe]/jwks',
    });
    await checkDiscoveryFailure({
      issuer: 'https://evil-idp.acme.test',
      jwks_uri: `${issuer}/jwks`,
    });
    await checkDiscoveryFailure({
      jwks_uri: `${issuer}/jwks`,
    });

    // Unconditional cross-host private IP check even when issuer uses http:// in dev
    const httpDevIssuer = 'http://idp-dev.acme.test:4000';
    const httpVerifier = createExternalOidcTokenVerifier({
      dbClient: stubDb,
      config: {
        databaseSchema: 'public',
        authSignupMode: 'open',
        authExternalIssuers: [httpDevIssuer],
        authExternalAudience: [],
      },
      fetchImpl: (input) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url === `${httpDevIssuer}/.well-known/openid-configuration`) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                issuer: httpDevIssuer,
                jwks_uri: 'http://100.64.0.1/jwks',
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.reject(new Error(`SSRF leak on http issuer: ${url}`));
      },
      nowMs: () => fakeNowMs,
    });
    const httpIssuerHeader = Buffer.from(
      JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'rs256-only' }),
      'utf8',
    ).toString('base64url');
    const httpIssuerPayload = Buffer.from(
      JSON.stringify({
        iss: httpDevIssuer,
        sub: 'user_dev_1',
        exp: Math.floor(fakeNowMs / 1000) + 300,
      }),
      'utf8',
    ).toString('base64url');
    const httpIssuerSig = sign(
      'sha256',
      Buffer.from(`${httpIssuerHeader}.${httpIssuerPayload}`, 'utf8'),
      strong2048Rsa.privateKey,
    ).toString('base64url');
    await expect(
      httpVerifier.verifyExternalToken(
        `${httpIssuerHeader}.${httpIssuerPayload}.${httpIssuerSig}`,
      ),
    ).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      status: 401,
      message: 'Invalid or expired access token',
    });

    // Non-401 DB errors (like 504 QUERY_TIMEOUT) still propagate via mapDatabaseError
    fakeNowMs += JWKS_CACHE_TTL_MS + 1000;
    discoveryDoc = { issuer, jwks_uri: `${issuer}/jwks` };
    simulateDbTimeout = true;
    const validTokForTimeout = buildRsaToken({
      kid: 'rs256-only',
      privateKey: strong2048Rsa.privateKey,
    });
    await expect(verifier.verifyExternalToken(validTokForTimeout)).rejects.toMatchObject({
      code: 'QUERY_TIMEOUT',
      status: 504,
    });
  });
});

describe('createMcpServer programmatic AI actor boundary', () => {
  it('enforces UNAUTHORIZED for anonymous callers and FORBIDDEN for human callers across handlePayload, listToolsForActor, and callToolForActor', async () => {
    const emptyRegistry: SchemaRegistry = {
      schemaName: 'public',
      tables: new Map(),
      userRouteMap: new Map(),
      systemRouteMap: new Map(),
      warnings: [],
      refreshedAt: '2026-12-01T00:00:00.000Z',
    };
    const mcp = createMcpServer({
      dbClient: { withTimeout: vi.fn() } as unknown as DatabaseClient,
      accessGate: createAccessGate({ bootstrapOpenAccess: false }),
      config: loadServerConfig({ DATABASE_URL: 'postgres://localhost:5432/test' }),
      getSchemaRegistry: () => emptyRegistry,
      refreshSchema: () => Promise.resolve(emptyRegistry),
    });

    const anon = createAnonymousActor();
    const humanAdmin = {
      userId: '550e8400-e29b-41d4-a716-446655440000',
      isAdmin: true,
      roleIds: [],
      userKind: 'human' as const,
    };

    await expect(mcp.listToolsForActor(anon)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      status: 401,
    });
    await expect(mcp.callToolForActor('list_tables', {}, anon)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      status: 401,
    });
    await expect(
      mcp.handlePayload({ jsonrpc: '2.0', id: 1, method: 'ping' }, anon),
    ).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      status: 401,
    });

    await expect(mcp.listToolsForActor(humanAdmin)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });
    await expect(
      mcp.callToolForActor('list_tables', {}, humanAdmin),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });
    await expect(
      mcp.handlePayload({ jsonrpc: '2.0', id: 1, method: 'ping' }, humanAdmin),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
    });
  });
});

describe('loadServerConfig MAX_COLUMNS_PER_REQUEST', () => {
  const baseEnv = { DATABASE_URL: 'postgres://localhost:5432/test' };

  it('defaults maxColumnsPerRequest to 100 and parses MAX_COLUMNS_PER_REQUEST from env', () => {
    const defaults = loadServerConfig(baseEnv);
    expect(defaults.maxColumnsPerRequest).toBe(100);

    const custom = loadServerConfig({
      ...baseEnv,
      MAX_COLUMNS_PER_REQUEST: '250',
    });
    expect(custom.maxColumnsPerRequest).toBe(250);
  });
});
