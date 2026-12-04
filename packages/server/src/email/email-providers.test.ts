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
import { verifySignedWebhookSignature } from '../triggers/webhook-signer.js';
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
  createMailgunEmailProvider,
  createPostmarkEmailProvider,
  createResendEmailProvider,
  createSendGridEmailProvider,
  createSesEmailProvider,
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

  it('registers all eight built-in providers in createDefaultEmailProviderRegistry', () => {
    const registry = createDefaultEmailProviderRegistry({
      smtpPort: 587,
      smtpSecure: false,
    });

    expect(registry.list()).toEqual([
      'log',
      'resend',
      'postmark',
      'sendgrid',
      'mailgun',
      'ses',
      'smtp',
      'webhook',
    ]);
    expect(registry.get('log')?.name).toBe('log');
    expect(registry.get('resend')?.name).toBe('resend');
    expect(registry.get('postmark')?.name).toBe('postmark');
    expect(registry.get('sendgrid')?.name).toBe('sendgrid');
    expect(registry.get('mailgun')?.name).toBe('mailgun');
    expect(registry.get('ses')?.name).toBe('ses');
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

  it('POSTs expected payload and Bearer Authorization header on 200 success and captures providerMessageId', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ id: 're_msg_123' }), { status: 200 }),
      );

    const provider = createResendEmailProvider({
      apiKey: '  re_live_secret_key  ',
      baseUrl: 'https://api.resend.example///',
    });

    const result = await provider.send({
      from: 'billing@example.com',
      to: 'alex@example.com',
      subject: 'Your receipt is ready',
      text: 'Thanks for your order!',
      html: '<p>Thanks for your order!</p>',
    });

    expect(result).toEqual({ providerMessageId: 're_msg_123' });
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

  it('sends Idempotency-Key header, cc/bcc/reply_to, hosted template variables, and base64 attachments', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ id: 're_msg_456' }), { status: 200 }),
      );

    const provider = createResendEmailProvider({
      apiKey: 're_live_key',
      baseUrl: 'https://api.resend.example',
    });

    const result = await provider.send({
      from: 'Acme <billing@example.com>',
      to: ['alex@example.com', 'sam@example.com'],
      cc: ['finance@example.com'],
      bcc: ['audit@example.com'],
      replyTo: 'support@example.com',
      subject: 'Invoice #42',
      templateId: 'tpl_invoice_v2',
      templateData: { invoiceNumber: 42, total: '$19.00' },
      attachments: [
        {
          filename: 'invoice-42.pdf',
          contentType: 'application/pdf',
          content: Buffer.from('PDF-BINARY-DATA', 'utf8'),
        },
      ],
      idempotencyKey: 'inv-42-attempt-1',
    });

    expect(result).toEqual({ providerMessageId: 're_msg_456' });
    const [, requestInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(requestInit.headers).toEqual({
      Authorization: 'Bearer re_live_key',
      'Content-Type': 'application/json',
      'Idempotency-Key': 'inv-42-attempt-1',
    });
    expect(JSON.parse(requestInit.body as string)).toEqual({
      from: 'Acme <billing@example.com>',
      to: ['alex@example.com', 'sam@example.com'],
      cc: ['finance@example.com'],
      bcc: ['audit@example.com'],
      reply_to: 'support@example.com',
      subject: 'Invoice #42',
      template: {
        id: 'tpl_invoice_v2',
        variables: { invoiceNumber: 42, total: '$19.00' },
      },
      attachments: [
        {
          filename: 'invoice-42.pdf',
          content: Buffer.from('PDF-BINARY-DATA', 'utf8').toString('base64'),
          content_type: 'application/pdf',
        },
      ],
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

describe('createPostmarkEmailProvider', () => {
  it('throws a permanent EmailDeliveryError when apiKey is missing or blank', async () => {
    const provider = createPostmarkEmailProvider({ apiKey: '  ' });

    await expect(
      provider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        subject: 'Hello',
        text: 'Body',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      expect((err as EmailDeliveryError).permanent).toBe(true);
      expect((err as EmailDeliveryError).message).toContain('EMAIL_API_KEY');
      return true;
    });
  });

  it('sends standard /email payload with X-Postmark-Server-Token, MessageStream, Cc/Bcc/ReplyTo, Attachments, and returns MessageID', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ MessageID: 'pm-msg-001' }), { status: 200 }),
      );

    const provider = createPostmarkEmailProvider({
      apiKey: '  pm_server_token_123  ',
      messageStream: ' outbound ',
      baseUrl: 'https://api.postmark.example///',
    });

    const result = await provider.send({
      from: 'Acme <billing@example.com>',
      to: ['alex@example.com', 'sam@example.com'],
      cc: ['finance@example.com'],
      bcc: ['audit@example.com', 'legal@example.com'],
      replyTo: 'support@example.com',
      subject: 'Monthly Invoice',
      text: 'Plain invoice',
      html: '<p>HTML invoice</p>',
      attachments: [
        {
          filename: 'invoice.pdf',
          contentType: 'application/pdf',
          content: Buffer.from('PDF-BYTES', 'utf8'),
        },
      ],
    });

    expect(result).toEqual({ providerMessageId: 'pm-msg-001' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.postmark.example/email');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Postmark-Server-Token': 'pm_server_token_123',
    });
    expect(JSON.parse(init.body as string)).toEqual({
      From: 'Acme <billing@example.com>',
      To: 'alex@example.com, sam@example.com',
      Cc: 'finance@example.com',
      Bcc: 'audit@example.com, legal@example.com',
      ReplyTo: 'support@example.com',
      MessageStream: 'outbound',
      Subject: 'Monthly Invoice',
      TextBody: 'Plain invoice',
      HtmlBody: '<p>HTML invoice</p>',
      Attachments: [
        {
          Name: 'invoice.pdf',
          Content: Buffer.from('PDF-BYTES', 'utf8').toString('base64'),
          ContentType: 'application/pdf',
        },
      ],
    });
  });

  it('POSTs /email/withTemplate for both numeric TemplateId and string TemplateAlias', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ MessageID: 'pm-tpl-num' }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ MessageID: 'pm-tpl-alias' }), { status: 200 }),
      );

    const provider = createPostmarkEmailProvider({
      apiKey: 'pm_token',
      baseUrl: 'https://api.postmark.example',
    });

    const numRes = await provider.send({
      from: 'noreply@example.com',
      to: 'alex@example.com',
      templateId: '42910',
      templateData: { name: 'Alex' },
    });
    expect(numRes).toEqual({ providerMessageId: 'pm-tpl-num' });

    const [numUrl, numInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(numUrl).toBe('https://api.postmark.example/email/withTemplate');
    expect(JSON.parse(numInit.body as string)).toEqual({
      From: 'noreply@example.com',
      To: 'alex@example.com',
      TemplateId: 42910,
      TemplateModel: { name: 'Alex' },
    });

    const aliasRes = await provider.send({
      from: 'noreply@example.com',
      to: 'alex@example.com',
      templateId: 'welcome-email-v2',
    });
    expect(aliasRes).toEqual({ providerMessageId: 'pm-tpl-alias' });

    const [aliasUrl, aliasInit] = fetchSpy.mock.calls[1] as [string, RequestInit];
    expect(aliasUrl).toBe('https://api.postmark.example/email/withTemplate');
    expect(JSON.parse(aliasInit.body as string)).toEqual({
      From: 'noreply@example.com',
      To: 'alex@example.com',
      TemplateAlias: 'welcome-email-v2',
      TemplateModel: {},
    });
  });

  it('classifies permanent 422, transient 429 & 503, and redacts server token', async () => {
    const secretToken = 'pm_secret_token_xyz';
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ Message: `Bad token ${secretToken} for recipient` }),
          { status: 422 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ Message: 'Rate limited' }), { status: 429 }),
      )
      .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }));

    const provider = createPostmarkEmailProvider({ apiKey: secretToken });

    await expect(
      provider.send({
        from: 'noreply@example.com',
        to: 'bad@example.com',
        subject: 'Hi',
        text: 'Body',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      const deliveryErr = err as EmailDeliveryError;
      expect(deliveryErr.permanent).toBe(true);
      expect(deliveryErr.statusCode).toBe(422);
      expect(deliveryErr.message).not.toContain(secretToken);
      expect(deliveryErr.message).toContain('[REDACTED]');
      return true;
    });

    for (const status of [429, 503]) {
      await expect(
        provider.send({
          from: 'noreply@example.com',
          to: 'alex@example.com',
          subject: 'Hi',
          text: 'Body',
        }),
      ).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(EmailDeliveryError);
        const deliveryErr = err as EmailDeliveryError;
        expect(deliveryErr.permanent).toBe(false);
        expect(deliveryErr.statusCode).toBe(status);
        return true;
      });
    }
  });
});

