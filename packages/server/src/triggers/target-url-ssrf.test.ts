import { describe, expect, it } from 'vitest';
import { AppError } from '../errors/app-error.js';
import { isBlockedIpAddress, validateTargetUrl } from './trigger-service.js';

describe('isBlockedIpAddress', () => {
  it('blocks internal IPv4 ranges', () => {
    for (const ip of [
      '127.0.0.1',
      '10.0.0.5',
      '172.16.9.9',
      '192.168.1.10',
      '169.254.169.254', // cloud metadata
      '0.0.0.0',
      '100.64.0.1', // CGNAT
    ]) {
      expect(isBlockedIpAddress(ip)).toBe(true);
    }
  });

  it('allows public IPv4 addresses', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34']) {
      expect(isBlockedIpAddress(ip)).toBe(false);
    }
  });

  it('blocks internal IPv6 (and IPv4-mapped) addresses', () => {
    for (const ip of ['::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1']) {
      expect(isBlockedIpAddress(ip)).toBe(true);
    }
  });

  it('allows a public IPv6 address', () => {
    expect(isBlockedIpAddress('2606:4700:4700::1111')).toBe(false);
  });
});

function expectBlocked(url: string): void {
  let thrown: unknown;
  try {
    validateTargetUrl(url, { allowEnvRef: false });
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeInstanceOf(AppError);
  expect((thrown as AppError).code).toBe('VALIDATION_ERROR');
}

describe('validateTargetUrl SSRF guard', () => {
  it('rejects internal/private/loopback targets by default', () => {
    for (const url of [
      'http://localhost:4555/',
      'http://sub.localhost/',
      'http://127.0.0.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.5/',
      'http://[::1]/',
    ]) {
      expectBlocked(url);
    }
  });

  it('allows public targets', () => {
    expect(() => {
      validateTargetUrl('https://api.example.com/webhook', { allowEnvRef: false });
    }).not.toThrow();
  });

  it('allows internal targets when private targets are explicitly permitted', () => {
    expect(() => {
      validateTargetUrl('http://localhost:4555/', {
        allowEnvRef: false,
        allowPrivateTargets: true,
      });
    }).not.toThrow();
    expect(() => {
      validateTargetUrl('http://127.0.0.1/', {
        allowEnvRef: false,
        allowPrivateTargets: true,
      });
    }).not.toThrow();
  });

  it('still short-circuits on env references', () => {
    expect(() => {
      validateTargetUrl('$ENV.WEBHOOK_URL', { allowEnvRef: true });
    }).not.toThrow();
  });

  it('still enforces protocol and embedded-credential rules', () => {
    expectBlocked('ftp://example.com/');
    expectBlocked('https://user:pass@example.com/');
  });
});
