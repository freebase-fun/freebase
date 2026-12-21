import { isSafeRoomSegment, toTargetKey, type ParsedRoom } from './room-name.js';

export type DocumentFormat = 'text' | 'json' | 'richtext' | (string & {});
export type StorageDriver = 'local' | 's3';
export type TargetKind = 'table' | 'file';

export interface AllowedTargetRule {
  readonly target: string;
  readonly format: DocumentFormat;
  readonly enabled: boolean;
  readonly targetKind?: TargetKind;
  readonly maxUsers?: number;
}

export interface S3StorageConfig {
  readonly endpoint?: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly prefix: string;
}

export interface RealtimeConfig {
  readonly freebaseUrl: string;
  readonly allowedTargets: readonly AllowedTargetRule[];
  readonly port: number;
  readonly host: string;
  readonly corsOrigins: '*' | readonly string[];
  readonly maxConnections: number;
  readonly maxUsersPerRoom: number;
  readonly maxDocumentBytes: number;
  readonly saveDebounceMs: number;
  readonly saveMaxWaitMs: number;
  readonly authRecheckMs: number;
  readonly configTable?: string;
  readonly serviceToken?: string;
  readonly configPollMs: number;
  readonly storageDriver: StorageDriver;
  readonly storageDir: string;
  readonly s3?: S3StorageConfig;
  readonly redisUrl?: string;
}

export type RealtimeConfigOverrides = Partial<RealtimeConfig>;

export function isDocumentFormat(value: string): boolean {
  return isSafeRoomSegment(value);
}

export function inferTargetKind(target: string): TargetKind {
  if (target === 'files:*' || target === 'file:*' || target.startsWith('file:')) {
    return 'file';
  }
  return 'table';
}

export function normalizeOrigin(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid origin "${trimmed}" in CORS_ORIGINS`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`CORS_ORIGINS entry "${trimmed}" must use http or https protocol`);
  }
  return parsed.origin;
}

function normalizeOptionalString(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function validateHttpUrl(raw: string, varName: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${varName} must be a valid http or https URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${varName} must use http or https protocol`);
  }
  return trimmed.replace(/\/+$/, '');
}

function validateRedisUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('REDIS_URL must be a valid redis:// or rediss:// URL');
  }
  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new Error('REDIS_URL must use redis:// or rediss:// protocol');
  }
  return trimmed;
}

