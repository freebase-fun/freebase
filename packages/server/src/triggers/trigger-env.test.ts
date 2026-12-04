import { describe, expect, it } from 'vitest';
import { AppError } from '../errors/app-error.js';
import {
  ENV_REF_PATTERN,
  extractEnvVarName,
  isEnvRef,
  MAX_TRIGGER_SLUG_LENGTH,
  pickUniqueTriggerSlug,
  resolveEnvRef,
  slugifyTriggerName,
  UUID_PATTERN,
  withSlugCollisionSuffix,
} from './trigger-env.js';

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

describe('trigger-env', () => {
  describe('isEnvRef & extractEnvVarName', () => {
    it('accepts valid $ENV.VAR_NAME references', () => {
      const valid = ['$ENV.A', '$ENV._PRIVATE', '$ENV.WEBHOOK_URL_2', '$ENV.BOT_USER_ID'];
      for (const ref of valid) {
        expect(ENV_REF_PATTERN.test(ref)).toBe(true);
        expect(isEnvRef(ref)).toBe(true);
      }

      expect(extractEnvVarName('$ENV.A')).toBe('A');
      expect(extractEnvVarName('$ENV._PRIVATE')).toBe('_PRIVATE');
      expect(extractEnvVarName('$ENV.WEBHOOK_URL_2')).toBe('WEBHOOK_URL_2');
    });

    it('rejects malformed or non-$ENV values', () => {
      const invalid: Array<string | null | undefined> = [
        null,
        undefined,
        '',
        'https://example.com',
        '$ENV.',
        '$ENV.lowercase',
        '$ENV.Mixed_Case',
        '$ENV.1STARTS_WITH_DIGIT',
        '$ENV.HAS-HYPHEN',
        '$ENV.HAS SPACE',
        'prefix-$ENV.VALID',
        '$ENV.VALID-suffix',
        ' $ENV.VALID',
        '$ENV.VALID ',
        'ENV.VALID',
      ];

      for (const value of invalid) {
        expect(isEnvRef(value)).toBe(false);
        expect(extractEnvVarName(value)).toBeNull();
      }
    });
  });

  describe('resolveEnvRef', () => {
    it('returns literal values unchanged with envVar: null', () => {
      expect(resolveEnvRef('https://hooks.example.com/events', {})).toEqual({
        resolved: 'https://hooks.example.com/events',
        envVar: null,
      });
    });

    it('resolves $ENV.VAR_NAME from the provided env map', () => {
      const env = {
        STRIPE_WEBHOOK_URL: 'https://api.example.com/stripe',
        SECRET_WITH_SPACES: '  my secret value  ',
      };

      expect(resolveEnvRef('$ENV.STRIPE_WEBHOOK_URL', env)).toEqual({
        resolved: 'https://api.example.com/stripe',
        envVar: 'STRIPE_WEBHOOK_URL',
      });
      expect(resolveEnvRef('$ENV.SECRET_WITH_SPACES', env)).toEqual({
        resolved: '  my secret value  ',
        envVar: 'SECRET_WITH_SPACES',
      });
    });

    it('throws a clear AppError when the referenced env var is unset or empty', () => {
      expect(() => resolveEnvRef('$ENV.MISSING_VAR', {})).toThrowError(AppError);
      try {
        resolveEnvRef('$ENV.MISSING_VAR', {});
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        const appErr = err as AppError;
        expect(appErr.message).toContain('MISSING_VAR');
        expect(appErr.details).toEqual({
          envVar: 'MISSING_VAR',
          ref: '$ENV.MISSING_VAR',
        });
      }

      expect(() => resolveEnvRef('$ENV.EMPTY_VAR', { EMPTY_VAR: '' })).toThrowError(
        AppError,
      );
      expect(() => resolveEnvRef('$ENV.BLANK_VAR', { BLANK_VAR: '   \t\n ' })).toThrowError(
        AppError,
      );
    });
  });

  describe('slugifyTriggerName', () => {
    it('normalizes uppercase, spaces, and symbols into single-hyphen lowercase slugs', () => {
      expect(slugifyTriggerName('Send Welcome Email')).toBe('send-welcome-email');
      expect(slugifyTriggerName('  Order!!  #42 -- Sync  ')).toBe('order-42-sync');
      expect(slugifyTriggerName('a___b///c...d')).toBe('a-b-c-d');
      expect(slugifyTriggerName('Café Résumé')).toBe('cafe-resume');
    });

    it('truncates names longer than 64 characters without trailing hyphens', () => {
      const longName = `${'a'.repeat(63)}-${'b'.repeat(20)}`;
      const slug = slugifyTriggerName(longName);
      expect(slug.length).toBeLessThanOrEqual(MAX_TRIGGER_SLUG_LENGTH);
      expect(SLUG_PATTERN.test(slug)).toBe(true);
      expect(slug.endsWith('-')).toBe(false);
      expect(slug).toBe('a'.repeat(63));
    });

    it('falls back to "trigger" for empty, symbol-only, or non-ASCII names', () => {
      expect(slugifyTriggerName('')).toBe('trigger');
      expect(slugifyTriggerName('   ')).toBe('trigger');
      expect(slugifyTriggerName('!!!@@@###')).toBe('trigger');
      expect(slugifyTriggerName('日本語トリガー 🚀')).toBe('trigger');
    });

    it('never produces a slug matching UUID_PATTERN', () => {
      const lowerUuid = '550e8400-e29b-41d4-a716-446655440000';
      const upperUuid = '550E8400-E29B-41D4-A716-446655440000';

      for (const uuidName of [lowerUuid, upperUuid]) {
        const slug = slugifyTriggerName(uuidName);
        expect(UUID_PATTERN.test(slug)).toBe(false);
        expect(SLUG_PATTERN.test(slug)).toBe(true);
        expect(slug.length).toBeLessThanOrEqual(MAX_TRIGGER_SLUG_LENGTH);
      }
    });
  });

  describe('withSlugCollisionSuffix & pickUniqueTriggerSlug', () => {
    it('appends -2, -3, ... on collision while respecting max length', () => {
      const existing = new Set<string>(['send-email', 'send-email-2']);
      expect(pickUniqueTriggerSlug('Send Email', existing)).toBe('send-email-3');
      expect(pickUniqueTriggerSlug('Brand New', existing)).toBe('brand-new');

      const maxLenBase = 'a'.repeat(MAX_TRIGGER_SLUG_LENGTH);
      const suffixed = withSlugCollisionSuffix(maxLenBase, 12);
      expect(suffixed.length).toBeLessThanOrEqual(MAX_TRIGGER_SLUG_LENGTH);
      expect(suffixed.endsWith('-12')).toBe(true);
      expect(SLUG_PATTERN.test(suffixed)).toBe(true);
    });
  });
});