describe('createSendGridEmailProvider', () => {
  it('throws a permanent EmailDeliveryError when apiKey is missing or blank', async () => {
    const provider = createSendGridEmailProvider({ apiKey: '' });

    await expect(
      provider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        subject: 'Hello',
        text: 'Body',
      }),
    ).rejects.toMatchObject({
      name: 'EmailDeliveryError',
      permanent: true,
    });
  });

  it('POSTs /v3/mail/send with parsed Display Name addresses, cc/bcc/reply_to, attachments, and X-Message-Id capture', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, {
        status: 202,
        headers: { 'X-Message-Id': 'sg_msg_789' },
      }),
    );

    const provider = createSendGridEmailProvider({
      apiKey: 'SG.live_secret_key',
      baseUrl: 'https://api.sendgrid.example/',
    });

    const result = await provider.send({
      from: '"Acme Support" <support@example.com>',
      to: ['alex@example.com', 'sam@example.com'],
      cc: ['cc@example.com'],
      bcc: ['bcc@example.com'],
      replyTo: 'Help Desk <help@example.com>',
      subject: 'Order Shipped',
      text: 'Your order shipped.',
      html: '<p>Your order shipped.</p>',
      attachments: [
        {
          filename: 'label.txt',
          contentType: 'text/plain',
          content: Buffer.from('TRACK-123', 'utf8'),
        },
      ],
    });

    expect(result).toEqual({ providerMessageId: 'sg_msg_789' });
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.sendgrid.example/v3/mail/send');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Authorization: 'Bearer SG.live_secret_key',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(init.body as string)).toEqual({
      personalizations: [
        {
          to: [{ email: 'alex@example.com' }, { email: 'sam@example.com' }],
          cc: [{ email: 'cc@example.com' }],
          bcc: [{ email: 'bcc@example.com' }],
        },
      ],
      from: { name: 'Acme Support', email: 'support@example.com' },
      reply_to: { name: 'Help Desk', email: 'help@example.com' },
      subject: 'Order Shipped',
      content: [
        { type: 'text/plain', value: 'Your order shipped.' },
        { type: 'text/html', value: '<p>Your order shipped.</p>' },
      ],
      attachments: [
        {
          filename: 'label.txt',
          type: 'text/plain',
          content: Buffer.from('TRACK-123', 'utf8').toString('base64'),
          disposition: 'attachment',
        },
      ],
    });
  });

  it('sends template_id with dynamic_template_data and plain email from without content array', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, {
        status: 202,
        headers: { 'x-message-id': 'sg_tpl_001' },
      }),
    );

    const provider = createSendGridEmailProvider({
      apiKey: 'SG.key',
      baseUrl: 'https://api.sendgrid.example',
    });

    const result = await provider.send({
      from: 'noreply@example.com',
      to: 'alex@example.com',
      templateId: 'd-abcdef123456',
      templateData: { url: 'https://app.example.com/verify?t=1' },
    });

    expect(result).toEqual({ providerMessageId: 'sg_tpl_001' });
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      personalizations: [
        {
          to: [{ email: 'alex@example.com' }],
          dynamic_template_data: { url: 'https://app.example.com/verify?t=1' },
        },
      ],
      from: { email: 'noreply@example.com' },
      template_id: 'd-abcdef123456',
    });
  });

  it('classifies permanent vs transient errors and redacts API key from SendGrid errors array', async () => {
    const apiKey = 'SG.ultra_secret_sendgrid_key';
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            errors: [{ message: `Permission denied for key ${apiKey}` }],
          }),
          { status: 401 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ errors: [{ message: 'Too many requests' }] }), {
          status: 429,
        }),
      )
      .mockResolvedValueOnce(new Response('Upstream unavailable', { status: 503 }));

    const provider = createSendGridEmailProvider({ apiKey });

    await expect(
      provider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        subject: 'Hi',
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

    for (const status of [429, 503]) {
      await expect(
        provider.send({
          from: 'noreply@example.com',
          to: 'alex@example.com',
          subject: 'Hi',
          text: 'Body',
        }),
      ).rejects.toSatisfy((err: unknown) => {
        expect(err).toBeInstanceOf(EmailDeliveryError);
        const deliveryErr = err as EmailDeliveryError;
        expect(deliveryErr.permanent).toBe(false);
        expect(deliveryErr.statusCode).toBe(status);
        return true;
      });
    }
  });
});

describe('createMailgunEmailProvider', () => {
  it('throws permanent EmailDeliveryError when apiKey or MAILGUN_DOMAIN is missing', async () => {
    const missingKey = createMailgunEmailProvider({ domain: 'mg.example.com' });
    await expect(
      missingKey.send({
        from: 'noreply@mg.example.com',
        to: 'alex@example.com',
        subject: 'Hi',
        text: 'Body',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      expect((err as EmailDeliveryError).permanent).toBe(true);
      expect((err as EmailDeliveryError).message).toContain('EMAIL_API_KEY');
      return true;
    });

    const missingDomain = createMailgunEmailProvider({
      apiKey: 'key-123',
      domain: '   ',
    });
    await expect(
      missingDomain.send({
        from: 'noreply@mg.example.com',
        to: 'alex@example.com',
        subject: 'Hi',
        text: 'Body',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      expect((err as EmailDeliveryError).permanent).toBe(true);
      expect((err as EmailDeliveryError).message).toContain('MAILGUN_DOMAIN');
      return true;
    });
  });

  it('sends FormData with Basic auth to US and EU endpoints, Reply-To, template variables, attachment Blob, and captures id', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: '<mg-us-1@mg.example.com>' }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: '<mg-eu-2@eu.example.com>' }), {
          status: 200,
        }),
      );

    const apiKey = 'key-mailgun-secret';
    const expectedBasic = Buffer.from(`api:${apiKey}`, 'utf8').toString('base64');

    const usProvider = createMailgunEmailProvider({
      apiKey,
      domain: 'mg.example.com',
      region: 'us',
    });

    const usResult = await usProvider.send({
      from: 'Acme <noreply@mg.example.com>',
      to: ['alex@example.com', 'sam@example.com'],
      cc: ['cc@example.com'],
      bcc: ['bcc@example.com'],
      replyTo: 'reply@example.com',
      subject: 'Welcome',
      text: 'Hello plain',
      html: '<p>Hello html</p>',
      attachments: [
        {
          filename: 'notes.txt',
          contentType: 'text/plain',
          content: Buffer.from('ATTACHMENT-BODY', 'utf8'),
        },
      ],
    });

    expect(usResult).toEqual({ providerMessageId: '<mg-us-1@mg.example.com>' });
    const [usUrl, usInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(usUrl).toBe('https://api.mailgun.net/v3/mg.example.com/messages');
    expect(usInit.method).toBe('POST');
    expect(usInit.headers).toEqual({
      Authorization: `Basic ${expectedBasic}`,
    });
    expect(usInit.body).toBeInstanceOf(FormData);
    const usForm = usInit.body as FormData;
    expect(usForm.get('from')).toBe('Acme <noreply@mg.example.com>');
    expect(usForm.getAll('to')).toEqual(['alex@example.com', 'sam@example.com']);
    expect(usForm.getAll('cc')).toEqual(['cc@example.com']);
    expect(usForm.getAll('bcc')).toEqual(['bcc@example.com']);
    expect(usForm.get('h:Reply-To')).toBe('reply@example.com');
    expect(usForm.get('subject')).toBe('Welcome');
    expect(usForm.get('text')).toBe('Hello plain');
    expect(usForm.get('html')).toBe('<p>Hello html</p>');
    const uploadedFile = usForm.get('attachment');
    expect(uploadedFile).toBeInstanceOf(File);
    if (!(uploadedFile instanceof File)) {
      throw new Error('Expected Mailgun attachment to be a File');
    }
    expect(uploadedFile.name).toBe('notes.txt');
    expect(uploadedFile.type).toBe('text/plain');
    expect(await uploadedFile.text()).toBe('ATTACHMENT-BODY');

    const euProvider = createMailgunEmailProvider({
      apiKey,
      domain: 'eu.example.com',
      region: 'eu',
    });

    const euResult = await euProvider.send({
      from: 'noreply@eu.example.com',
      to: 'alex@example.com',
      templateId: 'password-reset',
      templateData: { url: 'https://eu.example.com/reset' },
    });

    expect(euResult).toEqual({ providerMessageId: '<mg-eu-2@eu.example.com>' });
    const [euUrl, euInit] = fetchSpy.mock.calls[1] as [string, RequestInit];
    expect(euUrl).toBe('https://api.eu.mailgun.net/v3/eu.example.com/messages');
    const euForm = euInit.body as FormData;
    expect(euForm.get('template')).toBe('password-reset');
    expect(euForm.get('t:variables')).toBe(
      JSON.stringify({ url: 'https://eu.example.com/reset' }),
    );
    expect(euForm.get('h:X-Mailgun-Variables')).toBeNull();
    expect(euForm.get('text')).toBeNull();
  });

  it('redacts both raw API key and base64 Basic auth token on errors and classifies permanent vs transient', async () => {
    const apiKey = 'key-mg-super-secret-987';
    const basicToken = Buffer.from(`api:${apiKey}`, 'utf8').toString('base64');

    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: `Unauthorized raw=${apiKey} basic=${basicToken}`,
          }),
          { status: 401 },
        ),
      )
      .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }));

    const provider = createMailgunEmailProvider({
      apiKey,
      domain: 'mg.example.com',
    });

    await expect(
      provider.send({
        from: 'noreply@mg.example.com',
        to: 'alex@example.com',
        subject: 'Hi',
        text: 'Body',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      const deliveryErr = err as EmailDeliveryError;
      expect(deliveryErr.permanent).toBe(true);
      expect(deliveryErr.statusCode).toBe(401);
      expect(deliveryErr.message).not.toContain(apiKey);
      expect(deliveryErr.message).not.toContain(basicToken);
      expect(deliveryErr.message).toContain('[REDACTED]');
      return true;
    });

    await expect(
      provider.send({
        from: 'noreply@mg.example.com',
        to: 'alex@example.com',
        subject: 'Hi',
        text: 'Body',
      }),
    ).rejects.toMatchObject({
      name: 'EmailDeliveryError',
      permanent: false,
      statusCode: 503,
    });
  });
});

