import { AppError } from '../errors/app-error.js';

export const ENV_REF_PATTERN = /^\$ENV\.([A-Z_][A-Z0-9_]*)$/;
export const INLINE_ENV_REF_PATTERN = /\$ENV\.([A-Z_][A-Z0-9_]*)/g;

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MAX_TRIGGER_SLUG_LENGTH = 64;

export interface ResolvedEnvRef {
  resolved: string;
  envVar: string | null;
}

export function isEnvRef(value: string | null | undefined): boolean {
  return typeof value === 'string' && ENV_REF_PATTERN.test(value);
}

export function extractEnvVarName(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const match = ENV_REF_PATTERN.exec(value);
  return match?.[1] ?? null;
}

export function resolveEnvRef(
  value: string,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedEnvRef {
  const envVar = extractEnvVarName(value);
  if (envVar === null) {
    return { resolved: value, envVar: null };
  }

  const raw = env[envVar];
  if (raw === undefined || raw.trim().length === 0) {
    throw new AppError(
      'INTERNAL_ERROR',
      `Environment variable "${envVar}" referenced by trigger is not set or empty`,
      { envVar, ref: value },
    );
  }

  return { resolved: raw, envVar };
}

export function extractInlineEnvVarNames(value: string | null | undefined): string[] {
  if (typeof value !== 'string' || !value.includes('$ENV.')) {
    return [];
  }
  const names = new Set<string>();
  const regex = new RegExp(INLINE_ENV_REF_PATTERN.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(value)) !== null) {
    if (match[1]) {
      names.add(match[1]);
    }
  }
  return Array.from(names);
}

export function hasInlineEnvRef(value: string | null | undefined): boolean {
  return extractInlineEnvVarNames(value).length > 0;
}

export function resolveInlineEnvRefs(
  value: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (!value.includes('$ENV.')) {
    return value;
  }

  const regex = new RegExp(INLINE_ENV_REF_PATTERN.source, 'g');
  return value.replace(regex, (fullMatch, envVar: string) => {
    const raw = env[envVar];
    if (raw === undefined || raw.trim().length === 0) {
      throw new AppError(
        'INTERNAL_ERROR',
        `Environment variable "${envVar}" referenced by trigger is not set or empty`,
        { envVar, ref: fullMatch },
      );
    }
    return raw;
  });
}

export function slugifyTriggerName(name: string): string {
  const normalized = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  let slug = normalized.slice(0, MAX_TRIGGER_SLUG_LENGTH).replace(/-+$/g, '');
  if (slug.length === 0) {
    slug = 'trigger';
  }

  if (UUID_PATTERN.test(slug)) {
    slug = `trigger-${slug}`.slice(0, MAX_TRIGGER_SLUG_LENGTH).replace(/-+$/g, '');
  }

  return slug;
}

export function withSlugCollisionSuffix(baseSlug: string, suffixNumber: number): string {
  const suffix = `-${suffixNumber}`;
  const maxBaseLen = Math.max(1, MAX_TRIGGER_SLUG_LENGTH - suffix.length);
  const trimmedBase = baseSlug.slice(0, maxBaseLen).replace(/-+$/g, '') || 'trigger';
  let candidate = `${trimmedBase}${suffix}`;
  if (UUID_PATTERN.test(candidate)) {
    const safePrefix = 't-';
    const safeBaseLen = Math.max(
      1,
      MAX_TRIGGER_SLUG_LENGTH - safePrefix.length - suffix.length,
    );
    const safeBase = baseSlug.slice(0, safeBaseLen).replace(/-+$/g, '') || 'trigger';
    candidate = `${safePrefix}${safeBase}${suffix}`;
  }
  return candidate;
}

export function pickUniqueTriggerSlug(
  name: string,
  existingSlugs: ReadonlySet<string>,
): string {
  const base = slugifyTriggerName(name);
  if (!existingSlugs.has(base)) {
    return base;
  }

  let suffix = 2;
  for (;;) {
    const candidate = withSlugCollisionSuffix(base, suffix);
    if (!existingSlugs.has(candidate)) {
      return candidate;
    }
    suffix += 1;
  }
}
