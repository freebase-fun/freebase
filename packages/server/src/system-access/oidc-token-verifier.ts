import {
  constants,
  createPublicKey,
  verify,
  type JsonWebKey,
  type KeyObject,
} from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { sql } from 'kysely';
import type { UserKind } from '../auth/request-actor.js';
import type { ServerConfig } from '../config/server-config.js';
import type { DatabaseClient } from '../db/database-types.js';
import { AppError, mapDatabaseError } from '../errors/app-error.js';
import {
  isDisallowedIpAddress,
  isDisallowedPrivateOrLocalHostname,
  normalizeUrlHostname,
} from '../security/ssrf-guard.js';
import type {
  ExternalTokenVerifier,
  VerifiedBearerAuth,
} from './bearer-token-verifier.js';
import { isPlainObject, readBoundedJsonResponse } from './http-json.js';
import {
  resolveEmailLessExternalHumanUserInTransaction,
  resolveVerifiedHumanUserInTransaction,
} from './identity-resolver.js';
import { MAX_SAFE_EXP_SECONDS } from './jwt.js';

export const MAX_EXTERNAL_JWT_LENGTH = 8192;
export const MAX_OIDC_RESPONSE_BYTES = 262_144;
export const JWKS_CACHE_TTL_MS = 3_600_000;
export const JWKS_ROTATION_COOLDOWN_MS = 30_000;

const OIDC_HTTP_TIMEOUT_MS = 10_000;
const CLOCK_SKEW_SECONDS = 30;
const MAX_SUB_LENGTH = 256;
const MAX_KID_LENGTH = 256;
const MAX_JWKS_KEYS = 64;
const MIN_RSA_MODULUS_BITS = 2048;
const BASE64URL_SEGMENT_PATTERN = /^[A-Za-z0-9_-]+$/;

const DISALLOWED_JWK_FIELDS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'] as const;

const ALLOWED_OIDC_ALGS: ReadonlySet<OidcAsymmetricAlg> = new Set<OidcAsymmetricAlg>([
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
]);

