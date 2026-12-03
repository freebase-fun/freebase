import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  type QueryResult,
  type Transaction,
} from 'kysely';
import nodemailer from 'nodemailer';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessGate } from '../access/access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import { loadServerConfig, SERVER_CONFIG_SPECS } from '../config/server-config.js';
import type { DatabaseClient, DynamicDatabase } from '../db/database-types.js';
import { AppError } from '../errors/app-error.js';
import type {
  ColumnSchema,
  SchemaRegistry,
  TableSchema,
} from '../schema/schema-types.js';
import { createEmailService, validateSendEmailPayload } from './email-service.js';
import {
  EmailDeliveryError,
  isPermanentEmailError,
  type EmailProvider,
  type OutboundEmail,
} from './email-types.js';
import { createMailer } from './mailer.js';
import {
  createDefaultEmailProviderRegistry,
  createEmailProviderRegistry,
  createLogEmailProvider,
  createResendEmailProvider,
  createSmtpEmailProvider,
  createWebhookEmailProvider,
  MAX_PROVIDER_ERROR_RESPONSE_BYTES,
} from './providers.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createEmailProviderRegistry', () => {
  it('registers custom providers, resolves case-insensitively, and lists registered names', async () => {
    const delivered: OutboundEmail[] = [];
    const customProvider: EmailProvider = {
      name: 'Postmark',
      send(email: OutboundEmail): Promise<void> {
        delivered.push(email);
        return Promise.resolve();
      },
    };

    const registry = createEmailProviderRegistry([customProvider]);
    expect(registry.list()).toEqual(['postmark']);
    expect(registry.get('postmark')).toBe(customProvider);
    expect(registry.get('POSTMARK')).toBe(customProvider);
    expect(registry.get('  PostMark  ')).toBe(customProvider);
    expect(registry.get('unknown')).toBeUndefined();

    const replacement: EmailProvider = {
      name: 'postmark',
      send(): Promise<void> {
        return Promise.resolve();
      },
    };
    registry.register(replacement);
    expect(registry.get('postmark')).toBe(replacement);
    expect(registry.list()).toEqual(['postmark']);

    await customProvider.send({
      from: 'noreply@example.com',
      to: 'user@example.com',
      subject: 'Hello',
      text: 'World',
    });
    expect(delivered).toHaveLength(1);
  });

  it('registers all four built-in providers in createDefaultEmailProviderRegistry', () => {
    const registry = createDefaultEmailProviderRegistry({
      smtpPort: 587,
      smtpSecure: false,
    });

    expect(registry.list()).toEqual(['log', 'resend', 'smtp', 'webhook']);
    expect(registry.get('log')?.name).toBe('log');
    expect(registry.get('resend')?.name).toBe('resend');
    expect(registry.get('smtp')?.name).toBe('smtp');
    expect(registry.get('webhook')?.name).toBe('webhook');
  });
});

describe('log email provider and createMailer compatibility', () => {
  it('caps sentMessages ring buffer at 100 and never logs text or html bodies to console.info', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const mailer = createMailer({
      emailTransport: 'log',
      emailFrom: 'noreply@example.com',
      smtpPort: 587,
      smtpSecure: false,
    });

    for (let index = 0; index < 105; index += 1) {
      await mailer.send({
        to: `member-${index}@example.com`,
        subject: `Subject ${index}`,
        text: `Plain secret token tok_${index}`,
        html: `<p>HTML secret token html_tok_${index}</p>`,
      });
    }

    expect(mailer.sentMessages).toHaveLength(100);
    expect(mailer.sentMessages[0]?.to).toBe('member-5@example.com');
    expect(mailer.sentMessages[99]?.to).toBe('member-104@example.com');

    const loggedLines = infoSpy.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(loggedLines).toContain('"event":"email.logged"');
    expect(loggedLines).not.toContain('tok_');
    expect(loggedLines).not.toContain('html_tok_');

    // Sending directly via the exposed registry log provider shares the exact same ring buffer.
    const logProvider = mailer.registry?.get('log');
    expect(logProvider).toBeDefined();
    await logProvider?.send({
      from: 'noreply@example.com',
      to: 'queued@example.com',
      subject: 'From queue worker',
      text: 'Secret body',
    });
    expect(mailer.sentMessages).toHaveLength(100);
    expect(mailer.sentMessages[99]?.to).toBe('queued@example.com');
  });

  it('logs metadata cleanly when createLogEmailProvider is used standalone without a callback', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const provider = createLogEmailProvider();

    await provider.send({
      from: 'system@example.com',
      to: 'dev@example.com',
      subject: 'Welcome',
      html: '<b>Private HTML</b>',
    });

    expect(infoSpy).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(infoSpy.mock.calls[0]?.[0])) as Record<
      string,
      unknown
    >;
    expect(payload).toEqual({
      level: 'info',
      event: 'email.logged',
      from: 'system@example.com',
      to: 'dev@example.com',
      subject: 'Welcome',
    });
  });

  it('maps missing provider config and HTTP failures to AppError(INTERNAL_ERROR) when calling mailer.send directly', async () => {
    const smtpMailer = createMailer({
      emailTransport: 'smtp',
      emailFrom: 'noreply@example.com',
      smtpPort: 587,
      smtpSecure: false,
    });
    await expect(
      smtpMailer.send({ to: 'a@example.com', subject: 'Hi', text: 'Body' }),
    ).rejects.toMatchObject({
      name: 'AppError',
      code: 'INTERNAL_ERROR',
    });

    const webhookMailer = createMailer({
      emailTransport: 'webhook',
      emailFrom: 'noreply@example.com',
      smtpPort: 587,
      smtpSecure: false,
    });
    await expect(
      webhookMailer.send({ to: 'a@example.com', subject: 'Hi', text: 'Body' }),
    ).rejects.toMatchObject({
      name: 'AppError',
      code: 'INTERNAL_ERROR',
    });

    const resendMailer = createMailer({
      emailTransport: 'resend',
      emailFrom: 'noreply@example.com',
      smtpPort: 587,
      smtpSecure: false,
    });
    await expect(
      resendMailer.send({ to: 'a@example.com', subject: 'Hi', text: 'Body' }),
    ).rejects.toMatchObject({
      name: 'AppError',
      code: 'INTERNAL_ERROR',
    });
  });
});

