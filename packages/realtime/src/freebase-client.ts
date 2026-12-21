import { createHash } from 'node:crypto';
import {
  inferTargetKind,
  isDocumentFormat,
  isValidTargetPattern,
  type AllowedTargetRule,
} from './config.js';
import type { ParsedRoom } from './room-name.js';
import { isPlainRecord } from './utils.js';

export interface VerifyAccessOptions {
  readonly bypassCache?: boolean;
}

export interface VerifyAccessResult {
  readonly allowed: boolean;
  readonly readOnly: boolean;
}

export interface LoadInitialTargetResult {
  readonly initialValue: unknown;
  readonly initialBytes?: Uint8Array;
}

export interface SaveTargetPayload {
  readonly value: unknown;
  readonly bytes: Uint8Array;
  readonly format: string;
  readonly contentType: string;
}

export interface SaveTargetResult {
  readonly ok: boolean;
  readonly status: number;
}

export interface FreebaseClient {
  checkHealth(): Promise<boolean>;
  verifyAccess(
    room: ParsedRoom,
    token: string,
    options?: VerifyAccessOptions,
  ): Promise<VerifyAccessResult>;
  loadInitialTarget(
    room: ParsedRoom,
    token: string,
    maxBytes?: number,
  ): Promise<LoadInitialTargetResult>;
  saveTarget(
    room: ParsedRoom,
    payload: SaveTargetPayload,
    token: string,
  ): Promise<SaveTargetResult>;
  fetchDynamicTargets(
    tableName: string,
    serviceToken: string,
  ): Promise<AllowedTargetRule[]>;
}

export interface FreebaseHttpClientOptions {
  readonly baseUrl: string;
  readonly fetchFn?: typeof fetch;
  readonly openApiCacheTtlMs?: number;
  readonly requestTimeoutMs?: number;
}

interface OpenApiCacheEntry {
  readonly spec: Record<string, unknown>;
  readonly expiresAt: number;
}

interface HttpRequestOptions {
  readonly method?: string;
  readonly token?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: RequestInit['body'];
  readonly acceptJson?: boolean;
}

const DEFAULT_OPENAPI_CACHE_TTL_MS = 15_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const MAX_OPENAPI_CACHE_ENTRIES = 500;
const DYNAMIC_TARGETS_PAGE_LIMIT = 500;
const textDecoder = new TextDecoder('utf-8');

