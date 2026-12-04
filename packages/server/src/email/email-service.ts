import { createHash } from 'node:crypto';
import {
  combineFiltersWithAnd,
  combineFiltersWithOr,
  type FilterNode,
} from '@freebase-fun/filters';
import { sql, type Expression, type SqlBool } from 'kysely';
import type { AccessDecision } from '../access/access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import type { KyselyExecutor } from '../db/database-types.js';
import { AppError, mapDatabaseError } from '../errors/app-error.js';
import { compileFilterToSql } from '../query-engine/filter-compiler.js';
import type { TableSchema } from '../schema/schema-types.js';
import {
  EmailDeliveryError,
  isPermanentEmailError,
  type EmailService,
  type EmailServiceDependencies,
  type EmailStatus,
  type OutboundEmailAttachment,
  type QueuedEmailSummary,
  type SendEmailInput,
  type ValidatedSendEmailInput,
} from './email-types.js';
import { redactSecretsFromText, stripNullCharacters } from './providers.js';

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const DEFAULT_CONCURRENCY = 5;
const DEFAULT_STALE_LOCK_MS = 60_000;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_MAX_ATTACHMENT_BYTES = 26_214_400; // 25 MiB
const MAX_BACKOFF_SECONDS = 300;
const MAX_EMAIL_ADDRESS_LENGTH = 320;
const MAX_EMAIL_RECIPIENTS_PER_FIELD = 50;
const MAX_EMAIL_SUBJECT_LENGTH = 998;
const MAX_TEMPLATE_ID_LENGTH = 255;
const MAX_IDEMPOTENCY_KEY_LENGTH = 255;
const MAX_EMAIL_ATTACHMENTS = 10;
const MAX_ATTACHMENT_FILENAME_LENGTH = 255;
const MAX_PROVIDER_MESSAGE_ID_LENGTH = 512;
const MAX_TEMPLATE_DATA_DEPTH = 64;
const MIN_REDACTED_TEMPLATE_VALUE_LENGTH = 8;
const MAX_LAST_ERROR_LENGTH = 1_000;
const SYSTEM_SENDER_SENTINEL_UUID = '00000000-0000-0000-0000-000000000000';