describe('createResendEmailProvider', () => {
  it('throws a permanent EmailDeliveryError when apiKey is missing or blank', async () => {
    const provider = createResendEmailProvider({ apiKey: '   ' });

    await expect(
      provider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        subject: 'Receipt',
        text: 'Thank you!',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      const deliveryErr = err as EmailDeliveryError;
      expect(deliveryErr.permanent).toBe(true);
      expect(isPermanentEmailError(deliveryErr)).toBe(true);
      return true;
    });
  });

  it('POSTs expected payload and Bearer Authorization header on 200 success', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ id: 're_msg_123' }), { status: 200 }),
      );

    const provider = createResendEmailProvider({
      apiKey: '  re_live_secret_key  ',
      baseUrl: 'https://api.resend.example///',
    });

    await provider.send({
      from: 'billing@example.com',
      to: 'alex@example.com',
      subject: 'Your receipt is ready',
      text: 'Thanks for your order!',
      html: '<p>Thanks for your order!</p>',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, requestInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.resend.example/emails');
    expect(requestInit.method).toBe('POST');
    expect(requestInit.headers).toEqual({
      Authorization: 'Bearer re_live_secret_key',
      'Content-Type': 'application/json',
    });
    expect(typeof requestInit.body).toBe('string');
    expect(JSON.parse(requestInit.body as string)).toEqual({
      from: 'billing@example.com',
      to: ['alex@example.com'],
      subject: 'Your receipt is ready',
      text: 'Thanks for your order!',
      html: '<p>Thanks for your order!</p>',
    });
  });

  it('classifies 422 and 401 responses as permanent EmailDeliveryError and redacts API keys', async () => {
    const apiKey = 're_super_secret_api_key';
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Invalid `to` field' }), { status: 422 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: `Invalid key ${apiKey}` }), {
          status: 401,
        }),
      );

    const provider = createResendEmailProvider({ apiKey });

    await expect(
      provider.send({
        from: 'noreply@example.com',
        to: 'bad-address',
        subject: 'Hello',
        text: 'Body',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      const deliveryErr = err as EmailDeliveryError;
      expect(deliveryErr.permanent).toBe(true);
      expect(deliveryErr.statusCode).toBe(422);
      expect(deliveryErr.message).toContain('Invalid `to` field');
      return true;
    });

    await expect(
      provider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        subject: 'Hello',
        text: 'Body',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      const deliveryErr = err as EmailDeliveryError;
      expect(deliveryErr.permanent).toBe(true);
      expect(deliveryErr.statusCode).toBe(401);
      expect(deliveryErr.message).not.toContain(apiKey);
      expect(deliveryErr.message).toContain('[REDACTED]');
      return true;
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('classifies 429 and 503 responses as transient EmailDeliveryError', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Rate limit exceeded' }), {
          status: 429,
        }),
      )
      .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }));

    const provider = createResendEmailProvider({ apiKey: 're_test_key' });

    for (const expectedStatus of [429, 503]) {
      await expect(
        provider.send({
          from: 'noreply@example.com',
          to: 'alex@example.com',
          subject: 'Hello',
          text: 'Body',
        }),
      ).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(EmailDeliveryError);
        const deliveryErr = err as EmailDeliveryError;
        expect(deliveryErr.permanent).toBe(false);
        expect(deliveryErr.statusCode).toBe(expectedStatus);
        expect(isPermanentEmailError(deliveryErr)).toBe(false);
        return true;
      });
    }
  });
});

describe('createWebhookEmailProvider', () => {
  it('delivers JSON payload on 200 and distinguishes 400 permanent vs 502 / 429 transient errors', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))
      .mockResolvedValueOnce(new Response('Bad Request', { status: 400 }))
      .mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }))
      .mockResolvedValueOnce(new Response('Too Many Requests', { status: 429 }));

    const provider = createWebhookEmailProvider({
      webhookUrl: 'https://hooks.example.com/email',
    });

    await provider.send({
      from: 'noreply@example.com',
      to: 'alex@example.com',
      subject: 'Test',
      text: 'Hello webhook',
    });

    const [calledUrl, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toBe('https://hooks.example.com/email');
    expect(typeof init.body).toBe('string');
    expect(JSON.parse(init.body as string)).toEqual({
      from: 'noreply@example.com',
      to: 'alex@example.com',
      subject: 'Test',
      text: 'Hello webhook',
    });

    // 400 -> permanent
    await expect(
      provider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        subject: 'Test',
        text: 'Hello',
      }),
    ).rejects.toMatchObject({
      name: 'EmailDeliveryError',
      permanent: true,
      statusCode: 400,
    });

    // 502 -> transient
    await expect(
      provider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        subject: 'Test',
        text: 'Hello',
      }),
    ).rejects.toMatchObject({
      name: 'EmailDeliveryError',
      permanent: false,
      statusCode: 502,
    });

    // 429 -> transient
    await expect(
      provider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        subject: 'Test',
        text: 'Hello',
      }),
    ).rejects.toMatchObject({
      name: 'EmailDeliveryError',
      permanent: false,
      statusCode: 429,
    });
  });
});