function hashTokenForCache(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function extractRowRecord(body: unknown): Record<string, unknown> | null {
  if (!isPlainRecord(body)) {
    return null;
  }
  if (isPlainRecord(body.data)) {
    return body.data;
  }
  return body;
}

function extractRowsArray(body: unknown): readonly unknown[] {
  if (Array.isArray(body)) {
    return body;
  }
  if (isPlainRecord(body)) {
    if (Array.isArray(body.data)) {
      return body.data;
    }
    if (Array.isArray(body.rows)) {
      return body.rows;
    }
    if (Array.isArray(body.items)) {
      return body.items;
    }
  }
  return [];
}

function extractNextCursor(body: unknown): string | null {
  if (!isPlainRecord(body) || !isPlainRecord(body.meta)) {
    return null;
  }
  const nextCursor = body.meta.next_cursor;
  return typeof nextCursor === 'string' && nextCursor.length > 0 ? nextCursor : null;
}

function checkContentLengthWithinLimit(
  response: Response,
  maxBytes: number | undefined,
): void {
  if (maxBytes === undefined) {
    return;
  }
  const rawLength = response.headers.get('content-length');
  if (rawLength === null) {
    return;
  }
  const parsed = Number.parseInt(rawLength, 10);
  if (Number.isFinite(parsed) && parsed > maxBytes) {
    throw new Error(`Initial target exceeds maximum document size (${maxBytes} bytes)`);
  }
}

function resolveSchemaRef(
  schema: Record<string, unknown>,
  spec: Record<string, unknown>,
): Record<string, unknown> {
  const ref = schema.$ref;
  if (typeof ref !== 'string' || !ref.startsWith('#/components/schemas/')) {
    return schema;
  }
  const schemaName = ref.slice('#/components/schemas/'.length);
  const components = spec.components;
  if (!isPlainRecord(components)) {
    return schema;
  }
  const schemas = components.schemas;
  if (!isPlainRecord(schemas)) {
    return schema;
  }
  const resolved = schemas[schemaName];
  return isPlainRecord(resolved) ? resolved : schema;
}

function inspectPatchOperationAllowsColumn(
  patchOp: Record<string, unknown>,
  column: string,
  spec: Record<string, unknown>,
): boolean {
  const requestBody = patchOp.requestBody;
  if (!isPlainRecord(requestBody)) {
    return true;
  }
  const content = requestBody.content;
  if (!isPlainRecord(content)) {
    return true;
  }
  const jsonMedia = content['application/json'];
  if (!isPlainRecord(jsonMedia)) {
    return true;
  }
  const rawSchema = jsonMedia.schema;
  if (!isPlainRecord(rawSchema)) {
    return true;
  }

  const schema = resolveSchemaRef(rawSchema, spec);
  const properties = schema.properties;
  if (!isPlainRecord(properties)) {
    return true;
  }
  const keys = Object.keys(properties);
  if (keys.length === 0) {
    return false;
  }
  return column in properties;
}

function canWriteTableFromOpenApi(
  spec: Record<string, unknown>,
  table: string,
  column: string,
): boolean {
  const paths = spec.paths;
  if (!isPlainRecord(paths)) {
    return false;
  }

  const exactPathKey = `/${table}/{id}`;
  let pathItem: unknown = paths[exactPathKey];

  if (!isPlainRecord(pathItem)) {
    const prefix = `/${table}/{`;
    for (const [key, candidate] of Object.entries(paths)) {
      if (
        key.startsWith(prefix) &&
        key.endsWith('}') &&
        key.indexOf('/', prefix.length) === -1 &&
        isPlainRecord(candidate)
      ) {
        pathItem = candidate;
        break;
      }
    }
  }

  if (!isPlainRecord(pathItem)) {
    return false;
  }

  const patchOp = pathItem.patch;
  if (!isPlainRecord(patchOp)) {
    return false;
  }

  return inspectPatchOperationAllowsColumn(patchOp, column, spec);
}

function canWriteFileFromOpenApi(spec: Record<string, unknown>): boolean {
  const paths = spec.paths;
  if (!isPlainRecord(paths)) {
    return false;
  }

  const fileItemPath = paths['/system/files/{id}'];
  if (isPlainRecord(fileItemPath) && isPlainRecord(fileItemPath.patch)) {
    return true;
  }

  const fileContentPath = paths['/system/files/{id}/content'];
  if (isPlainRecord(fileContentPath) && isPlainRecord(fileContentPath.put)) {
    return true;
  }

  return false;
}

export class FreebaseHttpClient implements FreebaseClient {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly openApiCacheTtlMs: number;
  private readonly requestTimeoutMs: number;
  private readonly openApiCache = new Map<string, OpenApiCacheEntry>();

  constructor(options: FreebaseHttpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.openApiCacheTtlMs = options.openApiCacheTtlMs ?? DEFAULT_OPENAPI_CACHE_TTL_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  private request(path: string, options: HttpRequestOptions = {}): Promise<Response> {
    const headers: Record<string, string> = {};
    if (options.acceptJson !== false) {
      headers.Accept = 'application/json';
    }
    if (options.token !== undefined) {
      headers.Authorization = `Bearer ${options.token}`;
    }
    if (options.headers !== undefined) {
      Object.assign(headers, options.headers);
    }

    return this.fetchFn(`${this.baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      ...(options.body !== undefined ? { body: options.body } : {}),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
  }

  async checkHealth(): Promise<boolean> {
    try {
      const response = await this.request('/system/health');
      return response.ok;
    } catch {
      return false;
    }
  }

  async verifyAccess(
    room: ParsedRoom,
    token: string,
    options: VerifyAccessOptions = {},
  ): Promise<VerifyAccessResult> {
    const trimmedToken = token.trim();
    if (trimmedToken.length === 0) {
      return { allowed: false, readOnly: true };
    }

    try {
      const targetPath =
        room.type === 'table'
          ? `/${encodeURIComponent(room.table)}/${encodeURIComponent(room.id)}`
          : `/system/files/${encodeURIComponent(room.id)}`;

      const response = await this.request(targetPath, { token: trimmedToken });

      if (!response.ok) {
        return { allowed: false, readOnly: true };
      }

      const canWrite = await this.canWriteTarget(
        room,
        trimmedToken,
        options.bypassCache ?? true,
      );
      return { allowed: true, readOnly: !canWrite };
    } catch {
      return { allowed: false, readOnly: true };
    }
  }

  async loadInitialTarget(
    room: ParsedRoom,
    token: string,
    maxBytes?: number,
  ): Promise<LoadInitialTargetResult> {
    const trimmedToken = token.trim();
    if (trimmedToken.length === 0) {
      throw new Error('Token is required to load initial target');
    }

    if (room.type === 'table') {
      const path = `/${encodeURIComponent(room.table)}/${encodeURIComponent(room.id)}`;
      const response = await this.request(path, { token: trimmedToken });
      if (!response.ok) {
        throw new Error(`Failed to load initial table target: HTTP ${response.status}`);
      }

      checkContentLengthWithinLimit(response, maxBytes);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (maxBytes !== undefined && bytes.byteLength > maxBytes) {
        throw new Error(
          `Initial target exceeds maximum document size (${maxBytes} bytes)`,
        );
      }

      const body: unknown = JSON.parse(textDecoder.decode(bytes));
      const row = extractRowRecord(body);
      return {
        initialValue: row !== null ? row[room.column] : undefined,
      };
    }

    const contentPath = `/system/files/${encodeURIComponent(room.id)}/content`;
    const response = await this.request(contentPath, {
      token: trimmedToken,
      acceptJson: false,
    });

    if (response.status === 404) {
      return {
        initialValue: undefined,
        initialBytes: new Uint8Array(0),
      };
    }

    if (!response.ok) {
      throw new Error(`Failed to load initial file target: HTTP ${response.status}`);
    }

    checkContentLengthWithinLimit(response, maxBytes);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (maxBytes !== undefined && bytes.byteLength > maxBytes) {
      throw new Error(`Initial target exceeds maximum document size (${maxBytes} bytes)`);
    }

    return {
      initialValue: undefined,
      initialBytes: bytes,
    };
  }

  async saveTarget(
    room: ParsedRoom,
    payload: SaveTargetPayload,
    token: string,
  ): Promise<SaveTargetResult> {
    const trimmedToken = token.trim();
    if (trimmedToken.length === 0) {
      return { ok: false, status: 401 };
    }

    if (room.type === 'table') {
      const path = `/${encodeURIComponent(room.table)}/${encodeURIComponent(room.id)}`;
      const response = await this.request(path, {
        method: 'PATCH',
        token: trimmedToken,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [room.column]: payload.value }),
      });
      return { ok: response.ok, status: response.status };
    }

    return this.saveFileTarget(room.id, payload, trimmedToken);
  }

  async fetchDynamicTargets(
    tableName: string,
    serviceToken: string,
  ): Promise<AllowedTargetRule[]> {
    const trimmedToken = serviceToken.trim();
    if (trimmedToken.length === 0) {
      throw new Error('Service token is required to fetch dynamic targets');
    }

    const rules: AllowedTargetRule[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | null = null;

    for (;;) {
      const query =
        cursor !== null
          ? `?limit=${DYNAMIC_TARGETS_PAGE_LIMIT}&after=${encodeURIComponent(cursor)}`
          : `?limit=${DYNAMIC_TARGETS_PAGE_LIMIT}`;
      const path = `/${encodeURIComponent(tableName)}${query}`;

      const response = await this.request(path, { token: trimmedToken });
      if (!response.ok) {
        throw new Error(
          `Failed to fetch dynamic targets from "${tableName}": HTTP ${response.status}`,
        );
      }

      const body: unknown = await response.json();
      const rows = extractRowsArray(body);

      for (const rawRow of rows) {
        if (!isPlainRecord(rawRow)) {
          continue;
        }

        const rawTarget = rawRow.target;
        const rawFormat = rawRow.format;
        const rawEnabled = rawRow.enabled;
        const rawMaxUsers = rawRow.max_users ?? rawRow.maxUsers;

        if (
          typeof rawTarget !== 'string' ||
          !isValidTargetPattern(rawTarget.trim()) ||
          typeof rawFormat !== 'string' ||
          !isDocumentFormat(rawFormat.trim())
        ) {
          continue;
        }

        const target = rawTarget.trim();
        const format = rawFormat.trim();
        const enabled = typeof rawEnabled === 'boolean' ? rawEnabled : true;
        const maxUsers =
          typeof rawMaxUsers === 'number' &&
          Number.isSafeInteger(rawMaxUsers) &&
          rawMaxUsers >= 1
            ? rawMaxUsers
            : undefined;

        rules.push({
          target,
          format,
          enabled,
          targetKind: inferTargetKind(target),
          ...(maxUsers !== undefined ? { maxUsers } : {}),
        });
      }

      const nextCursor = extractNextCursor(body);
      if (nextCursor === null || seenCursors.has(nextCursor)) {
        break;
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    return rules;
  }

  private async saveFileTarget(
    id: string,
    payload: SaveTargetPayload,
    token: string,
  ): Promise<SaveTargetResult> {
    const contentPath = `/system/files/${encodeURIComponent(id)}/content`;
    const bodyBytes = new Uint8Array(payload.bytes.byteLength);
    bodyBytes.set(payload.bytes);

    const putResponse = await this.request(contentPath, {
      method: 'PUT',
      token,
      acceptJson: false,
      headers: { 'Content-Type': payload.contentType },
      body: bodyBytes,
    });

    if (putResponse.status !== 404 && putResponse.status !== 405) {
      return { ok: putResponse.ok, status: putResponse.status };
    }

    const metaPath = `/system/files/${encodeURIComponent(id)}`;
    let existingMetadata: Record<string, unknown> = {};

    try {
      const existingResponse = await this.request(metaPath, { token });
      if (existingResponse.ok) {
        const existingBody: unknown = await existingResponse.json();
        const existingRecord = extractRowRecord(existingBody);
        if (existingRecord !== null && isPlainRecord(existingRecord.metadata)) {
          existingMetadata = { ...existingRecord.metadata };
        }
      }
    } catch {
      // Proceed with fresh metadata object if read fails.
    }

    const patchResponse = await this.request(metaPath, {
      method: 'PATCH',
      token,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        metadata: {
          ...existingMetadata,
          realtime: {
            format: payload.format,
            byteLength: payload.bytes.byteLength,
            lastSyncedAt: new Date().toISOString(),
          },
        },
      }),
    });

    return { ok: patchResponse.ok, status: patchResponse.status };
  }

  private async canWriteTarget(
    room: ParsedRoom,
    token: string,
    bypassCache: boolean,
  ): Promise<boolean> {
    const spec = await this.fetchOpenApiSpec(token, bypassCache);
    if (spec === null) {
      return false;
    }

    if (room.type === 'table') {
      return canWriteTableFromOpenApi(spec, room.table, room.column);
    }

    return canWriteFileFromOpenApi(spec);
  }

  private async fetchOpenApiSpec(
    token: string,
    bypassCache: boolean,
  ): Promise<Record<string, unknown> | null> {
    const now = Date.now();
    const cacheKey = hashTokenForCache(token);

    if (!bypassCache && this.openApiCacheTtlMs > 0) {
      const cached = this.openApiCache.get(cacheKey);
      if (cached !== undefined && cached.expiresAt > now) {
        return cached.spec;
      }
    }

    try {
      const response = await this.request('/system/openapi.json', { token });

      if (!response.ok) {
        return null;
      }

      const parsed: unknown = await response.json();
      if (!isPlainRecord(parsed)) {
        return null;
      }

      if (this.openApiCacheTtlMs > 0) {
        if (this.openApiCache.size >= MAX_OPENAPI_CACHE_ENTRIES) {
          for (const [key, entry] of this.openApiCache.entries()) {
            if (entry.expiresAt <= now) {
              this.openApiCache.delete(key);
            }
          }
          if (this.openApiCache.size >= MAX_OPENAPI_CACHE_ENTRIES) {
            this.openApiCache.clear();
          }
        }
        this.openApiCache.set(cacheKey, {
          spec: parsed,
          expiresAt: now + this.openApiCacheTtlMs,
        });
      }

      return parsed;
    } catch {
      return null;
    }
  }
}
