import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { sql } from 'kysely';
import type { ServerConfig } from '../config/server-config.js';
import type { DatabaseClient } from '../db/database-types.js';
import { AppError, mapDatabaseError } from '../errors/app-error.js';
import { generateRandomToken, sha256Hex } from './auth-service.js';
import { isPlainObject, readBoundedJsonResponse } from './http-json.js';
import {
  appendQueryParamToUrl,
  purgeExpiredAuthCodesInTransaction,
  resolveAllowedOAuthRedirectUrl,
  resolveVerifiedHumanUserInTransaction,
} from './identity-resolver.js';

export const OAUTH_STATE_COOKIE_NAME = 'freebase_oauth_state';
export const MAX_OAUTH_RESPONSE_BYTES = 262_144;

const OAUTH_STATE_TTL_SECONDS = 600;
const OAUTH_HANDOFF_CODE_TTL_SECONDS = 60;
const OAUTH_HTTP_TIMEOUT_MS = 10_000;
const MAX_CONCURRENT_OAUTH_STATES = 5;
const MAX_OAUTH_COOKIE_LENGTH = 4096;
const MAX_OAUTH_STATE_PARAM_LENGTH = 256;
const MAX_OAUTH_CODE_PARAM_LENGTH = 2048;
const OAUTH_STATE_HMAC_DOMAIN = 'oauth_state_v1';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const GITHUB_AUTH_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_USER_URL = 'https://api.github.com/user';
const GITHUB_EMAILS_URL = 'https://api.github.com/user/emails';