describe('smtp provider and isPermanentEmailError classification', () => {
  it('classifies 550 / EAUTH / client AppErrors as permanent and 421 / ECONNRESET as transient', () => {
    expect(
      isPermanentEmailError(
        Object.assign(new Error('550 5.1.1 User unknown'), { responseCode: 550 }),
      ),
    ).toBe(true);
    expect(
      isPermanentEmailError(Object.assign(new Error('Invalid login'), { code: 'EAUTH' })),
    ).toBe(true);
    expect(isPermanentEmailError(new AppError('BAD_REQUEST', 'Bad email'))).toBe(true);
    expect(isPermanentEmailError(new AppError('VALIDATION_ERROR', 'Invalid'))).toBe(true);
    expect(isPermanentEmailError(new AppError('UNAUTHORIZED', 'Bad key'))).toBe(true);
    expect(isPermanentEmailError(new AppError('FORBIDDEN', 'Denied'))).toBe(true);

    expect(
      isPermanentEmailError(
        Object.assign(new Error('421 Service not available'), { responseCode: 421 }),
      ),
    ).toBe(false);
    expect(
      isPermanentEmailError(
        Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
      ),
    ).toBe(false);
    expect(isPermanentEmailError(new AppError('INTERNAL_ERROR', 'Boom'))).toBe(false);
    expect(isPermanentEmailError(new Error('Socket timeout'))).toBe(false);
  });

  it('wraps nodemailer SMTP rejections with permanent vs transient classification', async () => {
    const sendMailMock = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('Recipient rejected'), { responseCode: 550 }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('Temporary deferral'), { responseCode: 421 }),
      );

    vi.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail: sendMailMock,
    } as unknown as ReturnType<typeof nodemailer.createTransport>);

    const smtpProvider = createSmtpEmailProvider({
      host: 'smtp.example.com',
      port: 587,
      secure: false,
      user: 'mailer',
      pass: 'secret',
    });

    await expect(
      smtpProvider.send({
        from: 'noreply@example.com',
        to: 'missing@example.com',
        subject: 'Hello',
        text: 'Body',
      }),
    ).rejects.toMatchObject({
      name: 'EmailDeliveryError',
      permanent: true,
      statusCode: 550,
    });

    await expect(
      smtpProvider.send({
        from: 'noreply@example.com',
        to: 'busy@example.com',
        subject: 'Hello',
        text: 'Body',
      }),
    ).rejects.toMatchObject({
      name: 'EmailDeliveryError',
      permanent: false,
      statusCode: 421,
    });
  });
});

describe('loadServerConfig email configuration', () => {
  const baseEnv = {
    DATABASE_URL: 'postgres://baas:baas@localhost:5432/baas',
  };

  it('accepts log, resend, smtp, and webhook EMAIL_TRANSPORT values and defaults to log', () => {
    expect(loadServerConfig({ ...baseEnv }).emailTransport).toBe('log');
    expect(loadServerConfig({ ...baseEnv, EMAIL_TRANSPORT: '   ' }).emailTransport).toBe(
      'log',
    );
    expect(loadServerConfig({ ...baseEnv, EMAIL_TRANSPORT: 'SMTP' }).emailTransport).toBe(
      'smtp',
    );
    expect(
      loadServerConfig({ ...baseEnv, EMAIL_TRANSPORT: ' webhook ' }).emailTransport,
    ).toBe('webhook');
    expect(
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'Resend',
        EMAIL_API_KEY: 're_live_123',
      }),
    ).toMatchObject({
      emailTransport: 'resend',
      emailApiKey: 're_live_123',
    });
  });

  it('requires EMAIL_API_KEY at boot when EMAIL_TRANSPORT is resend', () => {
    expect(() =>
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'resend',
      }),
    ).toThrow('EMAIL_API_KEY is required when EMAIL_TRANSPORT is "resend"');

    expect(() =>
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'resend',
        EMAIL_API_KEY: '   ',
      }),
    ).toThrow('EMAIL_API_KEY is required when EMAIL_TRANSPORT is "resend"');
  });

  it('rejects unsupported EMAIL_TRANSPORT values', () => {
    expect(() =>
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'carrier-pigeon',
      }),
    ).toThrow('EMAIL_TRANSPORT must be "log", "resend", "smtp", or "webhook"');
  });

  it('documents EMAIL_API_KEY and updated EMAIL_TRANSPORT in SERVER_CONFIG_SPECS', () => {
    const apiKeySpec = SERVER_CONFIG_SPECS.find(
      (spec) => spec.envVar === 'EMAIL_API_KEY',
    );
    expect(apiKeySpec).toEqual({
      envVar: 'EMAIL_API_KEY',
      configKey: 'emailApiKey',
      category: 'Outbound Email',
      defaultValue: 'Unset',
      productionRequirement: 'Required when EMAIL_TRANSPORT=resend',
      description:
        'API key for the active cloud HTTPS email provider (required when `EMAIL_TRANSPORT=resend`).',
    });

    const transportSpec = SERVER_CONFIG_SPECS.find(
      (spec) => spec.envVar === 'EMAIL_TRANSPORT',
    );
    expect(transportSpec?.description).toContain('resend');
  });
});

describe('validateSendEmailPayload', () => {
  it('rejects non-object request bodies with BAD_REQUEST', () => {
    for (const invalidBody of [null, undefined, 'hello', 42, ['a@example.com']]) {
      expectSyncAppError(() => validateSendEmailPayload(invalidBody), {
        code: 'BAD_REQUEST',
        message: 'Request body must be a JSON object',
      });
    }
  });

  it('rejects unknown fields with VALIDATION_ERROR and field details', () => {
    expectSyncAppError(
      () =>
        validateSendEmailPayload({
          to: 'alex@example.com',
          subject: 'Hello',
          text: 'Body',
          cc: 'other@example.com',
        }),
      {
        code: 'VALIDATION_ERROR',
        details: { field: 'cc' },
      },
    );
  });

  it('validates single recipient "to" address and blocks newlines, commas, and overlong values', () => {
    const invalidRecipients = [
      undefined,
      123,
      '',
      '   ',
      'not-an-email',
      'missing-tld@localhost',
      'a@example.com,b@example.com',
      'alex@example.com\r\nBcc: attacker@example.com',
      'alex@example.com\n',
      `${'a'.repeat(310)}@example.com`,
    ];

    for (const badTo of invalidRecipients) {
      expectSyncAppError(
        () =>
          validateSendEmailPayload({
            to: badTo,
            subject: 'Hello',
            text: 'Body',
          }),
        {
          code: 'VALIDATION_ERROR',
          details: { field: 'to' },
        },
      );
    }
  });

  it('rejects missing, empty, multiline, or overlong subjects', () => {
    expectSyncAppError(
      () =>
        validateSendEmailPayload({
          to: 'alex@example.com',
          subject: 'Line 1\nLine 2',
          text: 'Body',
        }),
      {
        code: 'VALIDATION_ERROR',
        message: 'Email "subject" must be a single line without newline characters',
        details: { field: 'subject' },
      },
    );

    for (const badSubject of [undefined, 42, '', '   ', 'x'.repeat(999)]) {
      expectSyncAppError(
        () =>
          validateSendEmailPayload({
            to: 'alex@example.com',
            subject: badSubject,
            text: 'Body',
          }),
        {
          code: 'VALIDATION_ERROR',
          details: { field: 'subject' },
        },
      );
    }
  });

  it('requires at least one non-empty text or html string and trims to/subject', () => {
    expectSyncAppError(
      () =>
        validateSendEmailPayload({
          to: 'alex@example.com',
          subject: 'Receipt',
        }),
      {
        code: 'VALIDATION_ERROR',
        message: 'At least one of "text" or "html" must be provided',
      },
    );

    expectSyncAppError(
      () =>
        validateSendEmailPayload({
          to: 'alex@example.com',
          subject: 'Receipt',
          text: '',
          html: '',
        }),
      {
        code: 'VALIDATION_ERROR',
        message: 'At least one of "text" or "html" must be provided',
      },
    );

    expectSyncAppError(
      () =>
        validateSendEmailPayload({
          to: 'alex@example.com',
          subject: 'Receipt',
          text: 123,
        }),
      {
        code: 'VALIDATION_ERROR',
        details: { field: 'text' },
      },
    );

    expect(
      validateSendEmailPayload({
        to: '  alex@example.com  ',
        subject: '  Receipt ready  ',
        html: '<p>Thanks!</p>',
      }),
    ).toEqual({
      to: 'alex@example.com',
      subject: 'Receipt ready',
      html: '<p>Thanks!</p>',
    });
  });
});

