import { createHash, randomUUID } from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import { signAwsSigV4Headers } from '../storage/s3-storage-adapter.js';
import { buildSignedWebhookHeaders } from '../triggers/webhook-signer.js';
import {
  EmailDeliveryError,
  isPermanentEmailError,
  type EmailProvider,
  type EmailProviderRegistry,
  type EmailSendResult,
  type OutboundEmail,
  type OutboundEmailAttachment,
} from './email-types.js';

const DEFAULT_HTTP_TIMEOUT_MS = 10_000;
const DEFAULT_SMTP_CONNECTION_TIMEOUT_MS = 15_000;
const DEFAULT_SMTP_GREETING_TIMEOUT_MS = 15_000;
const DEFAULT_SMTP_SOCKET_TIMEOUT_MS = 30_000;
const MAX_ERROR_SNIPPET_LENGTH = 500;
const MAX_TRUNCATED_PREVIEW_BYTES = 4_096;
const MAX_PROVIDER_SUCCESS_RESPONSE_BYTES = 65_536;
const MAX_PROVIDER_MESSAGE_ID_LENGTH = 512;
const MAX_DOMAIN_NAME_LENGTH = 253;
const STRICT_DOMAIN_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const SES_REGION_PATTERN = /^[a-z0-9-]+$/i;

export const MAX_PROVIDER_ERROR_RESPONSE_BYTES = 262_144;

export function createEmailProviderRegistry(
  initialProviders?: EmailProvider[],
): EmailProviderRegistry {
  const providers = new Map<string, EmailProvider>();

  const registry: EmailProviderRegistry = {
    register(provider: EmailProvider): void {
      const normalizedName = normalizeProviderName(provider.name);
      if (normalizedName.length === 0) {
        throw new Error('Email provider name must not be empty');
      }
      providers.set(normalizedName, provider);
    },

    get(name: string): EmailProvider | undefined {
      return providers.get(normalizeProviderName(name));
    },

    list(): string[] {
      return Array.from(providers.keys());
    },
  };

  if (initialProviders) {
    for (const provider of initialProviders) {
      registry.register(provider);
    }
  }

  return registry;
}

export function createLogEmailProvider(options?: LogEmailProviderOptions): EmailProvider {
  return {
    name: 'log',
    send(email: OutboundEmail): Promise<void> {
      const recipients = normalizeRecipientList(email.to);
      options?.onRecordMessage?.({
        to: recipients[0] ?? '',
        ...(recipients.length > 1 ? { toAddresses: recipients } : {}),
        ...(email.from ? { from: email.from } : {}),
        ...(email.replyTo ? { replyTo: email.replyTo } : {}),
        ...(email.cc && email.cc.length > 0 ? { cc: email.cc } : {}),
        ...(email.bcc && email.bcc.length > 0 ? { bcc: email.bcc } : {}),
        subject: email.subject ?? '',
        text: email.text ?? '',
        ...(email.html !== undefined ? { html: email.html } : {}),
        ...(email.templateId !== undefined ? { templateId: email.templateId } : {}),
        ...(email.templateData !== undefined ? { templateData: email.templateData } : {}),
        ...(email.attachments && email.attachments.length > 0
          ? { attachments: email.attachments }
          : {}),
        ...(email.idempotencyKey !== undefined
          ? { idempotencyKey: email.idempotencyKey }
          : {}),
      });

      // Log envelope metadata only — never log email body, template variables, or secret tokens.
      const logEntry: Record<string, unknown> = {
        level: 'info',
        event: 'email.logged',
        from: email.from,
        to: recipients.length === 1 ? recipients[0] : recipients,
        subject: email.subject ?? '',
      };
      if (email.replyTo) {
        logEntry.replyTo = email.replyTo;
      }
      if (email.cc && email.cc.length > 0) {
        logEntry.cc = email.cc;
      }
      if (email.bcc && email.bcc.length > 0) {
        logEntry.bcc = email.bcc;
      }
      if (email.templateId) {
        logEntry.templateId = email.templateId;
      }
      if (email.attachments && email.attachments.length > 0) {
        logEntry.attachmentCount = email.attachments.length;
      }
      if (email.idempotencyKey) {
        logEntry.idempotencyKey = email.idempotencyKey;
      }

      console.info(JSON.stringify(logEntry));
      return Promise.resolve();
    },
  };
}

