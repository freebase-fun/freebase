import { AppError } from '../errors/app-error.js';
import { resolveInlineEnvRefs } from './trigger-env.js';

const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

const RESERVED_HEADER_NAMES: ReadonlySet<string> = new Set([
  'content-type',
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
]);

const RESERVED_HEADER_PREFIX = 'x-freebase-';

const BLOCKED_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const STANDALONE_PLACEHOLDER_PATTERN = /^\{\{\s*([^{}]+?)\s*\}\}$/;
const EMBEDDED_PLACEHOLDER_PATTERN = /\{\{\s*([^{}]+?)\s*\}\}/g;

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isReservedWebhookHeaderName(headerName: string): boolean {
  const lower = headerName.toLowerCase();
  return (
    RESERVED_HEADER_NAMES.has(lower) || lower.startsWith(RESERVED_HEADER_PREFIX)
  );
}

function hasHeaderControlChars(value: string): boolean {
  return value.includes('\r') || value.includes('\n') || value.includes('\0');
}

export function validateCustomHeaders(
  headers: unknown,
): Record<string, string> | null {
  if (headers === null || headers === undefined) {
    return null;
  }

  if (!isPlainJsonObject(headers)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Trigger "custom_headers" must be a plain JSON object or null',
      { field: 'custom_headers' },
    );
  }

  const seenLower = new Set<string>();
  const validated: Record<string, string> = {};

  for (const [rawKey, rawValue] of Object.entries(headers)) {
    if (rawKey.length === 0 || !HEADER_NAME_PATTERN.test(rawKey)) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Invalid HTTP header name "${rawKey}" in "custom_headers"`,
        { field: 'custom_headers', header: rawKey },
      );
    }

    const lower = rawKey.toLowerCase();
    if (isReservedWebhookHeaderName(lower)) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Header "${rawKey}" is reserved and cannot be set in "custom_headers"`,
        { field: 'custom_headers', header: rawKey },
      );
    }

    if (seenLower.has(lower)) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Duplicate header "${rawKey}" (case-insensitive) in "custom_headers"`,
        { field: 'custom_headers', header: rawKey },
      );
    }
    seenLower.add(lower);

    if (typeof rawValue !== 'string') {
      throw new AppError(
        'VALIDATION_ERROR',
        `Header "${rawKey}" value in "custom_headers" must be a string`,
        { field: 'custom_headers', header: rawKey },
      );
    }

    if (hasHeaderControlChars(rawValue)) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Header "${rawKey}" value in "custom_headers" must not contain newline or NUL characters`,
        { field: 'custom_headers', header: rawKey },
      );
    }

    validated[rawKey] = rawValue;
  }

  return validated;
}

export function resolveCustomHeaders(
  headers: Record<string, string> | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  if (!headers) {
    return {};
  }

  const resolved: Record<string, string> = {};
  for (const [key, rawValue] of Object.entries(headers)) {
    if (isReservedWebhookHeaderName(key)) {
      continue;
    }
    const interpolated = resolveInlineEnvRefs(rawValue, env);
    if (hasHeaderControlChars(interpolated)) {
      throw new AppError(
        'INTERNAL_ERROR',
        `Resolved value for header "${key}" contains invalid control characters`,
        { field: 'custom_headers', header: key },
      );
    }
    resolved[key] = interpolated;
  }

  return resolved;
}

export function validatePayloadTemplate(
  template: unknown,
): Record<string, unknown> | null {
  if (template === null || template === undefined) {
    return null;
  }

  if (!isPlainJsonObject(template)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Trigger "payload_template" must be a plain JSON object or null',
      { field: 'payload_template' },
    );
  }

  return template;
}

function lookupEnvelopePath(
  envelope: Record<string, unknown>,
  rawPath: string,
): unknown {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  const segments = trimmed.split('.');
  let current: unknown = envelope;

  for (const segment of segments) {
    if (segment.length === 0 || BLOCKED_PATH_SEGMENTS.has(segment)) {
      return undefined;
    }
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }

    if (Array.isArray(current)) {
      if (!/^\d+$/.test(segment)) {
        return undefined;
      }
      const idx = Number.parseInt(segment, 10);
      if (idx < 0 || idx >= current.length) {
        return undefined;
      }
      current = current[idx];
    } else {
      if (!Object.prototype.hasOwnProperty.call(current, segment)) {
        return undefined;
      }
      current = (current as Record<string, unknown>)[segment];
    }
  }

  return current;
}

function renderTemplateNode(
  node: unknown,
  envelope: Record<string, unknown>,
): unknown {
  if (typeof node === 'string') {
    const trimmed = node.trim();
    const standaloneMatch = STANDALONE_PLACEHOLDER_PATTERN.exec(trimmed);
    if (standaloneMatch?.[1] !== undefined) {
      const resolved = lookupEnvelopePath(envelope, standaloneMatch[1]);
      return resolved === undefined ? null : resolved;
    }

    if (!node.includes('{{')) {
      return node;
    }

    return node.replace(
      EMBEDDED_PLACEHOLDER_PATTERN,
      (_match, rawPath: string) => {
        const resolved = lookupEnvelopePath(envelope, rawPath);
        if (resolved === undefined || resolved === null) {
          return '';
        }
        if (typeof resolved === 'object') {
          return JSON.stringify(resolved);
        }
        if (
          typeof resolved === 'string' ||
          typeof resolved === 'number' ||
          typeof resolved === 'boolean' ||
          typeof resolved === 'bigint'
        ) {
          return String(resolved);
        }
        return '';
      },
    );
  }

  if (Array.isArray(node)) {
    return node.map((item) => renderTemplateNode(item, envelope));
  }

  if (isPlainJsonObject(node)) {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      const rendered = renderTemplateNode(value, envelope);
      if (key === '__proto__') {
        Object.defineProperty(out, key, {
          value: rendered,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      } else {
        out[key] = rendered;
      }
    }
    return out;
  }

  return node;
}

export function renderPayloadTemplate(
  template: Record<string, unknown>,
  envelope: Record<string, unknown>,
): Record<string, unknown> {
  return renderTemplateNode(template, envelope) as Record<string, unknown>;
}