describe('createEmailService unit behavior', () => {
  const adminActor: RequestActor = {
    userId: '11111111-1111-4111-8111-111111111111',
    isAdmin: true,
    roleIds: [],
    userKind: 'human',
  };

  const memberActor: RequestActor = {
    userId: '22222222-2222-4222-8222-222222222222',
    isAdmin: false,
    roleIds: [],
    userKind: 'human',
  };

  it('checks create permission BEFORE payload validation and returns NOT_FOUND when unauthorized or system tables disabled', async () => {
    const { dbClient, queries } = createMockDbClient();
    const denyGate: AccessGate = {
      authorizeTableAction: () =>
        Promise.resolve({
          allowed: false,
          allowedFields: new Set(),
          rowFilter: null,
          checkFilter: null,
        }),
      authorizeSystemAction: () => Promise.resolve(false),
    };

    const service = createEmailService({
      dbClient,
      config: {
        databaseSchema: 'public',
        enableSystemTables: true,
        emailTransport: 'log',
        emailFrom: 'noreply@example.com',
      },
      accessGate: denyGate,
      getSchemaRegistry: () => createTestSchemaRegistry(),
      providerRegistry: createEmailProviderRegistry([createLogEmailProvider()]),
    });

    // Even with a completely malformed body ("not-json-object"), unauthorized caller gets 404 NOT_FOUND.
    await expect(service.sendEmail(memberActor, 'not-an-object')).rejects.toMatchObject({
      name: 'AppError',
      code: 'NOT_FOUND',
      status: 404,
    });
    expect(queries).toHaveLength(0);

    const disabledService = createEmailService({
      dbClient,
      config: {
        databaseSchema: 'public',
        enableSystemTables: false,
        emailTransport: 'log',
        emailFrom: 'noreply@example.com',
      },
      accessGate: denyGate,
      getSchemaRegistry: () => createTestSchemaRegistry(),
      providerRegistry: createEmailProviderRegistry([createLogEmailProvider()]),
    });

    await expect(
      disabledService.sendEmail(adminActor, {
        to: 'alex@example.com',
        subject: 'Hi',
        text: 'Hello',
      }),
    ).rejects.toMatchObject({
      name: 'AppError',
      code: 'NOT_FOUND',
      status: 404,
    });
  });

  it('enforces policy checkFilter with 403 FORBIDDEN on mismatch and returns QueuedEmailSummary on match', async () => {
    let checkMatched = false;
    const { dbClient } = createMockDbClient((compiled) => {
      if (compiled.sql.includes('INSERT INTO')) {
        return {
          rows: [
            {
              __baas_ctid: '(0,1)',
              id: '8f14e45f-ceea-467f-a8f8-17b5b43c90e1',
              status: 'pending',
              to_address: asRequiredStringParam(compiled.parameters[0]),
              subject: asRequiredStringParam(compiled.parameters[1]),
              created_at: new Date('2026-11-30T22:15:00.000Z'),
            },
          ],
        };
      }
      if (compiled.sql.includes('SELECT 1 AS matched')) {
        return { rows: checkMatched ? [{ matched: 1 }] : [] };
      }
      return { rows: [] };
    });

    const checkFilterGate: AccessGate = {
      authorizeTableAction: () =>
        Promise.resolve({
          allowed: true,
          allowedFields: '*',
          rowFilter: null,
          checkFilter: {
            kind: 'comparison',
            field: 'to_address',
            operator: '_endsWith',
            value: '@example.com',
          },
        }),
      authorizeSystemAction: () => Promise.resolve(false),
    };

    const service = createEmailService({
      dbClient,
      config: {
        databaseSchema: 'public',
        enableSystemTables: true,
        emailTransport: 'log',
        emailFrom: 'noreply@example.com',
      },
      accessGate: checkFilterGate,
      getSchemaRegistry: () => createTestSchemaRegistry(),
      providerRegistry: createEmailProviderRegistry([createLogEmailProvider()]),
    });

    await expect(
      service.sendEmail(memberActor, {
        to: 'outside@other.org',
        subject: 'Hello',
        text: 'Secret',
      }),
    ).rejects.toMatchObject({
      name: 'AppError',
      code: 'FORBIDDEN',
      status: 403,
    });

    checkMatched = true;
    const summary = await service.sendEmail(memberActor, {
      to: 'alex@example.com',
      subject: 'Your receipt is ready',
      text: 'Thanks!',
    });

    expect(summary).toEqual({
      id: '8f14e45f-ceea-467f-a8f8-17b5b43c90e1',
      status: 'pending',
      to_address: 'alex@example.com',
      subject: 'Your receipt is ready',
      created_at: '2026-11-30T22:15:00.000Z',
    });
  });

  it('handles enqueueSystemEmail immediate delivery, transient retry backoff, permanent failure body wipe, and secret redaction', async () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    interface InMemoryEmailRow {
      id: string;
      status: string;
      to_address: string;
      subject: string;
      text_body: string | null;
      html_body: string | null;
      sent_by_user_id: string | null;
      attempts: number;
      next_run_at: string;
      last_error: string | null;
    }

    const rows = new Map<string, InMemoryEmailRow>();
    let seq = 0;

    const { dbClient } = createMockDbClient((compiled) => {
      if (compiled.sql.includes('INSERT INTO')) {
        seq += 1;
        const id = `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
        const row: InMemoryEmailRow = {
          id,
          status: 'pending',
          to_address: asRequiredStringParam(compiled.parameters[0]),
          subject: asRequiredStringParam(compiled.parameters[1]),
          text_body: asNullableStringParam(compiled.parameters[2]),
          html_body: asNullableStringParam(compiled.parameters[3]),
          sent_by_user_id: asNullableStringParam(compiled.parameters[4]),
          attempts: 0,
          next_run_at: new Date(0).toISOString(),
          last_error: null,
        };
        rows.set(id, row);
        return { rows: [{ id }] };
      }

      if (compiled.sql.includes('WITH due AS')) {
        const nowMs = Date.now();
        const due = Array.from(rows.values()).filter(
          (r) => r.status === 'pending' && Date.parse(r.next_run_at) <= nowMs,
        );
        for (const item of due) {
          item.status = 'sending';
        }
        return {
          rows: due.map((item) => ({
            id: item.id,
            to_address: item.to_address,
            subject: item.subject,
            text_body: item.text_body,
            html_body: item.html_body,
            attempts: item.attempts,
          })),
        };
      }

      if (compiled.sql.includes("SET status = 'sent'")) {
        const attempts = Number(compiled.parameters[0]);
        const id = asRequiredStringParam(compiled.parameters[1]);
        const existing = rows.get(id);
        if (existing) {
          existing.status = 'sent';
          existing.attempts = attempts;
          existing.text_body = null;
          existing.html_body = null;
          existing.last_error = null;
        }
        return { rows: [] };
      }

      if (compiled.sql.includes("SET status = 'pending'")) {
        const attempts = Number(compiled.parameters[0]);
        const nextRunAt = asRequiredStringParam(compiled.parameters[1]);
        const lastError = asRequiredStringParam(compiled.parameters[2]);
        const id = asRequiredStringParam(compiled.parameters[3]);
        const existing = rows.get(id);
        if (existing) {
          existing.status = 'pending';
          existing.attempts = attempts;
          existing.next_run_at = nextRunAt;
          existing.last_error = lastError;
        }
        return { rows: [] };
      }

      if (compiled.sql.includes("SET status = 'failed'")) {
        const attempts = Number(compiled.parameters[0]);
        const lastError = asRequiredStringParam(compiled.parameters[1]);
        const id = asRequiredStringParam(compiled.parameters[2]);
        const existing = rows.get(id);
        if (existing) {
          existing.status = 'failed';
          existing.attempts = attempts;
          existing.text_body = null;
          existing.html_body = null;
          existing.last_error = lastError;
        }
        return { rows: [] };
      }

      return { rows: [] };
    });

    const secretApiKey = 're_ultra_secret_token_999';
    let mode: 'ok' | 'transient' | 'permanent' = 'ok';
    const testProvider: EmailProvider = {
      name: 'custom',
      send(): Promise<void> {
        if (mode === 'transient') {
          return Promise.reject(
            new EmailDeliveryError(`Upstream timeout using ${secretApiKey}`, {
              permanent: false,
            }),
          );
        }
        if (mode === 'permanent') {
          return Promise.reject(
            new EmailDeliveryError(`Invalid key ${secretApiKey}`, {
              permanent: true,
            }),
          );
        }
        return Promise.resolve();
      },
    };

    const allowGate: AccessGate = {
      authorizeTableAction: () =>
        Promise.resolve({
          allowed: true,
          allowedFields: '*',
          rowFilter: null,
          checkFilter: null,
        }),
      authorizeSystemAction: () => Promise.resolve(true),
    };

    const service = createEmailService({
      dbClient,
      config: {
        databaseSchema: 'public',
        enableSystemTables: true,
        emailTransport: 'custom',
        emailFrom: 'noreply@example.com',
        emailApiKey: secretApiKey,
      },
      accessGate: allowGate,
      getSchemaRegistry: () => createTestSchemaRegistry(),
      providerRegistry: createEmailProviderRegistry([testProvider]),
    });

    // 1. Immediate delivery wipes text_body & html_body on 'sent'
    await service.enqueueSystemEmail({
      to: 'user1@example.com',
      subject: 'Reset your password',
      text: 'Reset link secret_1',
      html: '<a href="secret_1">Reset</a>',
    });
    const firstRow = rows.get('00000000-0000-4000-8000-000000000001');
    expect(firstRow).toMatchObject({
      status: 'sent',
      sent_by_user_id: null,
      attempts: 1,
      text_body: null,
      html_body: null,
      last_error: null,
    });

    // 2. Transient error does NOT throw out of enqueueSystemEmail, keeps body for retry, redacts secret
    mode = 'transient';
    const beforeTransientMs = Date.now();
    await expect(
      service.enqueueSystemEmail({
        to: 'user2@example.com',
        subject: 'Reset your password',
        text: 'Reset link secret_2',
      }),
    ).resolves.toBeUndefined();

    const secondRow = rows.get('00000000-0000-4000-8000-000000000002');
    expect(secondRow?.status).toBe('pending');
    expect(secondRow?.attempts).toBe(1);
    expect(secondRow?.text_body).toBe('Reset link secret_2');
    expect(secondRow?.last_error).not.toContain(secretApiKey);
    expect(secondRow?.last_error).toContain('[REDACTED]');
    expect(Date.parse(secondRow?.next_run_at ?? '')).toBeGreaterThanOrEqual(
      beforeTransientMs + 1_500,
    );

    // 3. Permanent error marks status = 'failed' immediately on attempt 1, wipes body, logs structured stderr
    mode = 'permanent';
    await expect(
      service.enqueueSystemEmail({
        to: 'user3@example.com',
        subject: 'Reset your password',
        text: 'Reset link secret_3',
        html: '<p>secret_3</p>',
      }),
    ).resolves.toBeUndefined();

    const thirdRow = rows.get('00000000-0000-4000-8000-000000000003');
    expect(thirdRow).toMatchObject({
      status: 'failed',
      attempts: 1,
      text_body: null,
      html_body: null,
    });
    expect(thirdRow?.last_error).not.toContain(secretApiKey);
    expect(stderrSpy).toHaveBeenCalledTimes(1);
    const stderrOutput = String(stderrSpy.mock.calls[0]?.[0]);
    expect(stderrOutput).not.toContain('secret_3');
    expect(stderrOutput).not.toContain(secretApiKey);
    expect(JSON.parse(stderrOutput)).toEqual({
      level: 'error',
      event: 'email.send_failed',
      emailId: '00000000-0000-4000-8000-000000000003',
      attempts: 1,
      permanent: true,
    });
  });

  it('bounds oversized upstream error streams (MAX_PROVIDER_ERROR_RESPONSE_BYTES) and redacts SMTP/webhook secrets + NUL bytes', async () => {
    expect(MAX_PROVIDER_ERROR_RESPONSE_BYTES).toBe(262_144);

    const chunkBytes = Buffer.alloc(100_000, 'X');
    chunkBytes.write('ERR_START_\0_re_stream_key_', 0, 'utf8');

    const makeHugeStream = (): {
      stream: ReadableStream<Uint8Array>;
      getState: () => { chunksPulled: number; cancelled: boolean };
    } => {
      let chunksPulled = 0;
      let cancelled = false;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksPulled += 1;
          if (chunksPulled > 100) {
            controller.close();
            return;
          }
          controller.enqueue(new Uint8Array(chunkBytes));
        },
        cancel() {
          cancelled = true;
        },
      });
      return {
        stream,
        getState: () => ({ chunksPulled, cancelled }),
      };
    };

    const unadvertisedHuge = makeHugeStream();
    const advertisedHuge = makeHugeStream();

    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(unadvertisedHuge.stream, { status: 502 }))
      .mockResolvedValueOnce(
        new Response(advertisedHuge.stream, {
          status: 400,
          headers: { 'Content-Length': '524288000' },
        }),
      );

    const resendProvider = createResendEmailProvider({ apiKey: 're_stream_key' });
    await expect(
      resendProvider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        subject: 'Huge error stream',
        text: 'Body',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      const deliveryErr = err as EmailDeliveryError;
      expect(deliveryErr.permanent).toBe(false);
      expect(deliveryErr.statusCode).toBe(502);
      expect(deliveryErr.message).not.toContain('re_stream_key');
      expect(deliveryErr.message).not.toContain('\0');
      expect(deliveryErr.message).toContain('[REDACTED]');
      expect(deliveryErr.message.length).toBeLessThan(600);
      return true;
    });

    expect(unadvertisedHuge.getState().cancelled).toBe(true);
    expect(unadvertisedHuge.getState().chunksPulled).toBeLessThanOrEqual(4);

    // Advertised 500MB Content-Length cancels after reading only a small preview
    const secretHookUrl = 'https://hooks.example.com/secret-token-xyz';
    const webhookProvider = createWebhookEmailProvider({ webhookUrl: secretHookUrl });
    await expect(
      webhookProvider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        subject: 'Huge content-length error',
        text: 'Body',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      const deliveryErr = err as EmailDeliveryError;
      expect(deliveryErr.permanent).toBe(true);
      expect(deliveryErr.statusCode).toBe(400);
      expect(deliveryErr.message.length).toBeLessThan(600);
      return true;
    });
    expect(advertisedHuge.getState().cancelled).toBe(true);
    expect(advertisedHuge.getState().chunksPulled).toBeLessThanOrEqual(2);

    // SMTP password redaction on EAUTH error
    vi.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail: vi.fn().mockRejectedValue(
        Object.assign(new Error('Auth failed with password smtp_super_secret_pw'), {
          code: 'EAUTH',
        }),
      ),
    } as unknown as ReturnType<typeof nodemailer.createTransport>);

    const smtpProvider = createSmtpEmailProvider({
      host: 'smtp.example.com',
      port: 587,
      secure: false,
      user: 'mailer',
      pass: 'smtp_super_secret_pw',
    });

    await expect(
      smtpProvider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        subject: 'SMTP Redaction',
        text: 'Body',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      const deliveryErr = err as EmailDeliveryError;
      expect(deliveryErr.permanent).toBe(true);
      expect(deliveryErr.message).not.toContain('smtp_super_secret_pw');
      expect(deliveryErr.message).toContain('[REDACTED]');
      return true;
    });
  });

  it('rejects NUL bytes in payload validation and enforces field-scoped + multi-rule policies on sendEmail', async () => {
    for (const badPayload of [
      { to: 'alex\0@example.com', subject: 'Hi', text: 'Body' },
      { to: 'alex@example.com', subject: 'Hi\0There', text: 'Body' },
      { to: 'alex@example.com', subject: 'Hi', text: 'Body\0Null' },
      { to: 'alex@example.com', subject: 'Hi', html: '<p>\0</p>' },
    ]) {
      expectSyncAppError(() => validateSendEmailPayload(badPayload), {
        code: 'VALIDATION_ERROR',
      });
    }

    let checkMatched = true;
    const { dbClient } = createMockDbClient((compiled) => {
      if (compiled.sql.includes('INSERT INTO')) {
        return {
          rows: [
            {
              __baas_ctid: '(0,1)',
              id: '8f14e45f-ceea-467f-a8f8-17b5b43c90e1',
              status: 'pending',
              to_address: asRequiredStringParam(compiled.parameters[0]),
              subject: asRequiredStringParam(compiled.parameters[1]),
              created_at: new Date('2026-11-30T22:15:00.000Z'),
            },
          ],
        };
      }
      if (compiled.sql.includes('SELECT 1 AS matched')) {
        return { rows: checkMatched ? [{ matched: 1 }] : [] };
      }
      return { rows: [] };
    });

    // 1. Policy with columns: ['to_address'] rejects missing 'subject' writability
    const partialFieldGate: AccessGate = {
      authorizeTableAction: () =>
        Promise.resolve({
          allowed: true,
          allowedFields: new Set(['to_address']),
          rowFilter: null,
          checkFilter: null,
          rules: [
            { columns: new Set(['to_address']), rowFilter: null, checkFilter: null },
          ],
        }),
      authorizeSystemAction: () => Promise.resolve(false),
    };

    const partialService = createEmailService({
      dbClient,
      config: {
        databaseSchema: 'public',
        enableSystemTables: true,
        emailTransport: 'log',
        emailFrom: 'noreply@example.com',
      },
      accessGate: partialFieldGate,
      getSchemaRegistry: () => createTestSchemaRegistry(),
      providerRegistry: createEmailProviderRegistry([createLogEmailProvider()]),
    });

    await expect(
      partialService.sendEmail(memberActor, {
        to: 'alex@example.com',
        subject: 'Hello',
        text: 'Plain text',
      }),
    ).rejects.toMatchObject({
      name: 'AppError',
      code: 'VALIDATION_ERROR',
      details: { table: 'system_emails', field: 'subject' },
    });

    // 2. Multi-rule policy: Rule 1 allows plain text to @external.example; Rule 2 allows * (HTML) only to @internal.example
    const multiRuleGate: AccessGate = {
      authorizeTableAction: () =>
        Promise.resolve({
          allowed: true,
          allowedFields: '*',
          rowFilter: null,
          checkFilter: null,
          rules: [
            {
              columns: new Set(['to_address', 'subject', 'text_body']),
              rowFilter: null,
              checkFilter: {
                kind: 'comparison',
                field: 'to_address',
                operator: '_endsWith',
                value: '@external.example',
              },
            },
            {
              columns: '*',
              rowFilter: null,
              checkFilter: {
                kind: 'comparison',
                field: 'to_address',
                operator: '_endsWith',
                value: '@internal.example',
              },
            },
          ],
        }),
      authorizeSystemAction: () => Promise.resolve(false),
    };

    const multiRuleService = createEmailService({
      dbClient,
      config: {
        databaseSchema: 'public',
        enableSystemTables: true,
        emailTransport: 'log',
        emailFrom: 'noreply@example.com',
      },
      accessGate: multiRuleGate,
      getSchemaRegistry: () => createTestSchemaRegistry(),
      providerRegistry: createEmailProviderRegistry([createLogEmailProvider()]),
    });

    checkMatched = false;
    await expect(
      multiRuleService.sendEmail(memberActor, {
        to: 'bob@external.example',
        subject: 'HTML disallowed on external rule',
        html: '<b>Rich HTML</b>',
      }),
    ).rejects.toMatchObject({
      name: 'AppError',
      code: 'FORBIDDEN',
    });

    checkMatched = true;
    await expect(
      multiRuleService.sendEmail(memberActor, {
        to: 'alice@internal.example',
        subject: 'HTML allowed on internal rule',
        html: '<b>Rich HTML</b>',
      }),
    ).resolves.toMatchObject({
      status: 'pending',
      to_address: 'alice@internal.example',
    });
  });

  it('coalesces wakes under 50-email concurrent bursts + saturation arrivals without exceeding concurrency or waiting for pollIntervalMs', async () => {
    interface QueuedRow {
      id: string;
      status: string;
      to_address: string;
      subject: string;
      text_body: string | null;
      html_body: string | null;
      attempts: number;
    }

    const rows = new Map<string, QueuedRow>();
    let seq = 0;

    const { dbClient } = createMockDbClient((compiled) => {
      if (compiled.sql.includes('INSERT INTO')) {
        seq += 1;
        const id = `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
        const toAddress = asRequiredStringParam(compiled.parameters[0]);
        const subject = asRequiredStringParam(compiled.parameters[1]);
        rows.set(id, {
          id,
          status: 'pending',
          to_address: toAddress,
          subject,
          text_body: asNullableStringParam(compiled.parameters[2]),
          html_body: asNullableStringParam(compiled.parameters[3]),
          attempts: 0,
        });
        return {
          rows: [
            {
              __baas_ctid: `(0,${seq})`,
              id,
              status: 'pending',
              to_address: toAddress,
              subject,
              created_at: new Date(),
            },
          ],
        };
      }

      if (compiled.sql.includes('WITH due AS')) {
        const limit = Number(compiled.parameters[1] ?? 5);
        const pending = Array.from(rows.values())
          .filter((r) => r.status === 'pending')
          .slice(0, limit);
        for (const item of pending) {
          item.status = 'sending';
        }
        return { rows: pending.map((r) => ({ ...r })) };
      }

      if (compiled.sql.includes("SET status = 'sent'")) {
        const id = asRequiredStringParam(compiled.parameters[1]);
        const item = rows.get(id);
        if (item) {
          item.status = 'sent';
          item.text_body = null;
          item.html_body = null;
        }
        return { rows: [] };
      }

      return { rows: [] };
    });

    let activeDeliveries = 0;
    let peakDeliveries = 0;
    const slowProvider: EmailProvider = {
      name: 'burst',
      async send(): Promise<void> {
        activeDeliveries += 1;
        if (activeDeliveries > peakDeliveries) {
          peakDeliveries = activeDeliveries;
        }
        await new Promise((resolve) => setTimeout(resolve, 8));
        activeDeliveries -= 1;
      },
    };

    const allowGate: AccessGate = {
      authorizeTableAction: () =>
        Promise.resolve({
          allowed: true,
          allowedFields: '*',
          rowFilter: null,
          checkFilter: null,
        }),
      authorizeSystemAction: () => Promise.resolve(true),
    };

    // Set pollIntervalMs to 60s so setInterval NEVER fires during this test!
    const service = createEmailService({
      dbClient,
      config: {
        databaseSchema: 'public',
        enableSystemTables: true,
        emailTransport: 'burst',
        emailFrom: 'noreply@example.com',
      },
      accessGate: allowGate,
      getSchemaRegistry: () => createTestSchemaRegistry(),
      providerRegistry: createEmailProviderRegistry([slowProvider]),
      concurrency: 5,
      pollIntervalMs: 60_000,
    });

    service.start();
    try {
      // Stagger 25 immediate + 25 mid-saturation sends AND interleave processDueEmailsOnce
      const firstWave = Array.from({ length: 25 }, (_, i) =>
        service.sendEmail(adminActor, {
          to: `burst-${i}@example.com`,
          subject: `Burst ${i}`,
          text: `Body ${i}`,
        }),
      );
      await Promise.all(firstWave);

      const midWavePromise = Promise.all([
        service.processDueEmailsOnce(),
        ...Array.from({ length: 25 }, (_, i) =>
          service.sendEmail(adminActor, {
            to: `burst-${i + 25}@example.com`,
            subject: `Burst ${i + 25}`,
            text: `Body ${i + 25}`,
          }),
        ),
      ]);
      await midWavePromise;

      const deadline = Date.now() + 2_000;
      while (Array.from(rows.values()).some((r) => r.status !== 'sent')) {
        if (Date.now() > deadline) {
          throw new Error('Timed out waiting for 50-email burst to drain via wake()');
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      expect(rows.size).toBe(50);
      expect(peakDeliveries).toBeLessThanOrEqual(5);
      expect(peakDeliveries).toBeGreaterThanOrEqual(2);
    } finally {
      await service.stop();
    }
  });
});

function createMockDbClient(
  handler?: (compiled: CompiledQuery) => QueryResult<Record<string, unknown>>,
): { dbClient: DatabaseClient; queries: CompiledQuery[] } {
  const queries: CompiledQuery[] = [];

  const connection: DatabaseConnection = {
    executeQuery<R>(compiledQuery: CompiledQuery): Promise<QueryResult<R>> {
      queries.push(compiledQuery);
      if (handler) {
        return Promise.resolve(handler(compiledQuery) as unknown as QueryResult<R>);
      }
      return Promise.resolve({ rows: [] });
    },
    streamQuery(): AsyncIterableIterator<never> {
      throw new Error('Streaming not used in mock DB');
    },
  };

  const driver: Driver = {
    async init() {},
    acquireConnection(): Promise<DatabaseConnection> {
      return Promise.resolve(connection);
    },
    async beginTransaction() {},
    async commitTransaction() {},
    async rollbackTransaction() {},
    async releaseConnection() {},
    async destroy() {},
  };

  const db = new Kysely<DynamicDatabase>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (k) => new PostgresIntrospector(k),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });

  const dbClient: DatabaseClient = {
    pool: new pg.Pool({ max: 0 }),
    db,
    queryTimeoutMs: 5_000,
    ping: () => Promise.resolve(true),
    withTimeout: <T>(fn: (trx: Transaction<DynamicDatabase>) => Promise<T>): Promise<T> =>
      db.transaction().execute((trx) => fn(trx)),
    ensureSystemTableCreateRights: () => Promise.resolve(),
    close: () => db.destroy(),
  };

  return { dbClient, queries };
}