export function createExternalOidcTokenVerifier(
  options: ExternalOidcTokenVerifierOptions,
): ExternalTokenVerifier {
  const { dbClient, config } = options;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const performDnsCheck = options.fetchImpl === undefined;
  const nowMs = options.nowMs ?? (() => Date.now());
  const schema = config.databaseSchema;

  const configuredIssuers = new Set<string>();
  for (const rawIssuer of config.authExternalIssuers) {
    const canonical = canonicalizeIssuerUrl(rawIssuer, {
      allowNonCanonicalOrigin: true,
    });
    if (canonical !== null) {
      configuredIssuers.add(canonical);
    }
  }

  const expectedAudiences = new Set<string>(
    config.authExternalAudience
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  );

  const cacheByIssuer = new Map<string, IssuerJwksCacheEntry>();
  const inFlightByIssuer = new Map<string, Promise<IssuerJwksCacheEntry>>();

  const loadDiscoveryAndJwksSingleFlight = (
    canonicalIssuer: string,
  ): Promise<IssuerJwksCacheEntry> => {
    const existing = inFlightByIssuer.get(canonicalIssuer);
    if (existing) {
      return existing;
    }

    const task = (async (): Promise<IssuerJwksCacheEntry> => {
      const discoveryUrl = `${canonicalIssuer}/.well-known/openid-configuration`;
      const jwksUri = await fetchValidatedJwksUri(
        fetchImpl,
        discoveryUrl,
        canonicalIssuer,
        performDnsCheck,
      );
      const parsedKeys = await fetchAndParseJwks(fetchImpl, jwksUri);
      const fetchedAtMs = nowMs();
      const entry: IssuerJwksCacheEntry = {
        jwksUri,
        keysByKid: parsedKeys.keysByKid,
        unnamedKeys: parsedKeys.unnamedKeys,
        fetchedAtMs,
        lastRotationAttemptMs: fetchedAtMs,
      };
      cacheByIssuer.set(canonicalIssuer, entry);
      return entry;
    })().finally(() => {
      inFlightByIssuer.delete(canonicalIssuer);
    });

    inFlightByIssuer.set(canonicalIssuer, task);
    return task;
  };

  const refreshJwksOnRotationSingleFlight = (
    canonicalIssuer: string,
    currentCache: IssuerJwksCacheEntry,
  ): Promise<IssuerJwksCacheEntry> => {
    const existing = inFlightByIssuer.get(canonicalIssuer);
    if (existing) {
      return existing;
    }

    const attemptStartedAtMs = nowMs();
    currentCache.lastRotationAttemptMs = attemptStartedAtMs;

    const task = (async (): Promise<IssuerJwksCacheEntry> => {
      if (performDnsCheck) {
        await ensureSafeJwksDnsTarget(currentCache.jwksUri, canonicalIssuer);
      }
      const parsedKeys = await fetchAndParseJwks(fetchImpl, currentCache.jwksUri);
      const refreshedAtMs = nowMs();
      const updated: IssuerJwksCacheEntry = {
        jwksUri: currentCache.jwksUri,
        keysByKid: parsedKeys.keysByKid,
        unnamedKeys: parsedKeys.unnamedKeys,
        fetchedAtMs: refreshedAtMs,
        lastRotationAttemptMs: refreshedAtMs,
      };
      cacheByIssuer.set(canonicalIssuer, updated);
      return updated;
    })().finally(() => {
      inFlightByIssuer.delete(canonicalIssuer);
    });

    inFlightByIssuer.set(canonicalIssuer, task);
    return task;
  };

  const selectPermittedSigningKey = (
    entry: ParsedJwkEntry | undefined,
    expectedAlg: OidcAsymmetricAlg,
  ): KeyObject | null => {
    if (!entry) {
      return null;
    }
    if (entry.alg !== undefined && entry.alg !== expectedAlg) {
      return null;
    }
    return entry.key;
  };

  const resolveSigningKey = async (
    canonicalIssuer: string,
    kid: string | undefined,
    expectedAlg: OidcAsymmetricAlg,
  ): Promise<KeyObject | null> => {
    let cache = cacheByIssuer.get(canonicalIssuer);
    if (!cache || nowMs() - cache.fetchedAtMs >= JWKS_CACHE_TTL_MS) {
      cache = await loadDiscoveryAndJwksSingleFlight(canonicalIssuer);
    }

    if (kid !== undefined) {
      const cachedMatch = cache.keysByKid.get(kid);
      if (cachedMatch) {
        return selectPermittedSigningKey(cachedMatch, expectedAlg);
      }

      const activeInFlight = inFlightByIssuer.get(canonicalIssuer);
      if (activeInFlight) {
        const refreshed = await activeInFlight;
        return selectPermittedSigningKey(refreshed.keysByKid.get(kid), expectedAlg);
      }

      if (nowMs() - cache.lastRotationAttemptMs >= JWKS_ROTATION_COOLDOWN_MS) {
        const refreshed = await refreshJwksOnRotationSingleFlight(canonicalIssuer, cache);
        return selectPermittedSigningKey(refreshed.keysByKid.get(kid), expectedAlg);
      }

      return null;
    }

    const totalKeys = cache.keysByKid.size + cache.unnamedKeys.length;
    if (totalKeys !== 1) {
      return null;
    }

    if (cache.unnamedKeys[0]) {
      return selectPermittedSigningKey(cache.unnamedKeys[0], expectedAlg);
    }

    const firstNamed = cache.keysByKid.values().next();
    return firstNamed.done
      ? null
      : selectPermittedSigningKey(firstNamed.value, expectedAlg);
  };

  return {
    async verifyExternalToken(rawToken: string): Promise<VerifiedBearerAuth> {
      if (configuredIssuers.size === 0) {
        throw unauthorizedError();
      }

      const parsedJwt = parseAndValidateUnverifiedOidcJwt(
        rawToken,
        configuredIssuers,
        expectedAudiences,
        Math.floor(nowMs() / 1000),
      );

      let signingKey: KeyObject | null;
      try {
        signingKey = await resolveSigningKey(
          parsedJwt.canonicalIssuer,
          parsedJwt.kid,
          parsedJwt.alg,
        );
      } catch {
        throw unauthorizedError();
      }

      if (!signingKey) {
        throw unauthorizedError();
      }

      const signatureValid = verifyAsymmetricJwtSignature(
        parsedJwt.alg,
        parsedJwt.signingInput,
        parsedJwt.signature,
        signingKey,
      );
      if (!signatureValid) {
        throw unauthorizedError();
      }

      const provider = `oidc:${parsedJwt.canonicalIssuer}`;
      const expiresAtMs = Math.floor(parsedJwt.exp * 1000);

      try {
        const existingUser = await dbClient.withTimeout(async (trx) => {
          const lookup = await sql<IdentityUserLookupRow>`
            SELECT
              u.id,
              u.is_admin,
              u.status,
              u.kind
            FROM ${sql.id(schema, 'system_identities')} i
            INNER JOIN ${sql.id(schema, 'system_users')} u
              ON u.id = i.user_id
            WHERE i.provider = ${provider}
              AND i.provider_user_id = ${parsedJwt.sub}
            LIMIT 1
          `.execute(trx);
          return lookup.rows[0];
        });

        if (existingUser) {
          if (existingUser.status !== 'active' || existingUser.kind !== 'human') {
            throw unauthorizedError();
          }

          return {
            actor: {
              userId: existingUser.id,
              isAdmin: existingUser.is_admin,
              roleIds: [],
              userKind: existingUser.kind,
            },
            expiresAtMs,
            apiTokenId: null,
          };
        }

        const emailDirective = classifyExternalEmailClaim(
          parsedJwt.rawEmail,
          parsedJwt.rawEmailVerified,
        );

        const resolvedUser = await dbClient.withTimeout(async (trx) => {
          if (emailDirective.kind === 'verified_email') {
            return resolveVerifiedHumanUserInTransaction(trx, {
              schemaName: schema,
              signupMode: config.authSignupMode,
              defaultRoleName: config.authDefaultRole,
              provider,
              providerUserId: parsedJwt.sub,
              email: emailDirective.email,
              emailVerified: true,
            });
          }

          return resolveEmailLessExternalHumanUserInTransaction(trx, {
            schemaName: schema,
            signupMode: config.authSignupMode,
            defaultRoleName: config.authDefaultRole,
            provider,
            providerUserId: parsedJwt.sub,
          });
        });

        return {
          actor: {
            userId: resolvedUser.id,
            isAdmin: resolvedUser.is_admin,
            roleIds: [],
            userKind: resolvedUser.kind,
          },
          expiresAtMs,
          apiTokenId: null,
        };
      } catch (err) {
        const mapped = mapDatabaseError(err);
        if (mapped.code === 'UNAUTHORIZED') {
          throw unauthorizedError();
        }
        throw mapped;
      }
    },
  };
}