export function createResendEmailProvider(
  options: ResendEmailProviderOptions,
): EmailProvider {
  return {
    name: 'resend',
    async send(email: OutboundEmail): Promise<EmailSendResult> {
      const apiKey = options.apiKey?.trim();
      if (!apiKey) {
        throw new EmailDeliveryError(
          'EMAIL_API_KEY is required when EMAIL_TRANSPORT is set to "resend"',
          { permanent: true },
        );
      }

      const baseUrl = (options.baseUrl ?? 'https://api.resend.com').replace(/\/+$/, '');
      const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
      const recipients = normalizeRecipientList(email.to);

      const headers: Record<string, string> = {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      };
      if (email.idempotencyKey) {
        headers['Idempotency-Key'] = email.idempotencyKey;
      }

      const payload: Record<string, unknown> = {
        from: email.from,
        to: recipients,
      };
      if (email.subject !== undefined && email.subject.length > 0) {
        payload.subject = email.subject;
      }
      if (email.cc && email.cc.length > 0) {
        payload.cc = email.cc;
      }
      if (email.bcc && email.bcc.length > 0) {
        payload.bcc = email.bcc;
      }
      if (email.replyTo) {
        payload.reply_to = email.replyTo;
      }
      if (email.templateId) {
        payload.template = {
          id: email.templateId,
          ...(email.templateData !== undefined ? { variables: email.templateData } : {}),
        };
      } else {
        if (email.text !== undefined) {
          payload.text = email.text;
        }
        if (email.html !== undefined) {
          payload.html = email.html;
        }
      }
      if (email.attachments && email.attachments.length > 0) {
        payload.attachments = email.attachments.map((att) => ({
          filename: att.filename,
          content: att.content.toString('base64'),
          content_type: att.contentType,
        }));
      }

      const response = await executeProviderFetch(
        `${baseUrl}/emails`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
        },
        timeoutMs,
        'Resend',
        [apiKey],
      );

      if (response.ok) {
        const parsed = await readBoundedJsonObject(response);
        const providerMessageId = readNonEmptyStringField(parsed, 'id');
        return providerMessageId ? { providerMessageId } : {};
      }

      throw await buildHttpProviderError(response, 'Resend', [apiKey]);
    },
  };
}

export function createPostmarkEmailProvider(
  options: PostmarkEmailProviderOptions,
): EmailProvider {
  return {
    name: 'postmark',
    async send(email: OutboundEmail): Promise<EmailSendResult> {
      const apiKey = options.apiKey?.trim();
      if (!apiKey) {
        throw new EmailDeliveryError(
          'EMAIL_API_KEY is required when EMAIL_TRANSPORT is set to "postmark"',
          { permanent: true },
        );
      }

      const baseUrl = (options.baseUrl ?? 'https://api.postmarkapp.com').replace(
        /\/+$/,
        '',
      );
      const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
      const recipients = normalizeRecipientList(email.to);
      const isTemplate = Boolean(email.templateId);
      const endpoint = isTemplate ? `${baseUrl}/email/withTemplate` : `${baseUrl}/email`;

      const payload: Record<string, unknown> = {
        From: email.from,
        To: recipients.join(', '),
      };
      if (email.cc && email.cc.length > 0) {
        payload.Cc = email.cc.join(', ');
      }
      if (email.bcc && email.bcc.length > 0) {
        payload.Bcc = email.bcc.join(', ');
      }
      if (email.replyTo) {
        payload.ReplyTo = email.replyTo;
      }
      if (options.messageStream && options.messageStream.trim().length > 0) {
        payload.MessageStream = options.messageStream.trim();
      }
      if (email.templateId) {
        const parsedTemplateId = /^\d+$/.test(email.templateId)
          ? Number.parseInt(email.templateId, 10)
          : Number.NaN;
        if (
          Number.isSafeInteger(parsedTemplateId) &&
          parsedTemplateId > 0 &&
          parsedTemplateId <= 2_147_483_647
        ) {
          payload.TemplateId = parsedTemplateId;
        } else {
          payload.TemplateAlias = email.templateId;
        }
        payload.TemplateModel = email.templateData ?? {};
      } else {
        payload.Subject = email.subject ?? '';
        if (email.text !== undefined) {
          payload.TextBody = email.text;
        }
        if (email.html !== undefined) {
          payload.HtmlBody = email.html;
        }
      }
      if (email.attachments && email.attachments.length > 0) {
        payload.Attachments = email.attachments.map((att) => ({
          Name: att.filename,
          Content: att.content.toString('base64'),
          ContentType: att.contentType,
        }));
      }

      const response = await executeProviderFetch(
        endpoint,
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-Postmark-Server-Token': apiKey,
          },
          body: JSON.stringify(payload),
        },
        timeoutMs,
        'Postmark',
        [apiKey],
      );

      if (response.ok) {
        const parsed = await readBoundedJsonObject(response);
        const providerMessageId = readNonEmptyStringField(parsed, 'MessageID');
        return providerMessageId ? { providerMessageId } : {};
      }

      throw await buildHttpProviderError(response, 'Postmark', [apiKey]);
    },
  };
}