const ALLOWED_EMAIL_PAYLOAD_KEYS: ReadonlySet<string> = new Set([
  'to',
  'from',
  'replyTo',
  'cc',
  'bcc',
  'subject',
  'text',
  'html',
  'templateId',
  'templateData',
  'attachments',
  'idempotencyKey',
]);

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_GLOBAL_PATTERN = /[\x00-\x1f\x7f]/g;
// eslint-disable-next-line no-control-regex
const UNSAFE_ATTACHMENT_FILENAME_CHARS = /[\x00-\x1f\x7f/\\";]/g;
const SINGLE_EMAIL_ADDRESS_PATTERN =
  // eslint-disable-next-line no-control-regex
  /^[^\s@,\r\n<>;"\\:\x00-\x1f\x7f]+@[^\s@,\r\n<>;"\\:\x00-\x1f\x7f]+\.[^\s@,\r\n<>;"\\:\x00-\x1f\x7f]+$/;
const DISPLAY_HEADER_ADDRESS_PATTERN =
  // eslint-disable-next-line no-control-regex
  /^([^<>,;:"\\()\x00-\x1f\x7f]+)<\s*([^<>\s@,\r\n;"\\:\x00-\x1f\x7f]+@[^<>\s@,\r\n;"\\:\x00-\x1f\x7f]+\.[^<>\s@,\r\n;"\\:\x00-\x1f\x7f]+)\s*>$/;
const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7E]+$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createEmailService(deps: EmailServiceDependencies): EmailService {
  const schema = deps.config.databaseSchema;
  const pollIntervalMs = Math.max(1, deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
  const concurrency = Math.max(1, deps.concurrency ?? DEFAULT_CONCURRENCY);
  const staleLockMs = Math.max(1, deps.staleLockMs ?? DEFAULT_STALE_LOCK_MS);
  const maxAttempts = Math.max(1, deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const maxAttachmentBytes = Math.max(
    1,
    deps.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES,
  );

  const activeTickPromises = new Set<Promise<void>>();
  const activeClaims = new Set<Promise<ClaimedEmailRow[]>>();
  const inFlightDeliveries = new Set<Promise<void>>();
  const inFlightByEmailId = new Map<string, Promise<void>>();
  let reservedSlots = 0;

  const workerState: EmailWorkerState = {
    pollTimer: null,
    isStarted: false,
    isStopping: false,
    isDraining: false,
    hasPendingWake: false,
    needsDrainOnSlotFree: false,
  };

  const reportWorkerError = (err: unknown): void => {
    if (deps.onError) {
      deps.onError(err);
    }
  };

  const consumePendingWake = (): boolean => {
    if (!workerState.hasPendingWake) {
      return false;
    }
    workerState.hasPendingWake = false;
    return true;
  };

  const isWorkerStopping = (): boolean => workerState.isStopping;

  const isWorkerActive = (): boolean =>
    workerState.isStarted && !isWorkerStopping() && deps.config.enableSystemTables;

  const trackTickPromise = (promise: Promise<void>): Promise<void> => {
    activeTickPromises.add(promise);
    return promise.finally(() => {
      activeTickPromises.delete(promise);
    });
  };

  const claimDueEmailsBatch = async (limit: number): Promise<ClaimedEmailRow[]> => {
    if (workerState.isStopping || !deps.config.enableSystemTables || limit <= 0) {
      return [];
    }

    const staleCutoffIso = new Date(Date.now() - staleLockMs).toISOString();

    return deps.dbClient.withTimeout(async (trx) => {
      const res = await sql<RawClaimedEmailDbRow>`
        WITH due AS (
          SELECT id
          FROM ${sql.id(schema, 'system_emails')}
          WHERE (
            status = 'pending'
            AND next_run_at <= now()
          ) OR (
            status = 'sending'
            AND locked_at <= ${staleCutoffIso}::timestamptz
          )
          ORDER BY next_run_at ASC, created_at ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE ${sql.id(schema, 'system_emails')} AS e
        SET
          status = 'sending',
          locked_at = now()
        FROM due
        WHERE e.id = due.id
        RETURNING
          e.id,
          e.to_address,
          e.to_addresses,
          e.from_address,
          e.reply_to,
          e.cc_addresses,
          e.bcc_addresses,
          e.subject,
          e.text_body,
          e.html_body,
          e.template_id,
          e.template_data,
          e.attachment_file_ids,
          e.idempotency_key,
          e.attempts
      `.execute(trx);

      return res.rows.map((row) => {
        const parsedTo = normalizeDbStringArray(row.to_addresses);
        return {
          id: row.id,
          to_address: row.to_address,
          to_addresses: parsedTo.length > 0 ? parsedTo : [row.to_address],
          from_address: row.from_address ?? null,
          reply_to: row.reply_to ?? null,
          cc_addresses: normalizeNullableDbStringArray(row.cc_addresses),
          bcc_addresses: normalizeNullableDbStringArray(row.bcc_addresses),
          subject: row.subject,
          text_body: row.text_body ?? null,
          html_body: row.html_body ?? null,
          template_id: row.template_id ?? null,
          template_data: normalizeNullableJsonObject(row.template_data),
          attachment_file_ids: normalizeNullableDbStringArray(row.attachment_file_ids),
          idempotency_key: row.idempotency_key ?? null,
          attempts:
            typeof row.attempts === 'number' ? row.attempts : Number(row.attempts) || 0,
        };
      });
    });
  };

  const loadAttachmentsForDelivery = async (
    fileIds: readonly string[],
  ): Promise<OutboundEmailAttachment[]> => {
    if (fileIds.length === 0) {
      return [];
    }
    if (!deps.storageAdapter) {
      throw new EmailDeliveryError(
        'File storage adapter is not configured for email attachments',
        { permanent: true },
      );
    }

    const uniqueIds = Array.from(new Set(fileIds));
    const fileRows = await deps.dbClient.withTimeout(async (trx) => {
      const res = await sql<AttachmentFileMetadataRow>`
        SELECT id, storage_key, original_filename, mime_type, size_bytes
        FROM ${sql.id(schema, 'system_files')}
        WHERE id IN (${sql.join(
          uniqueIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
      `.execute(trx);
      return res.rows;
    });

    const byId = new Map<string, AttachmentFileMetadataRow>();
    for (const row of fileRows) {
      byId.set(row.id, row);
    }

    const resolvedMeta: AttachmentFileMetadataRow[] = [];
    let declaredTotalBytes = 0;
    for (const fileId of fileIds) {
      const meta = byId.get(fileId);
      if (!meta) {
        throw new EmailDeliveryError(
          `Attachment file "${fileId}" was deleted before email delivery`,
          { permanent: true },
        );
      }
      const sizeBytes = Number(meta.size_bytes);
      if (!Number.isFinite(sizeBytes) || sizeBytes < 0) {
        throw new EmailDeliveryError(
          `Attachment file "${fileId}" has invalid size metadata`,
          { permanent: true },
        );
      }
      declaredTotalBytes += sizeBytes;
      if (declaredTotalBytes > maxAttachmentBytes) {
        throw new EmailDeliveryError(
          `Total attachment size exceeds ${maxAttachmentBytes} bytes`,
          { permanent: true },
        );
      }
      resolvedMeta.push(meta);
    }

    const loadedByFileId = new Map<string, Buffer>();
    const attachments: OutboundEmailAttachment[] = [];
    let actualTotalBytes = 0;

    for (const meta of resolvedMeta) {
      let content = loadedByFileId.get(meta.id);
      if (!content) {
        const chunks: Buffer[] = [];
        try {
          const obj = await deps.storageAdapter.getObject(meta.storage_key);
          for await (const chunk of obj.stream) {
            actualTotalBytes += chunk.byteLength;
            if (actualTotalBytes > maxAttachmentBytes) {
              throw new EmailDeliveryError(
                `Total attachment size exceeds ${maxAttachmentBytes} bytes`,
                { permanent: true },
              );
            }
            chunks.push(chunk);
          }
        } catch (err: unknown) {
          if (err instanceof AppError && err.code === 'NOT_FOUND') {
            throw new EmailDeliveryError(
              `Attachment file "${meta.id}" is missing from storage`,
              { permanent: true, cause: err },
            );
          }
          throw err;
        }
        content = Buffer.concat(chunks);
        loadedByFileId.set(meta.id, content);
      } else {
        actualTotalBytes += content.byteLength;
        if (actualTotalBytes > maxAttachmentBytes) {
          throw new EmailDeliveryError(
            `Total attachment size exceeds ${maxAttachmentBytes} bytes`,
            { permanent: true },
          );
        }
      }

      attachments.push({
        filename: sanitizeAttachmentFilename(meta.original_filename),
        contentType: sanitizeAttachmentMimeType(meta.mime_type),
        content,
      });
    }

    return attachments;
  };

  const deliverViaActiveTransport = async (
    row: ClaimedEmailRow,
  ): Promise<{ providerName: string; providerMessageId?: string }> => {
    const attachments =
      row.attachment_file_ids && row.attachment_file_ids.length > 0
        ? await loadAttachmentsForDelivery(row.attachment_file_ids)
        : undefined;

    if (deps.customMailer) {
      await deps.customMailer.send({
        to: row.to_address,
        ...(row.to_addresses.length > 1 ? { toAddresses: row.to_addresses } : {}),
        ...(row.from_address !== null ? { from: row.from_address } : {}),
        ...(row.reply_to !== null ? { replyTo: row.reply_to } : {}),
        ...(row.cc_addresses !== null ? { cc: row.cc_addresses } : {}),
        ...(row.bcc_addresses !== null ? { bcc: row.bcc_addresses } : {}),
        subject: row.subject,
        text: row.text_body ?? '',
        ...(row.html_body !== null ? { html: row.html_body } : {}),
        ...(row.template_id !== null ? { templateId: row.template_id } : {}),
        ...(row.template_data !== null ? { templateData: row.template_data } : {}),
        ...(attachments !== undefined ? { attachments } : {}),
        ...(row.idempotency_key !== null ? { idempotencyKey: row.idempotency_key } : {}),
      });
      return { providerName: deps.config.emailTransport };
    }

    const provider = deps.providerRegistry.get(deps.config.emailTransport);
    if (!provider) {
      throw new EmailDeliveryError(
        `Unknown email provider "${deps.config.emailTransport}"`,
        { permanent: true },
      );
    }

    const result = await provider.send({
      emailId: row.id,
      from: row.from_address ?? deps.config.emailFrom,
      to: row.to_addresses.length === 1 ? row.to_address : row.to_addresses,
      ...(row.cc_addresses !== null ? { cc: row.cc_addresses } : {}),
      ...(row.bcc_addresses !== null ? { bcc: row.bcc_addresses } : {}),
      ...(row.reply_to !== null ? { replyTo: row.reply_to } : {}),
      ...(row.subject.length > 0 ? { subject: row.subject } : {}),
      ...(row.text_body !== null ? { text: row.text_body } : {}),
      ...(row.html_body !== null ? { html: row.html_body } : {}),
      ...(row.template_id !== null ? { templateId: row.template_id } : {}),
      ...(row.template_data !== null ? { templateData: row.template_data } : {}),
      ...(attachments !== undefined ? { attachments } : {}),
      ...(row.idempotency_key !== null ? { idempotencyKey: row.idempotency_key } : {}),
    });

    const rawProviderMessageId =
      result && typeof result.providerMessageId === 'string'
        ? stripNullCharacters(result.providerMessageId).trim()
        : '';
    const providerMessageId =
      rawProviderMessageId.length > 0
        ? rawProviderMessageId.slice(0, MAX_PROVIDER_MESSAGE_ID_LENGTH)
        : undefined;
    return {
      providerName: provider.name,
      ...(providerMessageId !== undefined ? { providerMessageId } : {}),
    };
  };

  const deliverClaimedEmail = async (row: ClaimedEmailRow): Promise<void> => {
    const attemptNumber = row.attempts + 1;
    let deliveryInfo: { providerName: string; providerMessageId?: string };

    try {
      deliveryInfo = await deliverViaActiveTransport(row);
    } catch (err: unknown) {
      const trimmedEmailApiKey = deps.config.emailApiKey?.trim();
      const mailgunBasicAuthToken =
        trimmedEmailApiKey && trimmedEmailApiKey.length > 0
          ? Buffer.from(`api:${trimmedEmailApiKey}`, 'utf8').toString('base64')
          : undefined;
      const rawMailgunBasicAuthToken =
        deps.config.emailApiKey &&
        deps.config.emailApiKey.length > 0 &&
        deps.config.emailApiKey !== trimmedEmailApiKey
          ? Buffer.from(`api:${deps.config.emailApiKey}`, 'utf8').toString('base64')
          : undefined;

      const errorMessage = sanitizeDeliveryErrorMessage(err, [
        deps.config.emailApiKey,
        mailgunBasicAuthToken,
        rawMailgunBasicAuthToken,
        deps.config.sesAccessKeyId,
        deps.config.sesSecretAccessKey,
        deps.config.smtpPass,
        deps.config.emailWebhookUrl,
        deps.config.emailWebhookSecret,
        ...collectTemplateDataSecrets(row.template_data),
      ]);
      const permanent = isPermanentEmailError(err);

      if (!permanent && attemptNumber < maxAttempts) {
        const backoffSeconds = Math.min(
          MAX_BACKOFF_SECONDS,
          Math.pow(2, attemptNumber - 1) * 2,
        );
        const nextRunAtIso = new Date(Date.now() + backoffSeconds * 1_000).toISOString();

        await deps.dbClient.withTimeout(async (trx) => {
          await sql`
            UPDATE ${sql.id(schema, 'system_emails')}
            SET status = 'pending',
                attempts = ${attemptNumber},
                next_run_at = ${nextRunAtIso}::timestamptz,
                locked_at = NULL,
                last_error = ${errorMessage},
                provider = ${deps.config.emailTransport}
            WHERE id = ${row.id}::uuid
          `.execute(trx);
        });
        return;
      }

      await deps.dbClient.withTimeout(async (trx) => {
        await sql`
          UPDATE ${sql.id(schema, 'system_emails')}
          SET status = 'failed',
              attempts = ${attemptNumber},
              text_body = NULL,
              html_body = NULL,
              template_data = NULL,
              locked_at = NULL,
              last_error = ${errorMessage},
              provider = ${deps.config.emailTransport}
          WHERE id = ${row.id}::uuid
        `.execute(trx);
      });

      process.stderr.write(
        `${JSON.stringify({
          level: 'error',
          event: 'email.send_failed',
          emailId: row.id,
          attempts: attemptNumber,
          permanent,
        })}\n`,
      );
      return;
    }

    await deps.dbClient.withTimeout(async (trx) => {
      await sql`
        UPDATE ${sql.id(schema, 'system_emails')}
        SET status = 'sent',
            attempts = ${attemptNumber},
            text_body = NULL,
            html_body = NULL,
            template_data = NULL,
            locked_at = NULL,
            last_error = NULL,
            provider = ${deliveryInfo.providerName},
            provider_message_id = ${deliveryInfo.providerMessageId ?? null},
            sent_at = now()
        WHERE id = ${row.id}::uuid
      `.execute(trx);
    });
  };

  const launchTrackedDelivery = (
    row: ClaimedEmailRow,
    triggerFollowUpOnSlotFree: boolean,
  ): Promise<void> => {
    const runDelivery = async (): Promise<void> => {
      try {
        await deliverClaimedEmail(row);
      } catch (err: unknown) {
        reportWorkerError(err);
      }
    };

    const deliveryPromise = runDelivery().finally(() => {
      inFlightDeliveries.delete(deliveryPromise);
      inFlightByEmailId.delete(row.id);
      const shouldDrain = triggerFollowUpOnSlotFree || workerState.needsDrainOnSlotFree;
      if (shouldDrain && isWorkerActive()) {
        workerState.needsDrainOnSlotFree = false;
        scheduleBackgroundDrain();
      }
    });

    inFlightDeliveries.add(deliveryPromise);
    inFlightByEmailId.set(row.id, deliveryPromise);
    return deliveryPromise;
  };

  const claimAndLaunchDueEmails = async (waitForCompletion: boolean): Promise<void> => {
    const availableSlots = concurrency - (inFlightDeliveries.size + reservedSlots);
    if (availableSlots <= 0) {
      if (isWorkerActive()) {
        workerState.needsDrainOnSlotFree = true;
      }
      return;
    }

    reservedSlots += availableSlots;
    const claimPromise = claimDueEmailsBatch(availableSlots);
    activeClaims.add(claimPromise);

    let claimed: ClaimedEmailRow[];
    try {
      claimed = await claimPromise;
    } catch (err: unknown) {
      reservedSlots = Math.max(0, reservedSlots - availableSlots);
      activeClaims.delete(claimPromise);
      throw err;
    }

    const filledCapacity = claimed.length >= availableSlots;
    const launched: Promise<void>[] = [];
    try {
      for (const row of claimed) {
        launched.push(launchTrackedDelivery(row, filledCapacity));
      }
    } finally {
      reservedSlots = Math.max(0, reservedSlots - availableSlots);
      activeClaims.delete(claimPromise);
    }

    if (waitForCompletion && launched.length > 0) {
      await Promise.allSettled(launched);
    }
  };

  const drainBackgroundDueEmails = async (): Promise<void> => {
    if (!isWorkerActive()) {
      return;
    }

    await claimAndLaunchDueEmails(false);
  };

  const executeBackgroundDrain = async (): Promise<void> => {
    if (!isWorkerActive()) {
      return;
    }

    if (workerState.isDraining) {
      workerState.hasPendingWake = true;
      return;
    }

    workerState.isDraining = true;
    try {
      do {
        workerState.hasPendingWake = false;
        if (!isWorkerActive()) {
          break;
        }
        await drainBackgroundDueEmails();
      } while (consumePendingWake() && isWorkerActive());
    } catch (err: unknown) {
      reportWorkerError(err);
    } finally {
      workerState.isDraining = false;
    }
  };

  const scheduleBackgroundDrain = (): void => {
    if (!isWorkerActive()) {
      return;
    }
    void trackTickPromise(executeBackgroundDrain());
  };

  const processDueEmailsOnce = async (): Promise<void> => {
    if (workerState.isStopping || !deps.config.enableSystemTables) {
      return;
    }

    const runPass = async (): Promise<void> => {
      while (
        !isWorkerStopping() &&
        inFlightDeliveries.size + reservedSlots >= concurrency
      ) {
        const waitTargets: Promise<unknown>[] = [
          ...Array.from(inFlightDeliveries),
          ...Array.from(activeClaims),
        ];
        if (waitTargets.length === 0) {
          break;
        }
        await Promise.race(waitTargets);
      }
      if (isWorkerStopping()) {
        return;
      }

      await claimAndLaunchDueEmails(true);
    };

    await trackTickPromise(runPass());
  };

  const start = (): void => {
    if (
      workerState.isStarted ||
      workerState.isStopping ||
      !deps.config.enableSystemTables
    ) {
      return;
    }

    workerState.isStarted = true;
    const timer = setInterval(() => {
      scheduleBackgroundDrain();
    }, pollIntervalMs);
    timer.unref();
    workerState.pollTimer = timer;
    scheduleBackgroundDrain();
  };

  const stop = async (): Promise<void> => {
    workerState.isStarted = false;
    workerState.isStopping = true;
    workerState.hasPendingWake = false;
    workerState.needsDrainOnSlotFree = false;

    if (workerState.pollTimer !== null) {
      clearInterval(workerState.pollTimer);
      workerState.pollTimer = null;
    }

    while (
      activeTickPromises.size > 0 ||
      activeClaims.size > 0 ||
      inFlightDeliveries.size > 0
    ) {
      const pending: Promise<unknown>[] = [
        ...Array.from(activeTickPromises),
        ...Array.from(activeClaims),
        ...Array.from(inFlightDeliveries),
      ];
      await Promise.allSettled(pending);
    }

    workerState.isStopping = false;
  };

  const wake = (): void => {
    scheduleBackgroundDrain();
  };

  const authorizeAndValidateAttachments = async (
    actor: RequestActor,
    attachmentIds: readonly string[],
    trx: KyselyExecutor,
  ): Promise<void> => {
    if (attachmentIds.length === 0) {
      return;
    }
    if (!deps.storageAdapter) {
      throw new AppError(
        'INTERNAL_ERROR',
        'File storage adapter is not configured for email attachments',
      );
    }

    const schemaRegistry = deps.getSchemaRegistry();
    const filesTable = schemaRegistry.tables.get('system_files');
    if (!filesTable || filesTable.isInternal) {
      throw new AppError('NOT_FOUND');
    }

    const fileReadDecision = await deps.accessGate.authorizeTableAction(
      actor,
      'system_files',
      'read',
      trx,
    );
    if (!fileReadDecision.allowed) {
      throw new AppError('NOT_FOUND');
    }

    const uniqueIds = Array.from(new Set(attachmentIds));
    let rowFilterExpr: Expression<SqlBool> | null = null;
    if (!actor.isAdmin && fileReadDecision.rowFilter !== null) {
      rowFilterExpr = await compileFilterToSql(fileReadDecision.rowFilter, filesTable, {
        schemaRegistry,
        accessGate: deps.accessGate,
        actor,
        alias: 'f',
        executor: trx,
        ...(deps.config.maxNestingDepth !== undefined
          ? { maxDepth: deps.config.maxNestingDepth }
          : {}),
        enforceFieldVisibility: false,
      });
    }

    const idListSql = sql.join(
      uniqueIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const filesRes =
      rowFilterExpr !== null
        ? await sql<{ id: string; size_bytes: string | number | bigint }>`
            SELECT f.id, f.size_bytes
            FROM ${sql.id(schema, 'system_files')} AS f
            WHERE f.id IN (${idListSql})
              AND (${rowFilterExpr})
          `.execute(trx)
        : await sql<{ id: string; size_bytes: string | number | bigint }>`
            SELECT f.id, f.size_bytes
            FROM ${sql.id(schema, 'system_files')} AS f
            WHERE f.id IN (${idListSql})
          `.execute(trx);

    if (filesRes.rows.length !== uniqueIds.length) {
      throw new AppError('NOT_FOUND');
    }

    const sizeById = new Map<string, number>();
    for (const row of filesRes.rows) {
      sizeById.set(row.id, Number(row.size_bytes));
    }

    let totalBytes = 0;
    for (const fileId of attachmentIds) {
      const size = sizeById.get(fileId);
      if (size === undefined || !Number.isFinite(size) || size < 0) {
        throw new AppError('NOT_FOUND');
      }
      totalBytes += size;
      if (totalBytes > maxAttachmentBytes) {
        throw new AppError(
          'VALIDATION_ERROR',
          `Total attachment size exceeds maximum of ${maxAttachmentBytes} bytes`,
          { field: 'attachments' },
        );
      }
    }
  };

  const verifyRowSatisfiesCheckFilter = async (
    rowCtid: string,
    effectiveCheckFilter: FilterNode,
    emailTable: TableSchema,
    trx: KyselyExecutor,
    actor: RequestActor,
  ): Promise<void> => {
    const checkExpr = await compileFilterToSql(effectiveCheckFilter, emailTable, {
      schemaRegistry: deps.getSchemaRegistry(),
      accessGate: deps.accessGate,
      actor,
      alias: 't',
      executor: trx,
      ...(deps.config.maxNestingDepth !== undefined
        ? { maxDepth: deps.config.maxNestingDepth }
        : {}),
      enforceFieldVisibility: false,
    });

    const checkRes = await sql<{ matched: number }>`
      SELECT 1 AS matched
      FROM ${sql.id(schema, 'system_emails')} AS t
      WHERE t.ctid = ${rowCtid}::tid
        AND (${checkExpr})
      LIMIT 1
    `.execute(trx);

    if (checkRes.rows.length === 0) {
      throw new AppError('FORBIDDEN', 'Email violates policy checkFilter rules');
    }
  };

  const sendEmail = async (
    actor: RequestActor,
    rawInput: unknown,
  ): Promise<QueuedEmailSummary> => {
    if (!deps.config.enableSystemTables) {
      throw new AppError('NOT_FOUND');
    }

    let enqueueResult: { summary: QueuedEmailSummary; deduplicated: boolean };
    try {
      enqueueResult = await deps.dbClient.withTimeout(async (trx) => {
        const emailTable = deps.getSchemaRegistry().tables.get('system_emails');
        if (!emailTable || emailTable.isInternal) {
          throw new AppError('NOT_FOUND');
        }

        const decision = await deps.accessGate.authorizeTableAction(
          actor,
          'system_emails',
          'create',
          trx,
        );
        if (!decision.allowed) {
          throw new AppError('NOT_FOUND');
        }

        const validated = validateSendEmailPayload(rawInput);
        if (validated.idempotencyKey !== undefined && !actor.userId) {
          throw new AppError(
            'VALIDATION_ERROR',
            'Email "idempotencyKey" requires an authenticated user',
            { field: 'idempotencyKey' },
          );
        }

        const effectiveCheckFilter = resolveEmailCreatePolicyFilter(
          validated,
          decision,
          actor.isAdmin,
        );

        if (validated.attachments && validated.attachments.length > 0) {
          await authorizeAndValidateAttachments(actor, validated.attachments, trx);
        }

        const templateDataJson =
          validated.templateData !== undefined
            ? JSON.stringify(validated.templateData)
            : null;
        const primaryTo = validated.to[0];
        if (!primaryTo) {
          throw new AppError(
            'VALIDATION_ERROR',
            'A valid recipient email address ("to") is required',
            { field: 'to' },
          );
        }

        const requestHash = computeEmailRequestHash(validated);
        const onConflictClause = validated.idempotencyKey
          ? sql`
              ON CONFLICT (
                COALESCE(sent_by_user_id, '00000000-0000-0000-0000-000000000000'::uuid),
                idempotency_key
              )
              WHERE idempotency_key IS NOT NULL
              DO NOTHING
            `
          : sql``;

        const insertRes = await sql<RawInsertedEmailDbRow>`
          INSERT INTO ${sql.id(schema, 'system_emails')} (
            status,
            to_address,
            subject,
            text_body,
            html_body,
            sent_by_user_id,
            to_addresses,
            from_address,
            reply_to,
            cc_addresses,
            bcc_addresses,
            template_id,
            template_data,
            attachment_file_ids,
            idempotency_key,
            request_hash
          )
          VALUES (
            'pending',
            ${primaryTo},
            ${validated.subject},
            ${validated.text ?? null},
            ${validated.html ?? null},
            ${actor.userId ?? null},
            ${validated.to},
            ${validated.from ?? null},
            ${validated.replyTo ?? null},
            ${validated.cc ?? null},
            ${validated.bcc ?? null},
            ${validated.templateId ?? null},
            ${templateDataJson}::jsonb,
            ${validated.attachments ?? null}::uuid[],
            ${validated.idempotencyKey ?? null},
            ${requestHash}
          )
          ${onConflictClause}
          RETURNING
            ctid::text AS __freebase_ctid,
            id,
            status,
            to_address,
            to_addresses,
            subject,
            template_id,
            idempotency_key,
            created_at
        `.execute(trx);

        const insertedRow = insertRes.rows[0];
        if (!insertedRow) {
          if (validated.idempotencyKey) {
            const existingRes = await sql<RawExistingIdempotentEmailDbRow>`
              SELECT
                ctid::text AS __freebase_ctid,
                id,
                status,
                to_address,
                to_addresses,
                subject,
                template_id,
                idempotency_key,
                request_hash,
                created_at
              FROM ${sql.id(schema, 'system_emails')}
              WHERE COALESCE(sent_by_user_id, ${SYSTEM_SENDER_SENTINEL_UUID}::uuid) =
                    COALESCE(${actor.userId ?? null}::uuid, ${SYSTEM_SENDER_SENTINEL_UUID}::uuid)
                AND idempotency_key = ${validated.idempotencyKey}
              LIMIT 1
            `.execute(trx);

            const existingRow = existingRes.rows[0];
            if (existingRow) {
              if (!actor.isAdmin && effectiveCheckFilter !== null) {
                await verifyRowSatisfiesCheckFilter(
                  existingRow.__freebase_ctid,
                  effectiveCheckFilter,
                  emailTable,
                  trx,
                  actor,
                );
              }
              if (
                existingRow.request_hash !== null &&
                existingRow.request_hash !== undefined &&
                existingRow.request_hash !== requestHash
              ) {
                throw new AppError(
                  'CONFLICT',
                  'Idempotency key was already used with a different email payload',
                  { field: 'idempotencyKey' },
                );
              }
              return {
                summary: buildQueuedEmailSummary(existingRow),
                deduplicated: true,
              };
            }
          }
          throw new AppError('INTERNAL_ERROR', 'Failed to enqueue email');
        }

        if (!actor.isAdmin && effectiveCheckFilter !== null) {
          await verifyRowSatisfiesCheckFilter(
            insertedRow.__freebase_ctid,
            effectiveCheckFilter,
            emailTable,
            trx,
            actor,
          );
        }

        return {
          summary: buildQueuedEmailSummary(insertedRow),
          deduplicated: false,
        };
      });
    } catch (err: unknown) {
      throw mapDatabaseError(err);
    }

    if (!enqueueResult.deduplicated) {
      wake();
    }
    return enqueueResult.summary;
  };

  const enqueueSystemEmail = async (input: SendEmailInput): Promise<void> => {
    if (!deps.config.enableSystemTables) {
      throw new AppError('NOT_FOUND');
    }

    const validated = validateSendEmailPayload(input);
    const templateDataJson =
      validated.templateData !== undefined
        ? JSON.stringify(validated.templateData)
        : null;
    const primaryTo = validated.to[0];
    if (!primaryTo) {
      throw new AppError(
        'VALIDATION_ERROR',
        'A valid recipient email address ("to") is required',
        { field: 'to' },
      );
    }

    let insertedId: string;
    try {
      insertedId = await deps.dbClient.withTimeout(async (trx) => {
        const insertRes = await sql<{ id: string }>`
          INSERT INTO ${sql.id(schema, 'system_emails')} (
            status,
            to_address,
            subject,
            text_body,
            html_body,
            sent_by_user_id,
            to_addresses,
            from_address,
            reply_to,
            cc_addresses,
            bcc_addresses,
            template_id,
            template_data,
            attachment_file_ids,
            idempotency_key
          )
          VALUES (
            'pending',
            ${primaryTo},
            ${validated.subject},
            ${validated.text ?? null},
            ${validated.html ?? null},
            ${null},
            ${validated.to},
            ${validated.from ?? null},
            ${validated.replyTo ?? null},
            ${validated.cc ?? null},
            ${validated.bcc ?? null},
            ${validated.templateId ?? null},
            ${templateDataJson}::jsonb,
            ${validated.attachments ?? null}::uuid[],
            ${validated.idempotencyKey ?? null}
          )
          RETURNING id
        `.execute(trx);

        const row = insertRes.rows[0];
        if (!row) {
          throw new AppError('INTERNAL_ERROR', 'Failed to enqueue system email');
        }
        return row.id;
      });
    } catch (err: unknown) {
      throw mapDatabaseError(err);
    }

    await processDueEmailsOnce();

    if (!inFlightByEmailId.has(insertedId) && activeClaims.size > 0) {
      await Promise.allSettled(Array.from(activeClaims));
    }

    const concurrentDelivery = inFlightByEmailId.get(insertedId);
    if (concurrentDelivery) {
      await Promise.allSettled([concurrentDelivery]);
    }
  };

  return {
    sendEmail,
    enqueueSystemEmail,
    start,
    stop,
    wake,
    processDueEmailsOnce,
  };
}

export function validateSendEmailPayload(raw: unknown): ValidatedSendEmailInput {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError('BAD_REQUEST', 'Request body must be a JSON object');
  }

  const record = raw as Record<string, unknown>;

  for (const key of Object.keys(record)) {
    if (!ALLOWED_EMAIL_PAYLOAD_KEYS.has(key)) {
      throw new AppError('VALIDATION_ERROR', `Unknown field "${key}" in email payload`, {
        field: key,
      });
    }
  }

  const to = validateRecipientField(record.to, 'to', true);
  const cc = validateRecipientField(record.cc, 'cc', false);
  const bcc = validateRecipientField(record.bcc, 'bcc', false);
  const from = validateOptionalHeaderAddress(record.from, 'from');
  const replyTo = validateOptionalHeaderAddress(record.replyTo, 'replyTo');
  const templateId = validateOptionalSingleLineString(
    record.templateId,
    'templateId',
    MAX_TEMPLATE_ID_LENGTH,
  );

  let templateData: Record<string, unknown> | undefined;
  if (record.templateData !== undefined) {
    if (templateId === undefined) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Email "templateData" requires "templateId"',
        { field: 'templateData' },
      );
    }
    if (
      record.templateData === null ||
      typeof record.templateData !== 'object' ||
      Array.isArray(record.templateData)
    ) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Email "templateData" must be a JSON object',
        {
          field: 'templateData',
        },
      );
    }
    if (containsNulCharacter(record.templateData)) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Email "templateData" must not contain NUL characters',
        { field: 'templateData' },
      );
    }
    templateData = record.templateData as Record<string, unknown>;
  }

  const rawSubject = record.subject;
  let subject = '';
  if (rawSubject === undefined) {
    if (templateId === undefined) {
      throw new AppError('VALIDATION_ERROR', 'Email "subject" is required', {
        field: 'subject',
      });
    }
  } else {
    if (typeof rawSubject !== 'string') {
      throw new AppError('VALIDATION_ERROR', 'Email "subject" is required', {
        field: 'subject',
      });
    }
    if (rawSubject.includes('\r') || rawSubject.includes('\n')) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Email "subject" must be a single line without newline characters',
        { field: 'subject' },
      );
    }
    if (CONTROL_CHAR_PATTERN.test(rawSubject)) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Email "subject" must not contain control characters',
        { field: 'subject' },
      );
    }
    subject = rawSubject.trim();
    if (subject.length === 0 && templateId === undefined) {
      throw new AppError('VALIDATION_ERROR', 'Email "subject" must not be empty', {
        field: 'subject',
      });
    }
    if (subject.length > MAX_EMAIL_SUBJECT_LENGTH) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Email "subject" must be at most ${MAX_EMAIL_SUBJECT_LENGTH} characters`,
        { field: 'subject' },
      );
    }
  }

  const rawText = record.text;
  if (rawText !== undefined && (typeof rawText !== 'string' || rawText.includes('\0'))) {
    throw new AppError('VALIDATION_ERROR', 'Email "text" must be a valid UTF-8 string', {
      field: 'text',
    });
  }

  const rawHtml = record.html;
  if (rawHtml !== undefined && (typeof rawHtml !== 'string' || rawHtml.includes('\0'))) {
    throw new AppError('VALIDATION_ERROR', 'Email "html" must be a valid UTF-8 string', {
      field: 'html',
    });
  }

  const hasText = rawText !== undefined && rawText.length > 0;
  const hasHtml = rawHtml !== undefined && rawHtml.length > 0;
  if (templateId === undefined && !hasText && !hasHtml) {
    throw new AppError(
      'VALIDATION_ERROR',
      'At least one of "text" or "html" must be provided',
    );
  }

  const attachments = validateOptionalAttachments(record.attachments);
  const idempotencyKey = validateOptionalIdempotencyKey(record.idempotencyKey);

  return {
    to: to ?? [],
    ...(from !== undefined ? { from } : {}),
    ...(replyTo !== undefined ? { replyTo } : {}),
    ...(cc !== undefined ? { cc } : {}),
    ...(bcc !== undefined ? { bcc } : {}),
    subject,
    ...(hasText ? { text: rawText } : {}),
    ...(hasHtml ? { html: rawHtml } : {}),
    ...(templateId !== undefined ? { templateId } : {}),
    ...(templateData !== undefined ? { templateData } : {}),
    ...(attachments !== undefined ? { attachments } : {}),
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
  };
}

function validateRecipientField(
  raw: unknown,
  field: 'to' | 'cc' | 'bcc',
  required: boolean,
): string[] | undefined {
  if (raw === undefined) {
    if (required) {
      throw new AppError(
        'VALIDATION_ERROR',
        'A valid recipient email address ("to") is required',
        { field },
      );
    }
    return undefined;
  }

  const rawList = Array.isArray(raw) ? raw : [raw];
  if (rawList.length === 0) {
    if (required) {
      throw new AppError(
        'VALIDATION_ERROR',
        'A valid recipient email address ("to") is required',
        { field },
      );
    }
    throw new AppError(
      'VALIDATION_ERROR',
      `Email "${field}" must contain at least one valid email address`,
      { field },
    );
  }

  if (rawList.length > MAX_EMAIL_RECIPIENTS_PER_FIELD) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Email "${field}" supports at most ${MAX_EMAIL_RECIPIENTS_PER_FIELD} recipients`,
      { field },
    );
  }

  const normalized: string[] = [];
  for (const item of rawList) {
    if (typeof item !== 'string' || CONTROL_CHAR_PATTERN.test(item)) {
      throw new AppError(
        'VALIDATION_ERROR',
        `A valid email address is required in "${field}"`,
        { field },
      );
    }
    const trimmed = item.trim();
    if (
      trimmed.length === 0 ||
      trimmed.length > MAX_EMAIL_ADDRESS_LENGTH ||
      !SINGLE_EMAIL_ADDRESS_PATTERN.test(trimmed)
    ) {
      throw new AppError(
        'VALIDATION_ERROR',
        `A valid email address is required in "${field}"`,
        { field },
      );
    }
    normalized.push(trimmed);
  }

  return normalized;
}