function parseAndValidateUnverifiedOidcJwt(
  rawToken: string,
  configuredIssuers: ReadonlySet<string>,
  expectedAudiences: ReadonlySet<string>,
  nowSec: number,
): ParsedOidcJwt {
  const token = rawToken.trim();
  if (token.length === 0 || token.length > MAX_EXTERNAL_JWT_LENGTH) {
    throw unauthorizedError();
  }

  const segments = token.split('.');
  if (segments.length !== 3) {
    throw unauthorizedError();
  }

  const [headerSegment, payloadSegment, signatureSegment] = segments;
  if (
    !headerSegment ||
    !payloadSegment ||
    !signatureSegment ||
    !BASE64URL_SEGMENT_PATTERN.test(headerSegment) ||
    !BASE64URL_SEGMENT_PATTERN.test(payloadSegment) ||
    !BASE64URL_SEGMENT_PATTERN.test(signatureSegment)
  ) {
    throw unauthorizedError();
  }

  const header = decodeBase64UrlJsonObject(headerSegment);
  const payload = decodeBase64UrlJsonObject(payloadSegment);

  if (header.crit !== undefined) {
    throw unauthorizedError();
  }

  if (header.typ !== undefined) {
    if (typeof header.typ !== 'string') {
      throw unauthorizedError();
    }
    const normalizedTyp = header.typ
      .trim()
      .toLowerCase()
      .replace(/^application\//, '');
    if (normalizedTyp !== 'jwt' && normalizedTyp !== 'at+jwt') {
      throw unauthorizedError();
    }
  }

  if (!isAllowedOidcAlg(header.alg)) {
    throw unauthorizedError();
  }

  if (payload.events !== undefined) {
    throw unauthorizedError();
  }

  let kid: string | undefined;
  if (header.kid !== undefined) {
    if (typeof header.kid !== 'string') {
      throw unauthorizedError();
    }
    const trimmedKid = header.kid.trim();
    if (trimmedKid.length === 0 || trimmedKid.length > MAX_KID_LENGTH) {
      throw unauthorizedError();
    }
    kid = trimmedKid;
  }

  const canonicalIssuer = canonicalizeIssuerUrl(payload.iss);
  if (canonicalIssuer === null || !configuredIssuers.has(canonicalIssuer)) {
    throw unauthorizedError();
  }

  if (typeof payload.sub !== 'string') {
    throw unauthorizedError();
  }
  const sub = payload.sub.trim();
  if (sub.length === 0 || sub.length > MAX_SUB_LENGTH) {
    throw unauthorizedError();
  }

  if (
    typeof payload.exp !== 'number' ||
    !Number.isFinite(payload.exp) ||
    payload.exp <= nowSec ||
    payload.exp > MAX_SAFE_EXP_SECONDS
  ) {
    throw unauthorizedError();
  }

  if (payload.iat !== undefined) {
    if (
      typeof payload.iat !== 'number' ||
      !Number.isFinite(payload.iat) ||
      payload.iat > nowSec + CLOCK_SKEW_SECONDS
    ) {
      throw unauthorizedError();
    }
  }

  if (payload.nbf !== undefined) {
    if (
      typeof payload.nbf !== 'number' ||
      !Number.isFinite(payload.nbf) ||
      payload.nbf > nowSec + CLOCK_SKEW_SECONDS ||
      payload.nbf > payload.exp
    ) {
      throw unauthorizedError();
    }
  }

  if (payload.azp !== undefined) {
    if (typeof payload.azp !== 'string' || payload.azp.trim().length === 0) {
      throw unauthorizedError();
    }
  }

  if (
    expectedAudiences.size > 0 &&
    !matchesExpectedAudience(payload.aud, expectedAudiences)
  ) {
    throw unauthorizedError();
  }

  const signature = Buffer.from(signatureSegment, 'base64url');
  if (signature.length === 0 || signature.toString('base64url') !== signatureSegment) {
    throw unauthorizedError();
  }

  return {
    alg: header.alg,
    kid,
    canonicalIssuer,
    sub,
    exp: payload.exp,
    rawEmail: payload.email,
    rawEmailVerified: payload.email_verified,
    signingInput: Buffer.from(`${headerSegment}.${payloadSegment}`, 'utf8'),
    signature,
  };
}

function classifyExternalEmailClaim(
  rawEmail: unknown,
  rawEmailVerified: unknown,
): { kind: 'verified_email'; email: string } | { kind: 'no_email' } {
  if (rawEmail === undefined || rawEmail === null) {
    return { kind: 'no_email' };
  }

  if (typeof rawEmail !== 'string') {
    throw unauthorizedError('Invalid email claim in external token');
  }

  const trimmedEmail = rawEmail.trim();
  if (trimmedEmail.length === 0) {
    return { kind: 'no_email' };
  }

  if (rawEmailVerified !== true) {
    throw unauthorizedError('External token email address is not verified');
  }

  return {
    kind: 'verified_email',
    email: trimmedEmail,
  };
}

async function fetchValidatedJwksUri(
  fetchImpl: typeof fetch,
  discoveryUrl: string,
  canonicalIssuer: string,
  performDnsCheck: boolean,
): Promise<string> {
  const res = await fetchImpl(discoveryUrl, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(OIDC_HTTP_TIMEOUT_MS),
  });

  const discoveryJson = await readBoundedJsonResponse(
    res,
    MAX_OIDC_RESPONSE_BYTES,
    'Failed to fetch OIDC discovery document',
  );
  if (
    !isPlainObject(discoveryJson) ||
    typeof discoveryJson.issuer !== 'string' ||
    canonicalizeIssuerUrl(discoveryJson.issuer) !== canonicalIssuer ||
    typeof discoveryJson.jwks_uri !== 'string'
  ) {
    throw unauthorizedError('Invalid OIDC discovery document');
  }

  const validatedJwksUri = validateJwksUri(discoveryJson.jwks_uri, canonicalIssuer);
  if (performDnsCheck) {
    await ensureSafeJwksDnsTarget(validatedJwksUri, canonicalIssuer);
  }
  return validatedJwksUri;
}