export function createSendGridEmailProvider(
  options: SendGridEmailProviderOptions,
): EmailProvider {
  return {
    name: 'sendgrid',
    async send(email: OutboundEmail): Promise<EmailSendResult> {
      const apiKey = options.apiKey?.trim();
      if (!apiKey) {
        throw new EmailDeliveryError(
          'EMAIL_API_KEY is required when EMAIL_TRANSPORT is set to "sendgrid"',
          { permanent: true },
        );
      }

      const baseUrl = (options.baseUrl ?? 'https://api.sendgrid.com').replace(/\/+$/, '');
      const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
      const recipients = normalizeRecipientList(email.to);

      const personalization: Record<string, unknown> = {
        to: recipients.map((address) => ({ email: address })),
      };
      if (email.cc && email.cc.length > 0) {
        personalization.cc = email.cc.map((address) => ({ email: address }));
      }
      if (email.bcc && email.bcc.length > 0) {
        personalization.bcc = email.bcc.map((address) => ({ email: address }));
      }
      if (email.templateId && email.templateData !== undefined) {
        personalization.dynamic_template_data = email.templateData;
      }

      const payload: Record<string, unknown> = {
        personalizations: [personalization],
        from: parseEmailAddressObject(email.from),
      };
      if (email.replyTo) {
        payload.reply_to = parseEmailAddressObject(email.replyTo);
      }
      if (email.subject !== undefined && email.subject.length > 0) {
        payload.subject = email.subject;
      }
      if (email.templateId) {
        payload.template_id = email.templateId;
      } else {
        const content: Array<{ type: string; value: string }> = [];
        if (email.text !== undefined) {
          content.push({ type: 'text/plain', value: email.text });
        }
        if (email.html !== undefined) {
          content.push({ type: 'text/html', value: email.html });
        }
        payload.content = content;
      }
      if (email.attachments && email.attachments.length > 0) {
        payload.attachments = email.attachments.map((att) => ({
          filename: att.filename,
          type: att.contentType,
          content: att.content.toString('base64'),
          disposition: 'attachment',
        }));
      }

      const response = await executeProviderFetch(
        `${baseUrl}/v3/mail/send`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        },
        timeoutMs,
        'SendGrid',
        [apiKey],
      );

      if (response.ok) {
        const headerId = normalizeProviderMessageId(response.headers.get('x-message-id'));
        await response.body?.cancel().catch(() => undefined);
        return headerId ? { providerMessageId: headerId } : {};
      }

      throw await buildHttpProviderError(response, 'SendGrid', [apiKey]);
    },
  };
}

export function createMailgunEmailProvider(
  options: MailgunEmailProviderOptions,
): EmailProvider {
  return {
    name: 'mailgun',
    async send(email: OutboundEmail): Promise<EmailSendResult> {
      const apiKey = options.apiKey?.trim();
      if (!apiKey) {
        throw new EmailDeliveryError(
          'EMAIL_API_KEY is required when EMAIL_TRANSPORT is set to "mailgun"',
          { permanent: true },
        );
      }
      const domain = options.domain?.trim();
      if (!domain) {
        throw new EmailDeliveryError(
          'MAILGUN_DOMAIN is required when EMAIL_TRANSPORT is set to "mailgun"',
          { permanent: true },
        );
      }
      if (domain.length > MAX_DOMAIN_NAME_LENGTH || !STRICT_DOMAIN_PATTERN.test(domain)) {
        throw new EmailDeliveryError('MAILGUN_DOMAIN must be a valid domain name', {
          permanent: true,
        });
      }

      const defaultBase =
        options.region === 'eu'
          ? 'https://api.eu.mailgun.net'
          : 'https://api.mailgun.net';
      const baseUrl = (options.baseUrl ?? defaultBase).replace(/\/+$/, '');
      const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
      const recipients = normalizeRecipientList(email.to);
      const basicAuthToken = Buffer.from(`api:${apiKey}`, 'utf8').toString('base64');

      const form = new FormData();
      form.append('from', email.from);
      for (const recipient of recipients) {
        form.append('to', recipient);
      }
      if (email.cc) {
        for (const recipient of email.cc) {
          form.append('cc', recipient);
        }
      }
      if (email.bcc) {
        for (const recipient of email.bcc) {
          form.append('bcc', recipient);
        }
      }
      if (email.replyTo) {
        form.append('h:Reply-To', email.replyTo);
      }
      if (email.subject !== undefined && email.subject.length > 0) {
        form.append('subject', email.subject);
      }
      if (email.templateId) {
        form.append('template', email.templateId);
        if (email.templateData !== undefined) {
          form.append('t:variables', JSON.stringify(email.templateData));
        }
      } else {
        if (email.text !== undefined) {
          form.append('text', email.text);
        }
        if (email.html !== undefined) {
          form.append('html', email.html);
        }
      }
      if (email.attachments && email.attachments.length > 0) {
        for (const att of email.attachments) {
          form.append(
            'attachment',
            new Blob([new Uint8Array(att.content)], { type: att.contentType }),
            att.filename,
          );
        }
      }

      const response = await executeProviderFetch(
        `${baseUrl}/v3/${encodeURIComponent(domain)}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${basicAuthToken}`,
          },
          body: form,
        },
        timeoutMs,
        'Mailgun',
        [apiKey, basicAuthToken],
      );

      if (response.ok) {
        const parsed = await readBoundedJsonObject(response);
        const providerMessageId = readNonEmptyStringField(parsed, 'id');
        return providerMessageId ? { providerMessageId } : {};
      }

      throw await buildHttpProviderError(response, 'Mailgun', [apiKey, basicAuthToken]);
    },
  };
}

