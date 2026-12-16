import { createHmac } from 'node:crypto';
import { parseFilterInput } from '@freebase-fun/filters';
import { describe, expect, it } from 'vitest';
import { createAccessGate, mergePolicyRules } from '../access/access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import type {
  ColumnSchema,
  SchemaRegistry,
  TableSchema,
} from '../schema/schema-types.js';
import { assertSafeOutboundDnsTarget } from '../security/ssrf-guard.js';
import { validateTargetUrl } from './trigger-service.js';
import {
  areJsonValuesEqual,
  buildSignedWebhookHeaders,
  computeRetryBackoffSeconds,
  floorDateToUtcMinute,
  hashWebhookSecret,
  isConcealedTriggerColumn,
  isValidCronExpression,
  matchesCronUtc,
  MAX_UPSTREAM_RESPONSE_BYTES,
  parseCronExpression,
  projectRowForTrigger,
  renderPayloadTemplate,
  resolveCustomHeaders,
  validateCustomHeaders,
  validatePayloadTemplate,
  verifySignedWebhookSignature,
  verifyWebhookSecret,
} from './index.js';

function makeColumn(
  name: string,
  udtName: string,
  jsonType: ColumnSchema['jsonType'],
  overrides: Partial<ColumnSchema> = {},
): ColumnSchema {
  return {
    name,
    dataType: udtName,
    udtName,
    jsonType,
    isNullable: true,
    hasDefault: false,
    isPrimaryKey: name === 'id',
    isEnum: false,
    isLargeInteger: udtName === 'int8',
    ...overrides,
  };
}

function createSampleOrdersTable(): TableSchema {
  const columns = new Map<string, ColumnSchema>([
    ['id', makeColumn('id', 'int8', 'string', { isNullable: false })],
    ['owner_id', makeColumn('owner_id', 'uuid', 'string')],
    ['status', makeColumn('status', 'text', 'string', { isNullable: false })],
    ['total', makeColumn('total', 'numeric', 'number')],
    ['secret_notes', makeColumn('secret_notes', 'text', 'string')],
    ['internal_cost', makeColumn('internal_cost', 'numeric', 'number')],
  ]);

  return {
    name: 'orders',
    schemaName: 'public',
    routePath: '/orders',
    routeSlug: 'orders',
    isSystem: false,
    isView: false,
    isInternal: false,
    primaryKey: ['id'],
    columns,
    foreignKeys: [],
    relations: new Map(),
  };
}