function validateJwksUri(rawJwksUri: string, canonicalIssuer: string): string {
  const trimmed = rawJwksUri.trim();
  if (trimmed.length === 0 || trimmed.includes('\\') || trimmed.includes('#')) {
    throw unauthorizedError('Invalid jwks_uri in OIDC discovery document');
  }

  let jwksUrl: URL;
  let issuerUrl: URL;
  try {
    jwksUrl = new URL(trimmed);
    issuerUrl = new URL(canonicalIssuer);
  } catch {
    throw unauthorizedError('Invalid jwks_uri in OIDC discovery document');
  }

  if (
    (jwksUrl.protocol !== 'https:' && jwksUrl.protocol !== 'http:') ||
    jwksUrl.username.length > 0 ||
    jwksUrl.password.length > 0 ||
    jwksUrl.hash.length > 0
  ) {
    throw unauthorizedError('Invalid jwks_uri in OIDC discovery document');
  }

  if (issuerUrl.protocol === 'https:' && jwksUrl.protocol !== 'https:') {
    throw unauthorizedError('OIDC jwks_uri must use https://');
  }

  const jwksHost = normalizeUrlHostname(jwksUrl.hostname);
  const issuerHost = normalizeUrlHostname(issuerUrl.hostname);
  if (jwksHost.length === 0) {
    throw unauthorizedError('Invalid jwks_uri in OIDC discovery document');
  }

  if (jwksHost !== issuerHost && isDisallowedPrivateOrLocalHostname(jwksHost)) {
    throw unauthorizedError('OIDC jwks_uri points to a disallowed private host');
  }

  return jwksUrl.toString();
}

