const MIN_PRODUCTION_SECRET_LENGTH = 32;

const DISALLOWED_PRODUCTION_SECRETS = new Set([
  'dev-cursor-secret-change-in-production',
  'dev-jwt-secret-change-in-production',
  'change-me-in-production-cursor-secret-32-chars',
  'change-me-in-production-jwt-secret-32-chars',
]);

const DISALLOWED_PRODUCTION_ADMIN_PASSWORDS = new Set(['change-me-admin-password']);
const DEFAULT_STORAGE_MAX_FILE_BYTES = 52_428_800;
const MAX_EMAIL_TEMPLATE_ID_LENGTH = 255;
const MAX_EMAIL_SUBJECT_LENGTH = 998;
const MAX_EMAIL_FROM_LENGTH = 512;
const MAX_EMAIL_ADDRESS_LENGTH = 320;
const MAX_EMAIL_LOCAL_PART_LENGTH = 64;
const MAX_DOMAIN_NAME_LENGTH = 253;
const SES_REGION_PATTERN = /^[a-z0-9-]+$/i;
const STRICT_DOMAIN_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function loadServerConfig(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<ServerConfig> = {},
): ServerConfig {
  const databaseUrl = overrides.databaseUrl ?? env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required');
  }

  const enableSystemTables =
    overrides.enableSystemTables ?? parseBoolean(env.ENABLE_SYSTEM_TABLES, true);
  const rawCursorSecret = overrides.cursorSecret ?? env.CURSOR_SECRET;
  const rawJwtSecret = overrides.jwtSecret ?? env.JWT_SECRET;
  const rawAdminPassword = overrides.adminPassword ?? env.ADMIN_PASSWORD;

  const emailTransport =
    overrides.emailTransport ?? parseEmailTransport(env.EMAIL_TRANSPORT);
  const emailFrom = validateEmailFrom(overrides.emailFrom ?? env.EMAIL_FROM);
  const emailApiKey = validateOptionalSingleLineConfigValue(
    overrides.emailApiKey !== undefined ? overrides.emailApiKey : env.EMAIL_API_KEY,
    'EMAIL_API_KEY',
  );
  const postmarkMessageStream = validateOptionalSingleLineConfigValue(
    overrides.postmarkMessageStream !== undefined
      ? overrides.postmarkMessageStream
      : env.POSTMARK_MESSAGE_STREAM,
    'POSTMARK_MESSAGE_STREAM',
  );
  const mailgunDomain = validateOptionalMailgunDomain(
    overrides.mailgunDomain !== undefined ? overrides.mailgunDomain : env.MAILGUN_DOMAIN,
  );
  const mailgunRegion = overrides.mailgunRegion ?? parseMailgunRegion(env.MAILGUN_REGION);
  const sesRegion =
    overrides.sesRegion !== undefined
      ? validateOptionalSesRegion(overrides.sesRegion)
      : (validateOptionalSesRegion(env.SES_REGION) ??
        validateOptionalSesRegion(env.AWS_REGION));
  const sesAccessKeyId = validateOptionalSingleLineConfigValue(
    overrides.sesAccessKeyId !== undefined
      ? overrides.sesAccessKeyId
      : env.SES_ACCESS_KEY_ID,
    'SES_ACCESS_KEY_ID',
  );
  const sesSecretAccessKey =
    overrides.sesSecretAccessKey !== undefined
      ? nonEmptyRawString(overrides.sesSecretAccessKey)
      : nonEmptyRawString(env.SES_SECRET_ACCESS_KEY);
  const rawSesEndpoint =
    overrides.sesEndpoint !== undefined
      ? nonEmptyString(overrides.sesEndpoint)
      : nonEmptyString(env.SES_ENDPOINT);
  const sesEndpoint =
    rawSesEndpoint !== undefined
      ? validateHttpUrl(rawSesEndpoint, 'SES_ENDPOINT').replace(/\/+$/, '')
      : undefined;
  const sesConfigurationSet = validateOptionalSingleLineConfigValue(
    overrides.sesConfigurationSet !== undefined
      ? overrides.sesConfigurationSet
      : env.SES_CONFIGURATION_SET,
    'SES_CONFIGURATION_SET',
  );
  const smtpHost =
    overrides.smtpHost !== undefined
      ? nonEmptyString(overrides.smtpHost)
      : nonEmptyString(env.SMTP_HOST);
  const smtpUser =
    overrides.smtpUser !== undefined
      ? nonEmptyString(overrides.smtpUser)
      : nonEmptyString(env.SMTP_USER);
  const rawEmailWebhookUrlInput =
    overrides.emailWebhookUrl !== undefined
      ? overrides.emailWebhookUrl
      : env.EMAIL_WEBHOOK_URL;
  if (
    rawEmailWebhookUrlInput !== undefined &&
    hasAsciiControlChars(rawEmailWebhookUrlInput)
  ) {
    throw new Error('EMAIL_WEBHOOK_URL must not contain control characters');
  }
  const rawEmailWebhookUrl = nonEmptyString(rawEmailWebhookUrlInput);
  const emailWebhookUrl =
    rawEmailWebhookUrl !== undefined
      ? validateHttpUrl(rawEmailWebhookUrl, 'EMAIL_WEBHOOK_URL')
      : undefined;
  const emailWebhookSecret =
    overrides.emailWebhookSecret !== undefined
      ? nonEmptyRawString(overrides.emailWebhookSecret)
      : nonEmptyRawString(env.EMAIL_WEBHOOK_SECRET);

  const emailPasswordResetTemplateId = validateOptionalSingleLineConfigValue(
    overrides.emailPasswordResetTemplateId !== undefined
      ? overrides.emailPasswordResetTemplateId
      : env.EMAIL_PASSWORD_RESET_TEMPLATE_ID,
    'EMAIL_PASSWORD_RESET_TEMPLATE_ID',
    MAX_EMAIL_TEMPLATE_ID_LENGTH,
  );
  const emailPasswordResetSubject = validateOptionalAuthEmailSubject(
    overrides.emailPasswordResetSubject !== undefined
      ? overrides.emailPasswordResetSubject
      : env.EMAIL_PASSWORD_RESET_SUBJECT,
    'EMAIL_PASSWORD_RESET_SUBJECT',
  );
  const emailPasswordResetText = validateOptionalAuthEmailBody(
    overrides.emailPasswordResetText !== undefined
      ? nonEmptyRawString(overrides.emailPasswordResetText)
      : nonEmptyRawString(env.EMAIL_PASSWORD_RESET_TEXT),
    'EMAIL_PASSWORD_RESET_TEXT',
  );
  const emailPasswordResetHtml = validateOptionalAuthEmailBody(
    overrides.emailPasswordResetHtml !== undefined
      ? nonEmptyRawString(overrides.emailPasswordResetHtml)
      : nonEmptyRawString(env.EMAIL_PASSWORD_RESET_HTML),
    'EMAIL_PASSWORD_RESET_HTML',
  );

  const emailMagicLinkTemplateId = validateOptionalSingleLineConfigValue(
    overrides.emailMagicLinkTemplateId !== undefined
      ? overrides.emailMagicLinkTemplateId
      : env.EMAIL_MAGIC_LINK_TEMPLATE_ID,
    'EMAIL_MAGIC_LINK_TEMPLATE_ID',
    MAX_EMAIL_TEMPLATE_ID_LENGTH,
  );
  const emailMagicLinkSubject = validateOptionalAuthEmailSubject(
    overrides.emailMagicLinkSubject !== undefined
      ? overrides.emailMagicLinkSubject
      : env.EMAIL_MAGIC_LINK_SUBJECT,
    'EMAIL_MAGIC_LINK_SUBJECT',
  );
  const emailMagicLinkText = validateOptionalAuthEmailBody(
    overrides.emailMagicLinkText !== undefined
      ? nonEmptyRawString(overrides.emailMagicLinkText)
      : nonEmptyRawString(env.EMAIL_MAGIC_LINK_TEXT),
    'EMAIL_MAGIC_LINK_TEXT',
  );
  const emailMagicLinkHtml = validateOptionalAuthEmailBody(
    overrides.emailMagicLinkHtml !== undefined
      ? nonEmptyRawString(overrides.emailMagicLinkHtml)
      : nonEmptyRawString(env.EMAIL_MAGIC_LINK_HTML),
    'EMAIL_MAGIC_LINK_HTML',
  );

  if (
    emailTransport === 'resend' ||
    emailTransport === 'postmark' ||
    emailTransport === 'sendgrid' ||
    emailTransport === 'mailgun'
  ) {
    if (!emailApiKey) {
      throw new Error(
        `EMAIL_API_KEY is required when EMAIL_TRANSPORT is "${emailTransport}"`,
      );
    }
  }

  if (emailTransport === 'mailgun' && !mailgunDomain) {
    throw new Error('MAILGUN_DOMAIN is required when EMAIL_TRANSPORT is "mailgun"');
  }

  if (emailTransport === 'ses') {
    if (!sesRegion) {
      throw new Error(
        'SES_REGION (or AWS_REGION) is required when EMAIL_TRANSPORT is "ses"',
      );
    }
    if (!sesAccessKeyId) {
      throw new Error('SES_ACCESS_KEY_ID is required when EMAIL_TRANSPORT is "ses"');
    }
    if (!sesSecretAccessKey) {
      throw new Error('SES_SECRET_ACCESS_KEY is required when EMAIL_TRANSPORT is "ses"');
    }
  }

  if (
    emailTransport === 'smtp' &&
    (emailPasswordResetTemplateId !== undefined || emailMagicLinkTemplateId !== undefined)
  ) {
    throw new Error(
      'EMAIL_PASSWORD_RESET_TEMPLATE_ID and EMAIL_MAGIC_LINK_TEMPLATE_ID cannot be used when EMAIL_TRANSPORT is "smtp"',
    );
  }

  const storageDriver = overrides.storageDriver ?? parseStorageDriver(env.STORAGE_DRIVER);
  const storageLocalDir =
    overrides.storageLocalDir ?? nonEmptyString(env.STORAGE_LOCAL_DIR) ?? './storage';
  const storageMaxFileBytes = parseStorageMaxFileBytes(
    overrides.storageMaxFileBytes,
    env.STORAGE_MAX_FILE_BYTES,
    DEFAULT_STORAGE_MAX_FILE_BYTES,
  );
  const s3Bucket = overrides.s3Bucket ?? nonEmptyString(env.S3_BUCKET);
  const s3Region = overrides.s3Region ?? nonEmptyString(env.S3_REGION) ?? 'us-east-1';
  const s3Endpoint = overrides.s3Endpoint ?? nonEmptyString(env.S3_ENDPOINT);
  const s3AccessKeyId = overrides.s3AccessKeyId ?? nonEmptyString(env.S3_ACCESS_KEY_ID);
  const s3SecretAccessKey =
    overrides.s3SecretAccessKey ?? nonEmptyRawString(env.S3_SECRET_ACCESS_KEY);
  const s3ForcePathStyle =
    overrides.s3ForcePathStyle ?? parseBoolean(env.S3_FORCE_PATH_STYLE, false);

  const rawFreebasePublicUrl =
    overrides.freebasePublicUrl !== undefined
      ? nonEmptyString(overrides.freebasePublicUrl)
      : nonEmptyString(env.FREEBASE_PUBLIC_URL);
  let freebasePublicUrl: string | undefined;
  if (rawFreebasePublicUrl !== undefined) {
    freebasePublicUrl = validateHttpUrl(
      rawFreebasePublicUrl,
      'FREEBASE_PUBLIC_URL',
    ).replace(/\/+$/, '');
  }

  const isProduction = env.NODE_ENV === 'production';

  const authSignupMode =
    overrides.authSignupMode ?? parseAuthSignupMode(env.AUTH_SIGNUP_MODE);
  const authDefaultRole =
    overrides.authDefaultRole !== undefined
      ? nonEmptyString(overrides.authDefaultRole)
      : nonEmptyString(env.AUTH_DEFAULT_ROLE);
  const authRedirectUrls =
    overrides.authRedirectUrls !== undefined
      ? overrides.authRedirectUrls.map((entry) =>
          validateHttpUrl(entry, 'AUTH_REDIRECT_URLS', { disallowHash: true }),
        )
      : parseAuthRedirectUrls(env.AUTH_REDIRECT_URLS);
  const authExternalIssuers =
    overrides.authExternalIssuers !== undefined
      ? parseAuthExternalIssuerList(overrides.authExternalIssuers, isProduction)
      : parseAuthExternalIssuersEnv(env.AUTH_EXTERNAL_ISSUERS, isProduction);
  const authExternalAudience =
    overrides.authExternalAudience !== undefined
      ? parseAuthExternalAudienceList(overrides.authExternalAudience)
      : parseAuthExternalAudienceEnv(env.AUTH_EXTERNAL_AUDIENCE);

  const rawPasswordResetUrlBase =
    overrides.passwordResetUrlBase ??
    nonEmptyString(env.PASSWORD_RESET_URL_BASE) ??
    'http://localhost:3000/reset-password';
  const passwordResetUrlBase = validateHttpUrl(
    rawPasswordResetUrlBase,
    'PASSWORD_RESET_URL_BASE',
    { disallowHash: true },
  );

  const rawMagicLinkUrlBase =
    overrides.magicLinkUrlBase ??
    nonEmptyString(env.MAGIC_LINK_URL_BASE) ??
    'http://localhost:3000/login';
  const magicLinkUrlBase = validateHttpUrl(rawMagicLinkUrlBase, 'MAGIC_LINK_URL_BASE', {
    disallowHash: true,
  });
  const magicLinkTtlSeconds =
    overrides.magicLinkTtlSeconds ?? parsePositiveInt(env.MAGIC_LINK_TTL_SECONDS, 900);

  const googleClientId =
    overrides.googleClientId !== undefined
      ? nonEmptyString(overrides.googleClientId)
      : nonEmptyString(env.GOOGLE_CLIENT_ID);
  const googleClientSecret =
    overrides.googleClientSecret !== undefined
      ? nonEmptyRawString(overrides.googleClientSecret)
      : nonEmptyRawString(env.GOOGLE_CLIENT_SECRET);
  if ((googleClientId !== undefined) !== (googleClientSecret !== undefined)) {
    throw new Error(
      'Both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are required to enable Google OAuth',
    );
  }

  const githubClientId =
    overrides.githubClientId !== undefined
      ? nonEmptyString(overrides.githubClientId)
      : nonEmptyString(env.GITHUB_CLIENT_ID);
  const githubClientSecret =
    overrides.githubClientSecret !== undefined
      ? nonEmptyRawString(overrides.githubClientSecret)
      : nonEmptyRawString(env.GITHUB_CLIENT_SECRET);
  if ((githubClientId !== undefined) !== (githubClientSecret !== undefined)) {
    throw new Error(
      'Both GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are required to enable GitHub OAuth',
    );
  }

  if (
    (googleClientId !== undefined || githubClientId !== undefined) &&
    authRedirectUrls.length === 0
  ) {
    throw new Error(
      'AUTH_REDIRECT_URLS must include at least one allowed frontend URL when Google or GitHub OAuth is enabled',
    );
  }

  if (s3Endpoint !== undefined) {
    let parsedEndpoint: URL;
    try {
      parsedEndpoint = new URL(s3Endpoint);
    } catch {
      throw new Error('S3_ENDPOINT must be a valid http:// or https:// URL');
    }
    if (parsedEndpoint.protocol !== 'http:' && parsedEndpoint.protocol !== 'https:') {
      throw new Error('S3_ENDPOINT must use http:// or https:// protocol');
    }
    if (parsedEndpoint.username.length > 0 || parsedEndpoint.password.length > 0) {
      throw new Error(
        'S3_ENDPOINT must not embed credentials; set S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY instead',
      );
    }
  }

  if (storageDriver === 's3') {
    if (!s3Bucket || s3Bucket.trim().length === 0) {
      throw new Error('S3_BUCKET is required when STORAGE_DRIVER is "s3"');
    }
    if (!s3AccessKeyId || s3AccessKeyId.trim().length === 0) {
      throw new Error('S3_ACCESS_KEY_ID is required when STORAGE_DRIVER is "s3"');
    }
    if (!s3SecretAccessKey || s3SecretAccessKey.length === 0) {
      throw new Error('S3_SECRET_ACCESS_KEY is required when STORAGE_DRIVER is "s3"');
    }
  }

  if (env.NODE_ENV === 'production') {
    if (
      !rawCursorSecret ||
      rawCursorSecret.trim().length < MIN_PRODUCTION_SECRET_LENGTH ||
      DISALLOWED_PRODUCTION_SECRETS.has(rawCursorSecret.trim())
    ) {
      throw new Error(
        `CURSOR_SECRET must be set to a strong secret (at least ${MIN_PRODUCTION_SECRET_LENGTH} characters) in production`,
      );
    }

    if (
      (enableSystemTables || rawJwtSecret !== undefined) &&
      (!rawJwtSecret ||
        rawJwtSecret.trim().length < MIN_PRODUCTION_SECRET_LENGTH ||
        DISALLOWED_PRODUCTION_SECRETS.has(rawJwtSecret.trim()))
    ) {
      throw new Error(
        `JWT_SECRET must be set to a strong secret (at least ${MIN_PRODUCTION_SECRET_LENGTH} characters) in production`,
      );
    }

    if (
      rawAdminPassword !== undefined &&
      DISALLOWED_PRODUCTION_ADMIN_PASSWORDS.has(rawAdminPassword.trim())
    ) {
      throw new Error(
        'ADMIN_PASSWORD must not use the default placeholder password in production',
      );
    }
  }

  return {
    port: overrides.port ?? parsePositiveInt(env.PORT, 3000),
    databaseUrl,
    databaseSsl: overrides.databaseSsl ?? parseBoolean(env.DATABASE_SSL, false),
    databaseSslCa: overrides.databaseSslCa ?? env.DATABASE_SSL_CA ?? undefined,
    databasePoolMax:
      overrides.databasePoolMax ?? parsePositiveInt(env.DATABASE_POOL_MAX, 20),
    databaseIdleTimeoutMs:
      overrides.databaseIdleTimeoutMs ??
      parsePositiveInt(env.DATABASE_IDLE_TIMEOUT_MS, 30000),
    databaseSchema: overrides.databaseSchema ?? env.DATABASE_SCHEMA ?? 'public',
    queryTimeoutMs:
      overrides.queryTimeoutMs ?? parsePositiveInt(env.QUERY_TIMEOUT_MS, 10000),
    startupMaxRetries:
      overrides.startupMaxRetries ?? parseNonNegativeInt(env.STARTUP_MAX_RETRIES, 5),
    startupRetryDelayMs:
      overrides.startupRetryDelayMs ?? parsePositiveInt(env.STARTUP_RETRY_DELAY_MS, 500),
    cursorSecret: rawCursorSecret ?? 'dev-cursor-secret-change-in-production',
    jwtSecret: rawJwtSecret ?? 'dev-jwt-secret-change-in-production',
    accessTokenTtlSeconds:
      overrides.accessTokenTtlSeconds ??
      parsePositiveInt(env.ACCESS_TOKEN_TTL_SECONDS, 900),
    refreshTokenTtlSeconds:
      overrides.refreshTokenTtlSeconds ??
      parsePositiveInt(env.REFRESH_TOKEN_TTL_SECONDS, 2_592_000),
    passwordResetTtlSeconds:
      overrides.passwordResetTtlSeconds ??
      parsePositiveInt(env.PASSWORD_RESET_TTL_SECONDS, 3600),
    magicLinkTtlSeconds,
    authSignupMode,
    authDefaultRole,
    authRedirectUrls,
    authExternalIssuers,
    authExternalAudience,
    googleClientId,
    googleClientSecret,
    githubClientId,
    githubClientSecret,
    adminEmail: overrides.adminEmail ?? env.ADMIN_EMAIL ?? undefined,
    adminPassword: overrides.adminPassword ?? env.ADMIN_PASSWORD ?? undefined,
    enableSystemTables,
    demoSeed: overrides.demoSeed ?? parseBoolean(env.FREEBASE_DEMO_SEED, false),
    emailTransport,
    emailFrom,
    emailApiKey,
    postmarkMessageStream,
    mailgunDomain,
    mailgunRegion,
    sesRegion,
    sesAccessKeyId,
    sesSecretAccessKey,
    sesEndpoint,
    sesConfigurationSet,
    smtpHost,
    smtpPort: overrides.smtpPort ?? parsePositiveInt(env.SMTP_PORT, 587),
    smtpSecure: overrides.smtpSecure ?? parseBoolean(env.SMTP_SECURE, false),
    smtpUser,
    smtpPass: overrides.smtpPass ?? env.SMTP_PASS ?? undefined,
    emailWebhookUrl,
    emailWebhookSecret,
    emailPasswordResetTemplateId,
    emailPasswordResetSubject,
    emailPasswordResetText,
    emailPasswordResetHtml,
    emailMagicLinkTemplateId,
    emailMagicLinkSubject,
    emailMagicLinkText,
    emailMagicLinkHtml,
    passwordResetUrlBase,
    magicLinkUrlBase,
    storageDriver,
    storageLocalDir,
    storageMaxFileBytes,
    s3Bucket,
    s3Region,
    s3Endpoint,
    s3AccessKeyId,
    s3SecretAccessKey,
    s3ForcePathStyle,
    defaultPageLimit:
      overrides.defaultPageLimit ?? parsePositiveInt(env.DEFAULT_PAGE_LIMIT, 100),
    maxPageLimit: overrides.maxPageLimit ?? parsePositiveInt(env.MAX_PAGE_LIMIT, 1000),
    maxNestingDepth:
      overrides.maxNestingDepth ?? parsePositiveInt(env.MAX_NESTING_DEPTH, 5),
    maxColumnsPerRequest:
      overrides.maxColumnsPerRequest ??
      parsePositiveInt(env.MAX_COLUMNS_PER_REQUEST, 100),
    corsOrigins: overrides.corsOrigins ?? parseCorsOrigins(env.CORS_ORIGINS),
    bootstrapOpenAccess:
      overrides.bootstrapOpenAccess ?? parseBoolean(env.BOOTSTRAP_OPEN_ACCESS, false),
    logRequests: overrides.logRequests ?? parseBoolean(env.LOG_REQUESTS, true),
    websocketsMaxConnections:
      overrides.websocketsMaxConnections ??
      parsePositiveInt(env.WEBSOCKETS_MAX_CONNECTIONS, 1000),
    websocketsMaxSubscriptionsPerConnection:
      overrides.websocketsMaxSubscriptionsPerConnection ??
      parsePositiveInt(env.WEBSOCKETS_MAX_SUBSCRIPTIONS_PER_CONNECTION, 50),
    websocketsHeartbeatMs:
      overrides.websocketsHeartbeatMs ??
      parsePositiveInt(env.WEBSOCKETS_HEARTBEAT_MS, 30000),
    freebasePublicUrl,
    triggersWorkerEnabled:
      overrides.triggersWorkerEnabled ?? parseBoolean(env.TRIGGERS_WORKER_ENABLED, true),
    triggersPollIntervalMs:
      overrides.triggersPollIntervalMs ??
      parsePositiveInt(env.TRIGGERS_POLL_INTERVAL_MS, 1000),
    triggersConcurrency:
      overrides.triggersConcurrency ?? parsePositiveInt(env.TRIGGERS_CONCURRENCY, 5),
    triggersStaleLockMs:
      overrides.triggersStaleLockMs ??
      parsePositiveInt(env.TRIGGERS_STALE_LOCK_MS, 60000),
    triggersMaxChainDepth:
      overrides.triggersMaxChainDepth ??
      parsePositiveInt(env.TRIGGERS_MAX_CHAIN_DEPTH, 3),
    triggersAllowPrivateTargets:
      overrides.triggersAllowPrivateTargets ??
      parseBoolean(env.TRIGGERS_ALLOW_PRIVATE_TARGETS, false),
    trustProxy: overrides.trustProxy ?? parseTrustProxy(env.TRUST_PROXY),
    authRateLimitEnabled:
      overrides.authRateLimitEnabled ?? parseBoolean(env.AUTH_RATE_LIMIT_ENABLED, true),
    authRateLimitMaxAttempts:
      overrides.authRateLimitMaxAttempts ??
      parsePositiveInt(env.AUTH_RATE_LIMIT_MAX_ATTEMPTS, 10),
    authRateLimitWindowMs:
      overrides.authRateLimitWindowMs ??
      parsePositiveInt(env.AUTH_RATE_LIMIT_WINDOW_MS, 900_000),
  };
}