export function createOAuthService(options: OAuthServiceOptions): OAuthService {
  const { dbClient, config } = options;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const schema = config.databaseSchema;

  const ensureConfiguredProvider = (
    rawProvider: string,
  ): {
    provider: SocialOAuthProviderName;
    clientId: string;
    clientSecret: string;
  } => {
    const normalized = rawProvider.trim().toLowerCase();
    if (normalized === 'google') {
      if (!config.googleClientId || !config.googleClientSecret) {
        throw new AppError('NOT_FOUND');
      }
      return {
        provider: 'google',
        clientId: config.googleClientId,
        clientSecret: config.googleClientSecret,
      };
    }

    if (normalized === 'github') {
      if (!config.githubClientId || !config.githubClientSecret) {
        throw new AppError('NOT_FOUND');
      }
      return {
        provider: 'github',
        clientId: config.githubClientId,
        clientSecret: config.githubClientSecret,
      };
    }

    throw new AppError('NOT_FOUND');
  };

  return {
    buildClearCookieHeader(req: Request): string {
      return formatStateCookie('', 0, isHttpsContext(req, config));
    },

    buildCallbackErrorCookieHeader(
      req: Request,
      rawProvider: string,
    ): string | undefined {
      const normalized = rawProvider.trim().toLowerCase();
      if (normalized !== 'google' && normalized !== 'github') {
        return undefined;
      }

      const cookieSegments = readCookiesFromHeader(
        req.headers.cookie,
        OAUTH_STATE_COOKIE_NAME,
      );
      if (cookieSegments.length === 0) {
        return undefined;
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const activeEntries = readActiveStateEntriesFromCookieSegments(
        cookieSegments,
        config.jwtSecret,
        nowSec,
      );
      const secure = isHttpsContext(req, config);

      if (activeEntries.length === 0) {
        return formatStateCookie('', 0, secure);
      }

      const rawStateParam = readSingleQueryString(req.query.state);
      if (!rawStateParam || rawStateParam.length > MAX_OAUTH_STATE_PARAM_LENGTH) {
        return undefined;
      }

      const remainingEntries = activeEntries.filter(
        (entry) =>
          !(
            entry.provider === normalized &&
            constantTimeEquals(entry.state, rawStateParam)
          ),
      );

      if (remainingEntries.length === activeEntries.length) {
        return undefined;
      }

      return buildStateCookieForEntries(
        remainingEntries,
        nowSec,
        config.jwtSecret,
        secure,
      );
    },

    startRedirect(req: Request, rawProvider: string): OAuthRedirectInitResult {
      const { provider, clientId } = ensureConfiguredProvider(rawProvider);
      const rawRedirectTo = readSingleQueryString(req.query.redirect_to);
      const targetRedirectTo = resolveAllowedOAuthRedirectUrl(rawRedirectTo, config);

      const state = generateRandomToken();
      const codeVerifier = generateRandomToken();
      const codeChallenge = createHash('sha256')
        .update(codeVerifier, 'utf8')
        .digest('base64url');
      const callbackUri = buildProviderCallbackUrl(req, config, provider);

      const nowSec = Math.floor(Date.now() / 1000);
      const existingEntries = readActiveStateEntriesFromCookieSegments(
        readCookiesFromHeader(req.headers.cookie, OAUTH_STATE_COOKIE_NAME),
        config.jwtSecret,
        nowSec,
      );

      const newEntry: OAuthStateEntry = {
        provider,
        state,
        codeVerifier,
        redirectTo: targetRedirectTo,
        exp: nowSec + OAUTH_STATE_TTL_SECONDS,
      };

      const candidateEntries = [...existingEntries, newEntry].slice(
        -MAX_CONCURRENT_OAUTH_STATES,
      );
      let signedCookieValue = signStateEntries(candidateEntries, config.jwtSecret);
      while (
        signedCookieValue.length > MAX_OAUTH_COOKIE_LENGTH &&
        candidateEntries.length > 1
      ) {
        candidateEntries.shift();
        signedCookieValue = signStateEntries(candidateEntries, config.jwtSecret);
      }
      if (signedCookieValue.length > MAX_OAUTH_COOKIE_LENGTH) {
        throw new AppError('BAD_REQUEST', 'redirect_to URL exceeds maximum state size');
      }

      const setCookieHeader = formatStateCookie(
        signedCookieValue,
        OAUTH_STATE_TTL_SECONDS,
        isHttpsContext(req, config),
      );

      const authorizeUrl =
        provider === 'google'
          ? buildGoogleAuthorizeUrl({
              clientId,
              callbackUri,
              state,
              codeChallenge,
            })
          : buildGithubAuthorizeUrl({
              clientId,
              callbackUri,
              state,
              codeChallenge,
            });

      return {
        redirectUrl: authorizeUrl,
        setCookieHeader,
      };
    },

    async handleCallback(
      req: Request,
      rawProvider: string,
    ): Promise<OAuthCallbackResult> {
      const { provider, clientId, clientSecret } = ensureConfiguredProvider(rawProvider);

      const rawStateParam = readSingleQueryString(req.query.state);
      const cookieSegments = readCookiesFromHeader(
        req.headers.cookie,
        OAUTH_STATE_COOKIE_NAME,
      );

      if (
        !rawStateParam ||
        rawStateParam.length > MAX_OAUTH_STATE_PARAM_LENGTH ||
        cookieSegments.length === 0
      ) {
        throw new AppError('BAD_REQUEST', 'Invalid or expired OAuth state');
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const activeEntries = readActiveStateEntriesFromCookieSegments(
        cookieSegments,
        config.jwtSecret,
        nowSec,
      );

      let matchedEntry: OAuthStateEntry | undefined;
      for (const entry of activeEntries) {
        const stateMatches = constantTimeEquals(entry.state, rawStateParam);
        if (stateMatches && entry.provider === provider && matchedEntry === undefined) {
          matchedEntry = entry;
        }
      }

      if (!matchedEntry) {
        throw new AppError('BAD_REQUEST', 'Invalid or expired OAuth state');
      }

      const validatedRedirectTo = resolveAllowedOAuthRedirectUrl(
        matchedEntry.redirectTo,
        config,
      );
      const remainingEntries = activeEntries.filter((entry) => entry !== matchedEntry);
      const setCookieHeader = buildStateCookieForEntries(
        remainingEntries,
        nowSec,
        config.jwtSecret,
        isHttpsContext(req, config),
      );

      const providerError = readSingleQueryString(req.query.error);
      if (providerError && providerError.length > 0) {
        return {
          redirectUrl: appendQueryParamToUrl(
            validatedRedirectTo,
            'error',
            'access_denied',
          ),
          setCookieHeader,
        };
      }

      const rawCode = readSingleQueryString(req.query.code);
      if (
        !rawCode ||
        rawCode.trim().length === 0 ||
        rawCode.length > MAX_OAUTH_CODE_PARAM_LENGTH
      ) {
        throw new AppError('BAD_REQUEST', 'Missing OAuth authorization code');
      }

      const callbackUri = buildProviderCallbackUrl(req, config, provider);

      let profile: ExternalOAuthProfile;
      try {
        profile =
          provider === 'google'
            ? await exchangeGoogleCode(fetchImpl, {
                clientId,
                clientSecret,
                code: rawCode.trim(),
                codeVerifier: matchedEntry.codeVerifier,
                callbackUri,
              })
            : await exchangeGithubCode(fetchImpl, {
                clientId,
                clientSecret,
                code: rawCode.trim(),
                codeVerifier: matchedEntry.codeVerifier,
                callbackUri,
              });
      } catch {
        return {
          redirectUrl: appendQueryParamToUrl(
            validatedRedirectTo,
            'error',
            'access_denied',
          ),
          setCookieHeader,
        };
      }

      const rawHandoffCode = generateRandomToken();
      const handoffHash = sha256Hex(rawHandoffCode);
      const expiresAt = new Date(
        Date.now() + OAUTH_HANDOFF_CODE_TTL_SECONDS * 1000,
      ).toISOString();

      try {
        await dbClient.withTimeout(async (trx) => {
          const verifiedUser = await resolveVerifiedHumanUserInTransaction(trx, {
            schemaName: schema,
            signupMode: config.authSignupMode,
            defaultRoleName: config.authDefaultRole,
            provider,
            providerUserId: profile.providerUserId,
            email: profile.email,
            emailVerified: profile.emailVerified,
          });

          await purgeExpiredAuthCodesInTransaction(trx, schema);

          await sql`
            DELETE FROM ${sql.id(schema, 'system_auth_codes')}
            WHERE kind = 'oauth_code'
              AND user_id = ${verifiedUser.id}::uuid
              AND expires_at <= now()
          `.execute(trx);

          await sql`
            INSERT INTO ${sql.id(schema, 'system_auth_codes')} (
              kind,
              token_hash,
              user_id,
              email,
              expires_at
            )
            VALUES (
              'oauth_code',
              ${handoffHash},
              ${verifiedUser.id}::uuid,
              NULL,
              ${expiresAt}::timestamptz
            )
          `.execute(trx);
        });
      } catch (err) {
        const mapped = mapDatabaseError(err);
        if (mapped instanceof AppError && mapped.code === 'UNAUTHORIZED') {
          return {
            redirectUrl: appendQueryParamToUrl(
              validatedRedirectTo,
              'error',
              'access_denied',
            ),
            setCookieHeader,
          };
        }
        throw mapped;
      }

      return {
        redirectUrl: appendQueryParamToUrl(validatedRedirectTo, 'code', rawHandoffCode),
        setCookieHeader,
      };
    },
  };
}

function buildGoogleAuthorizeUrl(params: {
  clientId: string;
  callbackUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.callbackUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', params.state);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

function buildGithubAuthorizeUrl(params: {
  clientId: string;
  callbackUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(GITHUB_AUTH_URL);
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.callbackUri);
  url.searchParams.set('scope', 'read:user user:email');
  url.searchParams.set('state', params.state);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

async function exchangeGoogleCode(
  fetchImpl: typeof fetch,
  params: {
    clientId: string;
    clientSecret: string;
    code: string;
    codeVerifier: string;
    callbackUri: string;
  },
): Promise<ExternalOAuthProfile> {
  const form = new URLSearchParams({
    client_id: params.clientId,
    client_secret: params.clientSecret,
    code: params.code,
    code_verifier: params.codeVerifier,
    grant_type: 'authorization_code',
    redirect_uri: params.callbackUri,
  });

  const tokenRes = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: form.toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
  });

  const tokenJson = await readBoundedJsonResponse(
    tokenRes,
    MAX_OAUTH_RESPONSE_BYTES,
    'Failed to exchange Google OAuth code',
  );
  if (!isPlainObject(tokenJson) || typeof tokenJson.access_token !== 'string') {
    throw new AppError('UNAUTHORIZED', 'Invalid Google OAuth token response');
  }

  const accessToken = tokenJson.access_token.trim();
  if (accessToken.length === 0) {
    throw new AppError('UNAUTHORIZED', 'Empty Google OAuth access token');
  }

  const profileRes = await fetchImpl(GOOGLE_USERINFO_URL, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
  });

  const profileJson = await readBoundedJsonResponse(
    profileRes,
    MAX_OAUTH_RESPONSE_BYTES,
    'Failed to fetch Google user profile',
  );
  if (
    !isPlainObject(profileJson) ||
    typeof profileJson.sub !== 'string' ||
    profileJson.sub.trim().length === 0
  ) {
    throw new AppError('UNAUTHORIZED', 'Invalid Google user profile');
  }

  return {
    providerUserId: profileJson.sub.trim(),
    email: typeof profileJson.email === 'string' ? profileJson.email : null,
    emailVerified: profileJson.email_verified === true,
  };
}

async function exchangeGithubCode(
  fetchImpl: typeof fetch,
  params: {
    clientId: string;
    clientSecret: string;
    code: string;
    codeVerifier: string;
    callbackUri: string;
  },
): Promise<ExternalOAuthProfile> {
  const tokenRes = await fetchImpl(GITHUB_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      client_id: params.clientId,
      client_secret: params.clientSecret,
      code: params.code,
      redirect_uri: params.callbackUri,
      code_verifier: params.codeVerifier,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
  });

  const tokenJson = await readBoundedJsonResponse(
    tokenRes,
    MAX_OAUTH_RESPONSE_BYTES,
    'Failed to exchange GitHub OAuth code',
  );
  if (!isPlainObject(tokenJson) || typeof tokenJson.access_token !== 'string') {
    throw new AppError('UNAUTHORIZED', 'Invalid GitHub OAuth token response');
  }

  const accessToken = tokenJson.access_token.trim();
  if (accessToken.length === 0) {
    throw new AppError('UNAUTHORIZED', 'Empty GitHub OAuth access token');
  }

  const ghHeaders = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'freebase',
  };

  const [userRes, emailsRes] = await Promise.all([
    fetchImpl(GITHUB_USER_URL, {
      method: 'GET',
      headers: ghHeaders,
      redirect: 'error',
      signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
    }),
    fetchImpl(GITHUB_EMAILS_URL, {
      method: 'GET',
      headers: ghHeaders,
      redirect: 'error',
      signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
    }),
  ]);

  const [userOutcome, emailsOutcome] = await Promise.allSettled([
    readBoundedJsonResponse(
      userRes,
      MAX_OAUTH_RESPONSE_BYTES,
      'Failed to fetch GitHub user profile',
    ),
    readBoundedJsonResponse(
      emailsRes,
      MAX_OAUTH_RESPONSE_BYTES,
      'Failed to fetch GitHub user emails',
    ),
  ]);

  if (userOutcome.status === 'rejected') {
    throw userOutcome.reason;
  }
  if (emailsOutcome.status === 'rejected') {
    throw emailsOutcome.reason;
  }

  const userJson = userOutcome.value;
  const emailsJson = emailsOutcome.value;

  if (!isPlainObject(userJson)) {
    throw new AppError('UNAUTHORIZED', 'Invalid GitHub user profile');
  }

  const rawId = userJson.id;
  const providerUserId =
    typeof rawId === 'number' && Number.isSafeInteger(rawId)
      ? String(rawId)
      : typeof rawId === 'string' && rawId.trim().length > 0
        ? rawId.trim()
        : '';

  if (providerUserId.length === 0) {
    throw new AppError('UNAUTHORIZED', 'Missing GitHub user ID');
  }

  const verifiedEmail = pickVerifiedGithubEmail(emailsJson);

  return {
    providerUserId,
    email: verifiedEmail,
    emailVerified: verifiedEmail !== null,
  };
}