describe('createSesEmailProvider', () => {
  it('throws permanent EmailDeliveryError when region, accessKeyId, or secretAccessKey is missing', async () => {
    const cases = [
      createSesEmailProvider({ accessKeyId: 'AKIA1', secretAccessKey: 'sec1' }),
      createSesEmailProvider({ region: 'us-east-1', secretAccessKey: 'sec1' }),
      createSesEmailProvider({ region: 'us-east-1', accessKeyId: 'AKIA1' }),
    ];

    for (const provider of cases) {
      await expect(
        provider.send({
          from: 'noreply@example.com',
          to: 'alex@example.com',
          subject: 'Hi',
          text: 'Body',
        }),
      ).rejects.toMatchObject({
        name: 'EmailDeliveryError',
        permanent: true,
      });
    }
  });

  it('signs POST /v2/email/outbound-emails with AWS SigV4, sends Simple + Attachments + ConfigurationSetName, and captures MessageId', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ MessageId: 'ses-msg-0001' }), { status: 200 }),
      );

    const provider = createSesEmailProvider({
      region: 'us-west-2',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      configurationSet: 'transactional-events',
    });

    const result = await provider.send({
      from: 'Acme <noreply@example.com>',
      to: ['alex@example.com', 'sam@example.com'],
      cc: ['cc@example.com'],
      bcc: ['bcc@example.com'],
      replyTo: 'reply@example.com',
      subject: 'Your Statement',
      text: 'Statement attached',
      html: '<p>Statement attached</p>',
      attachments: [
        {
          filename: 'statement.pdf',
          contentType: 'application/pdf',
          content: Buffer.from('SES-PDF-DATA', 'utf8'),
        },
      ],
    });

    expect(result).toEqual({ providerMessageId: 'ses-msg-0001' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://email.us-west-2.amazonaws.com/v2/email/outbound-emails');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toContain(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/',
    );
    expect(headers.authorization).toContain('/us-west-2/ses/aws4_request');
    expect(headers['x-amz-date']).toMatch(/^\d{8}T\d{6}Z$/);
    expect(headers['x-amz-content-sha256']).toMatch(/^[0-9a-f]{64}$/);
    expect(headers['content-type']).toBe('application/json');

    expect(JSON.parse(init.body as string)).toEqual({
      FromEmailAddress: 'Acme <noreply@example.com>',
      Destination: {
        ToAddresses: ['alex@example.com', 'sam@example.com'],
        CcAddresses: ['cc@example.com'],
        BccAddresses: ['bcc@example.com'],
      },
      ReplyToAddresses: ['reply@example.com'],
      ConfigurationSetName: 'transactional-events',
      Content: {
        Simple: {
          Subject: { Data: 'Your Statement', Charset: 'UTF-8' },
          Body: {
            Text: { Data: 'Statement attached', Charset: 'UTF-8' },
            Html: { Data: '<p>Statement attached</p>', Charset: 'UTF-8' },
          },
          Attachments: [
            {
              FileName: 'statement.pdf',
              RawContent: Buffer.from('SES-PDF-DATA', 'utf8').toString('base64'),
              ContentType: 'application/pdf',
              ContentDisposition: 'ATTACHMENT',
            },
          ],
        },
      },
    });
  });

  it('sends Template content to custom endpoint and rejects combining templateId with attachments', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ MessageId: 'ses-tpl-999' }), { status: 200 }),
      );

    const provider = createSesEmailProvider({
      region: 'eu-central-1',
      accessKeyId: 'AKIA_TEST',
      secretAccessKey: 'secret_test_key',
      endpoint: 'http://localhost:4566///',
    });

    const res = await provider.send({
      from: 'noreply@example.com',
      to: 'alex@example.com',
      templateId: 'WelcomeTemplate',
      templateData: { firstName: 'Alex' },
    });

    expect(res).toEqual({ providerMessageId: 'ses-tpl-999' });
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:4566/v2/email/outbound-emails');
    expect(JSON.parse(init.body as string)).toEqual({
      FromEmailAddress: 'noreply@example.com',
      Destination: { ToAddresses: ['alex@example.com'] },
      Content: {
        Template: {
          TemplateName: 'WelcomeTemplate',
          TemplateData: JSON.stringify({ firstName: 'Alex' }),
        },
      },
    });

    await expect(
      provider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        templateId: 'WelcomeTemplate',
        attachments: [
          {
            filename: 'a.txt',
            contentType: 'text/plain',
            content: Buffer.from('hi', 'utf8'),
          },
        ],
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      const deliveryErr = err as EmailDeliveryError;
      expect(deliveryErr.permanent).toBe(true);
      expect(deliveryErr.message).toContain('do not support file attachments');
      return true;
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('redacts AWS access key ID and secret access key on SES errors and classifies transient vs permanent', async () => {
    const accessKeyId = 'AKIA_SECRET_ACCESS_ID';
    const secretAccessKey = 'wJalrXUtnFEMI/SECRET_KEY_VALUE_999';

    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: `Signature mismatch for ${accessKeyId} with ${secretAccessKey}`,
          }),
          { status: 403 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Throttling' }), { status: 429 }),
      );

    const provider = createSesEmailProvider({
      region: 'us-east-1',
      accessKeyId,
      secretAccessKey,
    });

    await expect(
      provider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        subject: 'Hi',
        text: 'Body',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      const deliveryErr = err as EmailDeliveryError;
      expect(deliveryErr.permanent).toBe(true);
      expect(deliveryErr.statusCode).toBe(403);
      expect(deliveryErr.message).not.toContain(accessKeyId);
      expect(deliveryErr.message).not.toContain(secretAccessKey);
      expect(deliveryErr.message).toContain('[REDACTED]');
      return true;
    });

    await expect(
      provider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        subject: 'Hi',
        text: 'Body',
      }),
    ).rejects.toMatchObject({
      name: 'EmailDeliveryError',
      permanent: false,
      statusCode: 429,
    });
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

    const emptyRes = await provider.send({
      from: 'noreply@example.com',
      to: 'alex@example.com',
      subject: 'Test',
      text: 'Hello webhook',
    });
    expect(emptyRes).toEqual({});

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

  it('signs requests with webhookSecret (verifiable via verifySignedWebhookSignature), sends base64 attachments, parses id/messageId, and redacts secrets', async () => {
    const webhookSecret = 'whsec_email_signing_secret_42';
    const webhookUrl = 'https://hooks.example.com/secret-endpoint';
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'wh_msg_1' }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ messageId: 'wh_msg_2' }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(`Failed for ${webhookUrl} with ${webhookSecret}`, { status: 403 }),
      );

    const provider = createWebhookEmailProvider({
      webhookUrl,
      webhookSecret,
    });

    const res1 = await provider.send({
      emailId: 'email-uuid-123',
      from: 'Acme <noreply@example.com>',
      to: ['alex@example.com', 'sam@example.com'],
      cc: ['cc@example.com'],
      bcc: ['bcc@example.com'],
      replyTo: 'reply@example.com',
      subject: 'Signed Delivery',
      text: 'Hello signed webhook',
      templateId: 'tpl_1',
      templateData: { foo: 'bar' },
      idempotencyKey: 'idem-1',
      attachments: [
        {
          filename: 'doc.txt',
          contentType: 'text/plain',
          content: Buffer.from('DOC-BYTES', 'utf8'),
        },
      ],
    });
    expect(res1).toEqual({ providerMessageId: 'wh_msg_1' });

    const [, init1] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const rawBody1 = init1.body as string;
    const headers1 = init1.headers as Record<string, string>;
    expect(headers1['X-Freebase-Event-Id']).toBe('email-uuid-123');
    expect(headers1['X-Freebase-Event']).toBe('email.send');
    expect(headers1['X-Freebase-Signature']).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(
      verifySignedWebhookSignature({
        rawBody: rawBody1,
        signatureHeader: headers1['X-Freebase-Signature'] ?? '',
        signingSecret: webhookSecret,
      }),
    ).toBe(true);
    expect(
      verifySignedWebhookSignature({
        rawBody: `${rawBody1}tampered`,
        signatureHeader: headers1['X-Freebase-Signature'] ?? '',
        signingSecret: webhookSecret,
      }),
    ).toBe(false);

    expect(JSON.parse(rawBody1)).toEqual({
      from: 'Acme <noreply@example.com>',
      to: ['alex@example.com', 'sam@example.com'],
      cc: ['cc@example.com'],
      bcc: ['bcc@example.com'],
      replyTo: 'reply@example.com',
      subject: 'Signed Delivery',
      text: 'Hello signed webhook',
      templateId: 'tpl_1',
      templateData: { foo: 'bar' },
      idempotencyKey: 'idem-1',
      attachments: [
        {
          filename: 'doc.txt',
          contentType: 'text/plain',
          contentBase64: Buffer.from('DOC-BYTES', 'utf8').toString('base64'),
        },
      ],
    });

    // Second call verifies `messageId` fallback field
    const res2 = await provider.send({
      from: 'noreply@example.com',
      to: 'alex@example.com',
      subject: 'Second',
      text: 'Body',
    });
    expect(res2).toEqual({ providerMessageId: 'wh_msg_2' });

    // Third call verifies secret & URL redaction
    await expect(
      provider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        subject: 'Fail',
        text: 'Body',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      const deliveryErr = err as EmailDeliveryError;
      expect(deliveryErr.permanent).toBe(true);
      expect(deliveryErr.statusCode).toBe(403);
      expect(deliveryErr.message).not.toContain(webhookSecret);
      expect(deliveryErr.message).not.toContain(webhookUrl);
      expect(deliveryErr.message).toContain('[REDACTED]');
      return true;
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

  it('passes cc/bcc/replyTo/multi-to/attachments, returns providerMessageId from info.messageId, and permanently rejects templateId without body', async () => {
    const sendMailMock = vi.fn().mockResolvedValue({
      messageId: '  <smtp-msg-99@smtp.example.com>  ',
    });

    vi.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail: sendMailMock,
    } as unknown as ReturnType<typeof nodemailer.createTransport>);

    const smtpProvider = createSmtpEmailProvider({
      host: 'smtp.example.com',
      port: 587,
      secure: false,
    });

    const attachmentBuf = Buffer.from('REPORT-DATA', 'utf8');
    const result = await smtpProvider.send({
      from: 'Acme <noreply@example.com>',
      to: ['alex@example.com', 'sam@example.com'],
      cc: ['cc@example.com'],
      bcc: ['bcc@example.com'],
      replyTo: 'reply@example.com',
      subject: 'Quarterly Report',
      text: 'See attached',
      html: '<p>See attached</p>',
      attachments: [
        {
          filename: 'q4.csv',
          contentType: 'text/csv',
          content: attachmentBuf,
        },
      ],
    });

    expect(result).toEqual({ providerMessageId: '<smtp-msg-99@smtp.example.com>' });
    expect(sendMailMock).toHaveBeenCalledWith({
      from: 'Acme <noreply@example.com>',
      to: ['alex@example.com', 'sam@example.com'],
      cc: ['cc@example.com'],
      bcc: ['bcc@example.com'],
      replyTo: 'reply@example.com',
      subject: 'Quarterly Report',
      text: 'See attached',
      html: '<p>See attached</p>',
      attachments: [
        {
          filename: 'q4.csv',
          content: attachmentBuf,
          contentType: 'text/csv',
        },
      ],
    });

    await expect(
      smtpProvider.send({
        from: 'noreply@example.com',
        to: 'alex@example.com',
        templateId: 'hosted-tpl-1',
        templateData: { name: 'Alex' },
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      const deliveryErr = err as EmailDeliveryError;
      expect(deliveryErr.permanent).toBe(true);
      expect(deliveryErr.message).toContain('SMTP transport does not support hosted');
      return true;
    });
    expect(sendMailMock).toHaveBeenCalledTimes(1);
  });
});