export function createSesEmailProvider(options: SesEmailProviderOptions): EmailProvider {
  return {
    name: 'ses',
    async send(email: OutboundEmail): Promise<EmailSendResult> {
      const region = options.region?.trim();
      if (!region) {
        throw new EmailDeliveryError(
          'SES_REGION (or AWS_REGION) is required when EMAIL_TRANSPORT is set to "ses"',
          { permanent: true },
        );
      }
      if (!SES_REGION_PATTERN.test(region)) {
        throw new EmailDeliveryError(
          'SES_REGION must contain only letters, numbers, and hyphens',
          { permanent: true },
        );
      }
      const accessKeyId = options.accessKeyId?.trim();
      if (!accessKeyId) {
        throw new EmailDeliveryError(
          'SES_ACCESS_KEY_ID is required when EMAIL_TRANSPORT is set to "ses"',
          { permanent: true },
        );
      }
      const secretAccessKey = options.secretAccessKey;
      if (!secretAccessKey || secretAccessKey.length === 0) {
        throw new EmailDeliveryError(
          'SES_SECRET_ACCESS_KEY is required when EMAIL_TRANSPORT is set to "ses"',
          { permanent: true },
        );
      }

      if (email.templateId && email.attachments && email.attachments.length > 0) {
        throw new EmailDeliveryError(
          'AWS SES hosted templates do not support file attachments in the same send call',
          { permanent: true },
        );
      }

      const baseUrl = (
        options.endpoint ?? `https://email.${region}.amazonaws.com`
      ).replace(/\/+$/, '');
      const url = new URL(`${baseUrl}/v2/email/outbound-emails`);
      const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
      const recipients = normalizeRecipientList(email.to);

      const destination: Record<string, unknown> = {
        ToAddresses: recipients,
      };
      if (email.cc && email.cc.length > 0) {
        destination.CcAddresses = email.cc;
      }
      if (email.bcc && email.bcc.length > 0) {
        destination.BccAddresses = email.bcc;
      }

      let content: Record<string, unknown>;
      if (email.templateId) {
        content = {
          Template: {
            TemplateName: email.templateId,
            TemplateData: JSON.stringify(email.templateData ?? {}),
          },
        };
      } else {
        const body: Record<string, unknown> = {};
        if (email.text !== undefined) {
          body.Text = { Data: email.text, Charset: 'UTF-8' };
        }
        if (email.html !== undefined) {
          body.Html = { Data: email.html, Charset: 'UTF-8' };
        }
        const simple: Record<string, unknown> = {
          Subject: { Data: email.subject ?? '', Charset: 'UTF-8' },
          Body: body,
        };
        if (email.attachments && email.attachments.length > 0) {
          simple.Attachments = email.attachments.map((att) => ({
            FileName: att.filename,
            RawContent: att.content.toString('base64'),
            ContentType: att.contentType,
            ContentDisposition: 'ATTACHMENT',
          }));
        }
        content = { Simple: simple };
      }

      const payload: Record<string, unknown> = {
        FromEmailAddress: email.from,
        Destination: destination,
        Content: content,
      };
      if (email.replyTo) {
        payload.ReplyToAddresses = [email.replyTo];
      }
      if (options.configurationSet && options.configurationSet.trim().length > 0) {
        payload.ConfigurationSetName = options.configurationSet.trim();
      }

      const rawBody = JSON.stringify(payload);
      const payloadHash = createHash('sha256').update(rawBody, 'utf8').digest('hex');
      const signedHeaders = signAwsSigV4Headers({
        method: 'POST',
        url,
        region,
        service: 'ses',
        accessKeyId,
        secretAccessKey,
        payloadHash,
        extraHeaders: {
          'content-type': 'application/json',
        },
      });

      const response = await executeProviderFetch(
        url.toString(),
        {
          method: 'POST',
          headers: signedHeaders,
          body: rawBody,
        },
        timeoutMs,
        'SES',
        [accessKeyId, secretAccessKey],
      );

      if (response.ok) {
        const parsed = await readBoundedJsonObject(response);
        const providerMessageId = readNonEmptyStringField(parsed, 'MessageId');
        return providerMessageId ? { providerMessageId } : {};
      }

      throw await buildHttpProviderError(response, 'SES', [accessKeyId, secretAccessKey]);
    },
  };
}

