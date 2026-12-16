import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { AppError } from '../errors/app-error.js';

export type DnsLookupFn = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<ReadonlyArray<{ address: string }>>;

export function normalizeUrlHostname(rawHostname: string): string {
  const trimmed = rawHostname.trim().toLowerCase();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed.slice(1, -1);
  }
  return trimmed.replace(/\.+$/, '');
}

export function isDisallowedPrivateOrLocalHostname(rawHostname: string): boolean {
  const host = normalizeUrlHostname(rawHostname);
  if (host.length === 0) {
    return true;
  }

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === 'metadata.google.internal' ||
    host.endsWith('.internal') ||
    host.endsWith('.local')
  ) {
    return true;
  }

  return isDisallowedIpAddress(host);
}

export function isDisallowedIpAddress(rawAddress: string): boolean {
  const trimmed = rawAddress.trim().toLowerCase();
  if (trimmed.includes('%')) {
    return true;
  }

  const ipVersion = isIP(trimmed);
  if (ipVersion === 4) {
    const octets = parseIpv4Octets(trimmed);
    if (!octets) {
      return true;
    }
    return isDisallowedIpv4Octets(octets[0], octets[1], octets[2], octets[3]);
  }

  if (ipVersion === 6) {
    const bytes = parseIpv6Bytes(trimmed);
    if (!bytes) {
      return true;
    }
    return isDisallowedIpv6Bytes(bytes);
  }

  return false;
}