describe('cron-parser', () => {
  it('parses wildcards, steps, ranges, comma lists, and exact integers across all 5 fields', () => {
    const parsed = parseCronExpression('  */15   9-17/2   1,15   1-6   1-5  ');

    expect(parsed.expression).toBe('*/15 9-17/2 1,15 1-6 1-5');
    expect(Array.from(parsed.minutes).sort((a, b) => a - b)).toEqual([0, 15, 30, 45]);
    expect(Array.from(parsed.hours).sort((a, b) => a - b)).toEqual([9, 11, 13, 15, 17]);
    expect(Array.from(parsed.daysOfMonth).sort((a, b) => a - b)).toEqual([1, 15]);
    expect(Array.from(parsed.months).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Array.from(parsed.daysOfWeek).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
    expect(parsed.isDayOfMonthWildcard).toBe(false);
    expect(parsed.isDayOfWeekWildcard).toBe(false);
  });

  it('normalizes both 0 and 7 to Sunday (0) in day-of-week', () => {
    const sundayZero = parseCronExpression('0 8 * * 0');
    const sundaySeven = parseCronExpression('0 8 * * 7');
    const friThroughSun = parseCronExpression('30 18 * * 5-7');

    // 2026-11-29 is a Sunday in UTC
    const sundayMorning = new Date('2026-11-29T08:00:45.123Z');
    const mondayMorning = new Date('2026-11-30T08:00:00.000Z');
    const sundayEvening = new Date('2026-11-29T18:30:00.000Z');

    expect(matchesCronUtc(sundayZero, sundayMorning)).toBe(true);
    expect(matchesCronUtc(sundaySeven, sundayMorning)).toBe(true);
    expect(matchesCronUtc(sundaySeven, mondayMorning)).toBe(false);
    expect(matchesCronUtc(friThroughSun, sundayEvening)).toBe(true);
    expect(Array.from(friThroughSun.daysOfWeek).sort((a, b) => a - b)).toEqual([0, 5, 6]);
  });

  it('enforces POSIX OR semantics when both day-of-month and day-of-week are restricted, and AND when either is *', () => {
    // Both restricted: 15th of month OR Monday (1)
    const bothRestricted = parseCronExpression('0 12 15 * 1');
    // 2026-11-30 is Monday the 30th -> DOW matches, DOM does not -> true (OR)
    expect(matchesCronUtc(bothRestricted, new Date('2026-11-30T12:00:00Z'))).toBe(true);
    // 2026-11-15 is Sunday the 15th -> DOM matches, DOW does not -> true (OR)
    expect(matchesCronUtc(bothRestricted, new Date('2026-11-15T12:00:00Z'))).toBe(true);
    // 2026-11-16 is Monday the 16th -> DOW matches -> true; 2026-11-17 is Tuesday the 17th -> neither matches -> false
    expect(matchesCronUtc(bothRestricted, new Date('2026-11-17T12:00:00Z'))).toBe(false);

    // Only DOM restricted: 15th of month AND * DOW
    const domOnly = parseCronExpression('0 12 15 * *');
    expect(matchesCronUtc(domOnly, new Date('2026-11-15T12:00:00Z'))).toBe(true);
    expect(matchesCronUtc(domOnly, new Date('2026-11-30T12:00:00Z'))).toBe(false);

    // Only DOW restricted: * DOM AND Monday (1)
    const dowOnly = parseCronExpression('0 12 * * 1');
    expect(matchesCronUtc(dowOnly, new Date('2026-11-30T12:00:00Z'))).toBe(true);
    expect(matchesCronUtc(dowOnly, new Date('2026-11-15T12:00:00Z'))).toBe(false);
  });

  it('floors timestamps to the exact start of the UTC minute', () => {
    const raw = new Date('2026-11-30T22:19:58.987Z');
    const floored = floorDateToUtcMinute(raw);
    expect(floored.toISOString()).toBe('2026-11-30T22:19:00.000Z');
    expect(() => floorDateToUtcMinute(new Date('invalid'))).toThrow();
  });

  it('rejects malformed cron expressions with clear error messages', () => {
    const invalidExpressions = [
      '',
      '   ',
      '* * * *',
      '* * * * * *',
      '60 * * * *',
      '* 24 * * *',
      '* * 0 * *',
      '* * 32 * *',
      '* * * 0 *',
      '* * * 13 *',
      '* * * * 8',
      '*/0 * * * *',
      '*/-5 * * * *',
      '10-5 * * * *',
      '-1 * * * *',
      '5/10 * * * *',
      '1,,2 * * * *',
      '1-2-3 * * * *',
      '*/abc * * * *',
    ];

    for (const expr of invalidExpressions) {
      expect(isValidCronExpression(expr)).toBe(false);
      expect(() => parseCronExpression(expr)).toThrow();
    }

    expect(isValidCronExpression('0 2 * * *')).toBe(true);
  });
});

describe('webhook-signer', () => {
  const secret = 'whsec_test_signing_secret_123456';
  const rawBody = JSON.stringify({
    id: '6f9d2b14-4e81-4f9b-9a22-7c0e5a1d3b44',
    event: 'data.create',
    data: { table: 'orders', id: '42' },
  });

  it('builds deterministic signed webhook headers including X-Freebase-Signature and X-Freebase-Signature-256', () => {
    const ts = 1_796_070_000;
    const headers = buildSignedWebhookHeaders({
      jobId: '6f9d2b14-4e81-4f9b-9a22-7c0e5a1d3b44',
      eventType: 'data.create',
      rawBody,
      signingSecret: secret,
      timestampSeconds: ts,
    });

    const expectedV1 = createHmac('sha256', secret)
      .update(`${ts}.${rawBody}`, 'utf8')
      .digest('hex');
    const expectedBodyHmac = createHmac('sha256', secret)
      .update(rawBody, 'utf8')
      .digest('hex');

    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['X-Freebase-Event-Id']).toBe('6f9d2b14-4e81-4f9b-9a22-7c0e5a1d3b44');
    expect(headers['X-Freebase-Event']).toBe('data.create');
    expect(headers['X-Freebase-Timestamp']).toBe('1796070000');
    expect(headers['X-Freebase-Signature']).toBe(`t=${ts},v1=${expectedV1}`);
    expect(headers['X-Freebase-Signature-256']).toBe(expectedBodyHmac);
  });

  it('verifies valid signatures within replay tolerance and rejects tampered payloads, secrets, or stale timestamps', () => {
    const ts = 1_796_070_000;
    const headers = buildSignedWebhookHeaders({
      jobId: '6f9d2b14-4e81-4f9b-9a22-7c0e5a1d3b44',
      eventType: 'endpoint.invoke',
      rawBody,
      signingSecret: secret,
      timestampSeconds: ts,
    });

    const sigHeader = headers['X-Freebase-Signature'] ?? '';

    expect(
      verifySignedWebhookSignature({
        rawBody,
        signatureHeader: sigHeader,
        signingSecret: secret,
        toleranceSeconds: 300,
        nowSeconds: ts + 120,
      }),
    ).toBe(true);

    // Outside replay window
    expect(
      verifySignedWebhookSignature({
        rawBody,
        signatureHeader: sigHeader,
        signingSecret: secret,
        toleranceSeconds: 300,
        nowSeconds: ts + 301,
      }),
    ).toBe(false);

    // Tampered body
    expect(
      verifySignedWebhookSignature({
        rawBody: `${rawBody} `,
        signatureHeader: sigHeader,
        signingSecret: secret,
        toleranceSeconds: 300,
        nowSeconds: ts,
      }),
    ).toBe(false);

    // Wrong signing secret
    expect(
      verifySignedWebhookSignature({
        rawBody,
        signatureHeader: sigHeader,
        signingSecret: 'wrong_secret_value_999',
        toleranceSeconds: 300,
        nowSeconds: ts,
      }),
    ).toBe(false);

    // Malformed signature headers
    expect(
      verifySignedWebhookSignature({
        rawBody,
        signatureHeader: 'invalid-header',
        signingSecret: secret,
        nowSeconds: ts,
      }),
    ).toBe(false);

    expect(
      verifySignedWebhookSignature({
        rawBody,
        signatureHeader: `t=${ts},v1=deadbeef`,
        signingSecret: secret,
        nowSeconds: ts,
      }),
    ).toBe(false);
  });

  it('hashes and verifies incoming automation webhook_secret in constant time', () => {
    const plain = 'incoming-webhook-secret-xyz';
    const hash = hashWebhookSecret(plain);

    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyWebhookSecret(plain, hash)).toBe(true);
    expect(verifyWebhookSecret(plain, hash.toUpperCase())).toBe(true);
    expect(verifyWebhookSecret('incoming-webhook-secret-wrong', hash)).toBe(false);
    expect(verifyWebhookSecret('', hash)).toBe(false);
    expect(verifyWebhookSecret(plain, 'not-a-sha256-hex')).toBe(false);
  });
});