export function createSmtpEmailProvider(
  options: SmtpEmailProviderOptions,
): EmailProvider {
  let smtpTransporter: Transporter | null = null;

  function getTransporter(): Transporter {
    if (smtpTransporter) {
      return smtpTransporter;
    }
    if (!options.host || options.host.trim().length === 0) {
      throw new EmailDeliveryError(
        'SMTP_HOST is required when EMAIL_TRANSPORT is set to "smtp"',
        { permanent: true },
      );
    }

    smtpTransporter = nodemailer.createTransport({
      host: options.host,
      port: options.port,
      secure: options.secure,
      connectionTimeout: options.timeoutMs ?? DEFAULT_SMTP_CONNECTION_TIMEOUT_MS,
      greetingTimeout: options.timeoutMs ?? DEFAULT_SMTP_GREETING_TIMEOUT_MS,
      socketTimeout: options.timeoutMs ?? DEFAULT_SMTP_SOCKET_TIMEOUT_MS,
      ...(options.user
        ? {
            auth: {
              user: options.user,
              pass: options.pass ?? '',
            },
          }
        : {}),
    });
    return smtpTransporter;
  }

  return {
    name: 'smtp',
    async send(email: OutboundEmail): Promise<EmailSendResult> {
      if (email.templateId && email.text === undefined && email.html === undefined) {
        throw new EmailDeliveryError(
          'SMTP transport does not support hosted provider templates (templateId)',
          { permanent: true },
        );
      }

      const transporter = getTransporter();
      const recipients = normalizeRecipientList(email.to);
      try {
        const info: unknown = await transporter.sendMail({
          from: email.from,
          to: recipients.length === 1 ? recipients[0] : recipients,
          ...(email.cc && email.cc.length > 0 ? { cc: email.cc } : {}),
          ...(email.bcc && email.bcc.length > 0 ? { bcc: email.bcc } : {}),
          ...(email.replyTo ? { replyTo: email.replyTo } : {}),
          subject: email.subject ?? '',
          ...(email.text !== undefined ? { text: email.text } : {}),
          ...(email.html !== undefined ? { html: email.html } : {}),
          ...(email.attachments && email.attachments.length > 0
            ? {
                attachments: email.attachments.map((att) => ({
                  filename: att.filename,
                  content: att.content,
                  contentType: att.contentType,
                })),
              }
            : {}),
        });

        const rawMessageId =
          typeof info === 'object' &&
          info !== null &&
          'messageId' in info &&
          typeof (info as { messageId?: unknown }).messageId === 'string'
            ? (info as { messageId: string }).messageId
            : undefined;
        const messageId = normalizeProviderMessageId(rawMessageId);
        return messageId ? { providerMessageId: messageId } : {};
      } catch (err: unknown) {
        if (err instanceof EmailDeliveryError) {
          throw err;
        }
        const permanent = isPermanentEmailError(err);
        const responseCode =
          typeof err === 'object' &&
          err !== null &&
          'responseCode' in err &&
          typeof (err as { responseCode?: unknown }).responseCode === 'number'
            ? (err as { responseCode: number }).responseCode
            : undefined;
        const rawMessage =
          err instanceof Error && err.message.length > 0
            ? err.message
            : 'SMTP email delivery failed';
        const message = redactSecretsFromText(rawMessage, [options.pass]);

        throw new EmailDeliveryError(message, {
          permanent,
          ...(responseCode !== undefined ? { statusCode: responseCode } : {}),
          cause: err,
        });
      }
    },
  };
}