function pickVerifiedGithubEmail(rawEmails: unknown): string | null {
  if (!Array.isArray(rawEmails)) {
    return null;
  }

  let primaryVerified: string | null = null;
  let fallbackVerified: string | null = null;

  for (const item of rawEmails) {
    if (!isPlainObject(item)) {
      continue;
    }
    if (
      item.verified !== true ||
      typeof item.email !== 'string' ||
      item.email.trim().length === 0
    ) {
      continue;
    }

    if (item.primary === true) {
      primaryVerified = item.email.trim();
      break;
    }

    if (fallbackVerified === null) {
      fallbackVerified = item.email.trim();
    }
  }

  return primaryVerified ?? fallbackVerified;
}

function signStateEntries(entries: readonly OAuthStateEntry[], secret: string): string {
  const payload: SignedOAuthStateCookiePayload = { entries: [...entries] };
  const encodedBody = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = createHmac('sha256', `${secret}:${OAUTH_STATE_HMAC_DOMAIN}`)
    .update(encodedBody, 'utf8')
    .digest('base64url');
  return `${encodedBody}.${signature}`;
}

function decodeVerifiedStateEntries(
  cookieValue: string,
  secret: string,
  nowSec: number,
): OAuthStateEntry[] {
  if (cookieValue.length === 0 || cookieValue.length > MAX_OAUTH_COOKIE_LENGTH) {
    return [];
  }

  const dotIdx = cookieValue.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== cookieValue.lastIndexOf('.')) {
    return [];
  }

  const encodedBody = cookieValue.slice(0, dotIdx);
  const receivedSig = cookieValue.slice(dotIdx + 1);
  const expectedSig = createHmac('sha256', `${secret}:${OAUTH_STATE_HMAC_DOMAIN}`)
    .update(encodedBody, 'utf8')
    .digest('base64url');

  if (!constantTimeEquals(receivedSig, expectedSig)) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encodedBody, 'base64url').toString('utf8'));
  } catch {
    return [];
  }

  if (!isPlainObject(parsed) || !Array.isArray(parsed.entries)) {
    return [];
  }

  const valid: OAuthStateEntry[] = [];
  for (const item of parsed.entries) {
    if (
      !isPlainObject(item) ||
      (item.provider !== 'google' && item.provider !== 'github') ||
      typeof item.state !== 'string' ||
      item.state.length === 0 ||
      item.state.length > MAX_OAUTH_STATE_PARAM_LENGTH ||
      typeof item.codeVerifier !== 'string' ||
      item.codeVerifier.length === 0 ||
      item.codeVerifier.length > MAX_OAUTH_STATE_PARAM_LENGTH ||
      typeof item.redirectTo !== 'string' ||
      item.redirectTo.length === 0 ||
      typeof item.exp !== 'number' ||
      !Number.isFinite(item.exp) ||
      item.exp <= nowSec
    ) {
      continue;
    }

    valid.push({
      provider: item.provider,
      state: item.state,
      codeVerifier: item.codeVerifier,
      redirectTo: item.redirectTo,
      exp: item.exp,
    });
  }

  return valid.slice(-MAX_CONCURRENT_OAUTH_STATES);
}