function validateOptionalHeaderAddress(
  raw: unknown,
  field: 'from' | 'replyTo',
): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== 'string' || CONTROL_CHAR_PATTERN.test(raw)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Email "${field}" must be a valid email address`,
      { field },
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_EMAIL_ADDRESS_LENGTH) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Email "${field}" must be a valid email address`,
      { field },
    );
  }

  if (SINGLE_EMAIL_ADDRESS_PATTERN.test(trimmed)) {
    return trimmed;
  }

  const angleMatch = DISPLAY_HEADER_ADDRESS_PATTERN.exec(trimmed);
  if (angleMatch) {
    const display = (angleMatch[1] ?? '').trim();
    const addr = (angleMatch[2] ?? '').trim();
    if (display.length > 0 && SINGLE_EMAIL_ADDRESS_PATTERN.test(addr)) {
      return `${display} <${addr}>`;
    }
  }

  throw new AppError(
    'VALIDATION_ERROR',
    `Email "${field}" must be a valid email address or "Display Name <email@domain.com>"`,
    { field },
  );
}

function validateOptionalSingleLineString(
  raw: unknown,
  field: 'templateId',
  maxLength: number,
): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== 'string' || CONTROL_CHAR_PATTERN.test(raw)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Email "${field}" must be a single-line string`,
      { field },
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Email "${field}" must be between 1 and ${maxLength} characters`,
      { field },
    );
  }
  return trimmed;
}