describe('row-policy-projector & trigger helpers', () => {
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const otherId = '22222222-2222-4222-8222-222222222222';

  it('projects full readable & rule-masked scalar columns on create, update, AND delete (omitting disallowed fields)', async () => {
    const table = createSampleOrdersTable();
    const schemaRegistry: SchemaRegistry = {
      schemaName: 'public',
      tables: new Map([[table.name, table]]),
      userRouteMap: new Map([[table.routeSlug, table]]),
      systemRouteMap: new Map(),
      warnings: [],
      refreshedAt: new Date().toISOString(),
    };

    const accessGate = createAccessGate({
      bootstrapOpenAccess: false,
      policyProvider: {
        getRulesForActor: () => [
          {
            table: 'orders',
            action: 'read',
            columns: ['id', 'owner_id', 'status', 'total', 'secret_notes'],
            rowFilter: { owner_id: { _equals: '$USER_ID' } },
          },
          {
            table: 'orders',
            action: 'read',
            columns: ['id', 'status', 'total'],
            rowFilter: { status: { _equals: 'paid' } },
          },
        ],
      },
    });

    const viewerActor: RequestActor = {
      userId: otherId,
      isAdmin: false,
      roleIds: [],
      userKind: 'ai',
    };

    const rawRow = {
      id: '42',
      owner_id: ownerId,
      status: 'paid',
      total: '199.95',
      secret_notes: 'VIP discount code',
      internal_cost: '80.00',
    };

    // Viewer matches rule 2 (status = 'paid'), NOT rule 1 (owner_id = $USER_ID):
    // - internal_cost is not in allowedFields -> omitted completely
    // - owner_id and secret_notes are in allowedFields via rule 1, but masked to null on this row!
    // - Even on 'delete' (useSnapshot: true), full readable/masked row is returned (not PK-only)
    const projectedDelete = await projectRowForTrigger({
      tableSchema: table,
      row: rawRow,
      runAs: 'user',
      targetActor: viewerActor,
      triggerFilter: parseFilterInput({ status: { _equals: 'paid' } }),
      useSnapshot: true,
      accessGate,
      schemaRegistry,
    });

    expect(projectedDelete).toEqual({
      id: '42',
      owner_id: null,
      status: 'paid',
      total: '199.95',
      secret_notes: null,
    });
    expect(projectedDelete).not.toHaveProperty('internal_cost');

    // Trigger filter referencing masked secret_notes cannot leak hidden column values
    const blockedByMask = await projectRowForTrigger({
      tableSchema: table,
      row: rawRow,
      runAs: 'user',
      targetActor: viewerActor,
      triggerFilter: parseFilterInput({
        secret_notes: { _contains: 'VIP' },
      }),
      useSnapshot: false,
      accessGate,
      schemaRegistry,
    });
    expect(blockedByMask).toBeNull();
  });

  it('strips write-only and concealed columns when run_as is "none"', async () => {
    const triggersTable: TableSchema = {
      name: 'system_triggers',
      schemaName: 'public',
      routePath: '/system/triggers',
      routeSlug: 'triggers',
      isSystem: true,
      isView: false,
      isInternal: false,
      primaryKey: ['id'],
      columns: new Map<string, ColumnSchema>([
        ['id', makeColumn('id', 'uuid', 'string', { isNullable: false })],
        ['name', makeColumn('name', 'text', 'string', { isNullable: false })],
        [
          'signing_secret',
          makeColumn('signing_secret', 'text', 'string', { isNullable: false }),
        ],
        ['webhook_secret_hash', makeColumn('webhook_secret_hash', 'text', 'string')],
      ]),
      foreignKeys: [],
      relations: new Map(),
    };

    const schemaRegistry: SchemaRegistry = {
      schemaName: 'public',
      tables: new Map([[triggersTable.name, triggersTable]]),
      userRouteMap: new Map(),
      systemRouteMap: new Map([[triggersTable.routeSlug, triggersTable]]),
      warnings: [],
      refreshedAt: new Date().toISOString(),
    };

    const accessGate = createAccessGate({ bootstrapOpenAccess: false });

    const projected = await projectRowForTrigger({
      tableSchema: triggersTable,
      row: {
        id: '6f9d2b14-4e81-4f9b-9a22-7c0e5a1d3b44',
        name: 'Order Paid',
        signing_secret: 'top-secret',
        webhook_secret_hash: 'deadbeef',
        webhook_secret: 'plain-secret',
      },
      runAs: 'none',
      targetActor: { userId: null, isAdmin: false, roleIds: [] },
      triggerFilter: parseFilterInput({ name: { _equals: 'Order Paid' } }),
      useSnapshot: false,
      accessGate,
      schemaRegistry,
    });

    expect(projected).toEqual({
      id: '6f9d2b14-4e81-4f9b-9a22-7c0e5a1d3b44',
      name: 'Order Paid',
    });
    expect(isConcealedTriggerColumn('system_settings', 'id')).toBe(true);
    expect(isConcealedTriggerColumn('system_users', 'password_hash')).toBe(true);
    expect(isConcealedTriggerColumn('system_triggers', 'signing_secret')).toBe(true);
    expect(mergePolicyRules([])).toMatchObject({ allowed: false });
  });

  it('compares deep JSON values canonically for watch_columns and computes exponential retry backoff', () => {
    expect(areJsonValuesEqual({ a: 1, b: [2, 3] }, { b: [2, 3], a: 1 })).toBe(true);
    expect(areJsonValuesEqual({ a: 1, b: [2, 3] }, { a: 1, b: [3, 2] })).toBe(false);
    expect(areJsonValuesEqual('42', '42')).toBe(true);
    expect(areJsonValuesEqual(undefined, null)).toBe(true);

    expect(computeRetryBackoffSeconds(1, () => 0.5)).toBe(2);
    expect(computeRetryBackoffSeconds(2, () => 0.5)).toBe(4);
    expect(computeRetryBackoffSeconds(3, () => 0.5)).toBe(8);
    expect(computeRetryBackoffSeconds(4, () => 0.5)).toBe(16);
    expect(computeRetryBackoffSeconds(10, () => 0.5)).toBe(300);
    expect(MAX_UPSTREAM_RESPONSE_BYTES).toBe(262_144);
  });

  it('applies +/-20% jitter to retry backoff and clamps to at least 1 second', () => {
    // Low bound (0.8x)
    expect(computeRetryBackoffSeconds(1, () => 0)).toBe(1.6);
    expect(computeRetryBackoffSeconds(3, () => 0)).toBe(6.4);
    expect(computeRetryBackoffSeconds(10, () => 0)).toBe(240);

    // High bound (1.2x)
    expect(computeRetryBackoffSeconds(1, () => 1)).toBe(2.4);
    expect(computeRetryBackoffSeconds(3, () => 1)).toBe(9.6);
    expect(computeRetryBackoffSeconds(10, () => 1)).toBe(360);

    // Default rng stays within [base*0.8, base*1.2] and >= 1
    for (let i = 0; i < 25; i += 1) {
      const val = computeRetryBackoffSeconds(4);
      expect(val).toBeGreaterThanOrEqual(16 * 0.8);
      expect(val).toBeLessThanOrEqual(16 * 1.2);
      expect(computeRetryBackoffSeconds(1)).toBeGreaterThanOrEqual(1);
    }
  });

  it('preserves 64-bit bigint values (> Number.MAX_SAFE_INTEGER) as exact strings and Date values as ISO-8601 strings', async () => {
    const table: TableSchema = {
      name: 'ledger_entries',
      schemaName: 'public',
      routePath: '/ledger_entries',
      routeSlug: 'ledger_entries',
      isSystem: false,
      isView: false,
      isInternal: false,
      primaryKey: ['id'],
      columns: new Map<string, ColumnSchema>([
        ['id', makeColumn('id', 'int8', 'string', { isNullable: false })],
        ['created_at', makeColumn('created_at', 'timestamptz', 'string')],
      ]),
      foreignKeys: [],
      relations: new Map(),
    };

    const schemaRegistry: SchemaRegistry = {
      schemaName: 'public',
      tables: new Map([[table.name, table]]),
      userRouteMap: new Map([[table.routeSlug, table]]),
      systemRouteMap: new Map(),
      warnings: [],
      refreshedAt: new Date().toISOString(),
    };

    const accessGate = createAccessGate({ bootstrapOpenAccess: true });
    const exactSnowflake = 9007199254740993n; // 2^53 + 1

    const projected = await projectRowForTrigger({
      tableSchema: table,
      row: {
        id: exactSnowflake,
        created_at: new Date('2026-11-30T15:30:00.000Z'),
      },
      runAs: 'none',
      targetActor: { userId: null, isAdmin: false, roleIds: [] },
      triggerFilter: parseFilterInput({ id: { _equals: '9007199254740993' } }),
      useSnapshot: true,
      accessGate,
      schemaRegistry,
    });

    expect(projected).toEqual({
      id: '9007199254740993',
      created_at: '2026-11-30T15:30:00.000Z',
    });
  });
});