export async function assertSafeOutboundDnsTarget(
  rawHostname: string,
  options?: {
    lookupImpl?: DnsLookupFn;
    field?: string;
    label?: string;
  },
): Promise<void> {
  const host = normalizeUrlHostname(rawHostname);
  const label = options?.label ?? 'Trigger "target_url"';
  const details = options?.field ? { field: options.field } : undefined;

  if (isDisallowedPrivateOrLocalHostname(host)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `${label} points to a disallowed private or internal host`,
      details,
    );
  }

  if (isIP(host) !== 0) {
    return;
  }

  const lookupFn: DnsLookupFn =
    options?.lookupImpl ??
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    ((h, opts) => lookup(h, opts));

  let records: ReadonlyArray<{ address: string }>;
  try {
    records = await lookupFn(host, { all: true, verbatim: true });
  } catch {
    throw new AppError(
      'VALIDATION_ERROR',
      `Failed to resolve ${label} host`,
      details,
    );
  }

  if (records.length === 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Failed to resolve ${label} host`,
      details,
    );
  }

  for (const record of records) {
    if (isDisallowedIpAddress(record.address)) {
      throw new AppError(
        'VALIDATION_ERROR',
        `${label} resolves to a disallowed private or internal IP`,
        details,
      );
    }
  }
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const parsed: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const val = Number.parseInt(part, 10);
    if (!Number.isInteger(val) || val < 0 || val > 255) {
      return null;
    }
    parsed.push(val);
  }
  return [parsed[0] ?? 0, parsed[1] ?? 0, parsed[2] ?? 0, parsed[3] ?? 0];
}

function isDisallowedIpv4Octets(a: number, b: number, c: number, _d: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function parseIpv6Bytes(ip: string): Uint8Array | null {
  let normalized = ip;
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    if (lastColon < 0) {
      return null;
    }
    const v4Octets = parseIpv4Octets(normalized.slice(lastColon + 1));
    if (!v4Octets) {
      return null;
    }
    const hi = ((v4Octets[0] << 8) | v4Octets[1]).toString(16);
    const lo = ((v4Octets[2] << 8) | v4Octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = normalized.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  let groups: string[];
  if (doubleColonParts.length === 2) {
    const leftRaw = doubleColonParts[0] ?? '';
    const rightRaw = doubleColonParts[1] ?? '';
    const left = leftRaw === '' ? [] : leftRaw.split(':');
    const right = rightRaw === '' ? [] : rightRaw.split(':');
    const missing = 8 - left.length - right.length;
    if (missing < 1) {
      return null;
    }
    groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  } else {
    groups = normalized.split(':');
  }

  if (groups.length !== 8) {
    return null;
  }

  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i += 1) {
    const group = groups[i] ?? '';
    if (!/^[0-9a-f]{1,4}$/i.test(group)) {
      return null;
    }
    const value = Number.parseInt(group, 16);
    if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
      return null;
    }
    bytes[i * 2] = (value >> 8) & 0xff;
    bytes[i * 2 + 1] = value & 0xff;
  }

  return bytes;
}

function isDisallowedIpv6Bytes(bytes: Uint8Array): boolean {
  const b0 = bytes[0] ?? 0;
  const b1 = bytes[1] ?? 0;
  const b2 = bytes[2] ?? 0;
  const b3 = bytes[3] ?? 0;
  const b4 = bytes[4] ?? 0;
  const b5 = bytes[5] ?? 0;
  const b6 = bytes[6] ?? 0;
  const b7 = bytes[7] ?? 0;
  const b8 = bytes[8] ?? 0;
  const b9 = bytes[9] ?? 0;
  const b10 = bytes[10] ?? 0;
  const b11 = bytes[11] ?? 0;
  const b12 = bytes[12] ?? 0;
  const b13 = bytes[13] ?? 0;
  const b14 = bytes[14] ?? 0;
  const b15 = bytes[15] ?? 0;

  const first80Zero =
    b0 === 0 &&
    b1 === 0 &&
    b2 === 0 &&
    b3 === 0 &&
    b4 === 0 &&
    b5 === 0 &&
    b6 === 0 &&
    b7 === 0 &&
    b8 === 0 &&
    b9 === 0;

  // ::/96 — covers ::, ::1, and all deprecated IPv4-compatible ::x.x.x.x (e.g. [::a9fe:a9fe], [::7f00:1])
  if (first80Zero && b10 === 0 && b11 === 0) {
    return true;
  }

  // ::ffff:0:0/96 — IPv4-mapped IPv6 addresses
  if (first80Zero && b10 === 0xff && b11 === 0xff) {
    return isDisallowedIpv4Octets(b12, b13, b14, b15);
  }

  // ::ffff:0:0:0/96 — SIIT IPv4-translated addresses
  if (
    b0 === 0 &&
    b1 === 0 &&
    b2 === 0 &&
    b3 === 0 &&
    b4 === 0 &&
    b5 === 0 &&
    b6 === 0 &&
    b7 === 0 &&
    b8 === 0xff &&
    b9 === 0xff &&
    b10 === 0 &&
    b11 === 0
  ) {
    return isDisallowedIpv4Octets(b12, b13, b14, b15);
  }

  // 64:ff9b::/96 (NAT64 Well-Known Prefix) & 64:ff9b:1::/48 (Local-Use Translation Prefix)
  if (b0 === 0x00 && b1 === 0x64 && b2 === 0xff && b3 === 0x9b) {
    if (
      b4 === 0 &&
      b5 === 0 &&
      b6 === 0 &&
      b7 === 0 &&
      b8 === 0 &&
      b9 === 0 &&
      b10 === 0 &&
      b11 === 0
    ) {
      return true;
    }
    if (b4 === 0x00 && b5 === 0x01) {
      return true;
    }
  }

  // 100::/64 — Discard-Only Address Block (RFC 6666)
  if (
    b0 === 0x01 &&
    b1 === 0x00 &&
    b2 === 0 &&
    b3 === 0 &&
    b4 === 0 &&
    b5 === 0 &&
    b6 === 0 &&
    b7 === 0
  ) {
    return true;
  }

  // 2001::/32 (Teredo), 2001:2::/48 (Benchmarking), 2001:db8::/32 (Documentation)
  if (b0 === 0x20 && b1 === 0x01) {
    if (b2 === 0x00 && b3 === 0x00) {
      return true;
    }
    if (b2 === 0x00 && b3 === 0x02 && b4 === 0x00 && b5 === 0x00) {
      return true;
    }
    if (b2 === 0x0d && b3 === 0xb8) {
      return true;
    }
  }

  // 2002::/16 — 6to4 (embeds IPv4 in bytes 2..5)
  if (b0 === 0x20 && b1 === 0x02) {
    return true;
  }

  // fc00::/7 — Unique Local Addresses (ULA)
  if ((b0 & 0xfe) === 0xfc) {
    return true;
  }

  // fe80::/10 — Link-Local Unicast
  if (b0 === 0xfe && (b1 & 0xc0) === 0x80) {
    return true;
  }

  // fec0::/10 — Deprecated Site-Local
  if (b0 === 0xfe && (b1 & 0xc0) === 0xc0) {
    return true;
  }

  // ff00::/8 — Multicast
  if (b0 === 0xff) {
    return true;
  }

  return false;
}