async function ensureSafeJwksDnsTarget(
  jwksUri: string,
  canonicalIssuer: string,
): Promise<void> {
  const jwksUrl = new URL(jwksUri);
  const issuerUrl = new URL(canonicalIssuer);
  const jwksHost = normalizeUrlHostname(jwksUrl.hostname);
  const issuerHost = normalizeUrlHostname(issuerUrl.hostname);

  if (jwksHost === issuerHost || isIP(jwksHost) !== 0) {
    return;
  }

  let records: ReadonlyArray<{ address: string }>;
  try {
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    records = await lookup(jwksHost, { all: true, verbatim: true });
  } catch {
    throw unauthorizedError('Failed to resolve OIDC jwks_uri host');
  }

  if (records.length === 0) {
    throw unauthorizedError('Failed to resolve OIDC jwks_uri host');
  }

  for (const record of records) {
    if (isDisallowedIpAddress(record.address)) {
      throw unauthorizedError('OIDC jwks_uri resolves to a disallowed private IP');
    }
  }
}

async function fetchAndParseJwks(
  fetchImpl: typeof fetch,
  jwksUri: string,
): Promise<{
  keysByKid: Map<string, ParsedJwkEntry>;
  unnamedKeys: ParsedJwkEntry[];
}> {
  const res = await fetchImpl(jwksUri, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(OIDC_HTTP_TIMEOUT_MS),
  });

  const jwksJson = await readBoundedJsonResponse(
    res,
    MAX_OIDC_RESPONSE_BYTES,
    'Failed to fetch OIDC JWKS',
  );
  if (!isPlainObject(jwksJson) || !Array.isArray(jwksJson.keys)) {
    throw unauthorizedError('Invalid OIDC JWKS payload');
  }

  const keysByKid = new Map<string, ParsedJwkEntry>();
  const unnamedKeys: ParsedJwkEntry[] = [];

  for (const rawKey of jwksJson.keys.slice(0, MAX_JWKS_KEYS)) {
    if (!isPlainObject(rawKey)) {
      continue;
    }

    if (
      DISALLOWED_JWK_FIELDS.some((field) =>
        Object.prototype.hasOwnProperty.call(rawKey, field),
      )
    ) {
      continue;
    }

    if (rawKey.use !== undefined && rawKey.use !== 'sig') {
      continue;
    }

    if (Array.isArray(rawKey.key_ops) && !rawKey.key_ops.includes('verify')) {
      continue;
    }

    let keyAlg: OidcAsymmetricAlg | undefined;
    if (rawKey.alg !== undefined) {
      if (!isAllowedOidcAlg(rawKey.alg)) {
        continue;
      }
      keyAlg = rawKey.alg;
    }

    if (rawKey.kty !== 'RSA' && rawKey.kty !== 'EC' && rawKey.kty !== 'OKP') {
      continue;
    }

    let publicKey: KeyObject;
    try {
      publicKey = createPublicKey({
        key: rawKey as JsonWebKey,
        format: 'jwk',
      });
    } catch {
      continue;
    }

    if (
      publicKey.type !== 'public' ||
      (publicKey.asymmetricKeyType !== 'rsa' &&
        publicKey.asymmetricKeyType !== 'rsa-pss' &&
        publicKey.asymmetricKeyType !== 'ec' &&
        publicKey.asymmetricKeyType !== 'ed25519')
    ) {
      continue;
    }

    if (
      (publicKey.asymmetricKeyType === 'rsa' ||
        publicKey.asymmetricKeyType === 'rsa-pss') &&
      (publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < MIN_RSA_MODULUS_BITS
    ) {
      continue;
    }

    const parsedEntry: ParsedJwkEntry = {
      key: publicKey,
      ...(keyAlg !== undefined ? { alg: keyAlg } : {}),
    };

    if (typeof rawKey.kid === 'string' && rawKey.kid.trim().length > 0) {
      if (rawKey.kid.length > MAX_KID_LENGTH) {
        continue;
      }
      const normalizedKid = rawKey.kid.trim();
      if (normalizedKid.length > MAX_KID_LENGTH) {
        continue;
      }
      if (!keysByKid.has(normalizedKid)) {
        keysByKid.set(normalizedKid, parsedEntry);
      }
    } else if (rawKey.kid === undefined || rawKey.kid === '') {
      unnamedKeys.push(parsedEntry);
    }
  }

  return {
    keysByKid,
    unnamedKeys,
  };
}