export function createWebhookEmailProvider(
  options: WebhookEmailProviderOptions,
): EmailProvider {
  return {
    name: 'webhook',
    async send(email: OutboundEmail): Promise<EmailSendResult> {
      const webhookUrl = options.webhookUrl?.trim();
      if (!webhookUrl) {
        throw new EmailDeliveryError(
          'EMAIL_WEBHOOK_URL is required when EMAIL_TRANSPORT is set to "webhook"',
          { permanent: true },
        );
      }

      const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
      const recipients = normalizeRecipientList(email.to);
      const payload: Record<string, unknown> = {
        from: email.from,
        to: recipients.length === 1 ? recipients[0] : recipients,
      };
      if (email.cc && email.cc.length > 0) {
        payload.cc = email.cc;
      }
      if (email.bcc && email.bcc.length > 0) {
        payload.bcc = email.bcc;
      }
      if (email.replyTo) {
        payload.replyTo = email.replyTo;
      }
      if (email.subject !== undefined && email.subject.length > 0) {
        payload.subject = email.subject;
      }
      if (email.text !== undefined) {
        payload.text = email.text;
      }
      if (email.html !== undefined) {
        payload.html = email.html;
      }
      if (email.templateId) {
        payload.templateId = email.templateId;
      }
      if (email.templateData !== undefined) {
        payload.templateData = email.templateData;
      }
      if (email.idempotencyKey) {
        payload.idempotencyKey = email.idempotencyKey;
      }
      if (email.attachments && email.attachments.length > 0) {
        payload.attachments = email.attachments.map((att) => ({
          filename: att.filename,
          contentType: att.contentType,
          contentBase64: att.content.toString('base64'),
        }));
      }

      const rawBody = JSON.stringify(payload);
      const webhookSecret = options.webhookSecret;
      const headers: Record<string, string> =
        webhookSecret && webhookSecret.length > 0
          ? buildSignedWebhookHeaders({
              jobId: email.emailId ?? randomUUID(),
              eventType: 'email.send',
              rawBody,
              signingSecret: webhookSecret,
            })
          : { 'Content-Type': 'application/json' };

      const secrets: (string | undefined)[] = [webhookUrl, webhookSecret];
      try {
        const parsedWebhookUrl = new URL(webhookUrl);
        secrets.push(parsedWebhookUrl.toString());
        if (parsedWebhookUrl.search.length > 0) {
          secrets.push(parsedWebhookUrl.search);
        }
      } catch {
        // Keep raw webhookUrl redaction if URL is malformed.
      }
      const response = await executeProviderFetch(
        webhookUrl,
        {
          method: 'POST',
          headers,
          body: rawBody,
        },
        timeoutMs,
        'Email webhook',
        secrets,
      );

      if (response.ok) {
        const parsed = await readBoundedJsonObject(response);
        const providerMessageId =
          readNonEmptyStringField(parsed, 'id') ??
          readNonEmptyStringField(parsed, 'messageId');
        return providerMessageId ? { providerMessageId } : {};
      }

      throw await buildHttpProviderError(response, 'Email webhook', secrets, false);
    },
  };
}

export function createDefaultEmailProviderRegistry(
  config: DefaultEmailProvidersConfig,
  onRecordLogMessage?: (msg: RecordedLogEmailMessage) => void,
): EmailProviderRegistry {
  return createEmailProviderRegistry([
    createLogEmailProvider(
      onRecordLogMessage ? { onRecordMessage: onRecordLogMessage } : undefined,
    ),
    createResendEmailProvider({
      apiKey: config.emailApiKey,
    }),
    createPostmarkEmailProvider({
      apiKey: config.emailApiKey,
      messageStream: config.postmarkMessageStream,
    }),
    createSendGridEmailProvider({
      apiKey: config.emailApiKey,
    }),
    createMailgunEmailProvider({
      apiKey: config.emailApiKey,
      domain: config.mailgunDomain,
      region: config.mailgunRegion,
    }),
    createSesEmailProvider({
      region: config.sesRegion,
      accessKeyId: config.sesAccessKeyId,
      secretAccessKey: config.sesSecretAccessKey,
      endpoint: config.sesEndpoint,
      configurationSet: config.sesConfigurationSet,
    }),
    createSmtpEmailProvider({
      host: config.smtpHost,
      port: config.smtpPort,
      secure: config.smtpSecure,
      user: config.smtpUser,
      pass: config.smtpPass,
    }),
    createWebhookEmailProvider({
      webhookUrl: config.emailWebhookUrl,
      webhookSecret: config.emailWebhookSecret,
    }),
  ]);
}

export function redactSecretsFromText(
  text: string,
  secrets?: readonly (string | undefined)[],
): string {
  if (!secrets || secrets.length === 0) {
    return text;
  }
  let sanitized = text;
  for (const rawSecret of secrets) {
    if (typeof rawSecret === 'string' && rawSecret.length > 0) {
      sanitized = redactSecretFromText(sanitized, rawSecret);
      const trimmedSecret = rawSecret.trim();
      if (trimmedSecret.length > 0 && trimmedSecret !== rawSecret) {
        sanitized = redactSecretFromText(sanitized, trimmedSecret);
      }
    }
  }
  return sanitized;
}

export function stripNullCharacters(input: string): string {
  return input.includes('\0') ? input.replace(/\0/g, '') : input;
}

function normalizeProviderName(name: string): string {
  return name.trim().toLowerCase();
}

function normalizeRecipientList(to: string | string[]): string[] {
  return Array.isArray(to) ? to : [to];
}