describe('loadServerConfig email configuration', () => {
  const baseEnv = {
    DATABASE_URL: 'postgres://freebase:freebase@localhost:5432/freebase',
  };

  it('accepts all eight EMAIL_TRANSPORT values and defaults to log', () => {
    expect(loadServerConfig({ ...baseEnv }).emailTransport).toBe('log');
    expect(loadServerConfig({ ...baseEnv, EMAIL_TRANSPORT: '   ' }).emailTransport).toBe(
      'log',
    );
    expect(loadServerConfig({ ...baseEnv, EMAIL_TRANSPORT: 'SMTP' }).emailTransport).toBe(
      'smtp',
    );
    expect(
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: ' webhook ',
        EMAIL_WEBHOOK_SECRET: 'whsec_123',
      }),
    ).toMatchObject({
      emailTransport: 'webhook',
      emailWebhookSecret: 'whsec_123',
    });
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
    expect(
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'Postmark',
        EMAIL_API_KEY: 'pm_server_123',
        POSTMARK_MESSAGE_STREAM: 'transactional',
      }),
    ).toMatchObject({
      emailTransport: 'postmark',
      emailApiKey: 'pm_server_123',
      postmarkMessageStream: 'transactional',
    });
    expect(
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'SendGrid',
        EMAIL_API_KEY: 'SG.live_123',
      }),
    ).toMatchObject({
      emailTransport: 'sendgrid',
      emailApiKey: 'SG.live_123',
    });
    expect(
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'mailgun',
        EMAIL_API_KEY: 'key-mg-123',
        MAILGUN_DOMAIN: 'mg.example.com',
        MAILGUN_REGION: 'EU',
      }),
    ).toMatchObject({
      emailTransport: 'mailgun',
      emailApiKey: 'key-mg-123',
      mailgunDomain: 'mg.example.com',
      mailgunRegion: 'eu',
    });
    expect(
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'mailgun',
        EMAIL_API_KEY: 'key-mg-123',
        MAILGUN_DOMAIN: 'mg.example.com',
      }).mailgunRegion,
    ).toBe('us');
  });

  it('requires EMAIL_API_KEY for resend, postmark, sendgrid, and mailgun, plus MAILGUN_DOMAIN and valid MAILGUN_REGION', () => {
    for (const transport of ['resend', 'postmark', 'sendgrid', 'mailgun']) {
      expect(() =>
        loadServerConfig({
          ...baseEnv,
          EMAIL_TRANSPORT: transport,
        }),
      ).toThrow(`EMAIL_API_KEY is required when EMAIL_TRANSPORT is "${transport}"`);

      expect(() =>
        loadServerConfig({
          ...baseEnv,
          EMAIL_TRANSPORT: transport,
          EMAIL_API_KEY: '   ',
        }),
      ).toThrow(`EMAIL_API_KEY is required when EMAIL_TRANSPORT is "${transport}"`);
    }

    expect(() =>
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'mailgun',
        EMAIL_API_KEY: 'key-mg-123',
      }),
    ).toThrow('MAILGUN_DOMAIN is required when EMAIL_TRANSPORT is "mailgun"');

    expect(() =>
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'mailgun',
        EMAIL_API_KEY: 'key-mg-123',
        MAILGUN_DOMAIN: 'mg.example.com',
        MAILGUN_REGION: 'ap-south',
      }),
    ).toThrow('MAILGUN_REGION must be "us" or "eu"');
  });

  it('loads SES config with SES_REGION / AWS_REGION fallback, SES_ENDPOINT, SES_CONFIGURATION_SET, and required credential checks', () => {
    expect(
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'ses',
        SES_REGION: 'us-west-2',
        SES_ACCESS_KEY_ID: 'AKIA123',
        SES_SECRET_ACCESS_KEY: 'secret123',
        SES_ENDPOINT: 'http://localhost:4566///',
        SES_CONFIGURATION_SET: 'prod-email',
      }),
    ).toMatchObject({
      emailTransport: 'ses',
      sesRegion: 'us-west-2',
      sesAccessKeyId: 'AKIA123',
      sesSecretAccessKey: 'secret123',
      sesEndpoint: 'http://localhost:4566',
      sesConfigurationSet: 'prod-email',
    });

    // Falls back to AWS_REGION when SES_REGION is unset
    expect(
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'ses',
        AWS_REGION: 'eu-west-1',
        SES_ACCESS_KEY_ID: 'AKIA123',
        SES_SECRET_ACCESS_KEY: 'secret123',
      }).sesRegion,
    ).toBe('eu-west-1');

    expect(() =>
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'ses',
        SES_ACCESS_KEY_ID: 'AKIA123',
        SES_SECRET_ACCESS_KEY: 'secret123',
      }),
    ).toThrow('SES_REGION (or AWS_REGION) is required when EMAIL_TRANSPORT is "ses"');

    expect(() =>
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'ses',
        SES_REGION: 'us-east-1',
        SES_SECRET_ACCESS_KEY: 'secret123',
      }),
    ).toThrow('SES_ACCESS_KEY_ID is required when EMAIL_TRANSPORT is "ses"');

    expect(() =>
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'ses',
        SES_REGION: 'us-east-1',
        SES_ACCESS_KEY_ID: 'AKIA123',
      }),
    ).toThrow('SES_SECRET_ACCESS_KEY is required when EMAIL_TRANSPORT is "ses"');

    expect(() =>
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'ses',
        SES_REGION: 'us-east-1',
        SES_ACCESS_KEY_ID: 'AKIA123',
        SES_SECRET_ACCESS_KEY: 'secret123',
        SES_ENDPOINT: 'ftp://invalid.example.com',
      }),
    ).toThrow('SES_ENDPOINT must use http:// or https:// protocol');
  });

  it('loads branded auth email env vars and enforces boot-time {{url}} guard and single-line subject checks', () => {
    const cfg = loadServerConfig({
      ...baseEnv,
      EMAIL_PASSWORD_RESET_TEMPLATE_ID: 'tpl_reset',
      EMAIL_PASSWORD_RESET_SUBJECT: 'Reset your Acme password',
      EMAIL_PASSWORD_RESET_TEXT: 'Click {{url}} within {{expires_in_minutes}} minutes',
      EMAIL_PASSWORD_RESET_HTML: '<a href="{{url}}">Reset</a>',
      EMAIL_MAGIC_LINK_TEMPLATE_ID: 'tpl_magic',
      EMAIL_MAGIC_LINK_SUBJECT: 'Sign in to Acme',
      EMAIL_MAGIC_LINK_TEXT: 'Sign in: {{url}}',
      EMAIL_MAGIC_LINK_HTML: '<a href="{{url}}">Sign in</a>',
    });

    expect(cfg).toMatchObject({
      emailPasswordResetTemplateId: 'tpl_reset',
      emailPasswordResetSubject: 'Reset your Acme password',
      emailPasswordResetText: 'Click {{url}} within {{expires_in_minutes}} minutes',
      emailPasswordResetHtml: '<a href="{{url}}">Reset</a>',
      emailMagicLinkTemplateId: 'tpl_magic',
      emailMagicLinkSubject: 'Sign in to Acme',
      emailMagicLinkText: 'Sign in: {{url}}',
      emailMagicLinkHtml: '<a href="{{url}}">Sign in</a>',
    });

    for (const bodyVar of [
      'EMAIL_PASSWORD_RESET_TEXT',
      'EMAIL_PASSWORD_RESET_HTML',
      'EMAIL_MAGIC_LINK_TEXT',
      'EMAIL_MAGIC_LINK_HTML',
    ]) {
      expect(() =>
        loadServerConfig({
          ...baseEnv,
          [bodyVar]: 'Missing placeholder link here',
        }),
      ).toThrow(`${bodyVar} must include the "{{url}}" placeholder`);

      expect(() =>
        loadServerConfig({
          ...baseEnv,
          [bodyVar]: 'Has null \0 and {{url}}',
        }),
      ).toThrow(`${bodyVar} must not contain NUL characters`);
    }

    for (const subjectVar of [
      'EMAIL_PASSWORD_RESET_SUBJECT',
      'EMAIL_MAGIC_LINK_SUBJECT',
    ]) {
      expect(() =>
        loadServerConfig({
          ...baseEnv,
          [subjectVar]: 'Line 1\nBcc: evil@example.com',
        }),
      ).toThrow(`${subjectVar} must be a single line without newline characters`);

      expect(() =>
        loadServerConfig({
          ...baseEnv,
          [subjectVar]: 'Line 1\rLine 2',
        }),
      ).toThrow(`${subjectVar} must be a single line without newline characters`);
    }
  });

  it('rejects unsupported EMAIL_TRANSPORT values', () => {
    expect(() =>
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'carrier-pigeon',
      }),
    ).toThrow(
      'EMAIL_TRANSPORT must be "log", "resend", "postmark", "sendgrid", "mailgun", "ses", "smtp", or "webhook"',
    );
  });

  it('validates EMAIL_FROM, SES_REGION, MAILGUN_DOMAIN, EMAIL_WEBHOOK_URL, SMTP template guard, and control chars / lengths', () => {
    expect(loadServerConfig({ ...baseEnv, EMAIL_FROM: '   ' }).emailFrom).toBe(
      'noreply@localhost',
    );
    expect(
      loadServerConfig({
        ...baseEnv,
        EMAIL_FROM: '  Acme Team <noreply@example.com>  ',
      }).emailFrom,
    ).toBe('Acme Team <noreply@example.com>');
    expect(
      loadServerConfig({
        ...baseEnv,
        EMAIL_FROM: 'Dev Bot <noreply@localhost>',
      }).emailFrom,
    ).toBe('Dev Bot <noreply@localhost>');
    expect(
      loadServerConfig({
        ...baseEnv,
        SMTP_HOST: '  smtp.example.com  ',
        SMTP_USER: '  mailer  ',
        EMAIL_WEBHOOK_URL: '  https://hooks.example.com/send  ',
      }),
    ).toMatchObject({
      smtpHost: 'smtp.example.com',
      smtpUser: 'mailer',
      emailWebhookUrl: 'https://hooks.example.com/send',
    });

    for (const badFrom of [
      'not-an-email',
      'user@singlelabel',
      'noreply@example.com\r\nBcc: evil@example.com',
      'Acme, Inc <noreply@example.com>',
      '"Acme" <noreply@example.com>',
      'Acme (Ops) <noreply@example.com>',
      'Acme; Ops <noreply@example.com>',
      'Acme: Ops <noreply@example.com>',
      'Acme \\ Ops <noreply@example.com>',
    ]) {
      expect(() => loadServerConfig({ ...baseEnv, EMAIL_FROM: badFrom })).toThrow(
        'EMAIL_FROM must be a valid single-line sender address',
      );
    }

    expect(() =>
      loadServerConfig({ ...baseEnv, SES_REGION: 'us-east-1.attacker.com#' }),
    ).toThrow('SES_REGION must contain only letters, numbers, and hyphens');

    expect(() => loadServerConfig({ ...baseEnv, MAILGUN_DOMAIN: '../evil' })).toThrow(
      'MAILGUN_DOMAIN must be a valid domain name',
    );

    expect(() =>
      loadServerConfig({ ...baseEnv, EMAIL_WEBHOOK_URL: 'ftp://hooks.example.com' }),
    ).toThrow('EMAIL_WEBHOOK_URL must use http:// or https:// protocol');

    for (const envKey of [
      'EMAIL_API_KEY',
      'POSTMARK_MESSAGE_STREAM',
      'SES_ACCESS_KEY_ID',
      'SES_CONFIGURATION_SET',
      'EMAIL_PASSWORD_RESET_TEMPLATE_ID',
      'EMAIL_MAGIC_LINK_TEMPLATE_ID',
    ]) {
      expect(() => loadServerConfig({ ...baseEnv, [envKey]: 'val\x07ue' })).toThrow(
        `${envKey} must not contain control characters`,
      );
    }

    expect(() =>
      loadServerConfig({
        ...baseEnv,
        EMAIL_PASSWORD_RESET_TEMPLATE_ID: 't'.repeat(256),
      }),
    ).toThrow('EMAIL_PASSWORD_RESET_TEMPLATE_ID must not exceed 255 characters');

    expect(() =>
      loadServerConfig({
        ...baseEnv,
        EMAIL_MAGIC_LINK_SUBJECT: 's'.repeat(999),
      }),
    ).toThrow('EMAIL_MAGIC_LINK_SUBJECT must not exceed 998 characters');

    expect(() =>
      loadServerConfig({
        ...baseEnv,
        EMAIL_TRANSPORT: 'smtp',
        EMAIL_PASSWORD_RESET_TEMPLATE_ID: 'tpl_reset',
      }),
    ).toThrow(
      'EMAIL_PASSWORD_RESET_TEMPLATE_ID and EMAIL_MAGIC_LINK_TEMPLATE_ID cannot be used when EMAIL_TRANSPORT is "smtp"',
    );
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
      productionRequirement:
        'Required when EMAIL_TRANSPORT is resend, postmark, sendgrid, or mailgun',
      description:
        'API key / server token for the active cloud HTTPS email provider (`resend`, `postmark`, `sendgrid`, or `mailgun`).',
    });

    const transportSpec = SERVER_CONFIG_SPECS.find(
      (spec) => spec.envVar === 'EMAIL_TRANSPORT',
    );
    expect(transportSpec?.description).toContain('resend');
    expect(transportSpec?.description).toContain('postmark');
    expect(transportSpec?.description).toContain('sendgrid');
    expect(transportSpec?.description).toContain('mailgun');
    expect(transportSpec?.description).toContain('ses');
  });
});