function verifyAsymmetricJwtSignature(
  alg: OidcAsymmetricAlg,
  signingInput: Buffer,
  signature: Buffer,
  publicKey: KeyObject,
): boolean {
  try {
    switch (alg) {
      case 'RS256':
      case 'RS384':
      case 'RS512': {
        if (
          publicKey.asymmetricKeyType !== 'rsa' ||
          (publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < MIN_RSA_MODULUS_BITS
        ) {
          return false;
        }
        const digest = alg === 'RS256' ? 'sha256' : alg === 'RS384' ? 'sha384' : 'sha512';
        return verify(
          digest,
          signingInput,
          { key: publicKey, padding: constants.RSA_PKCS1_PADDING },
          signature,
        );
      }

      case 'PS256':
      case 'PS384':
      case 'PS512': {
        if (
          (publicKey.asymmetricKeyType !== 'rsa' &&
            publicKey.asymmetricKeyType !== 'rsa-pss') ||
          (publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < MIN_RSA_MODULUS_BITS
        ) {
          return false;
        }
        const digest = alg === 'PS256' ? 'sha256' : alg === 'PS384' ? 'sha384' : 'sha512';
        const saltLength = alg === 'PS256' ? 32 : alg === 'PS384' ? 48 : 64;
        return verify(
          digest,
          signingInput,
          {
            key: publicKey,
            padding: constants.RSA_PKCS1_PSS_PADDING,
            saltLength,
          },
          signature,
        );
      }

      case 'ES256':
      case 'ES384':
      case 'ES512': {
        if (publicKey.asymmetricKeyType !== 'ec') {
          return false;
        }
        const expectedCurve =
          alg === 'ES256' ? 'prime256v1' : alg === 'ES384' ? 'secp384r1' : 'secp521r1';
        const expectedSigBytes = alg === 'ES256' ? 64 : alg === 'ES384' ? 96 : 132;
        if (
          publicKey.asymmetricKeyDetails?.namedCurve !== expectedCurve ||
          signature.length !== expectedSigBytes
        ) {
          return false;
        }
        const digest = alg === 'ES256' ? 'sha256' : alg === 'ES384' ? 'sha384' : 'sha512';
        return verify(
          digest,
          signingInput,
          { key: publicKey, dsaEncoding: 'ieee-p1363' },
          signature,
        );
      }

      case 'EdDSA': {
        if (publicKey.asymmetricKeyType !== 'ed25519' || signature.length !== 64) {
          return false;
        }
        return verify(null, signingInput, publicKey, signature);
      }
    }
  } catch {
    return false;
  }
}

function decodeBase64UrlJsonObject(segment: string): Record<string, unknown> {
  try {
    const decoded = Buffer.from(segment, 'base64url');
    if (decoded.toString('base64url') !== segment) {
      throw unauthorizedError();
    }
    const parsed: unknown = JSON.parse(decoded.toString('utf8'));
    if (!isPlainObject(parsed)) {
      throw unauthorizedError();
    }
    return parsed;
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    throw unauthorizedError();
  }
}

function canonicalizeIssuerUrl(
  rawIssuer: unknown,
  options: { allowNonCanonicalOrigin?: boolean } = {},
): string | null {
  if (typeof rawIssuer !== 'string') {
    return null;
  }
  const trimmed = rawIssuer.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes('\\') ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    return null;
  }

  const normalizedParsed = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  if (
    !options.allowNonCanonicalOrigin &&
    trimmed.replace(/\/+$/, '') !== normalizedParsed
  ) {
    return null;
  }

  return normalizedParsed;
}

function matchesExpectedAudience(
  rawAud: unknown,
  expectedAudiences: ReadonlySet<string>,
): boolean {
  if (typeof rawAud === 'string') {
    return expectedAudiences.has(rawAud);
  }

  if (Array.isArray(rawAud)) {
    if (!rawAud.every((item): item is string => typeof item === 'string')) {
      return false;
    }
    return rawAud.some((item) => expectedAudiences.has(item));
  }

  return false;
}

function isAllowedOidcAlg(rawAlg: unknown): rawAlg is OidcAsymmetricAlg {
  return typeof rawAlg === 'string' && ALLOWED_OIDC_ALGS.has(rawAlg as OidcAsymmetricAlg);
}

function unauthorizedError(message = 'Invalid or expired access token'): AppError {
  return new AppError('UNAUTHORIZED', message);
}

export type OidcAsymmetricAlg =
  | 'RS256'
  | 'RS384'
  | 'RS512'
  | 'PS256'
  | 'PS384'
  | 'PS512'
  | 'ES256'
  | 'ES384'
  | 'ES512'
  | 'EdDSA';

export interface ExternalOidcTokenVerifierOptions {
  dbClient: DatabaseClient;
  config: Pick<
    ServerConfig,
    | 'databaseSchema'
    | 'authSignupMode'
    | 'authDefaultRole'
    | 'authExternalIssuers'
    | 'authExternalAudience'
  >;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
}

interface ParsedJwkEntry {
  key: KeyObject;
  alg?: OidcAsymmetricAlg;
}

interface IssuerJwksCacheEntry {
  jwksUri: string;
  keysByKid: Map<string, ParsedJwkEntry>;
  unnamedKeys: ParsedJwkEntry[];
  fetchedAtMs: number;
  lastRotationAttemptMs: number;
}

interface ParsedOidcJwt {
  alg: OidcAsymmetricAlg;
  kid: string | undefined;
  canonicalIssuer: string;
  sub: string;
  exp: number;
  rawEmail: unknown;
  rawEmailVerified: unknown;
  signingInput: Buffer;
  signature: Buffer;
}

interface IdentityUserLookupRow {
  id: string;
  is_admin: boolean;
  status: string;
  kind: UserKind;
}