function readActiveStateEntriesFromCookieSegments(
  cookieSegments: readonly string[],
  secret: string,
  nowSec: number,
): OAuthStateEntry[] {
  const byState = new Map<string, OAuthStateEntry>();
  for (const segmentValue of cookieSegments) {
    const decoded = decodeVerifiedStateEntries(segmentValue, secret, nowSec);
    for (const entry of decoded) {
      byState.delete(entry.state);
      byState.set(entry.state, entry);
    }
  }
  return Array.from(byState.values()).slice(-MAX_CONCURRENT_OAUTH_STATES);
}

function buildStateCookieForEntries(
  entries: readonly OAuthStateEntry[],
  nowSec: number,
  secret: string,
  secure: boolean,
): string {
  if (entries.length === 0) {
    return formatStateCookie('', 0, secure);
  }
  const maxExp = Math.max(...entries.map((entry) => entry.exp));
  const maxAgeSeconds = Math.max(1, maxExp - nowSec);
  return formatStateCookie(signStateEntries(entries, secret), maxAgeSeconds, secure);
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function formatStateCookie(
  value: string,
  maxAgeSeconds: number,
  secure: boolean,
): string {
  const parts = [
    `${OAUTH_STATE_COOKIE_NAME}=${value}`,
    `Max-Age=${maxAgeSeconds}`,
    'Path=/system/oauth',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function hasHttpsForwardedProto(req: Request): boolean {
  const raw = req.headers['x-forwarded-proto'];
  const headerValue =
    typeof raw === 'string'
      ? raw
      : Array.isArray(raw) && typeof raw[0] === 'string'
        ? raw[0]
        : undefined;
  if (!headerValue) {
    return false;
  }
  const firstToken = headerValue.split(',')[0]?.trim().toLowerCase();
  return firstToken === 'https';
}

function isHttpsContext(
  req: Request,
  config: Pick<ServerConfig, 'freebasePublicUrl'>,
): boolean {
  if (config.freebasePublicUrl) {
    return config.freebasePublicUrl.toLowerCase().startsWith('https://');
  }
  return req.protocol === 'https' || hasHttpsForwardedProto(req);
}

function buildProviderCallbackUrl(
  req: Request,
  config: Pick<ServerConfig, 'freebasePublicUrl' | 'port'>,
  provider: SocialOAuthProviderName,
): string {
  if (config.freebasePublicUrl) {
    return `${config.freebasePublicUrl}/system/oauth/${provider}/callback`;
  }
  const origin = resolveSafeRequestOrigin(req, config);
  return `${origin}/system/oauth/${provider}/callback`;
}

function resolveSafeRequestOrigin(
  req: Request,
  config: Pick<ServerConfig, 'freebasePublicUrl' | 'port'>,
): string {
  const proto = isHttpsContext(req, config) ? 'https' : 'http';
  const fallbackOrigin = `${proto}://localhost:${config.port}`;
  const rawHost = req.headers.host;
  if (typeof rawHost !== 'string') {
    return fallbackOrigin;
  }

  const trimmedHost = rawHost.trim();
  if (
    trimmedHost.length === 0 ||
    /\s/.test(trimmedHost) ||
    trimmedHost.includes('/') ||
    trimmedHost.includes('\\') ||
    trimmedHost.includes('?') ||
    trimmedHost.includes('#') ||
    trimmedHost.includes('@')
  ) {
    return fallbackOrigin;
  }

  try {
    const parsed = new URL(`${proto}://${trimmedHost}`);
    if (
      parsed.username.length > 0 ||
      parsed.password.length > 0 ||
      parsed.pathname !== '/' ||
      parsed.search.length > 0 ||
      parsed.hash.length > 0 ||
      parsed.hostname.length === 0
    ) {
      return fallbackOrigin;
    }
    return parsed.origin;
  } catch {
    return fallbackOrigin;
  }
}

function readCookiesFromHeader(
  rawCookieHeader: string | string[] | undefined,
  cookieName: string,
): string[] {
  const headerStr =
    typeof rawCookieHeader === 'string'
      ? rawCookieHeader
      : Array.isArray(rawCookieHeader)
        ? rawCookieHeader.join('; ')
        : undefined;

  if (!headerStr) {
    return [];
  }

  const matches: string[] = [];
  for (const segment of headerStr.split(';')) {
    const eqIdx = segment.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = segment.slice(0, eqIdx).trim();
    if (key === cookieName) {
      matches.push(segment.slice(eqIdx + 1).trim());
    }
  }

  return matches;
}

function readSingleQueryString(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    return raw;
  }
  if (Array.isArray(raw) && typeof raw[0] === 'string') {
    return raw[0];
  }
  return undefined;
}

export type SocialOAuthProviderName = 'google' | 'github';

export interface OAuthServiceOptions {
  dbClient: DatabaseClient;
  config: ServerConfig;
  fetchImpl?: typeof fetch;
}

export interface OAuthRedirectInitResult {
  redirectUrl: string;
  setCookieHeader: string;
}

export interface OAuthCallbackResult {
  redirectUrl: string;
  setCookieHeader: string;
}

export interface OAuthService {
  startRedirect(req: Request, rawProvider: string): OAuthRedirectInitResult;
  handleCallback(req: Request, rawProvider: string): Promise<OAuthCallbackResult>;
  buildClearCookieHeader(req: Request): string;
  buildCallbackErrorCookieHeader(req: Request, rawProvider: string): string | undefined;
}

interface OAuthStateEntry {
  provider: SocialOAuthProviderName;
  state: string;
  codeVerifier: string;
  redirectTo: string;
  exp: number;
}

interface SignedOAuthStateCookiePayload {
  entries: OAuthStateEntry[];
}

interface ExternalOAuthProfile {
  providerUserId: string;
  email: string | null;
  emailVerified: boolean;
}