describe('email provider hardening and mailer production guard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects invalid Mailgun domain and SES region with permanent EmailDeliveryError', async () => {
    const mailgun = createMailgunEmailProvider({
      apiKey: 'key-123',
      domain: '../evil.example.com',
    });
    await expect(
      mailgun.send({
        from: 'noreply@example.com',
        to: 'user@example.com',
        subject: 'Hi',
        text: 'Body',
      }),
    ).rejects.toMatchObject({
      name: 'EmailDeliveryError',
      permanent: true,
      message: 'MAILGUN_DOMAIN must be a valid domain name',
    });

    const ses = createSesEmailProvider({
      region: 'us-east-1.evil.com#',
      accessKeyId: 'AKIA123',
      secretAccessKey: 'secret123',
    });
    await expect(
      ses.send({
        from: 'noreply@example.com',
        to: 'user@example.com',
        subject: 'Hi',
        text: 'Body',
      }),
    ).rejects.toMatchObject({
      name: 'EmailDeliveryError',
      permanent: true,
      message: 'SES_REGION must contain only letters, numbers, and hyphens',
    });
  });

  it('uses Postmark TemplateAlias for 0 or > 32-bit numeric template IDs', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ MessageID: 'pm-1' }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ MessageID: 'pm-2' }), { status: 200 }),
      );

    const provider = createPostmarkEmailProvider({ apiKey: 'pm-token' });
    await provider.send({
      from: 'noreply@example.com',
      to: 'user@example.com',
      templateId: '0',
    });
    await provider.send({
      from: 'noreply@example.com',
      to: 'user@example.com',
      templateId: '2147483648',
    });

    const firstBody = JSON.parse(
      (fetchSpy.mock.calls[0]?.[1] as RequestInit).body as string,
    ) as Record<string, unknown>;
    const secondBody = JSON.parse(
      (fetchSpy.mock.calls[1]?.[1] as RequestInit).body as string,
    ) as Record<string, unknown>;
    expect(firstBody.TemplateId).toBeUndefined();
    expect(firstBody.TemplateAlias).toBe('0');
    expect(secondBody.TemplateId).toBeUndefined();
    expect(secondBody.TemplateAlias).toBe('2147483648');
  });

  it('parses balanced quoted display names and unescapes quotes/backslashes in SendGrid addresses', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));

    const provider = createSendGridEmailProvider({ apiKey: 'SG.key' });
    await provider.send({
      from: '"Acme \\"Pro\\" \\\\ Ops" <ops@example.com>',
      to: 'user@example.com',
      subject: 'Hi',
      text: 'Body',
    });
    await provider.send({
      from: '"Alice" and "Bob" <team@example.com>',
      to: 'user@example.com',
      subject: 'Hi',
      text: 'Body',
    });

    const firstBody = JSON.parse(
      (fetchSpy.mock.calls[0]?.[1] as RequestInit).body as string,
    ) as { from: { name?: string; email: string } };
    const secondBody = JSON.parse(
      (fetchSpy.mock.calls[1]?.[1] as RequestInit).body as string,
    ) as { from: { name?: string; email: string } };
    expect(firstBody.from).toEqual({
      name: 'Acme "Pro" \\ Ops',
      email: 'ops@example.com',
    });
    expect(secondBody.from).toEqual({
      name: '"Alice" and "Bob"',
      email: 'team@example.com',
    });
  });

  it('caps providerMessageId to 512 chars across JSON, SendGrid header, and SMTP messageId, and passes SMTP timeouts', async () => {
    const oversizedId = 'm'.repeat(600);
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: oversizedId }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 202,
          headers: { 'x-message-id': oversizedId },
        }),
      );

    const resend = createResendEmailProvider({ apiKey: 're_123' });
    const resendRes = await resend.send({
      from: 'noreply@example.com',
      to: 'user@example.com',
      subject: 'Hi',
      text: 'Body',
    });
    expect(resendRes?.providerMessageId?.length).toBe(512);

    const sendgrid = createSendGridEmailProvider({ apiKey: 'SG.123' });
    const sgRes = await sendgrid.send({
      from: 'noreply@example.com',
      to: 'user@example.com',
      subject: 'Hi',
      text: 'Body',
    });
    expect(sgRes?.providerMessageId?.length).toBe(512);

    const sendMailSpy = vi.fn().mockResolvedValue({ messageId: oversizedId });
    const createTransportSpy = vi
      .spyOn(nodemailer, 'createTransport')
      .mockReturnValue({ sendMail: sendMailSpy } as never);

    const smtp = createSmtpEmailProvider({
      host: 'smtp.example.com',
      port: 587,
      secure: false,
    });
    const smtpRes = await smtp.send({
      from: 'noreply@example.com',
      to: 'user@example.com',
      subject: 'Hi',
      text: 'Body',
    });
    expect(smtpRes?.providerMessageId?.length).toBe(512);
    expect(createTransportSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 30_000,
      }),
    );
  });

  it('redacts normalized webhook URL and query string on webhook errors', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        'Failed calling https://hooks.example.com/?api_key=super_secret_token and ?api_key=super_secret_token',
        { status: 502 },
      ),
    );

    const webhook = createWebhookEmailProvider({
      webhookUrl: 'https://hooks.example.com?api_key=super_secret_token',
    });

    await expect(
      webhook.send({
        from: 'noreply@example.com',
        to: 'user@example.com',
        subject: 'Hi',
        text: 'Body',
      }),
    ).rejects.toThrow(/\[REDACTED\]/);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Error for ?api_key=super_secret_token', { status: 502 }),
    );
    try {
      await webhook.send({
        from: 'noreply@example.com',
        to: 'user@example.com',
        subject: 'Hi',
        text: 'Body',
      });
      expect.unreachable('Expected webhook failure');
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(EmailDeliveryError);
      expect((err as EmailDeliveryError).message).not.toContain('super_secret_token');
    }
  });

  it('does not retain sentMessages in memory when NODE_ENV is production', async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      const mailer = createMailer({
        emailTransport: 'log',
        emailFrom: 'noreply@example.com',
        smtpPort: 587,
        smtpSecure: false,
      });
      await mailer.send({
        to: 'user@example.com',
        subject: 'Secret token',
        text: 'https://app.example.com/reset?token=secret',
      });
      expect(mailer.sentMessages).toHaveLength(0);
    } finally {
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previousNodeEnv;
      }
    }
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
          priority: 'high',
        }),
      {
        code: 'VALIDATION_ERROR',
        details: { field: 'priority' },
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
      to: ['alex@example.com'],
      subject: 'Receipt ready',
      html: '<p>Thanks!</p>',
    });
  });

  it('validates multi-recipient to/cc/bcc arrays and enforces the 50-recipient limit', () => {
    expect(
      validateSendEmailPayload({
        to: ['  alex@example.com ', 'sam@example.com'],
        cc: 'finance@example.com',
        bcc: ['audit1@example.com', 'audit2@example.com'],
        subject: 'Team update',
        text: 'Hello team',
      }),
    ).toEqual({
      to: ['alex@example.com', 'sam@example.com'],
      cc: ['finance@example.com'],
      bcc: ['audit1@example.com', 'audit2@example.com'],
      subject: 'Team update',
      text: 'Hello team',
    });

    // Empty arrays rejected
    for (const field of ['to', 'cc', 'bcc'] as const) {
      expectSyncAppError(
        () =>
          validateSendEmailPayload({
            to: 'alex@example.com',
            subject: 'Hi',
            text: 'Body',
            [field]: [],
          }),
        {
          code: 'VALIDATION_ERROR',
          details: { field },
        },
      );
    }

    // >50 recipients rejected on to, cc, and bcc
    const fiftyOne = Array.from({ length: 51 }, (_, i) => `user${i}@example.com`);
    for (const field of ['to', 'cc', 'bcc'] as const) {
      expectSyncAppError(
        () =>
          validateSendEmailPayload({
            to: 'alex@example.com',
            subject: 'Hi',
            text: 'Body',
            [field]: fiftyOne,
          }),
        {
          code: 'VALIDATION_ERROR',
          details: { field },
        },
      );
    }

    // Invalid address inside cc/bcc rejected
    expectSyncAppError(
      () =>
        validateSendEmailPayload({
          to: 'alex@example.com',
          cc: ['ok@example.com', 'bad\n@example.com'],
          subject: 'Hi',
          text: 'Body',
        }),
      {
        code: 'VALIDATION_ERROR',
        details: { field: 'cc' },
      },
    );
  });

  it('validates from and replyTo in plain or "Display Name <email>" format and rejects invalid or newline values', () => {
    expect(
      validateSendEmailPayload({
        to: 'alex@example.com',
        from: '  Acme Billing <billing@example.com>  ',
        replyTo: '  support@example.com  ',
        subject: 'Invoice',
        text: 'Attached',
      }),
    ).toEqual({
      to: ['alex@example.com'],
      from: 'Acme Billing <billing@example.com>',
      replyTo: 'support@example.com',
      subject: 'Invoice',
      text: 'Attached',
    });

    for (const field of ['from', 'replyTo'] as const) {
      for (const badAddr of [
        '',
        '   ',
        123,
        'not-an-email',
        '<noreply@example.com>',
        'Name <not-an-email>',
        'Acme\n <billing@example.com>',
        'billing@example.com\r\nBcc: evil@example.com',
        'billing\0@example.com',
      ]) {
        expectSyncAppError(
          () =>
            validateSendEmailPayload({
              to: 'alex@example.com',
              subject: 'Hi',
              text: 'Body',
              [field]: badAddr,
            }),
          {
            code: 'VALIDATION_ERROR',
            details: { field },
          },
        );
      }
    }
  });

  it('validates templateId and templateData rules', () => {
    // Allows omitting subject/text/html when templateId is provided
    expect(
      validateSendEmailPayload({
        to: 'alex@example.com',
        templateId: '  welcome_v2  ',
        templateData: { name: 'Alex', plan: 'pro' },
      }),
    ).toEqual({
      to: ['alex@example.com'],
      subject: '',
      templateId: 'welcome_v2',
      templateData: { name: 'Alex', plan: 'pro' },
    });

    // Rejects templateData without templateId
    expectSyncAppError(
      () =>
        validateSendEmailPayload({
          to: 'alex@example.com',
          subject: 'Hi',
          text: 'Body',
          templateData: { name: 'Alex' },
        }),
      {
        code: 'VALIDATION_ERROR',
        details: { field: 'templateData' },
      },
    );

    // Rejects non-object templateData
    for (const badData of [null, ['a'], 'string', 42, true]) {
      expectSyncAppError(
        () =>
          validateSendEmailPayload({
            to: 'alex@example.com',
            templateId: 'tpl_1',
            templateData: badData,
          }),
        {
          code: 'VALIDATION_ERROR',
          details: { field: 'templateData' },
        },
      );
    }

    // Rejects invalid templateId values
    for (const badTemplateId of ['', '   ', 123, 'line1\nline2', 't'.repeat(256)]) {
      expectSyncAppError(
        () =>
          validateSendEmailPayload({
            to: 'alex@example.com',
            templateId: badTemplateId,
          }),
        {
          code: 'VALIDATION_ERROR',
          details: { field: 'templateId' },
        },
      );
    }
  });

  it('validates attachments UUID list, 10-file limit, and idempotencyKey', () => {
    const upperUuid = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';
    expect(
      validateSendEmailPayload({
        to: 'alex@example.com',
        subject: 'Files',
        text: 'See attached',
        attachments: [`  ${upperUuid}  `],
        idempotencyKey: '  req-key-001  ',
      }),
    ).toEqual({
      to: ['alex@example.com'],
      subject: 'Files',
      text: 'See attached',
      attachments: [upperUuid.toLowerCase()],
      idempotencyKey: 'req-key-001',
    });

    // Empty attachments array is normalized to omitted
    expect(
      validateSendEmailPayload({
        to: 'alex@example.com',
        subject: 'No files',
        text: 'Body',
        attachments: [],
      }),
    ).toEqual({
      to: ['alex@example.com'],
      subject: 'No files',
      text: 'Body',
    });

    // Non-array, invalid UUID, and >10 attachments rejected
    for (const badAttachments of [
      'not-an-array',
      ['not-a-uuid'],
      [123],
      Array.from(
        { length: 11 },
        (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      ),
    ]) {
      expectSyncAppError(
        () =>
          validateSendEmailPayload({
            to: 'alex@example.com',
            subject: 'Files',
            text: 'Body',
            attachments: badAttachments,
          }),
        {
          code: 'VALIDATION_ERROR',
          details: { field: 'attachments' },
        },
      );
    }

    // Invalid idempotencyKey values rejected
    for (const badKey of ['', '   ', 42, 'key\nnewline', 'key\0nul', 'k'.repeat(256)]) {
      expectSyncAppError(
        () =>
          validateSendEmailPayload({
            to: 'alex@example.com',
            subject: 'Hi',
            text: 'Body',
            idempotencyKey: badKey,
          }),
        {
          code: 'VALIDATION_ERROR',
          details: { field: 'idempotencyKey' },
        },
      );
    }
  });

  it('rejects NUL bytes in templateData (values, nested objects/arrays, keys) and excessive nesting depth (> 64)', () => {
    const nulTemplateDataPayloads: Record<string, unknown>[] = [
      // Top-level string value
      { greeting: 'hello\0world' },
      // Nested object string value
      { user: { profile: { name: 'Ada\0Lovelace' } } },
      // Nested array string value & object inside array
      { tags: ['valid', 'bad\0tag'] },
      { items: [{ nested: ['ok', 'inner\0nul'] }] },
      // Top-level and nested object keys
      { 'bad\0key': 'safe-value' },
      { outer: { 'nested\0key': 123 } },
    ];

    for (const templateData of nulTemplateDataPayloads) {
      expectSyncAppError(
        () =>
          validateSendEmailPayload({
            to: 'alex@example.com',
            templateId: 'tpl_nul_check',
            templateData,
          }),
        {
          code: 'VALIDATION_ERROR',
          details: { field: 'templateData' },
        },
      );
    }

    const buildNestedObject = (depth: number): Record<string, unknown> => {
      let current: Record<string, unknown> = { leaf: 'ok' };
      for (let i = 1; i < depth; i += 1) {
        current = { next: current };
      }
      return current;
    };

    // Depth 64 (root at depth 0, leaf value at depth 64) succeeds
    expect(
      validateSendEmailPayload({
        to: 'alex@example.com',
        templateId: 'tpl_depth_ok',
        templateData: buildNestedObject(64),
      }).templateId,
    ).toBe('tpl_depth_ok');

    // Depth 65 (exceeds MAX_TEMPLATE_DATA_DEPTH = 64) is rejected
    expectSyncAppError(
      () =>
        validateSendEmailPayload({
          to: 'alex@example.com',
          templateId: 'tpl_depth_too_deep',
          templateData: buildNestedObject(65),
        }),
      {
        code: 'VALIDATION_ERROR',
        details: { field: 'templateData' },
      },
    );

    // Excessive array nesting inside templateData (> 64) is also rejected
    let deepArray: unknown = 'leaf';
    for (let i = 0; i < 65; i += 1) {
      deepArray = [deepArray];
    }
    expectSyncAppError(
      () =>
        validateSendEmailPayload({
          to: 'alex@example.com',
          templateId: 'tpl_array_depth_too_deep',
          templateData: { nested: deepArray },
        }),
      {
        code: 'VALIDATION_ERROR',
        details: { field: 'templateData' },
      },
    );
  });

  it('rejects header/address injection in from and replyTo and ASCII control characters in to/cc/bcc/subject/templateId', () => {
    const headerInjectionValues = [
      'attacker@evil.com, Support <support@acme.com>',
      'Support; Evil <support@acme.com>',
      'support@acme.com; evil@evil.com',
      '"Support" <support@acme.com>',
      'support"evil@acme.com',
      'Support\x07 <support@acme.com>',
      'support\x07@acme.com',
      'Support\x1b <support@acme.com>',
      'support\x7f@acme.com',
    ];

    for (const field of ['from', 'replyTo'] as const) {
      for (const badAddr of headerInjectionValues) {
        expectSyncAppError(
          () =>
            validateSendEmailPayload({
              to: 'alex@example.com',
              subject: 'Hi',
              text: 'Body',
              [field]: badAddr,
            }),
          {
            code: 'VALIDATION_ERROR',
            details: { field },
          },
        );
      }
    }

    // Control characters in to, cc, bcc
    for (const field of ['to', 'cc', 'bcc'] as const) {
      for (const badRecipient of [
        'alex\x07@example.com',
        'alex\x1f@example.com',
        'alex\x7f@example.com',
      ]) {
        expectSyncAppError(
          () =>
            validateSendEmailPayload({
              to: 'ok@example.com',
              subject: 'Hi',
              text: 'Body',
              [field]: badRecipient,
            }),
          {
            code: 'VALIDATION_ERROR',
            details: { field },
          },
        );
      }
    }

    // Control characters in subject
    for (const badSubject of ['Hello\x07World', 'Hello\x1fWorld', 'Hello\x7fWorld']) {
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

    // Control characters in templateId
    for (const badTemplateId of ['tpl\x07_v1', 'tpl\x1f_v1', 'tpl\x7f_v1']) {
      expectSyncAppError(
        () =>
          validateSendEmailPayload({
            to: 'alex@example.com',
            templateId: badTemplateId,
          }),
        {
          code: 'VALIDATION_ERROR',
          details: { field: 'templateId' },
        },
      );
    }
  });

  it('rejects non-ASCII and whitespace characters in idempotencyKey', () => {
    expect(
      validateSendEmailPayload({
        to: 'alex@example.com',
        subject: 'Hi',
        text: 'Body',
        idempotencyKey: 'ord_2026-12-02:retry#1',
      }).idempotencyKey,
    ).toBe('ord_2026-12-02:retry#1');

    for (const badKey of [
      'key-€-1',
      'key with space',
      'key\twith\ttab',
      'clé-française',
      'key-🚀-1',
      'key\x07bell',
      'key\x7fdel',
    ]) {
      expectSyncAppError(
        () =>
          validateSendEmailPayload({
            to: 'alex@example.com',
            subject: 'Hi',
            text: 'Body',
            idempotencyKey: badKey,
          }),
        {
          code: 'VALIDATION_ERROR',
          details: { field: 'idempotencyKey' },
        },
      );
    }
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

  it('rejects idempotencyKey with 422 VALIDATION_ERROR when actor.userId is undefined or null', async () => {
    const { dbClient, queries } = createMockDbClient();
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
        emailTransport: 'log',
        emailFrom: 'noreply@example.com',
      },
      accessGate: allowGate,
      getSchemaRegistry: () => createTestSchemaRegistry(),
      providerRegistry: createEmailProviderRegistry([createLogEmailProvider()]),
    });

    const undefinedUserActor = {
      userId: undefined,
      isAdmin: false,
      roleIds: [],
      userKind: null,
    } as unknown as RequestActor;

    const nullUserActor: RequestActor = {
      userId: null,
      isAdmin: false,
      roleIds: [],
      userKind: null,
    };

    for (const actor of [undefinedUserActor, nullUserActor]) {
      await expect(
        service.sendEmail(actor, {
          to: 'alex@example.com',
          subject: 'Anonymous Idempotency',
          text: 'Should be rejected',
          idempotencyKey: 'anon-idem-key-1',
        }),
      ).rejects.toMatchObject({
        name: 'AppError',
        code: 'VALIDATION_ERROR',
        status: 422,
        details: { field: 'idempotencyKey' },
      });
    }

    expect(queries).toHaveLength(0);
  });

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
              __freebase_ctid: '(0,1)',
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
        const id = asRequiredStringParam(
          compiled.parameters[compiled.parameters.length - 1],
        );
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
        const id = asRequiredStringParam(
          compiled.parameters[compiled.parameters.length - 1],
        );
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
        const id = asRequiredStringParam(
          compiled.parameters[compiled.parameters.length - 1],
        );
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
              __freebase_ctid: '(0,1)',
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
              __freebase_ctid: `(0,${seq})`,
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
        const id = asRequiredStringParam(
          compiled.parameters[compiled.parameters.length - 1],
        );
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
