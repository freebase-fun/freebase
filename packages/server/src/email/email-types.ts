import type { AccessGate } from '../access/access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import type { DatabaseClient } from '../db/database-types.js';
import { AppError } from '../errors/app-error.js';
import type { SchemaRegistry } from '../schema/schema-types.js';
import type { StorageAdapter } from '../storage/storage-types.js';
import type { Mailer } from './mailer.js';

export class EmailDeliveryError extends Error {
  public readonly permanent: boolean;
  public readonly statusCode?: number;

  constructor(message: string, options: EmailDeliveryErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'EmailDeliveryError';
    this.permanent = options.permanent;
    if (options.statusCode !== undefined) {
      this.statusCode = options.statusCode;
    }
  }
}

export function isPermanentEmailError(err: unknown): boolean {
  if (err instanceof EmailDeliveryError) {
    return err.permanent;
  }

  if (err instanceof AppError) {
    return (
      err.code === 'BAD_REQUEST' ||
      err.code === 'VALIDATION_ERROR' ||
      err.code === 'UNAUTHORIZED' ||
      err.code === 'FORBIDDEN'
    );
  }

  if (typeof err === 'object' && err !== null) {
    if ('responseCode' in err) {
      const responseCode = (err as { responseCode?: unknown }).responseCode;
      if (typeof responseCode === 'number' && Number.isFinite(responseCode)) {
        if (responseCode >= 500 && responseCode < 600) {
          return true;
        }
        if (responseCode >= 400 && responseCode < 500) {
          return false;
        }
      }
    }

    if ('code' in err && (err as { code?: unknown }).code === 'EAUTH') {
      return true;
    }
  }

  return false;
}

export interface EmailDeliveryErrorOptions {
  readonly permanent: boolean;
  readonly statusCode?: number;
  readonly cause?: unknown;
}

export interface OutboundEmailAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface OutboundEmail {
  emailId?: string;
  from: string;
  to: string | string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string;
  subject?: string;
  text?: string;
  html?: string;
  templateId?: string;
  templateData?: Record<string, unknown>;
  attachments?: OutboundEmailAttachment[];
  idempotencyKey?: string;
}

export interface EmailSendResult {
  providerMessageId?: string;
}

export interface EmailProvider {
  readonly name: string;
  send(email: OutboundEmail): Promise<EmailSendResult> | Promise<void>;
}

export interface EmailProviderRegistry {
  register(provider: EmailProvider): void;
  get(name: string): EmailProvider | undefined;
  list(): string[];
}

export type EmailStatus = 'pending' | 'sending' | 'sent' | 'failed';

export interface SystemEmailEnvelopeRow {
  id: string;
  status: EmailStatus;
  to_address: string;
  to_addresses: string[];
  from_address: string | null;
  reply_to: string | null;
  cc_addresses: string[] | null;
  bcc_addresses: string[] | null;
  subject: string;
  template_id: string | null;
  attachment_file_ids: string[] | null;
  idempotency_key: string | null;
  provider: string | null;
  provider_message_id: string | null;
  sent_by_user_id: string | null;
  attempts: number;
  next_run_at: string;
  locked_at: string | null;
  last_error: string | null;
  sent_at: string | null;
  created_at: string;
}

export interface QueuedEmailSummary {
  id: string;
  status: EmailStatus;
  to_address: string;
  to_addresses?: string[];
  subject: string;
  template_id?: string;
  idempotency_key?: string;
  created_at: string;
}

export interface SendEmailInput {
  to: string | string[];
  from?: string;
  replyTo?: string;
  cc?: string | string[];
  bcc?: string | string[];
  subject?: string;
  text?: string;
  html?: string;
  templateId?: string;
  templateData?: Record<string, unknown>;
  attachments?: string[];
  idempotencyKey?: string;
}

export interface ValidatedSendEmailInput {
  to: string[];
  from?: string;
  replyTo?: string;
  cc?: string[];
  bcc?: string[];
  subject: string;
  text?: string;
  html?: string;
  templateId?: string;
  templateData?: Record<string, unknown>;
  attachments?: string[];
  idempotencyKey?: string;
}

export interface EmailServiceConfig {
  databaseSchema: string;
  enableSystemTables: boolean;
  emailTransport: string;
  emailFrom: string;
  emailApiKey?: string;
  sesAccessKeyId?: string;
  sesSecretAccessKey?: string;
  smtpPass?: string;
  emailWebhookUrl?: string;
  emailWebhookSecret?: string;
  maxNestingDepth?: number;
}

export interface EmailServiceDependencies {
  dbClient: DatabaseClient;
  config: EmailServiceConfig;
  accessGate: AccessGate;
  getSchemaRegistry: () => SchemaRegistry;
  providerRegistry: EmailProviderRegistry;
  storageAdapter?: StorageAdapter;
  customMailer?: Mailer;
  pollIntervalMs?: number;
  concurrency?: number;
  staleLockMs?: number;
  maxAttempts?: number;
  maxAttachmentBytes?: number;
  onError?: (err: unknown) => void;
}

export interface EmailService {
  sendEmail(actor: RequestActor, rawInput: unknown): Promise<QueuedEmailSummary>;
  enqueueSystemEmail(input: SendEmailInput): Promise<void>;
  start(): void;
  stop(): Promise<void>;
  wake(): void;
  processDueEmailsOnce(): Promise<void>;
}