function parseTrustProxy(raw: string | undefined): boolean | number | string {
  if (raw === undefined || raw.trim() === '') {
    return false;
  }
  const value = raw.trim();
  const lower = value.toLowerCase();
  if (lower === 'true') {
    return true;
  }
  if (lower === 'false') {
    return false;
  }
  if (/^\d+$/.test(value)) {
    return Number(value);
  }
  // A comma-separated subnet/preset list is passed straight to Express.
  return value;
}

function parseEmailTransport(raw: string | undefined): EmailTransportMode {
  if (raw === undefined || raw.trim() === '') {
    return 'log';
  }
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === 'log' ||
    normalized === 'resend' ||
    normalized === 'postmark' ||
    normalized === 'sendgrid' ||
    normalized === 'mailgun' ||
    normalized === 'ses' ||
    normalized === 'smtp' ||
    normalized === 'webhook'
  ) {
    return normalized;
  }
  throw new Error(
    'EMAIL_TRANSPORT must be "log", "resend", "postmark", "sendgrid", "mailgun", "ses", "smtp", or "webhook"',
  );
}

function parseMailgunRegion(raw: string | undefined): 'us' | 'eu' {
  if (raw === undefined || raw.trim() === '') {
    return 'us';
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'us' || normalized === 'eu') {
    return normalized;
  }
  throw new Error('MAILGUN_REGION must be "us" or "eu"');
}

function hasAsciiControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isValidSenderEmailAddress(address: string): boolean {
  if (
    address.length === 0 ||
    address.length > MAX_EMAIL_ADDRESS_LENGTH ||
    hasAsciiControlChars(address)
  ) {
    return false;
  }
  const atIndex = address.indexOf('@');
  if (atIndex <= 0 || atIndex !== address.lastIndexOf('@')) {
    return false;
  }
  const local = address.slice(0, atIndex);
  const domain = address.slice(atIndex + 1);
  if (
    local.length === 0 ||
    local.length > MAX_EMAIL_LOCAL_PART_LENGTH ||
    !/^[^\s@<>,;:()"\\]+$/.test(local)
  ) {
    return false;
  }
  if (domain.toLowerCase() === 'localhost') {
    return true;
  }
  return domain.length <= MAX_DOMAIN_NAME_LENGTH && STRICT_DOMAIN_PATTERN.test(domain);
}

function validateEmailFrom(raw: string | undefined): string {
  if (raw !== undefined && hasAsciiControlChars(raw)) {
    throw new Error('EMAIL_FROM must be a valid single-line sender address');
  }
  const normalized = nonEmptyString(raw) ?? 'noreply@localhost';
  if (normalized.length > MAX_EMAIL_FROM_LENGTH) {
    throw new Error('EMAIL_FROM must be a valid single-line sender address');
  }
  if (normalized.includes('<') || normalized.includes('>')) {
    const match = /^([^<>]+)<([^<>]+)>$/.exec(normalized);
    if (!match) {
      throw new Error('EMAIL_FROM must be a valid single-line sender address');
    }
    const displayName = (match[1] ?? '').trim();
    const address = match[2] ?? '';
    if (
      displayName.length === 0 ||
      /[,;:()"\\]/.test(displayName) ||
      !isValidSenderEmailAddress(address)
    ) {
      throw new Error('EMAIL_FROM must be a valid single-line sender address');
    }
    return normalized;
  }
  if (!isValidSenderEmailAddress(normalized)) {
    throw new Error('EMAIL_FROM must be a valid single-line sender address');
  }
  return normalized;
}

function validateOptionalSesRegion(raw: string | undefined): string | undefined {
  if (raw !== undefined && hasAsciiControlChars(raw)) {
    throw new Error('SES_REGION must contain only letters, numbers, and hyphens');
  }
  const value = nonEmptyString(raw);
  if (value === undefined) {
    return undefined;
  }
  if (!SES_REGION_PATTERN.test(value)) {
    throw new Error('SES_REGION must contain only letters, numbers, and hyphens');
  }
  return value;
}

function validateOptionalMailgunDomain(raw: string | undefined): string | undefined {
  if (raw !== undefined && hasAsciiControlChars(raw)) {
    throw new Error('MAILGUN_DOMAIN must be a valid domain name');
  }
  const value = nonEmptyString(raw);
  if (value === undefined) {
    return undefined;
  }
  if (value.length > MAX_DOMAIN_NAME_LENGTH || !STRICT_DOMAIN_PATTERN.test(value)) {
    throw new Error('MAILGUN_DOMAIN must be a valid domain name');
  }
  return value;
}

function validateOptionalSingleLineConfigValue(
  raw: string | undefined,
  envVarName: string,
  maxLength?: number,
): string | undefined {
  if (raw !== undefined && hasAsciiControlChars(raw)) {
    throw new Error(`${envVarName} must not contain control characters`);
  }
  const value = nonEmptyString(raw);
  if (value === undefined) {
    return undefined;
  }
  if (maxLength !== undefined && value.length > maxLength) {
    throw new Error(`${envVarName} must not exceed ${maxLength} characters`);
  }
  return value;
}

function validateOptionalAuthEmailSubject(
  raw: string | undefined,
  envVarName: string,
): string | undefined {
  if (raw !== undefined) {
    if (raw.includes('\r') || raw.includes('\n')) {
      throw new Error(`${envVarName} must be a single line without newline characters`);
    }
    if (hasAsciiControlChars(raw)) {
      throw new Error(`${envVarName} must not contain control characters`);
    }
  }
  const value = nonEmptyString(raw);
  if (value === undefined) {
    return undefined;
  }
  if (value.length > MAX_EMAIL_SUBJECT_LENGTH) {
    throw new Error(
      `${envVarName} must not exceed ${MAX_EMAIL_SUBJECT_LENGTH} characters`,
    );
  }
  return value;
}

function validateOptionalAuthEmailBody(
  value: string | undefined,
  envVarName: string,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value.includes('\0')) {
    throw new Error(`${envVarName} must not contain NUL characters`);
  }
  if (!value.includes('{{url}}')) {
    throw new Error(`${envVarName} must include the "{{url}}" placeholder`);
  }
  return value;
}

function parseStorageDriver(raw: string | undefined): 'local' | 's3' {
  if (raw === undefined || raw.trim() === '') {
    return 'local';
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'local' || normalized === 's3') {
    return normalized;
  }
  throw new Error('STORAGE_DRIVER must be "local" or "s3"');
}

function parseStorageMaxFileBytes(
  overrideValue: number | undefined,
  rawEnv: string | undefined,
  fallback: number,
): number {
  if (overrideValue !== undefined) {
    if (
      !Number.isFinite(overrideValue) ||
      !Number.isSafeInteger(overrideValue) ||
      overrideValue < 0
    ) {
      throw new Error('STORAGE_MAX_FILE_BYTES must be a non-negative integer');
    }
    return overrideValue;
  }

  if (rawEnv === undefined || rawEnv.trim() === '') {
    return fallback;
  }

  const trimmed = rawEnv.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new Error('STORAGE_MAX_FILE_BYTES must be a non-negative integer');
  }

  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || !Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error('STORAGE_MAX_FILE_BYTES must be a non-negative integer');
  }
  return parsed;
}