function parseEmailAddressObject(raw: string): { email: string; name?: string } {
  const trimmed = raw.trim();
  const match = /^(.*)<([^<>]+)>$/.exec(trimmed);
  if (match) {
    const trimmedName = (match[1] ?? '').trim();
    const quotedMatch = /^"((?:[^"\\]|\\.)*)"$/.exec(trimmedName);
    const unquotedName = quotedMatch
      ? (quotedMatch[1] ?? '').replace(/\\(["\\])/g, '$1').trim()
      : trimmedName;
    const email = (match[2] ?? '').trim();
    return unquotedName.length > 0 ? { name: unquotedName, email } : { email };
  }
  return { email: trimmed };
}

async function executeProviderFetch(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  providerLabel: string,
  redactSecrets: readonly (string | undefined)[],
): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err: unknown) {
    if (err instanceof EmailDeliveryError) {
      throw err;
    }
    const safeMessage = redactSecretsFromText(
      err instanceof Error && err.message.length > 0 ? err.message : 'Network error',
      redactSecrets,
    );
    throw new EmailDeliveryError(`${providerLabel} request failed: ${safeMessage}`, {
      permanent: false,
      cause: err,
    });
  }
}

async function buildHttpProviderError(
  response: Response,
  providerLabel: string,
  redactSecrets: readonly (string | undefined)[],
  useRejectedPhrase = true,
): Promise<EmailDeliveryError> {
  const detail = await readSafeErrorDetail(response, redactSecrets);
  const suffix = detail ? `: ${detail}` : '';

  if (isTransientHttpStatus(response.status)) {
    return new EmailDeliveryError(
      `${providerLabel} request failed with status ${response.status}${suffix}`,
      { permanent: false, statusCode: response.status },
    );
  }

  const verb = useRejectedPhrase ? 'rejected email' : 'request failed';
  return new EmailDeliveryError(
    `${providerLabel} ${verb} with status ${response.status}${suffix}`,
    { permanent: true, statusCode: response.status },
  );
}

async function readBoundedJsonObject(
  response: Response,
): Promise<Record<string, unknown> | undefined> {
  try {
    const { text, exceededLimit } = await readBoundedResponseText(
      response,
      MAX_PROVIDER_SUCCESS_RESPONSE_BYTES,
    );
    if (exceededLimit) {
      return undefined;
    }
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      return undefined;
    }
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function normalizeProviderMessageId(raw: string | null | undefined): string | undefined {
  if (typeof raw !== 'string') {
    return undefined;
  }
  const cleaned = stripNullCharacters(raw).trim();
  if (cleaned.length === 0) {
    return undefined;
  }
  return cleaned.length > MAX_PROVIDER_MESSAGE_ID_LENGTH
    ? cleaned.slice(0, MAX_PROVIDER_MESSAGE_ID_LENGTH)
    : cleaned;
}

function readNonEmptyStringField(
  record: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  if (!record) {
    return undefined;
  }
  const value = record[key];
  if (typeof value === 'string') {
    return normalizeProviderMessageId(value);
  }
  return undefined;
}

function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function redactSecretFromText(text: string, secret?: string): string {
  if (!secret || secret.length === 0) {
    return text;
  }
  return text.split(secret).join('[REDACTED]');
}

function decodeSafeUtf8(buffer: Buffer): string {
  const decoded = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  return stripNullCharacters(decoded);
}

async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; exceededLimit: boolean }> {
  const bodyStream = response.body as ReadableStream<Uint8Array> | null;
  const rawContentLength = response.headers.get('content-length');
  if (rawContentLength) {
    const advertisedBytes = Number.parseInt(rawContentLength.trim(), 10);
    if (Number.isSafeInteger(advertisedBytes) && advertisedBytes > maxBytes) {
      if (!bodyStream) {
        return { text: '', exceededLimit: true };
      }
      const previewReader = bodyStream.getReader();
      const previewChunks: Buffer[] = [];
      let previewBytes = 0;
      try {
        while (previewBytes < MAX_TRUNCATED_PREVIEW_BYTES) {
          const { done, value } = await previewReader.read();
          if (done) {
            break;
          }
          if (value.byteLength === 0) {
            continue;
          }
          const take = Math.min(
            value.byteLength,
            MAX_TRUNCATED_PREVIEW_BYTES - previewBytes,
          );
          previewChunks.push(Buffer.from(value.subarray(0, take)));
          previewBytes += take;
        }
        await previewReader.cancel().catch(() => undefined);
      } finally {
        previewReader.releaseLock();
      }
      return {
        text: decodeSafeUtf8(Buffer.concat(previewChunks)),
        exceededLimit: true,
      };
    }
  }

  if (!bodyStream) {
    const fallbackText = await response.text();
    const buf = Buffer.from(fallbackText, 'utf8');
    if (buf.byteLength > maxBytes) {
      return {
        text: decodeSafeUtf8(buf.subarray(0, MAX_TRUNCATED_PREVIEW_BYTES)),
        exceededLimit: true,
      };
    }
    return {
      text: stripNullCharacters(fallbackText),
      exceededLimit: false,
    };
  }

  const reader = bodyStream.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let exceededLimit = false;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value.byteLength === 0) {
        continue;
      }
      const nextTotal = totalBytes + value.byteLength;
      if (nextTotal > maxBytes) {
        exceededLimit = true;
        const remainingPreview = MAX_TRUNCATED_PREVIEW_BYTES - totalBytes;
        if (remainingPreview > 0) {
          chunks.push(Buffer.from(value.subarray(0, remainingPreview)));
        }
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(Buffer.from(value));
      totalBytes = nextTotal;
    }
  } finally {
    reader.releaseLock();
  }

  if (exceededLimit) {
    const previewBuffer = Buffer.concat(chunks).subarray(0, MAX_TRUNCATED_PREVIEW_BYTES);
    return {
      text: decodeSafeUtf8(previewBuffer),
      exceededLimit: true,
    };
  }

  return {
    text: decodeSafeUtf8(Buffer.concat(chunks)),
    exceededLimit: false,
  };
}

