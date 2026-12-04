import { createHash, createHmac, randomUUID } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { open, unlink, type FileHandle } from 'node:fs/promises';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { AppError } from '../errors/app-error.js';
import type {
  ByteRange,
  GetObjectResult,
  PutObjectInput,
  StorageAdapter,
} from './storage-types.js';

const EMPTY_PAYLOAD_SHA256 =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const S3_MEMORY_SPOOL_THRESHOLD_BYTES = 1_048_576;
const DEFAULT_S3_REQUEST_TIMEOUT_MS = 30_000;

export interface S3StorageAdapterOptions {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
  requestTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function encodeS3KeyPath(storageKey: string): string {
  if (
    typeof storageKey !== 'string' ||
    storageKey.length === 0 ||
    storageKey.includes('\0') ||
    storageKey.startsWith('/')
  ) {
    throw new AppError('BAD_REQUEST', 'Invalid S3 storage key');
  }
  const segments = storageKey.split('/');
  if (segments.some((seg) => seg.length === 0 || seg === '.' || seg === '..')) {
    throw new AppError('BAD_REQUEST', 'Invalid S3 storage key segment');
  }
  return segments.map((seg) => encodeRfc3986(seg)).join('/');
}

export function buildS3ObjectUrl(
  options: Pick<
    S3StorageAdapterOptions,
    'bucket' | 'region' | 'endpoint' | 'forcePathStyle'
  >,
  storageKey: string,
): URL {
  const encodedKey = encodeS3KeyPath(storageKey);
  const baseUrl = options.endpoint
    ? new URL(options.endpoint)
    : new URL(`https://s3.${options.region}.amazonaws.com`);

  const rawTrimmedBasePath = baseUrl.pathname.replace(/\/+$/, '');
  const trimmedBasePath =
    rawTrimmedBasePath.length > 0 ? buildCanonicalUri(rawTrimmedBasePath) : '';
  const hostnameWithoutBrackets = baseUrl.hostname.replace(/^\[|\]$/g, '');
  const usePathStyle =
    options.forcePathStyle === true ||
    isIP(hostnameWithoutBrackets) !== 0 ||
    hostnameWithoutBrackets.toLowerCase() === 'localhost';

  if (usePathStyle) {
    const encodedBucket = encodeRfc3986(options.bucket);
    return new URL(
      `${baseUrl.protocol}//${baseUrl.host}${trimmedBasePath}/${encodedBucket}/${encodedKey}${baseUrl.search}`,
    );
  }

  return new URL(
    `${baseUrl.protocol}//${options.bucket}.${baseUrl.host}${trimmedBasePath}/${encodedKey}${baseUrl.search}`,
  );
}

export function signAwsSigV4Headers(params: {
  method: 'PUT' | 'GET' | 'DELETE' | 'POST';
  url: URL;
  region: string;
  service?: string;
  accessKeyId: string;
  secretAccessKey: string;
  payloadHash: string;
  extraHeaders?: Record<string, string>;
  now?: Date;
}): Record<string, string> {
  const service = params.service ?? 's3';
  const timestamp = params.now ?? new Date();
  const amzDate = formatAmzDate(timestamp);
  const dateStamp = amzDate.slice(0, 8);

  const normalizedHeaders = new Map<string, string>();
  normalizedHeaders.set('host', params.url.host);
  normalizedHeaders.set('x-amz-content-sha256', params.payloadHash);
  normalizedHeaders.set('x-amz-date', amzDate);

  const requestHeaders: Record<string, string> = {
    'x-amz-content-sha256': params.payloadHash,
    'x-amz-date': amzDate,
  };

  if (params.extraHeaders) {
    for (const [rawName, rawVal] of Object.entries(params.extraHeaders)) {
      const lowerName = rawName.toLowerCase();
      const trimmedVal = rawVal.trim().replace(/\s+/g, ' ');
      normalizedHeaders.set(lowerName, trimmedVal);
      requestHeaders[lowerName] = trimmedVal;
    }
  }

  const sortedHeaderNames = Array.from(normalizedHeaders.keys()).sort();
  const canonicalHeaders = sortedHeaderNames
    .map((name) => `${name}:${normalizedHeaders.get(name) ?? ''}\n`)
    .join('');
  const signedHeaders = sortedHeaderNames.join(';');

  const canonicalUri = buildCanonicalUri(params.url.pathname);
  const canonicalQuery = buildCanonicalQueryString(params.url.searchParams);
  const canonicalRequest = [
    params.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    params.payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${params.region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = deriveAwsSigningKey(
    params.secretAccessKey,
    dateStamp,
    params.region,
    service,
  );
  const signature = hmacSha256Hex(signingKey, stringToSign);

  requestHeaders.authorization = `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return requestHeaders;
}

export function createS3StorageAdapter(options: S3StorageAdapterOptions): StorageAdapter {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_S3_REQUEST_TIMEOUT_MS;

  return {
    driver: 's3',

    async putObject(input: PutObjectInput): Promise<void> {
      const url = buildS3ObjectUrl(options, input.storageKey);
      const staged = await stagePutPayload(input.body);

      try {
        const headers = signAwsSigV4Headers({
          method: 'PUT',
          url,
          region: options.region,
          accessKeyId: options.accessKeyId,
          secretAccessKey: options.secretAccessKey,
          payloadHash: staged.sha256,
          extraHeaders: {
            'content-type': input.contentType,
            'content-length': String(staged.byteLength),
          },
        });

        const response = await executeS3Fetch(
          fetchFn,
          url,
          {
            method: 'PUT',
            headers,
            body: staged.bodyInit,
          },
          timeoutMs,
          'PUT',
        );

        if (!response.ok) {
          await response.arrayBuffer().catch(() => undefined);
          throw new AppError(
            'INTERNAL_ERROR',
            `S3 PUT failed with HTTP status ${response.status}`,
          );
        }
        await response.arrayBuffer().catch(() => undefined);
      } finally {
        await staged.cleanup();
      }
    },

    async getObject(storageKey: string, range?: ByteRange): Promise<GetObjectResult> {
      const url = buildS3ObjectUrl(options, storageKey);
      const extraHeaders: Record<string, string> = {};
      if (range !== undefined) {
        if (
          !Number.isSafeInteger(range.start) ||
          !Number.isSafeInteger(range.end) ||
          range.start < 0 ||
          range.end < range.start
        ) {
          throw new AppError('BAD_REQUEST', 'Requested byte range is out of bounds');
        }
        extraHeaders.range = `bytes=${range.start}-${range.end}`;
      }

      const headers = signAwsSigV4Headers({
        method: 'GET',
        url,
        region: options.region,
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
        payloadHash: EMPTY_PAYLOAD_SHA256,
        extraHeaders,
      });

      const response = await executeS3Fetch(
        fetchFn,
        url,
        {
          method: 'GET',
          headers,
        },
        timeoutMs,
        'GET',
      );

      if (response.status === 404) {
        await response.arrayBuffer().catch(() => undefined);
        throw new AppError('NOT_FOUND');
      }

      if (response.status === 416) {
        await response.arrayBuffer().catch(() => undefined);
        throw new AppError('BAD_REQUEST', 'Requested byte range is out of bounds');
      }

      if (!response.ok) {
        await response.arrayBuffer().catch(() => undefined);
        throw new AppError(
          'INTERNAL_ERROR',
          `S3 GET failed with HTTP status ${response.status}`,
        );
      }

      const headerLenRaw = response.headers.get('content-length');
      const parsedLen =
        headerLenRaw !== null && /^\d+$/.test(headerLenRaw.trim())
          ? Number.parseInt(headerLenRaw.trim(), 10)
          : undefined;
      const fallbackLen = range !== undefined ? range.end - range.start + 1 : 0;
      const contentLength = parsedLen ?? fallbackLen;

      if (!response.body) {
        return {
          stream: emptyBufferGenerator(),
          contentLength: 0,
        };
      }

      return {
        stream: createCancellableWebStreamIterable(response.body),
        contentLength,
      };
    },

    async deleteObject(storageKey: string): Promise<void> {
      const url = buildS3ObjectUrl(options, storageKey);
      const headers = signAwsSigV4Headers({
        method: 'DELETE',
        url,
        region: options.region,
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
        payloadHash: EMPTY_PAYLOAD_SHA256,
      });

      const response = await executeS3Fetch(
        fetchFn,
        url,
        {
          method: 'DELETE',
          headers,
        },
        timeoutMs,
        'DELETE',
      );

      await response.arrayBuffer().catch(() => undefined);

      if (response.status === 404 || response.ok) {
        return;
      }

      throw new AppError(
        'INTERNAL_ERROR',
        `S3 DELETE failed with HTTP status ${response.status}`,
      );
    },
  };
}

interface StagedPutPayload {
  bodyInit: Uint8Array<ArrayBuffer> | Blob;
  byteLength: number;
  sha256: string;
  cleanup: () => Promise<void>;
}

async function stagePutPayload(
  body: Buffer | AsyncIterable<Buffer>,
): Promise<StagedPutPayload> {
  if (Buffer.isBuffer(body)) {
    const hash = createHash('sha256').update(body).digest('hex');
    return {
      bodyInit: new Uint8Array(body),
      byteLength: body.byteLength,
      sha256: hash,
      cleanup: () => Promise.resolve(),
    };
  }

  const hash = createHash('sha256');
  const memoryChunks: Buffer[] = [];
  let byteLength = 0;
  let spoolPath: string | null = null;
  let spoolHandle: FileHandle | null = null;

  try {
    for await (const chunk of body) {
      if (chunk.length === 0) {
        continue;
      }
      hash.update(chunk);
      byteLength += chunk.length;

      if (spoolHandle === null && byteLength <= S3_MEMORY_SPOOL_THRESHOLD_BYTES) {
        memoryChunks.push(chunk);
        continue;
      }

      if (spoolHandle === null) {
        spoolPath = path.join(os.tmpdir(), `freebase-s3-spool-${randomUUID()}`);
        spoolHandle = await open(spoolPath, 'wx', 0o600);
        for (const buffered of memoryChunks) {
          await writeAllToHandle(spoolHandle, buffered);
        }
        memoryChunks.length = 0;
      }

      await writeAllToHandle(spoolHandle, chunk);
    }

    const digest = hash.digest('hex');

    if (spoolHandle !== null && spoolPath !== null) {
      const closing = spoolHandle;
      spoolHandle = null;
      await closing.close();

      const filePathToClean = spoolPath;
      const blob = await openAsBlob(filePathToClean);
      return {
        bodyInit: blob,
        byteLength,
        sha256: digest,
        cleanup: async () => {
          await unlink(filePathToClean).catch(() => undefined);
        },
      };
    }

    const merged = Buffer.concat(memoryChunks, byteLength);
    return {
      bodyInit: new Uint8Array(merged),
      byteLength,
      sha256: digest,
      cleanup: () => Promise.resolve(),
    };
  } catch (err) {
    if (spoolHandle !== null) {
      await spoolHandle.close().catch(() => undefined);
    }
    if (spoolPath !== null) {
      await unlink(spoolPath).catch(() => undefined);
    }
    throw err;
  }
}

async function writeAllToHandle(handle: FileHandle, chunk: Buffer): Promise<void> {
  let offset = 0;
  while (offset < chunk.length) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset);
    if (bytesWritten <= 0) {
      throw new AppError('INTERNAL_ERROR', 'Failed writing temporary S3 upload spool');
    }
    offset += bytesWritten;
  }
}

async function executeS3Fetch(
  fetchFn: typeof fetch,
  url: URL,
  init: RequestInit,
  timeoutMs: number,
  operation: 'PUT' | 'GET' | 'DELETE',
): Promise<Response> {
  try {
    return await fetchFn(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (
      err instanceof Error &&
      (err.name === 'TimeoutError' || err.name === 'AbortError')
    ) {
      throw new AppError('INTERNAL_ERROR', `S3 ${operation} request timed out`);
    }
    throw new AppError('INTERNAL_ERROR', `S3 ${operation} request failed`);
  }
}

function createCancellableWebStreamIterable(
  stream: ReadableStream<Uint8Array>,
): AsyncIterable<Buffer> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<Buffer> {
      const reader = stream.getReader();
      let closed = false;

      const cleanup = async (): Promise<void> => {
        if (closed) {
          return;
        }
        closed = true;
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      };

      return {
        async next(): Promise<IteratorResult<Buffer>> {
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) {
                await cleanup();
                return { done: true, value: undefined };
              }
              if (value.byteLength > 0) {
                return {
                  done: false,
                  value: Buffer.from(value.buffer, value.byteOffset, value.byteLength),
                };
              }
            }
          } catch (err) {
            await cleanup();
            if (
              err instanceof Error &&
              (err.name === 'TimeoutError' || err.name === 'AbortError')
            ) {
              throw new AppError('INTERNAL_ERROR', 'S3 GET stream timed out');
            }
            throw new AppError('INTERNAL_ERROR', 'S3 GET stream failed');
          }
        },
        async return(): Promise<IteratorResult<Buffer>> {
          await cleanup();
          return { done: true, value: undefined };
        },
      };
    },
  };
}

function buildCanonicalUri(pathname: string): string {
  if (!pathname || pathname === '/') {
    return '/';
  }
  return pathname
    .split('/')
    .map((segment) => {
      if (segment.length === 0) {
        return '';
      }
      try {
        return encodeRfc3986(decodeURIComponent(segment));
      } catch {
        return encodeRfc3986(segment);
      }
    })
    .join('/');
}

async function* emptyBufferGenerator(): AsyncGenerator<Buffer> {
  // Yields zero chunks.
}

function formatAmzDate(date: Date): string {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

function buildCanonicalQueryString(searchParams: URLSearchParams): string {
  const pairs: Array<[string, string]> = [];
  for (const [key, val] of searchParams.entries()) {
    pairs.push([encodeRfc3986(key), encodeRfc3986(val)]);
  }
  pairs.sort((a, b) => {
    if (a[0] !== b[0]) {
      return a[0] < b[0] ? -1 : 1;
    }
    return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
  });
  return pairs.map(([k, v]) => `${k}=${v}`).join('&');
}

function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function hmacSha256Hex(key: Buffer, data: string): string {
  return createHmac('sha256', key).update(data, 'utf8').digest('hex');
}

function deriveAwsSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service: string,
): Buffer {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}