function nonEmptyString(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function nonEmptyRawString(raw: string | undefined): string | undefined {
  if (raw === undefined || raw.length === 0) {
    return undefined;
  }
  return raw;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }
  return parsed;
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw === '') {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
    return true;
  }
  if (normalized === 'false' || normalized === '0' || normalized === 'no') {
    return false;
  }
  return fallback;
}

function parseCorsOrigins(raw: string | undefined): string[] | '*' {
  if (!raw || raw.trim() === '' || raw.trim() === '*') {
    return '*';
  }
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

function parseAuthSignupMode(raw: string | undefined): 'invite_only' | 'open' {
  if (raw === undefined || raw.trim() === '') {
    return 'invite_only';
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'invite_only' || normalized === 'open') {
    return normalized;
  }
  throw new Error('AUTH_SIGNUP_MODE must be "invite_only" or "open"');
}

function validateHttpUrl(
  raw: string,
  envName: string,
  options: { disallowHash?: boolean } = {},
): string {
  const trimmed = raw.trim();
  if (trimmed.includes('\\')) {
    throw new Error(`${envName} must not contain backslashes`);
  }
  if (options.disallowHash && trimmed.includes('#')) {
    throw new Error(`${envName} must not contain URL hash fragments`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${envName} must be a valid http:// or https:// URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${envName} must use http:// or https:// protocol`);
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new Error(`${envName} must not embed credentials`);
  }
  if (options.disallowHash && parsed.hash.length > 0) {
    throw new Error(`${envName} must not contain URL hash fragments`);
  }
  return trimmed;
}

function parseAuthRedirectUrls(raw: string | undefined): string[] {
  if (!raw || raw.trim() === '') {
    return [];
  }
  const entries = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return entries.map((entry) =>
    validateHttpUrl(entry, 'AUTH_REDIRECT_URLS', { disallowHash: true }),
  );
}

function canonicalizeExternalIssuerConfigUrl(raw: string, isProduction: boolean): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error('AUTH_EXTERNAL_ISSUERS must not contain empty issuer URLs');
  }
  if (trimmed.includes('\\')) {
    throw new Error('AUTH_EXTERNAL_ISSUERS must not contain backslashes');
  }
  if (trimmed.includes('#')) {
    throw new Error('AUTH_EXTERNAL_ISSUERS must not contain URL hash fragments');
  }
  if (trimmed.includes('?')) {
    throw new Error('AUTH_EXTERNAL_ISSUERS must not contain query strings');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('AUTH_EXTERNAL_ISSUERS must be a valid http:// or https:// URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('AUTH_EXTERNAL_ISSUERS must use http:// or https:// protocol');
  }
  if (isProduction && parsed.protocol !== 'https:') {
    throw new Error('AUTH_EXTERNAL_ISSUERS must use https:// in production');
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new Error('AUTH_EXTERNAL_ISSUERS must not embed credentials');
  }
  if (parsed.search.length > 0) {
    throw new Error('AUTH_EXTERNAL_ISSUERS must not contain query strings');
  }
  if (parsed.hash.length > 0) {
    throw new Error('AUTH_EXTERNAL_ISSUERS must not contain URL hash fragments');
  }

  const normalizedPathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${normalizedPathname}`;
}

function parseAuthExternalIssuerList(
  entries: readonly string[],
  isProduction: boolean,
): string[] {
  return Array.from(
    new Set(
      entries.map((entry) => canonicalizeExternalIssuerConfigUrl(entry, isProduction)),
    ),
  );
}

function parseAuthExternalIssuersEnv(
  raw: string | undefined,
  isProduction: boolean,
): string[] {
  if (!raw || raw.trim() === '') {
    return [];
  }
  const entries = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return parseAuthExternalIssuerList(entries, isProduction);
}

function parseAuthExternalAudienceList(entries: readonly string[]): string[] {
  return Array.from(
    new Set(entries.map((entry) => entry.trim()).filter((entry) => entry.length > 0)),
  );
}

function parseAuthExternalAudienceEnv(raw: string | undefined): string[] {
  if (!raw || raw.trim() === '') {
    return [];
  }
  return parseAuthExternalAudienceList(raw.split(','));
}

export type EmailTransportMode =
  'log' | 'resend' | 'postmark' | 'sendgrid' | 'mailgun' | 'ses' | 'smtp' | 'webhook';

export interface ServerConfig {
  port: number;
  databaseUrl: string;
  databaseSsl: boolean;
  databaseSslCa?: string;
  databasePoolMax: number;
  databaseIdleTimeoutMs: number;
  databaseSchema: string;
  queryTimeoutMs: number;
  startupMaxRetries: number;
  startupRetryDelayMs: number;
  cursorSecret: string;
  jwtSecret: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  passwordResetTtlSeconds: number;
  magicLinkTtlSeconds: number;
  authSignupMode: 'invite_only' | 'open';
  authDefaultRole?: string;
  authRedirectUrls: string[];
  authExternalIssuers: string[];
  authExternalAudience: string[];
  googleClientId?: string;
  googleClientSecret?: string;
  githubClientId?: string;
  githubClientSecret?: string;
  adminEmail?: string;
  adminPassword?: string;
  enableSystemTables: boolean;
  demoSeed: boolean;
  emailTransport: EmailTransportMode;
  emailFrom: string;
  emailApiKey?: string;
  postmarkMessageStream?: string;
  mailgunDomain?: string;
  mailgunRegion: 'us' | 'eu';
  sesRegion?: string;
  sesAccessKeyId?: string;
  sesSecretAccessKey?: string;
  sesEndpoint?: string;
  sesConfigurationSet?: string;
  smtpHost?: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser?: string;
  smtpPass?: string;
  emailWebhookUrl?: string;
  emailWebhookSecret?: string;
  emailPasswordResetTemplateId?: string;
  emailPasswordResetSubject?: string;
  emailPasswordResetText?: string;
  emailPasswordResetHtml?: string;
  emailMagicLinkTemplateId?: string;
  emailMagicLinkSubject?: string;
  emailMagicLinkText?: string;
  emailMagicLinkHtml?: string;
  passwordResetUrlBase: string;
  magicLinkUrlBase: string;
  storageDriver: 'local' | 's3';
  storageLocalDir: string;
  storageMaxFileBytes: number;
  s3Bucket?: string;
  s3Region: string;
  s3Endpoint?: string;
  s3AccessKeyId?: string;
  s3SecretAccessKey?: string;
  s3ForcePathStyle: boolean;
  defaultPageLimit: number;
  maxPageLimit: number;
  maxNestingDepth: number;
  maxColumnsPerRequest: number;
  corsOrigins: string[] | '*';
  bootstrapOpenAccess: boolean;
  logRequests: boolean;
  websocketsMaxConnections: number;
  websocketsMaxSubscriptionsPerConnection: number;
  websocketsHeartbeatMs: number;
  freebasePublicUrl?: string;
  triggersWorkerEnabled: boolean;
  triggersPollIntervalMs: number;
  triggersConcurrency: number;
  triggersStaleLockMs: number;
  triggersMaxChainDepth: number;
  triggersAllowPrivateTargets: boolean;
  trustProxy: boolean | number | string;
  authRateLimitEnabled: boolean;
  authRateLimitMaxAttempts: number;
  authRateLimitWindowMs: number;
}

export type ServerConfigCategory =
  | 'HTTP Server'
  | 'PostgreSQL Connection'
  | 'API Limits & Signed Pagination'
  | 'Auth, JWT & Bootstrap'
  | 'Outbound Email'
  | 'File Storage'
  | 'WebSockets'
  | 'Triggers & Automations';

export interface ServerConfigSpec<K extends keyof ServerConfig = keyof ServerConfig> {
  readonly envVar: string;
  readonly configKey: K;
  readonly category: ServerConfigCategory;
  readonly defaultValue: string;
  readonly productionRequirement: string;
  readonly description: string;
}

const SERVER_CONFIG_SPEC_MAP: {
  readonly [K in keyof ServerConfig]: ServerConfigSpec<K>;
} = {
  port: {
    envVar: 'PORT',
    configKey: 'port',
    category: 'HTTP Server',
    defaultValue: '3000',
    productionRequirement: 'Optional',
    description: 'TCP port that the Express HTTP server listens on.',
  },
  corsOrigins: {
    envVar: 'CORS_ORIGINS',
    configKey: 'corsOrigins',
    category: 'HTTP Server',
    defaultValue: '*',
    productionRequirement: 'Optional (explicit origin list recommended)',
    description:
      'Allowed CORS origins (`*` for wildcard without credentials, or comma-separated origins with credentials enabled).',
  },
  logRequests: {
    envVar: 'LOG_REQUESTS',
    configKey: 'logRequests',
    category: 'HTTP Server',
    defaultValue: 'true',
    productionRequirement: 'Optional',
    description: 'Enables structured request logging for incoming HTTP calls.',
  },
  databaseUrl: {
    envVar: 'DATABASE_URL',
    configKey: 'databaseUrl',
    category: 'PostgreSQL Connection',
    defaultValue: 'None (required)',
    productionRequirement: 'Always required',
    description:
      'PostgreSQL 14+ connection string (`postgres://user:pass@host:port/db`).',
  },
  databaseSchema: {
    envVar: 'DATABASE_SCHEMA',
    configKey: 'databaseSchema',
    category: 'PostgreSQL Connection',
    defaultValue: 'public',
    productionRequirement: 'Optional',
    description:
      'PostgreSQL schema introspected for dynamic CRUD routes, OpenAPI generation, and Schema Builder DDL.',
  },
  databaseSsl: {
    envVar: 'DATABASE_SSL',
    configKey: 'databaseSsl',
    category: 'PostgreSQL Connection',
    defaultValue: 'false',
    productionRequirement: 'Optional',
    description: 'Enables TLS/SSL for PostgreSQL connection pool sockets.',
  },
  databaseSslCa: {
    envVar: 'DATABASE_SSL_CA',
    configKey: 'databaseSslCa',
    category: 'PostgreSQL Connection',
    defaultValue: 'Unset',
    productionRequirement: 'Optional',
    description:
      'Filesystem path to a PEM CA certificate bundle verified when `DATABASE_SSL=true`.',
  },
  databasePoolMax: {
    envVar: 'DATABASE_POOL_MAX',
    configKey: 'databasePoolMax',
    category: 'PostgreSQL Connection',
    defaultValue: '20',
    productionRequirement: 'Optional',
    description: 'Maximum concurrent clients held in the PostgreSQL connection pool.',
  },
  databaseIdleTimeoutMs: {
    envVar: 'DATABASE_IDLE_TIMEOUT_MS',
    configKey: 'databaseIdleTimeoutMs',
    category: 'PostgreSQL Connection',
    defaultValue: '30000',
    productionRequirement: 'Optional',
    description:
      'Milliseconds an idle PostgreSQL client stays open in the pool before closing.',
  },
  queryTimeoutMs: {
    envVar: 'QUERY_TIMEOUT_MS',
    configKey: 'queryTimeoutMs',
    category: 'PostgreSQL Connection',
    defaultValue: '10000',
    productionRequirement: 'Optional',
    description:
      'Per-transaction PostgreSQL `statement_timeout` in milliseconds before failing with `504 QUERY_TIMEOUT`.',
  },
  startupMaxRetries: {
    envVar: 'STARTUP_MAX_RETRIES',
    configKey: 'startupMaxRetries',
    category: 'PostgreSQL Connection',
    defaultValue: '5',
    productionRequirement: 'Optional',
    description: 'Maximum PostgreSQL connection retry attempts during initial startup.',
  },
  startupRetryDelayMs: {
    envVar: 'STARTUP_RETRY_DELAY_MS',
    configKey: 'startupRetryDelayMs',
    category: 'PostgreSQL Connection',
    defaultValue: '500',
    productionRequirement: 'Optional',
    description:
      'Delay in milliseconds between initial PostgreSQL startup retry attempts.',
  },
  cursorSecret: {
    envVar: 'CURSOR_SECRET',
    configKey: 'cursorSecret',
    category: 'API Limits & Signed Pagination',
    defaultValue: 'dev-cursor-secret-change-in-production',
    productionRequirement:
      'Required (32+ chars, non-placeholder) when NODE_ENV=production',
    description:
      'HMAC-SHA256 secret used to sign and tamper-check keyset pagination `after` cursors.',
  },
  defaultPageLimit: {
    envVar: 'DEFAULT_PAGE_LIMIT',
    configKey: 'defaultPageLimit',
    category: 'API Limits & Signed Pagination',
    defaultValue: '100',
    productionRequirement: 'Optional',
    description:
      'Default row count returned by collection `GET` endpoints when `limit` is omitted.',
  },
  maxPageLimit: {
    envVar: 'MAX_PAGE_LIMIT',
    configKey: 'maxPageLimit',
    category: 'API Limits & Signed Pagination',
    defaultValue: '1000',
    productionRequirement: 'Optional',
    description:
      'Upper bound for `limit` and nested `include.<relation>.limit` before rejecting with `400 LIMIT_EXCEEDED`.',
  },
  maxNestingDepth: {
    envVar: 'MAX_NESTING_DEPTH',
    configKey: 'maxNestingDepth',
    category: 'API Limits & Signed Pagination',
    defaultValue: '5',
    productionRequirement: 'Optional',
    description:
      'Maximum relation traversal depth permitted in `select`, `filter`, `include`, and nested writes.',
  },
  maxColumnsPerRequest: {
    envVar: 'MAX_COLUMNS_PER_REQUEST',
    configKey: 'maxColumnsPerRequest',
    category: 'API Limits & Signed Pagination',
    defaultValue: '100',
    productionRequirement: 'Optional',
    description: 'Maximum total scalar and nested selections allowed in `select`.',
  },
  enableSystemTables: {
    envVar: 'ENABLE_SYSTEM_TABLES',
    configKey: 'enableSystemTables',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'true',
    productionRequirement: 'Optional',
    description:
      'Bootstraps `system_*` tables and enables built-in authentication, session, and RBAC routes.',
  },
  bootstrapOpenAccess: {
    envVar: 'BOOTSTRAP_OPEN_ACCESS',
    configKey: 'bootstrapOpenAccess',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'false',
    productionRequirement: 'Optional (keep false in production)',
    description:
      'Permits unauthenticated CRUD on user tables for local prototyping while keeping `system_*` and schema management gated.',
  },
  jwtSecret: {
    envVar: 'JWT_SECRET',
    configKey: 'jwtSecret',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'dev-jwt-secret-change-in-production',
    productionRequirement:
      'Required (32+ chars, non-placeholder) when NODE_ENV=production and ENABLE_SYSTEM_TABLES=true (or JWT_SECRET is set)',
    description: 'HMAC-SHA256 secret used to sign and verify Bearer JWT access tokens.',
  },
  accessTokenTtlSeconds: {
    envVar: 'ACCESS_TOKEN_TTL_SECONDS',
    configKey: 'accessTokenTtlSeconds',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: '900',
    productionRequirement: 'Optional',
    description: 'Lifetime in seconds for issued Bearer JWT access tokens (15 minutes).',
  },
  refreshTokenTtlSeconds: {
    envVar: 'REFRESH_TOKEN_TTL_SECONDS',
    configKey: 'refreshTokenTtlSeconds',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: '2592000',
    productionRequirement: 'Optional',
    description: 'Lifetime in seconds for rotating refresh token sessions (30 days).',
  },
  passwordResetTtlSeconds: {
    envVar: 'PASSWORD_RESET_TTL_SECONDS',
    configKey: 'passwordResetTtlSeconds',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: '3600',
    productionRequirement: 'Optional',
    description: 'Lifetime in seconds for one-time password reset tokens (1 hour).',
  },
  magicLinkTtlSeconds: {
    envVar: 'MAGIC_LINK_TTL_SECONDS',
    configKey: 'magicLinkTtlSeconds',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: '900',
    productionRequirement: 'Optional',
    description:
      'Lifetime in seconds for single-use magic-link sign-in tokens (15 minutes).',
  },
  authSignupMode: {
    envVar: 'AUTH_SIGNUP_MODE',
    configKey: 'authSignupMode',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'invite_only',
    productionRequirement: 'Optional',
    description:
      'Controls whether unknown users on magic-link, social, and external OIDC sign-in are rejected (`invite_only`) or auto-registered (`open`).',
  },
  authDefaultRole: {
    envVar: 'AUTH_DEFAULT_ROLE',
    configKey: 'authDefaultRole',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'Unset',
    productionRequirement: 'Optional',
    description:
      'Optional role name in `system_roles` automatically assigned when `AUTH_SIGNUP_MODE=open` creates a new user.',
  },
  authRedirectUrls: {
    envVar: 'AUTH_REDIRECT_URLS',
    configKey: 'authRedirectUrls',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'Unset',
    productionRequirement: 'Required when Google or GitHub OAuth is enabled',
    description:
      'Comma-separated allowlist of frontend callback URLs permitted for OAuth redirects and `redirect_to` overrides.',
  },
  authExternalIssuers: {
    envVar: 'AUTH_EXTERNAL_ISSUERS',
    configKey: 'authExternalIssuers',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'Unset',
    productionRequirement: 'Must use https:// when set and NODE_ENV=production',
    description:
      'Comma-separated trusted external OIDC / JWKS issuer URLs (Clerk, Auth0, Okta, Microsoft Entra, Google Workspace) accepted as Bearer tokens.',
  },
  authExternalAudience: {
    envVar: 'AUTH_EXTERNAL_AUDIENCE',
    configKey: 'authExternalAudience',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'Unset',
    productionRequirement: 'Optional (recommended for enterprise OIDC providers)',
    description:
      'Optional comma-separated expected `aud` claim values required when verifying external OIDC Bearer tokens.',
  },
  googleClientId: {
    envVar: 'GOOGLE_CLIENT_ID',
    configKey: 'googleClientId',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'Unset',
    productionRequirement:
      'Paired with GOOGLE_CLIENT_SECRET when Google OAuth is enabled',
    description:
      'OAuth 2.0 client ID enabling `GET /system/oauth/google` redirect sign-in.',
  },
  googleClientSecret: {
    envVar: 'GOOGLE_CLIENT_SECRET',
    configKey: 'googleClientSecret',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'Unset',
    productionRequirement: 'Paired with GOOGLE_CLIENT_ID when Google OAuth is enabled',
    description:
      'OAuth 2.0 client secret used during the Google authorization-code exchange.',
  },
  githubClientId: {
    envVar: 'GITHUB_CLIENT_ID',
    configKey: 'githubClientId',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'Unset',
    productionRequirement:
      'Paired with GITHUB_CLIENT_SECRET when GitHub OAuth is enabled',
    description:
      'OAuth app client ID enabling `GET /system/oauth/github` redirect sign-in.',
  },
  githubClientSecret: {
    envVar: 'GITHUB_CLIENT_SECRET',
    configKey: 'githubClientSecret',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'Unset',
    productionRequirement: 'Paired with GITHUB_CLIENT_ID when GitHub OAuth is enabled',
    description:
      'OAuth app client secret used during the GitHub authorization-code exchange.',
  },
  adminEmail: {
    envVar: 'ADMIN_EMAIL',
    configKey: 'adminEmail',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'Unset',
    productionRequirement: 'Optional',
    description:
      'Email address for seeding an initial admin user on boot when paired with `ADMIN_PASSWORD`.',
  },
  adminPassword: {
    envVar: 'ADMIN_PASSWORD',
    configKey: 'adminPassword',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'Unset',
    productionRequirement:
      'Must not use default placeholder password when NODE_ENV=production',
    description:
      'Plaintext password hashed at boot when seeding the initial `ADMIN_EMAIL` administrator.',
  },
  demoSeed: {
    envVar: 'FREEBASE_DEMO_SEED',
    configKey: 'demoSeed',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'false',
    productionRequirement: 'Optional',
    description:
      'When `true` on an empty database (no user tables yet), seeds a starter SaaS workspace (`workspaces`, `tasks`, `tags`, `task_tags`), `public` and `member` roles with `$USER_ID` row policies, and demo accounts.',
  },
  emailTransport: {
    envVar: 'EMAIL_TRANSPORT',
    configKey: 'emailTransport',
    category: 'Outbound Email',
    defaultValue: 'log',
    productionRequirement:
      'Optional (`resend`, `postmark`, `sendgrid`, `mailgun`, `ses`, `smtp`, or `webhook` recommended)',
    description:
      'Outbound email transport mode (`log`, `resend`, `postmark`, `sendgrid`, `mailgun`, `ses`, `smtp`, or `webhook`).',
  },
  emailFrom: {
    envVar: 'EMAIL_FROM',
    configKey: 'emailFrom',
    category: 'Outbound Email',
    defaultValue: 'noreply@localhost',
    productionRequirement: 'Optional',
    description:
      'Default sender `From` address used on password reset, magic-link sign-in, and transactional emails.',
  },
  emailApiKey: {
    envVar: 'EMAIL_API_KEY',
    configKey: 'emailApiKey',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement:
      'Required when EMAIL_TRANSPORT is resend, postmark, sendgrid, or mailgun',
    description:
      'API key / server token for the active cloud HTTPS email provider (`resend`, `postmark`, `sendgrid`, or `mailgun`).',
  },
  postmarkMessageStream: {
    envVar: 'POSTMARK_MESSAGE_STREAM',
    configKey: 'postmarkMessageStream',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Optional',
    description:
      'Optional Postmark message stream ID (for example `outbound`) when `EMAIL_TRANSPORT=postmark`.',
  },
  mailgunDomain: {
    envVar: 'MAILGUN_DOMAIN',
    configKey: 'mailgunDomain',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Required when EMAIL_TRANSPORT=mailgun',
    description: 'Verified Mailgun sending domain used when `EMAIL_TRANSPORT=mailgun`.',
  },
  mailgunRegion: {
    envVar: 'MAILGUN_REGION',
    configKey: 'mailgunRegion',
    category: 'Outbound Email',
    defaultValue: 'us',
    productionRequirement: 'Optional',
    description: 'Mailgun API region (`us` or `eu`) used when `EMAIL_TRANSPORT=mailgun`.',
  },
  sesRegion: {
    envVar: 'SES_REGION',
    configKey: 'sesRegion',
    category: 'Outbound Email',
    defaultValue: 'Unset (falls back to AWS_REGION)',
    productionRequirement: 'Required when EMAIL_TRANSPORT=ses',
    description:
      'AWS region for SES v2 outbound email (falls back to `AWS_REGION`) when `EMAIL_TRANSPORT=ses`.',
  },
  sesAccessKeyId: {
    envVar: 'SES_ACCESS_KEY_ID',
    configKey: 'sesAccessKeyId',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Required when EMAIL_TRANSPORT=ses',
    description:
      'AWS IAM access key ID used to SigV4-sign requests when `EMAIL_TRANSPORT=ses`.',
  },
  sesSecretAccessKey: {
    envVar: 'SES_SECRET_ACCESS_KEY',
    configKey: 'sesSecretAccessKey',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Required when EMAIL_TRANSPORT=ses',
    description:
      'AWS IAM secret access key used to SigV4-sign requests when `EMAIL_TRANSPORT=ses`.',
  },
  sesEndpoint: {
    envVar: 'SES_ENDPOINT',
    configKey: 'sesEndpoint',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Optional',
    description:
      'Optional custom SES v2 endpoint URL (for LocalStack or regional overrides) when `EMAIL_TRANSPORT=ses`.',
  },
  sesConfigurationSet: {
    envVar: 'SES_CONFIGURATION_SET',
    configKey: 'sesConfigurationSet',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Optional',
    description:
      'Optional AWS SES configuration set name attached to outbound emails when `EMAIL_TRANSPORT=ses`.',
  },
  emailPasswordResetTemplateId: {
    envVar: 'EMAIL_PASSWORD_RESET_TEMPLATE_ID',
    configKey: 'emailPasswordResetTemplateId',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Optional',
    description:
      'Optional hosted provider template ID/alias used for password reset emails (passes `{ url, expiresInMinutes, email }`).',
  },
  emailPasswordResetSubject: {
    envVar: 'EMAIL_PASSWORD_RESET_SUBJECT',
    configKey: 'emailPasswordResetSubject',
    category: 'Outbound Email',
    defaultValue: 'Reset your password',
    productionRequirement: 'Optional',
    description: 'Optional custom single-line subject for password reset emails.',
  },
  emailPasswordResetText: {
    envVar: 'EMAIL_PASSWORD_RESET_TEXT',
    configKey: 'emailPasswordResetText',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Optional',
    description:
      'Optional custom plain-text password reset body (must include `{{url}}`; also supports `{{expires_in_minutes}}` and `{{email}}`).',
  },
  emailPasswordResetHtml: {
    envVar: 'EMAIL_PASSWORD_RESET_HTML',
    configKey: 'emailPasswordResetHtml',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Optional',
    description:
      'Optional custom HTML password reset body (must include `{{url}}`; also supports `{{expires_in_minutes}}` and `{{email}}`).',
  },
  emailMagicLinkTemplateId: {
    envVar: 'EMAIL_MAGIC_LINK_TEMPLATE_ID',
    configKey: 'emailMagicLinkTemplateId',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Optional',
    description:
      'Optional hosted provider template ID/alias used for magic-link sign-in emails (passes `{ url, expiresInMinutes, email }`).',
  },
  emailMagicLinkSubject: {
    envVar: 'EMAIL_MAGIC_LINK_SUBJECT',
    configKey: 'emailMagicLinkSubject',
    category: 'Outbound Email',
    defaultValue: 'Your sign-in link',
    productionRequirement: 'Optional',
    description: 'Optional custom single-line subject for magic-link sign-in emails.',
  },
  emailMagicLinkText: {
    envVar: 'EMAIL_MAGIC_LINK_TEXT',
    configKey: 'emailMagicLinkText',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Optional',
    description:
      'Optional custom plain-text magic-link body (must include `{{url}}`; also supports `{{expires_in_minutes}}` and `{{email}}`).',
  },
  emailMagicLinkHtml: {
    envVar: 'EMAIL_MAGIC_LINK_HTML',
    configKey: 'emailMagicLinkHtml',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Optional',
    description:
      'Optional custom HTML magic-link body (must include `{{url}}`; also supports `{{expires_in_minutes}}` and `{{email}}`).',
  },
  passwordResetUrlBase: {
    envVar: 'PASSWORD_RESET_URL_BASE',
    configKey: 'passwordResetUrlBase',
    category: 'Outbound Email',
    defaultValue: 'http://localhost:3000/reset-password',
    productionRequirement: 'Optional',
    description: 'Base URL used to construct password reset links (`?token=<token>`).',
  },
  magicLinkUrlBase: {
    envVar: 'MAGIC_LINK_URL_BASE',
    configKey: 'magicLinkUrlBase',
    category: 'Outbound Email',
    defaultValue: 'http://localhost:3000/login',
    productionRequirement: 'Optional',
    description:
      'Default frontend URL used to construct magic-link sign-in links (`?token=<token>`).',
  },
  smtpHost: {
    envVar: 'SMTP_HOST',
    configKey: 'smtpHost',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Required when EMAIL_TRANSPORT=smtp',
    description: 'SMTP relay hostname used when `EMAIL_TRANSPORT=smtp`.',
  },
  smtpPort: {
    envVar: 'SMTP_PORT',
    configKey: 'smtpPort',
    category: 'Outbound Email',
    defaultValue: '587',
    productionRequirement: 'Optional',
    description: 'SMTP relay port used when `EMAIL_TRANSPORT=smtp`.',
  },
  smtpSecure: {
    envVar: 'SMTP_SECURE',
    configKey: 'smtpSecure',
    category: 'Outbound Email',
    defaultValue: 'false',
    productionRequirement: 'Optional',
    description: 'Enables implicit TLS (`SMTPS`) when connecting to `SMTP_HOST`.',
  },
  smtpUser: {
    envVar: 'SMTP_USER',
    configKey: 'smtpUser',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Optional',
    description: 'Optional username for SMTP server authentication.',
  },
  smtpPass: {
    envVar: 'SMTP_PASS',
    configKey: 'smtpPass',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Optional',
    description: 'Optional password for SMTP server authentication.',
  },
  emailWebhookUrl: {
    envVar: 'EMAIL_WEBHOOK_URL',
    configKey: 'emailWebhookUrl',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Required when EMAIL_TRANSPORT=webhook',
    description:
      'HTTP(S) endpoint receiving JSON email payloads when `EMAIL_TRANSPORT=webhook`.',
  },
  emailWebhookSecret: {
    envVar: 'EMAIL_WEBHOOK_SECRET',
    configKey: 'emailWebhookSecret',
    category: 'Outbound Email',
    defaultValue: 'Unset',
    productionRequirement: 'Optional (recommended in production)',
    description:
      'Optional HMAC-SHA256 signing secret used to sign outbound requests (`X-Freebase-Signature`) when `EMAIL_TRANSPORT=webhook`.',
  },
  storageDriver: {
    envVar: 'STORAGE_DRIVER',
    configKey: 'storageDriver',
    category: 'File Storage',
    defaultValue: 'local',
    productionRequirement:
      'Optional (`s3` recommended for multi-node or ephemeral hosts)',
    description:
      'Object storage backend used for `system_files` uploads and downloads (`local` or `s3`).',
  },
  storageLocalDir: {
    envVar: 'STORAGE_LOCAL_DIR',
    configKey: 'storageLocalDir',
    category: 'File Storage',
    defaultValue: './storage',
    productionRequirement: 'Optional',
    description:
      'Filesystem directory storing uploaded objects when `STORAGE_DRIVER=local`.',
  },
  storageMaxFileBytes: {
    envVar: 'STORAGE_MAX_FILE_BYTES',
    configKey: 'storageMaxFileBytes',
    category: 'File Storage',
    defaultValue: '52428800',
    productionRequirement: 'Optional',
    description:
      'Maximum upload size in bytes enforced while streaming (`52428800` = 50 MB; `0` means unlimited).',
  },
  s3Bucket: {
    envVar: 'S3_BUCKET',
    configKey: 's3Bucket',
    category: 'File Storage',
    defaultValue: 'Unset',
    productionRequirement: 'Required when STORAGE_DRIVER=s3',
    description: 'Target S3 (or S3-compatible) bucket name when `STORAGE_DRIVER=s3`.',
  },
  s3Region: {
    envVar: 'S3_REGION',
    configKey: 's3Region',
    category: 'File Storage',
    defaultValue: 'us-east-1',
    productionRequirement: 'Optional',
    description:
      'AWS Signature V4 region (such as `us-east-1` or `auto` for Cloudflare R2) when `STORAGE_DRIVER=s3`.',
  },
  s3Endpoint: {
    envVar: 'S3_ENDPOINT',
    configKey: 's3Endpoint',
    category: 'File Storage',
    defaultValue: 'Unset',
    productionRequirement: 'Optional',
    description:
      'Leave unset for AWS S3. Set a custom URL for S3-compatible providers (Cloudflare R2, Google Cloud Storage, DigitalOcean Spaces, Backblaze B2, MinIO, etc.).',
  },
  s3AccessKeyId: {
    envVar: 'S3_ACCESS_KEY_ID',
    configKey: 's3AccessKeyId',
    category: 'File Storage',
    defaultValue: 'Unset',
    productionRequirement: 'Required when STORAGE_DRIVER=s3',
    description:
      'AWS Signature V4 access key ID used to sign S3 `PUT`, `GET`, and `DELETE` requests.',
  },
  s3SecretAccessKey: {
    envVar: 'S3_SECRET_ACCESS_KEY',
    configKey: 's3SecretAccessKey',
    category: 'File Storage',
    defaultValue: 'Unset',
    productionRequirement: 'Required when STORAGE_DRIVER=s3',
    description:
      'AWS Signature V4 secret access key used to sign S3 `PUT`, `GET`, and `DELETE` requests.',
  },
  s3ForcePathStyle: {
    envVar: 'S3_FORCE_PATH_STYLE',
    configKey: 's3ForcePathStyle',
    category: 'File Storage',
    defaultValue: 'false',
    productionRequirement: 'Optional',
    description:
      'Forces `<endpoint>/<bucket>/<key>` path-style addressing instead of virtual-hosted bucket subdomains.',
  },
  websocketsMaxConnections: {
    envVar: 'WEBSOCKETS_MAX_CONNECTIONS',
    configKey: 'websocketsMaxConnections',
    category: 'WebSockets',
    defaultValue: '1000',
    productionRequirement: 'Optional',
    description:
      'Maximum concurrent open WebSocket connections on `/system/websockets` before rejecting upgrades with `503`.',
  },
  websocketsMaxSubscriptionsPerConnection: {
    envVar: 'WEBSOCKETS_MAX_SUBSCRIPTIONS_PER_CONNECTION',
    configKey: 'websocketsMaxSubscriptionsPerConnection',
    category: 'WebSockets',
    defaultValue: '50',
    productionRequirement: 'Optional',
    description:
      'Maximum active table subscriptions permitted on a single WebSocket connection (`LIMIT_EXCEEDED` when full).',
  },
  websocketsHeartbeatMs: {
    envVar: 'WEBSOCKETS_HEARTBEAT_MS',
    configKey: 'websocketsHeartbeatMs',
    category: 'WebSockets',
    defaultValue: '30000',
    productionRequirement: 'Optional',
    description:
      'Interval in milliseconds between server WebSocket heartbeat pings; unresponsive peers are terminated.',
  },
  freebasePublicUrl: {
    envVar: 'FREEBASE_PUBLIC_URL',
    configKey: 'freebasePublicUrl',
    category: 'Triggers & Automations',
    defaultValue: 'http://localhost:<PORT>',
    productionRequirement: 'Optional',
    description:
      'Base URL sent in outbound trigger `auth.freebase_url` payloads, used to build `${FREEBASE_PUBLIC_URL}/system/oauth/:provider/callback` redirect URIs and `Secure` OAuth state cookies (`http://localhost:<PORT>` when unset).',
  },
  triggersWorkerEnabled: {
    envVar: 'TRIGGERS_WORKER_ENABLED',
    configKey: 'triggersWorkerEnabled',
    category: 'Triggers & Automations',
    defaultValue: 'true',
    productionRequirement: 'Optional',
    description:
      'Starts the background PostgreSQL trigger delivery and cron scheduler loop on server boot.',
  },
  triggersPollIntervalMs: {
    envVar: 'TRIGGERS_POLL_INTERVAL_MS',
    configKey: 'triggersPollIntervalMs',
    category: 'Triggers & Automations',
    defaultValue: '1000',
    productionRequirement: 'Optional',
    description:
      'Poll interval in milliseconds for due trigger retries, stale locks, and cron ticks.',
  },
  triggersConcurrency: {
    envVar: 'TRIGGERS_CONCURRENCY',
    configKey: 'triggersConcurrency',
    category: 'Triggers & Automations',
    defaultValue: '5',
    productionRequirement: 'Optional',
    description:
      'Maximum concurrent outbound HTTP trigger deliveries per server process.',
  },
  triggersStaleLockMs: {
    envVar: 'TRIGGERS_STALE_LOCK_MS',
    configKey: 'triggersStaleLockMs',
    category: 'Triggers & Automations',
    defaultValue: '60000',
    productionRequirement: 'Optional',
    description:
      'Milliseconds before a `"running"` job in `system_jobs` from a crashed process is reclaimed.',
  },
  triggersMaxChainDepth: {
    envVar: 'TRIGGERS_MAX_CHAIN_DEPTH',
    configKey: 'triggersMaxChainDepth',
    category: 'Triggers & Automations',
    defaultValue: '3',
    productionRequirement: 'Optional',
    description:
      'Maximum nested trigger-to-trigger callback depth before suppressing downstream triggers.',
  },
  triggersAllowPrivateTargets: {
    envVar: 'TRIGGERS_ALLOW_PRIVATE_TARGETS',
    configKey: 'triggersAllowPrivateTargets',
    category: 'Triggers & Automations',
    defaultValue: 'false',
    productionRequirement: 'Keep false in production (SSRF guard)',
    description:
      'When true, allows trigger `target_url`s to point at loopback, private, link-local, and cloud-metadata addresses. For local development only; leaving it false blocks server-side request forgery (SSRF) to internal hosts.',
  },
  trustProxy: {
    envVar: 'TRUST_PROXY',
    configKey: 'trustProxy',
    category: 'HTTP Server',
    defaultValue: 'false',
    productionRequirement:
      'Set when behind a proxy/load balancer (e.g. `1` or a CIDR list) so client IPs are correct',
    description:
      'Value passed to Express `trust proxy` so the real client IP (used for auth rate limiting) is resolved behind Cloudflare, Nginx, or a load balancer. Accepts `true`/`false`, a hop count, or a comma-separated subnet list.',
  },
  authRateLimitEnabled: {
    envVar: 'AUTH_RATE_LIMIT_ENABLED',
    configKey: 'authRateLimitEnabled',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: 'true',
    productionRequirement: 'Optional (keep enabled)',
    description:
      'Enables per-IP and per-email throttling on sensitive auth routes (login, password reset, magic link, open signup).',
  },
  authRateLimitMaxAttempts: {
    envVar: 'AUTH_RATE_LIMIT_MAX_ATTEMPTS',
    configKey: 'authRateLimitMaxAttempts',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: '10',
    productionRequirement: 'Optional',
    description:
      'Maximum auth attempts allowed per IP (and per email) within the window before `429 RATE_LIMITED` is returned.',
  },
  authRateLimitWindowMs: {
    envVar: 'AUTH_RATE_LIMIT_WINDOW_MS',
    configKey: 'authRateLimitWindowMs',
    category: 'Auth, JWT & Bootstrap',
    defaultValue: '900000',
    productionRequirement: 'Optional',
    description:
      'Length of the auth rate-limit window in milliseconds (default 15 minutes).',
  },
};

export const SERVER_CONFIG_SPECS: readonly ServerConfigSpec[] =
  Object.values(SERVER_CONFIG_SPEC_MAP);