describe('SSRF protection on trigger target_url', () => {
  const disallowedUrls = [
    'http://localhost:3000/hook',
    'https://sub.localhost/hook',
    'http://127.0.0.1:8080/hook',
    'http://169.254.169.254/latest/meta-data/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://metadata.google.internal./computeMetadata/v1/',
    'http://service.internal/hook',
    'http://printer.local/hook',
    'http://10.0.0.5/hook',
    'http://172.16.0.1/hook',
    'http://192.168.1.1/hook',
    'http://100.64.0.1/hook',
    'http://[::1]:3000/hook',
    'http://[::ffff:169.254.169.254]/hook',
    'http://[::a9fe:a9fe]/hook',
    'http://[64:ff9b::a9fe:a9fe]/hook',
    'http://[fe80::1]/hook',
    'http://[fc00::1]/hook',
    'https://user:pass@example.com/hook',
    'https://example.com/hook#frag',
    'ftp://example.com/hook',
  ];

  it('blocks private, loopback, link-local, metadata, and malformed target URLs by default', () => {
    for (const url of disallowedUrls) {
      expect(() => {
        validateTargetUrl(url, { allowEnvRef: false });
      }).toThrow();
    }
  });

  it('allows public URLs and $ENV refs (when permitted), and allows private URLs only when explicitly enabled', () => {
    expect(() => {
      validateTargetUrl('https://hooks.example.com/freebase', { allowEnvRef: false });
    }).not.toThrow();
    expect(() => {
      validateTargetUrl('$ENV.WEBHOOK_TARGET_URL', { allowEnvRef: true });
    }).not.toThrow();
    expect(() => {
      validateTargetUrl('http://127.0.0.1:4000/hook', {
        allowEnvRef: false,
        allowPrivateTargets: true,
      });
    }).not.toThrow();
  });

  it('blocks DNS-rebinding hostnames that resolve to private or internal IPs', async () => {
    await expect(
      assertSafeOutboundDnsTarget('rebind.example.com', {
        lookupImpl: () => Promise.resolve([{ address: '169.254.169.254' }]),
      }),
    ).rejects.toThrow(/disallowed private or internal IP/i);

    await expect(
      assertSafeOutboundDnsTarget('mixed.example.com', {
        lookupImpl: () =>
          Promise.resolve([{ address: '93.184.216.34' }, { address: '10.0.0.12' }]),
      }),
    ).rejects.toThrow(/disallowed private or internal IP/i);

    await expect(
      assertSafeOutboundDnsTarget('public.example.com', {
        lookupImpl: () => Promise.resolve([{ address: '93.184.216.34' }]),
      }),
    ).resolves.toBeUndefined();
  });
});

