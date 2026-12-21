import { createHash, createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import type { RealtimeStorageAdapter } from './storage-types.js';

const EMPTY_PAYLOAD_SHA256 =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const DEFAULT_S3_REQUEST_TIMEOUT_MS = 30_000;

export interface S3RealtimeStorageOptions {
  readonly bucket: string;
  readonly region: string;
  readonly endpoint?: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly prefix?: string;
  readonly forcePathStyle?: boolean;
  readonly requestTimeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function hmacSha256Hex(key: Buffer, data: string): string {
  return createHmac('sha256', key).update(data, 'utf8').digest('hex');
}

function formatAmzDate(date: Date): string {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '');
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

function normalizePrefix(prefix: string | undefined): string {
  if (prefix === undefined || prefix.trim().length === 0) {
    return '';
  }
  const cleaned = prefix.trim().replace(/^\/+/, '').replace(/\/+$/, '');
  return cleaned.length > 0 ? `${cleaned}/` : '';
}

function encodeS3KeyPath(storageKey: string): string {
  const segments = storageKey.split('/').filter((seg) => seg.length > 0);
  if (
    segments.length === 0 ||
    segments.some((seg) => seg === '.' || seg === '..' || seg.includes('\0'))
  ) {
    throw new Error('Invalid S3 object key');
  }
  return segments.map((seg) => encodeRfc3986(seg)).join('/');
}

export function buildS3ObjectUrl(
  options: Pick<
    S3RealtimeStorageOptions,
    'bucket' | 'region' | 'endpoint' | 'forcePathStyle'
  >,
  storageKey?: string,
): URL {
  const baseUrl = options.endpoint
    ? new URL(options.endpoint)
    : new URL(`https://s3.${options.region}.amazonaws.com`);

  const rawTrimmedBasePath = baseUrl.pathname.replace(/\/+$/, '');
  const trimmedBasePath =
    rawTrimmedBasePath.length > 0 ? buildCanonicalUri(rawTrimmedBasePath) : '';
  const hostnameWithoutBrackets = baseUrl.hostname.replace(/^\[|\]$/g, '');
  const usePathStyle =
    options.forcePathStyle === true ||
    options.endpoint !== undefined ||
    isIP(hostnameWithoutBrackets) !== 0 ||
    hostnameWithoutBrackets.toLowerCase() === 'localhost';

  const keySuffix =
    storageKey !== undefined && storageKey.length > 0
      ? `/${encodeS3KeyPath(storageKey)}`
      : '';

  if (usePathStyle) {
    const encodedBucket = encodeRfc3986(options.bucket);
    return new URL(
      `${baseUrl.protocol}//${baseUrl.host}${trimmedBasePath}/${encodedBucket}${keySuffix}${baseUrl.search}`,
    );
  }

  return new URL(
    `${baseUrl.protocol}//${options.bucket}.${baseUrl.host}${trimmedBasePath}${keySuffix}${baseUrl.search}`,
  );
}

export function signAwsSigV4Headers(params: {
  readonly method: 'PUT' | 'GET' | 'HEAD' | 'DELETE';
  readonly url: URL;
  readonly region: string;
  readonly service?: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly payloadHash: string;
  readonly extraHeaders?: Readonly<Record<string, string>>;
  readonly now?: Date;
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

  if (params.extraHeaders !== undefined) {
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

async function executeS3Fetch(
  fetchFn: typeof fetch,
  url: URL,
  init: RequestInit,
  timeoutMs: number,
  operation: 'PUT' | 'GET' | 'HEAD',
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
      throw new Error(`S3 ${operation} request timed out`);
    }
    throw new Error(`S3 ${operation} request failed`);
  }
}

export function createS3StorageAdapter(
  options: S3RealtimeStorageOptions,
): RealtimeStorageAdapter {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_S3_REQUEST_TIMEOUT_MS;
  const prefix = normalizePrefix(options.prefix);

  const stateKey = (roomName: string): string =>
    `${prefix}state/${sha256Hex(roomName)}.yjs`;

  const exportKey = (roomName: string): string =>
    `${prefix}exports/${sha256Hex(roomName)}.bin`;

  const getObjectBytes = async (key: string): Promise<Uint8Array | null> => {
    const url = buildS3ObjectUrl(options, key);
    const headers = signAwsSigV4Headers({
      method: 'GET',
      url,
      region: options.region,
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
      payloadHash: EMPTY_PAYLOAD_SHA256,
    });

    const response = await executeS3Fetch(
      fetchFn,
      url,
      { method: 'GET', headers },
      timeoutMs,
      'GET',
    );

    if (response.status === 404) {
      await response.arrayBuffer().catch(() => undefined);
      return null;
    }

    if (!response.ok) {
      await response.arrayBuffer().catch(() => undefined);
      throw new Error(`S3 GET failed with HTTP status ${response.status}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    return new Uint8Array(arrayBuffer);
  };

  const putObjectBytes = async (
    key: string,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<void> => {
    const url = buildS3ObjectUrl(options, key);
    const payloadCopy = new Uint8Array(bytes.byteLength);
    payloadCopy.set(bytes);
    const payloadHash = sha256Hex(payloadCopy);

    const headers = signAwsSigV4Headers({
      method: 'PUT',
      url,
      region: options.region,
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
      payloadHash,
      extraHeaders: {
        'content-type': contentType,
        'content-length': String(payloadCopy.byteLength),
      },
    });

    const response = await executeS3Fetch(
      fetchFn,
      url,
      {
        method: 'PUT',
        headers,
        body: payloadCopy,
      },
      timeoutMs,
      'PUT',
    );

    await response.arrayBuffer().catch(() => undefined);

    if (!response.ok) {
      throw new Error(`S3 PUT failed with HTTP status ${response.status}`);
    }
  };

  return {
    async loadState(roomName: string): Promise<Uint8Array | null> {
      return getObjectBytes(stateKey(roomName));
    },

    async saveState(roomName: string, state: Uint8Array): Promise<void> {
      await putObjectBytes(stateKey(roomName), state, 'application/octet-stream');
    },

    async saveExport(
      roomName: string,
      bytes: Uint8Array,
      contentType: string,
    ): Promise<void> {
      await putObjectBytes(exportKey(roomName), bytes, contentType);
    },

    async loadExport(roomName: string): Promise<Uint8Array | null> {
      return getObjectBytes(exportKey(roomName));
    },

    async checkHealth(): Promise<boolean> {
      try {
        const url = buildS3ObjectUrl(options);
        const headers = signAwsSigV4Headers({
          method: 'HEAD',
          url,
          region: options.region,
          accessKeyId: options.accessKeyId,
          secretAccessKey: options.secretAccessKey,
          payloadHash: EMPTY_PAYLOAD_SHA256,
        });

        const response = await executeS3Fetch(
          fetchFn,
          url,
          { method: 'HEAD', headers },
          timeoutMs,
          'HEAD',
        );
        await response.arrayBuffer().catch(() => undefined);
        return response.ok;
      } catch {
        return false;
      }
    },
  };
}