function parseIntInRange(
  raw: string | undefined,
  defaultValue: number,
  varName: string,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const trimmed = normalizeOptionalString(raw);
  if (trimmed === undefined) {
    return defaultValue;
  }
  if (!/^-?\d+$/.test(trimmed)) {
    throw new Error(`${varName} must be an integer`);
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${varName} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function parseCorsOrigins(raw: string | undefined): '*' | readonly string[] {
  const trimmed = normalizeOptionalString(raw);
  if (trimmed === undefined || trimmed === '*') {
    return '*';
  }
  const origins = trimmed
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (origins.length === 0) {
    return '*';
  }
  if (origins.includes('*')) {
    return '*';
  }
  return origins.map((entry) => normalizeOrigin(entry));
}

export function isValidTargetPattern(target: string): boolean {
  const parts = target.split(':');
  if (parts.length !== 2) {
    return false;
  }
  const [left, right] = parts;
  if (left === undefined || right === undefined) {
    return false;
  }
  const leftValid = left === '*' || isSafeRoomSegment(left);
  const rightValid = right === '*' || isSafeRoomSegment(right);
  return leftValid && rightValid;
}

export function parseAllowedTargets(
  raw: string | undefined,
): readonly AllowedTargetRule[] {
  const trimmed = normalizeOptionalString(raw);
  if (trimmed === undefined) {
    return [];
  }

  const rules: AllowedTargetRule[] = [];
  const entries = trimmed.split(',');

  for (const rawEntry of entries) {
    const entry = rawEntry.trim();
    if (entry.length === 0) {
      continue;
    }

    const lastColon = entry.lastIndexOf(':');
    if (lastColon <= 0 || lastColon === entry.length - 1) {
      throw new Error(
        `Invalid REALTIME_ALLOWED_TARGETS entry "${entry}": expected "<target>:<format>"`,
      );
    }

    const target = entry.slice(0, lastColon).trim();
    const format = entry.slice(lastColon + 1).trim();

    if (!isValidTargetPattern(target)) {
      throw new Error(`Invalid target pattern "${target}" in REALTIME_ALLOWED_TARGETS`);
    }
    if (!isDocumentFormat(format)) {
      throw new Error(
        `Invalid format "${format}" in REALTIME_ALLOWED_TARGETS: expected a safe format identifier`,
      );
    }

    rules.push({
      target,
      format,
      enabled: true,
      targetKind: inferTargetKind(target),
    });
  }

  return rules;
}

function parseStorageDriver(raw: string | undefined): StorageDriver {
  const trimmed = normalizeOptionalString(raw);
  if (trimmed === undefined || trimmed === 'local') {
    return 'local';
  }
  if (trimmed === 's3') {
    return 's3';
  }
  throw new Error(
    `Invalid REALTIME_STORAGE_DRIVER "${trimmed}": expected "local" or "s3"`,
  );
}

export function loadRealtimeConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
  overrides: RealtimeConfigOverrides = {},
): RealtimeConfig {
  const rawFreebaseUrl =
    overrides.freebaseUrl ?? normalizeOptionalString(env.FREEBASE_URL);
  if (rawFreebaseUrl === undefined) {
    throw new Error('FREEBASE_URL is required');
  }
  const freebaseUrl = validateHttpUrl(rawFreebaseUrl, 'FREEBASE_URL');

  const configTable =
    overrides.configTable ?? normalizeOptionalString(env.FREEBASE_CONFIG_TABLE);
  if (configTable !== undefined && !isSafeRoomSegment(configTable)) {
    throw new Error(`Invalid FREEBASE_CONFIG_TABLE "${configTable}"`);
  }
  const serviceToken =
    overrides.serviceToken ?? normalizeOptionalString(env.FREEBASE_SERVICE_TOKEN);

  const allowedTargets =
    overrides.allowedTargets ?? parseAllowedTargets(env.REALTIME_ALLOWED_TARGETS);

  const port = overrides.port ?? parseIntInRange(env.PORT, 3001, 'PORT', 0, 65535);
  const host = overrides.host ?? normalizeOptionalString(env.HOST) ?? '0.0.0.0';
  const corsOrigins =
    overrides.corsOrigins !== undefined
      ? overrides.corsOrigins === '*'
        ? '*'
        : overrides.corsOrigins.map((entry) => normalizeOrigin(entry))
      : parseCorsOrigins(env.CORS_ORIGINS);

  const maxConnections =
    overrides.maxConnections ??
    parseIntInRange(env.REALTIME_MAX_CONNECTIONS, 1000, 'REALTIME_MAX_CONNECTIONS', 1);
  const maxUsersPerRoom =
    overrides.maxUsersPerRoom ??
    parseIntInRange(
      env.REALTIME_MAX_USERS_PER_ROOM,
      50,
      'REALTIME_MAX_USERS_PER_ROOM',
      1,
    );
  const maxDocumentBytes =
    overrides.maxDocumentBytes ??
    parseIntInRange(
      env.REALTIME_MAX_DOCUMENT_BYTES,
      5_242_880,
      'REALTIME_MAX_DOCUMENT_BYTES',
      1,
    );

  const saveDebounceMs =
    overrides.saveDebounceMs ??
    parseIntInRange(env.REALTIME_SAVE_DEBOUNCE_MS, 2000, 'REALTIME_SAVE_DEBOUNCE_MS', 0);
  const saveMaxWaitMs =
    overrides.saveMaxWaitMs ??
    parseIntInRange(env.REALTIME_SAVE_MAX_WAIT_MS, 10000, 'REALTIME_SAVE_MAX_WAIT_MS', 1);
  if (saveMaxWaitMs < saveDebounceMs) {
    throw new Error(
      'REALTIME_SAVE_MAX_WAIT_MS must be greater than or equal to REALTIME_SAVE_DEBOUNCE_MS',
    );
  }

  const authRecheckMs =
    overrides.authRecheckMs ??
    parseIntInRange(
      env.REALTIME_AUTH_RECHECK_MS,
      60000,
      'REALTIME_AUTH_RECHECK_MS',
      1000,
    );
  const configPollMs =
    overrides.configPollMs ??
    parseIntInRange(env.REALTIME_CONFIG_POLL_MS, 30000, 'REALTIME_CONFIG_POLL_MS', 1000);

  const storageDriver =
    overrides.storageDriver ?? parseStorageDriver(env.REALTIME_STORAGE_DRIVER);
  const storageDir =
    overrides.storageDir ??
    normalizeOptionalString(env.REALTIME_STORAGE_DIR) ??
    './.realtime-data';

  let s3: S3StorageConfig | undefined = overrides.s3;
  if (storageDriver === 's3' && s3 === undefined) {
    const rawEndpoint = normalizeOptionalString(env.S3_ENDPOINT);
    const endpoint =
      rawEndpoint !== undefined ? validateHttpUrl(rawEndpoint, 'S3_ENDPOINT') : undefined;
    const region = normalizeOptionalString(env.S3_REGION) ?? 'us-east-1';
    const bucket = normalizeOptionalString(env.S3_BUCKET);
    const accessKeyId = normalizeOptionalString(env.S3_ACCESS_KEY_ID);
    const secretAccessKey = normalizeOptionalString(env.S3_SECRET_ACCESS_KEY);
    const prefix = normalizeOptionalString(env.S3_PREFIX) ?? 'realtime/';

    if (bucket === undefined) {
      throw new Error('S3_BUCKET is required when REALTIME_STORAGE_DRIVER=s3');
    }
    if (accessKeyId === undefined) {
      throw new Error('S3_ACCESS_KEY_ID is required when REALTIME_STORAGE_DRIVER=s3');
    }
    if (secretAccessKey === undefined) {
      throw new Error('S3_SECRET_ACCESS_KEY is required when REALTIME_STORAGE_DRIVER=s3');
    }

    s3 = {
      ...(endpoint !== undefined ? { endpoint } : {}),
      region,
      bucket,
      accessKeyId,
      secretAccessKey,
      prefix,
    };
  }

  const rawRedisUrl = overrides.redisUrl ?? normalizeOptionalString(env.REDIS_URL);
  const redisUrl = rawRedisUrl !== undefined ? validateRedisUrl(rawRedisUrl) : undefined;

  return {
    freebaseUrl,
    allowedTargets,
    port,
    host,
    corsOrigins,
    maxConnections,
    maxUsersPerRoom,
    maxDocumentBytes,
    saveDebounceMs,
    saveMaxWaitMs,
    authRecheckMs,
    ...(configTable !== undefined ? { configTable } : {}),
    ...(serviceToken !== undefined ? { serviceToken } : {}),
    configPollMs,
    storageDriver,
    storageDir,
    ...(s3 !== undefined ? { s3 } : {}),
    ...(redisUrl !== undefined ? { redisUrl } : {}),
  };
}

/**
 * Match a parsed room against a list of allowed target rules.
 * Deny-by-default: returns `null` when no enabled rule matches.
 * Exact matches take precedence over wildcard matches.
 */
export function matchAllowedTarget(
  room: ParsedRoom,
  rules: readonly AllowedTargetRule[],
): AllowedTargetRule | null {
  const enabledRules = rules.filter((rule) => rule.enabled);
  if (enabledRules.length === 0) {
    return null;
  }

  const getRuleKind = (rule: AllowedTargetRule): TargetKind =>
    rule.targetKind ?? inferTargetKind(rule.target);

  if (room.type === 'table') {
    const tableRules = enabledRules.filter((rule) => getRuleKind(rule) === 'table');
    const exactKey = toTargetKey(room);
    const exact = tableRules.find((rule) => rule.target === exactKey);
    if (exact !== undefined) {
      return exact;
    }

    const tableWildcard = `${room.table}:*`;
    const wildcard = tableRules.find((rule) => rule.target === tableWildcard);
    if (wildcard !== undefined) {
      return wildcard;
    }

    const globalWildcard = tableRules.find((rule) => rule.target === '*:*');
    return globalWildcard ?? null;
  }

  // File rooms: match exact file:<id> / files:<id>, then files:* / file:*
  const fileRules = enabledRules.filter((rule) => getRuleKind(rule) === 'file');
  const exactFile = fileRules.find(
    (rule) => rule.target === `file:${room.id}` || rule.target === `files:${room.id}`,
  );
  if (exactFile !== undefined) {
    return exactFile;
  }

  const fileWildcard = fileRules.find(
    (rule) => rule.target === 'files:*' || rule.target === 'file:*',
  );
  return fileWildcard ?? null;
}