function validateOptionalIdempotencyKey(raw: unknown): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== 'string' || CONTROL_CHAR_PATTERN.test(raw)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Email "idempotencyKey" must be a printable ASCII string',
      { field: 'idempotencyKey' },
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Email "idempotencyKey" must be between 1 and ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
      { field: 'idempotencyKey' },
    );
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(trimmed)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Email "idempotencyKey" must contain only printable ASCII characters without spaces',
      { field: 'idempotencyKey' },
    );
  }
  return trimmed;
}

function validateOptionalAttachments(raw: unknown): string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Email "attachments" must be an array of system_files UUIDs',
      { field: 'attachments' },
    );
  }
  if (raw.length === 0) {
    return undefined;
  }
  if (raw.length > MAX_EMAIL_ATTACHMENTS) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Email "attachments" supports at most ${MAX_EMAIL_ATTACHMENTS} files`,
      { field: 'attachments' },
    );
  }

  const validated: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !UUID_PATTERN.test(item.trim())) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Each item in "attachments" must be a valid system_files UUID',
        { field: 'attachments' },
      );
    }
    validated.push(item.trim().toLowerCase());
  }
  return validated;
}

function isEmailColumnAllowedInSet(
  fieldSet: ReadonlySet<string> | '*',
  columnName: EmailWritableColumn,
): boolean {
  if (fieldSet === '*') {
    return true;
  }
  switch (columnName) {
    case 'to_address':
      return fieldSet.has('to_address') || fieldSet.has('to');
    case 'to_addresses':
      return (
        fieldSet.has('to_addresses') || fieldSet.has('to_address') || fieldSet.has('to')
      );
    case 'from_address':
      return fieldSet.has('from_address') || fieldSet.has('from');
    case 'reply_to':
      return fieldSet.has('reply_to') || fieldSet.has('replyTo');
    case 'cc_addresses':
      return fieldSet.has('cc_addresses') || fieldSet.has('cc');
    case 'bcc_addresses':
      return fieldSet.has('bcc_addresses') || fieldSet.has('bcc');
    case 'subject':
      return fieldSet.has('subject');
    case 'text_body':
      return fieldSet.has('text_body') || fieldSet.has('text');
    case 'html_body':
      return fieldSet.has('html_body') || fieldSet.has('html');
    case 'template_id':
      return fieldSet.has('template_id') || fieldSet.has('templateId');
    case 'template_data':
      return fieldSet.has('template_data') || fieldSet.has('templateData');
    case 'attachment_file_ids':
      return fieldSet.has('attachment_file_ids') || fieldSet.has('attachments');
    case 'idempotency_key':
      return fieldSet.has('idempotency_key') || fieldSet.has('idempotencyKey');
  }
}

function resolveEmailCreatePolicyFilter(
  validated: ValidatedSendEmailInput,
  decision: AccessDecision,
  isAdmin: boolean,
): FilterNode | null {
  if (isAdmin) {
    return null;
  }

  const writtenColumns: EmailWritableColumn[] = ['to_address'];
  if (validated.to.length > 1) {
    writtenColumns.push('to_addresses');
  }
  if (validated.subject.length > 0 || validated.templateId === undefined) {
    writtenColumns.push('subject');
  }
  if (validated.from !== undefined) {
    writtenColumns.push('from_address');
  }
  if (validated.replyTo !== undefined) {
    writtenColumns.push('reply_to');
  }
  if (validated.cc !== undefined) {
    writtenColumns.push('cc_addresses');
  }
  if (validated.bcc !== undefined) {
    writtenColumns.push('bcc_addresses');
  }
  if (validated.text !== undefined) {
    writtenColumns.push('text_body');
  }
  if (validated.html !== undefined) {
    writtenColumns.push('html_body');
  }
  if (validated.templateId !== undefined) {
    writtenColumns.push('template_id');
  }
  if (validated.templateData !== undefined) {
    writtenColumns.push('template_data');
  }
  if (validated.attachments !== undefined) {
    writtenColumns.push('attachment_file_ids');
  }
  if (validated.idempotencyKey !== undefined) {
    writtenColumns.push('idempotency_key');
  }

  for (const col of writtenColumns) {
    if (!isEmailColumnAllowedInSet(decision.allowedFields, col)) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Field "${col}" is not writable on table "system_emails"`,
        { table: 'system_emails', field: col },
      );
    }
  }

  if (!decision.rules || decision.rules.length === 0) {
    return decision.checkFilter;
  }

  const perFieldCheckFilters: FilterNode[] = [];
  for (const col of writtenColumns) {
    const matchingRules = decision.rules.filter((rule) =>
      isEmailColumnAllowedInSet(rule.columns, col),
    );
    if (matchingRules.length === 0) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Field "${col}" is not writable on table "system_emails"`,
        { table: 'system_emails', field: col },
      );
    }
    if (!matchingRules.some((rule) => rule.checkFilter === null)) {
      const combined = combineFiltersWithOr(
        matchingRules.map((rule) => rule.checkFilter),
      );
      if (combined) {
        perFieldCheckFilters.push(combined);
      }
    }
  }

  return combineFiltersWithAnd(perFieldCheckFilters);
}

function buildQueuedEmailSummary(row: RawSummaryEmailDbRow): QueuedEmailSummary {
  const toAddresses = normalizeDbStringArray(row.to_addresses);
  const summary: QueuedEmailSummary = {
    id: row.id,
    status: row.status,
    to_address: row.to_address,
    subject: row.subject,
    created_at: formatCreatedAtIso(row.created_at),
  };
  if (toAddresses.length > 1) {
    summary.to_addresses = toAddresses;
  }
  if (typeof row.template_id === 'string' && row.template_id.length > 0) {
    summary.template_id = row.template_id;
  }
  if (typeof row.idempotency_key === 'string' && row.idempotency_key.length > 0) {
    summary.idempotency_key = row.idempotency_key;
  }
  return summary;
}

function normalizeDbStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function normalizeNullableDbStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const filtered = value.filter((item): item is string => typeof item === 'string');
  return filtered.length > 0 ? filtered : null;
}

function normalizeNullableJsonObject(value: unknown): Record<string, unknown> | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
    return null;
  }
  if (typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function sanitizeAttachmentFilename(raw: string): string {
  const cleaned = raw
    .replace(UNSAFE_ATTACHMENT_FILENAME_CHARS, '')
    .trim()
    .slice(0, MAX_ATTACHMENT_FILENAME_LENGTH)
    .trim();
  return cleaned.length > 0 ? cleaned : 'attachment';
}

function sanitizeAttachmentMimeType(raw: string): string {
  const cleaned = raw.replace(CONTROL_CHAR_GLOBAL_PATTERN, '').trim();
  return cleaned.length > 0 ? cleaned : 'application/octet-stream';
}

function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item));
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record).sort();
    const result: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      const entry = record[key];
      if (entry !== undefined) {
        result[key] = canonicalizeJsonValue(entry);
      }
    }
    return result;
  }
  return value;
}

function computeEmailRequestHash(validated: ValidatedSendEmailInput): string {
  const canonicalPayload = {
    to: validated.to,
    from: validated.from ?? null,
    replyTo: validated.replyTo ?? null,
    cc: validated.cc ?? null,
    bcc: validated.bcc ?? null,
    subject: validated.subject,
    text: validated.text ?? null,
    html: validated.html ?? null,
    templateId: validated.templateId ?? null,
    templateData:
      validated.templateData !== undefined
        ? canonicalizeJsonValue(validated.templateData)
        : null,
    attachments: validated.attachments ?? null,
  };
  return createHash('sha256')
    .update(JSON.stringify(canonicalPayload), 'utf8')
    .digest('hex');
}

function collectTemplateDataSecrets(
  templateData: Record<string, unknown> | null,
): string[] {
  if (!templateData) {
    return [];
  }
  const collected = new Set<string>();
  const stack: unknown[] = [templateData];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === 'string') {
      if (current.trim().length >= MIN_REDACTED_TEMPLATE_VALUE_LENGTH) {
        collected.add(current);
      }
      continue;
    }
    if (Array.isArray(current)) {
      for (const item of current) {
        stack.push(item);
      }
      continue;
    }
    if (typeof current === 'object' && current !== null) {
      for (const value of Object.values(current as Record<string, unknown>)) {
        stack.push(value);
      }
    }
  }
  return Array.from(collected).sort((a, b) => b.length - a.length);
}

function sanitizeDeliveryErrorMessage(
  err: unknown,
  secrets: readonly (string | undefined)[],
): string {
  const rawErrText =
    err instanceof Error && err.message.trim().length > 0
      ? err.message.trim()
      : 'Email delivery failed';
  const message = redactSecretsFromText(stripNullCharacters(rawErrText), secrets);

  if (message.length > MAX_LAST_ERROR_LENGTH) {
    return message.slice(0, MAX_LAST_ERROR_LENGTH);
  }
  return message;
}

function formatCreatedAtIso(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'string' || typeof value === 'number') {
    return new Date(value).toISOString();
  }
  return new Date().toISOString();
}

function containsNulCharacter(
  value: unknown,
  maxDepth = MAX_TEMPLATE_DATA_DEPTH,
): boolean {
  const stack: Array<{ node: unknown; depth: number }> = [{ node: value, depth: 0 }];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }
    const { node, depth } = current;
    if (depth > maxDepth) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Email "templateData" nesting exceeds maximum depth of ${maxDepth}`,
        { field: 'templateData' },
      );
    }
    if (typeof node === 'string') {
      if (node.includes('\0')) {
        return true;
      }
      continue;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        stack.push({ node: item, depth: depth + 1 });
      }
      continue;
    }
    if (typeof node === 'object' && node !== null) {
      for (const [key, entry] of Object.entries(node as Record<string, unknown>)) {
        if (key.includes('\0')) {
          return true;
        }
        stack.push({ node: entry, depth: depth + 1 });
      }
    }
  }

  return false;
}