function expectSyncAppError(
  fn: () => unknown,
  expected: {
    code: AppError['code'];
    message?: string;
    details?: Record<string, unknown>;
  },
): void {
  let caught: unknown;
  try {
    fn();
  } catch (err: unknown) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(AppError);
  expect(caught).toMatchObject(expected);
}

function asRequiredStringParam(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNullableStringParam(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function createTestSchemaRegistry(): SchemaRegistry {
  const makeCol = (
    name: string,
    overrides: Partial<ColumnSchema> = {},
  ): ColumnSchema => ({
    name,
    dataType: 'text',
    udtName: 'text',
    jsonType: 'string',
    isNullable: false,
    hasDefault: false,
    isPrimaryKey: false,
    isEnum: false,
    isLargeInteger: false,
    ...overrides,
  });

  const columns = new Map<string, ColumnSchema>([
    [
      'id',
      makeCol('id', {
        dataType: 'uuid',
        udtName: 'uuid',
        isPrimaryKey: true,
        hasDefault: true,
      }),
    ],
    ['status', makeCol('status', { hasDefault: true })],
    ['to_address', makeCol('to_address')],
    ['subject', makeCol('subject')],
    ['text_body', makeCol('text_body', { isNullable: true })],
    ['html_body', makeCol('html_body', { isNullable: true })],
    [
      'sent_by_user_id',
      makeCol('sent_by_user_id', { dataType: 'uuid', udtName: 'uuid', isNullable: true }),
    ],
    [
      'attempts',
      makeCol('attempts', {
        dataType: 'integer',
        udtName: 'int4',
        jsonType: 'integer',
        hasDefault: true,
      }),
    ],
    [
      'next_run_at',
      makeCol('next_run_at', {
        dataType: 'timestamp with time zone',
        udtName: 'timestamptz',
        hasDefault: true,
      }),
    ],
    [
      'locked_at',
      makeCol('locked_at', {
        dataType: 'timestamp with time zone',
        udtName: 'timestamptz',
        isNullable: true,
      }),
    ],
    ['last_error', makeCol('last_error', { isNullable: true })],
    [
      'sent_at',
      makeCol('sent_at', {
        dataType: 'timestamp with time zone',
        udtName: 'timestamptz',
        isNullable: true,
      }),
    ],
    [
      'created_at',
      makeCol('created_at', {
        dataType: 'timestamp with time zone',
        udtName: 'timestamptz',
        hasDefault: true,
      }),
    ],
  ]);

  const emailTable: TableSchema = {
    name: 'system_emails',
    schemaName: 'public',
    routePath: '/system/emails',
    routeSlug: 'emails',
    isSystem: true,
    isView: false,
    isInternal: false,
    primaryKey: ['id'],
    columns,
    foreignKeys: [],
    relations: new Map(),
  };

  return {
    schemaName: 'public',
    tables: new Map([['system_emails', emailTable]]),
    userRouteMap: new Map(),
    systemRouteMap: new Map([['emails', emailTable]]),
    warnings: [],
    refreshedAt: '2026-11-30T00:00:00.000Z',
  };
}