async function readSafeErrorDetail(
  response: Response,
  redactSecrets?: readonly (string | undefined)[],
): Promise<string | undefined> {
  try {
    const { text: rawText, exceededLimit } = await readBoundedResponseText(
      response,
      MAX_PROVIDER_ERROR_RESPONSE_BYTES,
    );
    const trimmed = rawText.trim();
    if (trimmed.length === 0) {
      return undefined;
    }

    let detail = trimmed;
    if (!exceededLimit) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (typeof parsed === 'object' && parsed !== null) {
          const obj = parsed as Record<string, unknown>;
          const candidateMessage =
            typeof obj.message === 'string'
              ? obj.message
              : typeof obj.Message === 'string'
                ? obj.Message
                : Array.isArray(obj.errors) &&
                    obj.errors.length > 0 &&
                    typeof obj.errors[0] === 'object' &&
                    obj.errors[0] !== null &&
                    typeof (obj.errors[0] as { message?: unknown }).message === 'string'
                  ? (obj.errors[0] as { message: string }).message
                  : undefined;

          if (candidateMessage !== undefined) {
            const parsedMessage = stripNullCharacters(candidateMessage).trim();
            if (parsedMessage.length > 0) {
              detail = parsedMessage;
            }
          }
        }
      } catch {
        // Response body is not JSON; use bounded plain-text snippet.
      }
    }

    const sanitized = redactSecretsFromText(detail, redactSecrets);
    if (sanitized.length > MAX_ERROR_SNIPPET_LENGTH) {
      return `${sanitized.slice(0, MAX_ERROR_SNIPPET_LENGTH)}...`;
    }
    if (exceededLimit) {
      return `${sanitized}...`;
    }
    return sanitized;
  } catch {
    return undefined;
  }
}

export interface RecordedLogEmailMessage {
  to: string;
  toAddresses?: string[];
  from?: string;
  replyTo?: string;
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  templateId?: string;
  templateData?: Record<string, unknown>;
  attachments?: OutboundEmailAttachment[];
  idempotencyKey?: string;
}

export interface LogEmailProviderOptions {
  onRecordMessage?: (msg: RecordedLogEmailMessage) => void;
}

export interface ResendEmailProviderOptions {
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
}

export interface PostmarkEmailProviderOptions {
  apiKey?: string;
  messageStream?: string;
  baseUrl?: string;
  timeoutMs?: number;
}

export interface SendGridEmailProviderOptions {
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
}

export interface MailgunEmailProviderOptions {
  apiKey?: string;
  domain?: string;
  region?: 'us' | 'eu';
  baseUrl?: string;
  timeoutMs?: number;
}

export interface SesEmailProviderOptions {
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  endpoint?: string;
  configurationSet?: string;
  timeoutMs?: number;
}

export interface SmtpEmailProviderOptions {
  host?: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  timeoutMs?: number;
}

export interface WebhookEmailProviderOptions {
  webhookUrl?: string;
  webhookSecret?: string;
  timeoutMs?: number;
}

export interface DefaultEmailProvidersConfig {
  emailApiKey?: string;
  postmarkMessageStream?: string;
  mailgunDomain?: string;
  mailgunRegion?: 'us' | 'eu';
  sesRegion?: string;
  sesAccessKeyId?: string;
  sesSecretAccessKey?: string;
  sesEndpoint?: string;
  sesConfigurationSet?: string;
  smtpHost?: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser?: string;
  smtpPass?: string;
  emailWebhookUrl?: string;
  emailWebhookSecret?: string;
}
