import { describe, expect, it } from 'vitest';
import {
  loadRealtimeConfig,
  matchAllowedTarget,
  parseAllowedTargets,
  type AllowedTargetRule,
} from './config.js';
import { parseRoomName } from './room-name.js';

describe('config', () => {
  describe('loadRealtimeConfig', () => {
    it('loads defaults when only FREEBASE_URL is provided', () => {
      const config = loadRealtimeConfig({
        FREEBASE_URL: 'http://localhost:3000/',
      });

      expect(config.freebaseUrl).toBe('http://localhost:3000');
      expect(config.allowedTargets).toEqual([]);
      expect(config.port).toBe(3001);
      expect(config.host).toBe('0.0.0.0');
      expect(config.corsOrigins).toBe('*');
      expect(config.maxConnections).toBe(1000);
      expect(config.maxUsersPerRoom).toBe(50);
      expect(config.maxDocumentBytes).toBe(5_242_880);
      expect(config.saveDebounceMs).toBe(2000);
      expect(config.saveMaxWaitMs).toBe(10000);
      expect(config.authRecheckMs).toBe(60000);
      expect(config.configPollMs).toBe(30000);
      expect(config.storageDriver).toBe('local');
      expect(config.storageDir).toBe('./.realtime-data');
      expect(config.s3).toBeUndefined();
      expect(config.redisUrl).toBeUndefined();
    });

    it('parses allowed targets, CORS origins, dynamic config, S3, and Redis', () => {
      const config = loadRealtimeConfig({
        FREEBASE_URL: 'https://api.example.com///',
        REALTIME_ALLOWED_TARGETS:
          'posts:body:text, docs:content:richtext, files:*:text, configs:data:json',
        PORT: '4000',
        HOST: '127.0.0.1',
        CORS_ORIGINS: 'https://app.example.com, https://admin.example.com',
        REALTIME_MAX_CONNECTIONS: '500',
        REALTIME_MAX_USERS_PER_ROOM: '25',
        REALTIME_MAX_DOCUMENT_BYTES: '1048576',
        REALTIME_SAVE_DEBOUNCE_MS: '1500',
        REALTIME_SAVE_MAX_WAIT_MS: '8000',
        REALTIME_AUTH_RECHECK_MS: '30000',
        FREEBASE_CONFIG_TABLE: 'realtime_targets',
        FREEBASE_SERVICE_TOKEN: 'freebase_secret_token',
        REALTIME_CONFIG_POLL_MS: '15000',
        REALTIME_STORAGE_DRIVER: 's3',
        S3_ENDPOINT: 'http://localhost:9000/',
        S3_REGION: 'us-west-2',
        S3_BUCKET: 'realtime-bucket',
        S3_ACCESS_KEY_ID: 'minioadmin',
        S3_SECRET_ACCESS_KEY: 'miniosecret',
        S3_PREFIX: 'rooms/',
        REDIS_URL: 'redis://localhost:6379/0',
      });

      expect(config.freebaseUrl).toBe('https://api.example.com');
      expect(config.allowedTargets).toEqual([
        { target: 'posts:body', format: 'text', enabled: true, targetKind: 'table' },
        {
          target: 'docs:content',
          format: 'richtext',
          enabled: true,
          targetKind: 'table',
        },
        { target: 'files:*', format: 'text', enabled: true, targetKind: 'file' },
        { target: 'configs:data', format: 'json', enabled: true, targetKind: 'table' },
      ]);
      expect(config.port).toBe(4000);
      expect(config.host).toBe('127.0.0.1');
      expect(config.corsOrigins).toEqual([
        'https://app.example.com',
        'https://admin.example.com',
      ]);
      expect(config.configTable).toBe('realtime_targets');
      expect(config.serviceToken).toBe('freebase_secret_token');
      expect(config.storageDriver).toBe('s3');
      expect(config.s3).toEqual({
        endpoint: 'http://localhost:9000',
        region: 'us-west-2',
        bucket: 'realtime-bucket',
        accessKeyId: 'minioadmin',
        secretAccessKey: 'miniosecret',
        prefix: 'rooms/',
      });
      expect(config.redisUrl).toBe('redis://localhost:6379/0');
    });

    it('supports programmatic overrides', () => {
      const config = loadRealtimeConfig(
        {},
        {
          freebaseUrl: 'http://127.0.0.1:3000/',
          port: 0,
        },
      );
      expect(config.freebaseUrl).toBe('http://127.0.0.1:3000');
      expect(config.port).toBe(0);
    });

    it('throws on missing or invalid values', () => {
      expect(() => loadRealtimeConfig({})).toThrow('FREEBASE_URL is required');
      expect(() => loadRealtimeConfig({ FREEBASE_URL: 'ftp://example.com' })).toThrow();
      expect(() =>
        loadRealtimeConfig({
          FREEBASE_URL: 'http://localhost:3000',
          REALTIME_ALLOWED_TARGETS: 'posts:body:../bad',
        }),
      ).toThrow();
      expect(() =>
        loadRealtimeConfig({
          FREEBASE_URL: 'http://localhost:3000',
          FREEBASE_CONFIG_TABLE: '../secrets',
        }),
      ).toThrow('FREEBASE_CONFIG_TABLE');
      expect(() =>
        loadRealtimeConfig({
          FREEBASE_URL: 'http://localhost:3000',
          FREEBASE_CONFIG_TABLE: 'a/b',
        }),
      ).toThrow('FREEBASE_CONFIG_TABLE');
      expect(() =>
        loadRealtimeConfig({
          FREEBASE_URL: 'http://localhost:3000',
          CORS_ORIGINS: 'not-a-url',
        }),
      ).toThrow('CORS_ORIGINS');
      expect(() =>
        loadRealtimeConfig({
          FREEBASE_URL: 'http://localhost:3000',
          REALTIME_SAVE_DEBOUNCE_MS: '5000',
          REALTIME_SAVE_MAX_WAIT_MS: '2000',
        }),
      ).toThrow();
      expect(() =>
        loadRealtimeConfig({
          FREEBASE_URL: 'http://localhost:3000',
          REALTIME_STORAGE_DRIVER: 's3',
        }),
      ).toThrow('S3_BUCKET is required');
      expect(() =>
        loadRealtimeConfig({
          FREEBASE_URL: 'http://localhost:3000',
          REDIS_URL: 'http://not-redis',
        }),
      ).toThrow('REDIS_URL');
    });
  });

  describe('parseAllowedTargets', () => {
    it('rejects malformed entries', () => {
      expect(() => parseAllowedTargets('invalid')).toThrow();
      expect(() => parseAllowedTargets('posts:body:bad format')).toThrow();
      expect(() => parseAllowedTargets('../posts:body:text')).toThrow();
    });

    it('accepts custom safe codec format identifiers', () => {
      expect(parseAllowedTargets('posts:body:custom_xml')).toEqual([
        {
          target: 'posts:body',
          format: 'custom_xml',
          enabled: true,
          targetKind: 'table',
        },
      ]);
    });

    it('normalizes CORS_ORIGINS entries via URL origin', () => {
      const config = loadRealtimeConfig({
        FREEBASE_URL: 'http://localhost:3000',
        CORS_ORIGINS: 'https://App.Example.com:443/path, http://localhost:5173/',
      });
      expect(config.corsOrigins).toEqual([
        'https://app.example.com',
        'http://localhost:5173',
      ]);
    });
  });

  describe('matchAllowedTarget', () => {
    const rules: AllowedTargetRule[] = [
      { target: 'posts:body', format: 'text', enabled: true },
      { target: 'posts:*', format: 'richtext', enabled: true },
      { target: 'notes:content', format: 'text', enabled: false },
      { target: 'files:*', format: 'text', enabled: true },
      { target: 'file:special-doc', format: 'json', enabled: true },
    ];

    it('matches exact table rules before wildcards', () => {
      const bodyRoom = parseRoomName('table:posts:1:body');
      const summaryRoom = parseRoomName('table:posts:1:summary');
      expect(bodyRoom).not.toBeNull();
      expect(summaryRoom).not.toBeNull();

      if (bodyRoom !== null) {
        expect(matchAllowedTarget(bodyRoom, rules)?.format).toBe('text');
      }
      if (summaryRoom !== null) {
        expect(matchAllowedTarget(summaryRoom, rules)?.format).toBe('richtext');
      }
    });

    it('matches exact file rules before files:* wildcard', () => {
      const normalFile = parseRoomName('file:abc-123');
      const specialFile = parseRoomName('file:special-doc');
      expect(normalFile).not.toBeNull();
      expect(specialFile).not.toBeNull();

      if (normalFile !== null) {
        expect(matchAllowedTarget(normalFile, rules)?.format).toBe('text');
      }
      if (specialFile !== null) {
        expect(matchAllowedTarget(specialFile, rules)?.format).toBe('json');
      }
    });

    it('denies disabled rules and unmatched targets by default', () => {
      const disabledRoom = parseRoomName('table:notes:1:content');
      const unknownRoom = parseRoomName('table:users:1:email');
      expect(disabledRoom).not.toBeNull();
      expect(unknownRoom).not.toBeNull();

      if (disabledRoom !== null) {
        expect(matchAllowedTarget(disabledRoom, rules)).toBeNull();
      }
      if (unknownRoom !== null) {
        expect(matchAllowedTarget(unknownRoom, rules)).toBeNull();
      }
    });

    it('does not match files:* rule against a Postgres table named files', () => {
      const filesTableRoom = parseRoomName('table:files:1:body');
      const fileRoom = parseRoomName('file:1');
      expect(filesTableRoom).not.toBeNull();
      expect(fileRoom).not.toBeNull();

      const parsedRules = parseAllowedTargets('files:*:text');
      if (filesTableRoom !== null) {
        expect(matchAllowedTarget(filesTableRoom, parsedRules)).toBeNull();
      }
      if (fileRoom !== null) {
        expect(matchAllowedTarget(fileRoom, parsedRules)?.format).toBe('text');
      }
    });
  });
});