type EmailWritableColumn =
  | 'to_address'
  | 'to_addresses'
  | 'from_address'
  | 'reply_to'
  | 'cc_addresses'
  | 'bcc_addresses'
  | 'subject'
  | 'text_body'
  | 'html_body'
  | 'template_id'
  | 'template_data'
  | 'attachment_file_ids'
  | 'idempotency_key';

interface EmailWorkerState {
  pollTimer: ReturnType<typeof setInterval> | null;
  isStarted: boolean;
  isStopping: boolean;
  isDraining: boolean;
  hasPendingWake: boolean;
  needsDrainOnSlotFree: boolean;
}

interface RawSummaryEmailDbRow {
  id: string;
  status: EmailStatus;
  to_address: string;
  to_addresses?: string[] | null;
  subject: string;
  template_id?: string | null;
  idempotency_key?: string | null;
  created_at: unknown;
}

interface RawInsertedEmailDbRow extends RawSummaryEmailDbRow {
  __freebase_ctid: string;
}

interface RawExistingIdempotentEmailDbRow extends RawInsertedEmailDbRow {
  request_hash?: string | null;
}

interface RawClaimedEmailDbRow {
  id: string;
  to_address: string;
  to_addresses?: string[] | null;
  from_address?: string | null;
  reply_to?: string | null;
  cc_addresses?: string[] | null;
  bcc_addresses?: string[] | null;
  subject: string;
  text_body: string | null;
  html_body: string | null;
  template_id?: string | null;
  template_data?: unknown;
  attachment_file_ids?: string[] | null;
  idempotency_key?: string | null;
  attempts: number | string;
}

interface ClaimedEmailRow {
  id: string;
  to_address: string;
  to_addresses: string[];
  from_address: string | null;
  reply_to: string | null;
  cc_addresses: string[] | null;
  bcc_addresses: string[] | null;
  subject: string;
  text_body: string | null;
  html_body: string | null;
  template_id: string | null;
  template_data: Record<string, unknown> | null;
  attachment_file_ids: string[] | null;
  idempotency_key: string | null;
  attempts: number;
}

interface AttachmentFileMetadataRow {
  id: string;
  storage_key: string;
  original_filename: string;
  mime_type: string;
  size_bytes: string | number | bigint;
}
