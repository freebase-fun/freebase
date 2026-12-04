export {
  bootstrapSystemTables,
  BUILTIN_SYSTEM_TABLE_COLUMNS,
  BUILTIN_SYSTEM_TABLE_RELATIONS,
  EXTENSIBLE_SYSTEM_TABLES,
  isBuiltInSystemColumn,
  isBuiltInSystemRelation,
  isExtensibleSystemTable,
  isReservedSystemColumnOrVirtualField,
  isSystemTablesSyncedTableName,
  isVirtualSystemField,
  loadWebsocketsSystemState,
  syncSystemTables,
  SYSTEM_TABLE_NAMES,
  VIRTUAL_SYSTEM_TABLE_FIELDS,
  type PolicyRuleDefinition,
  type SystemApiTokenRow,
  type SystemAuthCodeRow,
  type SystemEmailRow,
  type SystemFileRow,
  type SystemIdentityRow,
  type SystemPolicyRow,
  type SystemRoleRow,
  type SystemSettingsRow,
  type SystemTableName,
  type SystemTableRow,
  type SystemUserRow,
  type WebsocketsSystemState,
} from './system-tables.js';

export {
  bootstrapDemoSeed,
  DEMO_BOT_EMAIL,
  DEMO_MEMBER_EMAIL,
  DEMO_MEMBER_PASSWORD,
} from './demo-seed.js';

export { hashPassword, verifyPassword } from './password-hash.js';

export {
  MAX_SAFE_EXP_SECONDS,
  signAccessToken,
  verifyAccessToken,
  type AccessTokenClaims,
  type VerifiedAccessToken,
} from './jwt.js';

export {
  createBearerTokenVerifier,
  DEFAULT_JWT_SECRET,
  extractBearerTokenFromHeader,
  extractUnverifiedJwtExpirationMs,
  isUuid,
  type BearerTokenVerifier,
  type BearerTokenVerifierOptions,
  type ExternalTokenVerifier,
  type VerifiedBearerAuth,
} from './bearer-token-verifier.js';

export { isPlainObject, readBoundedJsonResponse } from './http-json.js';

export {
  createDatabasePolicyProvider,
  createJwtAuthResolver,
  type DatabasePolicyProvider,
  type DatabasePolicyProviderOptions,
  type JwtAuthResolverConfig,
} from './db-policy-provider.js';

export {
  API_TOKEN_PREFIX,
  createAuthService,
  createPasswordSignInProvider,
  generateRandomToken,
  MagicLinkSignInProvider,
  OAuthCodeSignInProvider,
  PasswordSignInProvider,
  sha256Hex,
  type AuthService,
  type AuthServiceOptions,
  type AuthTriggerEvent,
  type LoginResult,
  type MintApiTokenInput,
  type MintApiTokenResult,
  type RefreshResult,
  type SignInProvider,
  type VerifiedUser,
} from './auth-service.js';

export {
  appendQueryParamToUrl,
  loadActiveHumanUserByIdInTransaction,
  normalizeAndValidateEmail,
  purgeExpiredAuthCodesInTransaction,
  resolveAllowedMagicLinkRedirectUrl,
  resolveAllowedOAuthRedirectUrl,
  resolveEmailLessExternalHumanUserInTransaction,
  resolveVerifiedHumanUserInTransaction,
  type ResolveEmailLessExternalHumanUserOptions,
  type ResolveVerifiedHumanUserOptions,
} from './identity-resolver.js';

export {
  createExternalOidcTokenVerifier,
  JWKS_CACHE_TTL_MS,
  JWKS_ROTATION_COOLDOWN_MS,
  MAX_EXTERNAL_JWT_LENGTH,
  MAX_OIDC_RESPONSE_BYTES,
  type ExternalOidcTokenVerifierOptions,
  type OidcAsymmetricAlg,
} from './oidc-token-verifier.js';

export {
  createOAuthService,
  MAX_OAUTH_RESPONSE_BYTES,
  OAUTH_STATE_COOKIE_NAME,
  type OAuthCallbackResult,
  type OAuthRedirectInitResult,
  type OAuthService,
  type OAuthServiceOptions,
  type SocialOAuthProviderName,
} from './oauth-service.js';
