import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const DEFAULT_SIGNATURE_TOLERANCE_SECONDS = 300;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;
const DIGITS_PATTERN = /^\d+$/;

export function buildSignedWebhookHeaders(
  params: BuildSignedWebhookHeadersParams,
): Record<string, string> {
  const ts = Math.floor(params.timestampSeconds ?? Date.now() / 1000);
  const v1Sig = hmacSha256Hex(params.signingSecret, `${ts}.${params.rawBody}`);
  const bodySig = hmacSha256Hex(params.signingSecret, params.rawBody);

  return {
    'Content-Type': 'application/json',
    'X-Freebase-Event-Id': params.jobId,
    'X-Freebase-Event': params.eventType,
    'X-Freebase-Timestamp': String(ts),
    'X-Freebase-Signature': `t=${ts},v1=${v1Sig}`,
    'X-Freebase-Signature-256': bodySig,
  };
}

export function verifySignedWebhookSignature(
  params: VerifySignedWebhookSignatureParams,
): boolean {
  if (
    typeof params.rawBody !== 'string' ||
    typeof params.signatureHeader !== 'string' ||
    typeof params.signingSecret !== 'string' ||
    params.signingSecret.length === 0 ||
    params.signatureHeader.length === 0
  ) {
    return false;
  }

  const toleranceSeconds = params.toleranceSeconds ?? DEFAULT_SIGNATURE_TOLERANCE_SECONDS;
  if (!Number.isFinite(toleranceSeconds) || toleranceSeconds < 0) {
    return false;
  }

  let timestampStr: string | null = null;
  const candidateSignatures: string[] = [];

  for (const rawPart of params.signatureHeader.split(',')) {
    const part = rawPart.trim();
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }

    const key = part.slice(0, eqIdx).trim();
    const value = part.slice(eqIdx + 1).trim();

    if (key === 't') {
      if (timestampStr !== null) {
        return false;
      }
      timestampStr = value;
    } else if (key === 'v1' && SHA256_HEX_PATTERN.test(value)) {
      candidateSignatures.push(value);
    }
  }

  if (
    !timestampStr ||
    !DIGITS_PATTERN.test(timestampStr) ||
    candidateSignatures.length === 0
  ) {
    return false;
  }

  const timestamp = Number.parseInt(timestampStr, 10);
  if (!Number.isSafeInteger(timestamp)) {
    return false;
  }

  const nowSeconds = Math.floor(params.nowSeconds ?? Date.now() / 1000);
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
    return false;
  }

  const expectedBuffer = createHmac('sha256', params.signingSecret)
    .update(`${timestampStr}.${params.rawBody}`, 'utf8')
    .digest();

  let hasMatch = false;
  for (const candidateHex of candidateSignatures) {
    const candidateBuffer = Buffer.from(candidateHex, 'hex');
    if (
      candidateBuffer.length === expectedBuffer.length &&
      timingSafeEqual(candidateBuffer, expectedBuffer)
    ) {
      hasMatch = true;
    }
  }

  return hasMatch;
}

export function hashWebhookSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

export function verifyWebhookSecret(secret: string, expectedHashHex: string): boolean {
  if (
    typeof secret !== 'string' ||
    secret.length === 0 ||
    typeof expectedHashHex !== 'string' ||
    !SHA256_HEX_PATTERN.test(expectedHashHex)
  ) {
    return false;
  }

  const actualDigest = createHash('sha256').update(secret, 'utf8').digest();
  const expectedDigest = Buffer.from(expectedHashHex, 'hex');

  if (actualDigest.length !== expectedDigest.length) {
    return false;
  }

  return timingSafeEqual(actualDigest, expectedDigest);
}

function hmacSha256Hex(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

export interface BuildSignedWebhookHeadersParams {
  jobId: string;
  eventType: string;
  rawBody: string;
  signingSecret: string;
  timestampSeconds?: number;
}

export interface VerifySignedWebhookSignatureParams {
  rawBody: string;
  signatureHeader: string;
  signingSecret: string;
  toleranceSeconds?: number;
  nowSeconds?: number;
}