describe('Direct webhooks: custom_headers & payload_template', () => {
  it('validates custom_headers and rejects reserved, malformed, duplicate, or non-string entries', () => {
    expect(validateCustomHeaders(null)).toBeNull();
    expect(validateCustomHeaders(undefined)).toBeNull();
    expect(
      validateCustomHeaders({
        Authorization: 'Bearer $ENV.PARTNER_API_KEY',
        'X-Custom-Source': 'freebase',
      }),
    ).toEqual({
      Authorization: 'Bearer $ENV.PARTNER_API_KEY',
      'X-Custom-Source': 'freebase',
    });

    // Reject reserved headers case-insensitively
    for (const reserved of [
      'Content-Type',
      'content-type',
      'Host',
      'Content-Length',
      'Transfer-Encoding',
      'Connection',
      'X-Freebase-Signature',
      'x-freebase-event',
      'X-Freebase-Custom',
    ]) {
      expect(() => validateCustomHeaders({ [reserved]: 'bad' })).toThrow(/reserved/i);
    }

    // Reject invalid shapes, names, duplicates, non-strings, and control chars
    expect(() => validateCustomHeaders(['not-an-object'])).toThrow(/plain JSON object/i);
    expect(() => validateCustomHeaders({ 'Bad Header': 'val' })).toThrow(
      /Invalid HTTP header name/i,
    );
    expect(() => validateCustomHeaders({ 'X-Dup': 'a', 'x-dup': 'b' })).toThrow(
      /Duplicate header/i,
    );
    expect(() => validateCustomHeaders({ 'X-Num': 123 })).toThrow(/must be a string/i);
    expect(() => validateCustomHeaders({ 'X-Inject': 'ok\r\nEvil: yes' })).toThrow(
      /control|newline/i,
    );
  });

  it('resolves whole-value and inline $ENV.* references in custom_headers and fails on missing env vars', () => {
    const env = {
      API_KEY: 'sk-live-123',
      PARTNER_TOKEN: 'tok-xyz',
      TENANT_ID: 'acme',
    } as NodeJS.ProcessEnv;

    expect(
      resolveCustomHeaders(
        {
          'X-Api-Key': '$ENV.API_KEY',
          Authorization: 'Bearer $ENV.PARTNER_TOKEN',
          'X-Composite': 'tenant=$ENV.TENANT_ID;key=$ENV.API_KEY',
          'X-Static': 'plain-value',
        },
        env,
      ),
    ).toEqual({
      'X-Api-Key': 'sk-live-123',
      Authorization: 'Bearer tok-xyz',
      'X-Composite': 'tenant=acme;key=sk-live-123',
      'X-Static': 'plain-value',
    });

    expect(() =>
      resolveCustomHeaders({ Authorization: 'Bearer $ENV.MISSING_SECRET' }, env),
    ).toThrow(/MISSING_SECRET/);
  });

  it('validates payload_template as plain JSON object or null', () => {
    expect(validatePayloadTemplate(null)).toBeNull();
    expect(validatePayloadTemplate(undefined)).toBeNull();
    expect(validatePayloadTemplate({ text: 'Hello {{data.record.id}}' })).toEqual({
      text: 'Hello {{data.record.id}}',
    });
    expect(() => validatePayloadTemplate(['not-an-object'])).toThrow(
      /plain JSON object/i,
    );
    expect(() => validatePayloadTemplate('raw-string')).toThrow(/plain JSON object/i);
  });

  it('renders payload_template with type preservation, string interpolation, missing values, and proto-pollution guards', () => {
    const envelope: Record<string, unknown> = {
      id: 'job-123',
      event: 'data.create',
      occurred_at: '2026-12-16T10:00:00.000Z',
      trigger: { id: 'trig-1', name: 'Notify Slack', slug: 'notify-slack', kind: 'data' },
      actor: { id: 'user-9', kind: 'human' },
      data: {
        table: 'orders',
        action: 'create',
        record: {
          id: 42,
          total_cents: 1999,
          paid: true,
          tags: ['vip', 'rush'],
          metadata: { tier: 'gold', note: null },
        },
      },
    };

    const template = {
      text: 'Order #{{data.record.id}} ({{data.record.metadata.tier}}) — missing:{{data.record.secret_notes}} null:{{data.record.metadata.note}}',
      amount: '{{data.record.total_cents}}',
      trimmedAmount: '  {{ data.record.total_cents }}  ',
      paid: '{{data.record.paid}}',
      tags: '{{data.record.tags}}',
      firstTag: '{{data.record.tags.0}}',
      metadata: '{{data.record.metadata}}',
      embeddedMeta: 'meta={{data.record.metadata}}',
      missingStandalone: '{{data.record.does_not_exist}}',
      blockedProto: '{{data.record.__proto__.polluted}}',
      blockedConstructor: '{{data.record.constructor.name}}',
      blockedPrototype: '{{data.record.prototype}}',
      nested: [
        {
          event: '{{event}}',
          literalNum: 7,
          literalBool: false,
        },
      ],
    };

    expect(renderPayloadTemplate(template, envelope)).toEqual({
      text: 'Order #42 (gold) — missing: null:',
      amount: 1999,
      trimmedAmount: 1999,
      paid: true,
      tags: ['vip', 'rush'],
      firstTag: 'vip',
      metadata: { tier: 'gold', note: null },
      embeddedMeta: 'meta={"tier":"gold","note":null}',
      missingStandalone: null,
      blockedProto: null,
      blockedConstructor: null,
      blockedPrototype: null,
      nested: [
        {
          event: 'data.create',
          literalNum: 7,
          literalBool: false,
        },
      ],
    });
  });
});
