import type { ServerConfig } from '../config/server-config.js';
import { AppError } from '../errors/app-error.js';
import {
  EmailDeliveryError,
  type EmailProviderRegistry,
  type OutboundEmailAttachment,
} from './email-types.js';
import {
  createDefaultEmailProviderRegistry,
  type RecordedLogEmailMessage,
} from './providers.js';

const MAX_IN_MEMORY_MESSAGES = 100;

export function createMailer(
  config: MailerConfig,
  options?: CreateMailerOptions,
): Mailer {
  const sentMessages: EmailMessage[] = [];

  function recordMessage(msg: RecordedLogEmailMessage): void {
    if (process.env.NODE_ENV === 'production') {
      return;
    }
    if (sentMessages.length >= MAX_IN_MEMORY_MESSAGES) {
      sentMessages.shift();
    }
    sentMessages.push({ ...msg });
  }

  const registry =
    options?.registry ?? createDefaultEmailProviderRegistry(config, recordMessage);

  return {
    sentMessages,
    registry,

    async send(msg: EmailMessage): Promise<void> {
      const provider = registry.get(config.emailTransport);
      if (!provider) {
        throw new AppError(
          'INTERNAL_ERROR',
          `Unsupported email transport "${config.emailTransport}"`,
        );
      }

      try {
        await provider.send({
          from: msg.from ?? config.emailFrom,
          to: msg.toAddresses && msg.toAddresses.length > 0 ? msg.toAddresses : msg.to,
          ...(msg.replyTo !== undefined ? { replyTo: msg.replyTo } : {}),
          ...(msg.cc !== undefined ? { cc: msg.cc } : {}),
          ...(msg.bcc !== undefined ? { bcc: msg.bcc } : {}),
          ...(msg.subject.length > 0 ? { subject: msg.subject } : {}),
          ...(msg.text.length > 0 ? { text: msg.text } : {}),
          ...(msg.html !== undefined ? { html: msg.html } : {}),
          ...(msg.templateId !== undefined ? { templateId: msg.templateId } : {}),
          ...(msg.templateData !== undefined ? { templateData: msg.templateData } : {}),
          ...(msg.attachments !== undefined ? { attachments: msg.attachments } : {}),
          ...(msg.idempotencyKey !== undefined
            ? { idempotencyKey: msg.idempotencyKey }
            : {}),
        });
      } catch (err: unknown) {
        if (err instanceof AppError) {
          throw err;
        }
        if (err instanceof EmailDeliveryError) {
          throw new AppError('INTERNAL_ERROR', err.message);
        }
        throw err;
      }
    },
  };
}

export interface EmailMessage {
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

export interface Mailer {
  send(msg: EmailMessage): Promise<void>;
  sentMessages: EmailMessage[];
  registry?: EmailProviderRegistry;
}

export interface CreateMailerOptions {
  registry?: EmailProviderRegistry;
}

export type MailerConfig = Pick<
  ServerConfig,
  | 'emailTransport'
  | 'emailFrom'
  | 'emailApiKey'
  | 'postmarkMessageStream'
  | 'mailgunDomain'
  | 'sesRegion'
  | 'sesAccessKeyId'
  | 'sesSecretAccessKey'
  | 'sesEndpoint'
  | 'sesConfigurationSet'
  | 'smtpHost'
  | 'smtpPort'
  | 'smtpSecure'
  | 'smtpUser'
  | 'smtpPass'
  | 'emailWebhookUrl'
  | 'emailWebhookSecret'
> & {
  mailgunRegion?: 'us' | 'eu';
};
