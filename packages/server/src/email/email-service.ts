import {
  combineFiltersWithAnd,
  combineFiltersWithOr,
  type FilterNode,
} from '@baas/filters';
import { sql } from 'kysely';
import type { AccessDecision } from '../access/access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import { AppError, mapDatabaseError } from '../errors/app-error.js';
import { compileFilterToSql } from '../query-engine/filter-compiler.js';
import {
  EmailDeliveryError,
  isPermanentEmailError,
  type EmailService,
  type EmailServiceDependencies,
  type EmailStatus,
  type QueuedEmailSummary,
  type SendEmailInput,
} from './email-types.js';

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const DEFAULT_CONCURRENCY = 5;
const DEFAULT_STALE_LOCK_MS = 60_000;
const DEFAULT_MAX_ATTEMPTS = 5;
const MAX_BACKOFF_SECONDS = 300;
const MAX_EMAIL_TO_LENGTH = 320;
const MAX_EMAIL_SUBJECT_LENGTH = 998;
const MAX_LAST_ERROR_LENGTH = 1_000;

const ALLOWED_EMAIL_PAYLOAD_KEYS: ReadonlySet<string> = new Set([
  'to',
  'subject',
  'text',
  'html',
]);

const SINGLE_EMAIL_ADDRESS_PATTERN = /^[^\s@,\r\n]+@[^\s@,\r\n]+\.[^\s@,\r\n]+$/;

export function createEmailService(deps: EmailServiceDependencies): EmailService {
  const schema = deps.config.databaseSchema;
  const pollIntervalMs = Math.max(1, deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
  const concurrency = Math.max(1, deps.concurrency ?? DEFAULT_CONCURRENCY);
  const staleLockMs = Math.max(1, deps.staleLockMs ?? DEFAULT_STALE_LOCK_MS);
  const maxAttempts = Math.max(1, deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);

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
          e.subject,
          e.text_body,
          e.html_body,
          e.attempts
      `.execute(trx);

      return res.rows.map((row) => ({
        id: row.id,
        to_address: row.to_address,
        subject: row.subject,
        text_body: row.text_body ?? null,
        html_body: row.html_body ?? null,
        attempts:
          typeof row.attempts === 'number' ? row.attempts : Number(row.attempts) || 0,
      }));
    });
  };

  const deliverViaActiveTransport = async (row: ClaimedEmailRow): Promise<void> => {
    if (deps.customMailer) {
      await deps.customMailer.send({
        to: row.to_address,
        subject: row.subject,
        text: row.text_body ?? '',
        ...(row.html_body !== null ? { html: row.html_body } : {}),
      });
      return;
    }

    const provider = deps.providerRegistry.get(deps.config.emailTransport);
    if (!provider) {
      throw new EmailDeliveryError(
        `Unknown email provider "${deps.config.emailTransport}"`,
        { permanent: true },
      );
    }

    await provider.send({
      from: deps.config.emailFrom,
      to: row.to_address,
      subject: row.subject,
      ...(row.text_body !== null ? { text: row.text_body } : {}),
      ...(row.html_body !== null ? { html: row.html_body } : {}),
    });
  };

  const deliverClaimedEmail = async (row: ClaimedEmailRow): Promise<void> => {
    const attemptNumber = row.attempts + 1;

    try {
      await deliverViaActiveTransport(row);
    } catch (err: unknown) {
      const errorMessage = sanitizeDeliveryErrorMessage(err, [
        deps.config.emailApiKey,
        deps.config.smtpPass,
        deps.config.emailWebhookUrl,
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
                last_error = ${errorMessage}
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
              locked_at = NULL,
              last_error = ${errorMessage}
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
            locked_at = NULL,
            last_error = NULL,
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

  const sendEmail = async (
    actor: RequestActor,
    rawInput: unknown,
  ): Promise<QueuedEmailSummary> => {
    if (!deps.config.enableSystemTables) {
      throw new AppError('NOT_FOUND');
    }

    let queued: QueuedEmailSummary;
    try {
      queued = await deps.dbClient.withTimeout(async (trx) => {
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
        const effectiveCheckFilter = resolveEmailCreatePolicyFilter(
          validated,
          decision,
          actor.isAdmin,
        );

        const insertRes = await sql<RawInsertedEmailDbRow>`
          INSERT INTO ${sql.id(schema, 'system_emails')} (
            status,
            to_address,
            subject,
            text_body,
            html_body,
            sent_by_user_id
          )
          VALUES (
            'pending',
            ${validated.to},
            ${validated.subject},
            ${validated.text ?? null},
            ${validated.html ?? null},
            ${actor.userId ?? null}
          )
          RETURNING
            ctid::text AS __baas_ctid,
            id,
            status,
            to_address,
            subject,
            created_at
        `.execute(trx);

        const insertedRow = insertRes.rows[0];
        if (!insertedRow) {
          throw new AppError('INTERNAL_ERROR', 'Failed to enqueue email');
        }

        if (!actor.isAdmin && effectiveCheckFilter !== null) {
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
            WHERE t.ctid = ${insertedRow.__baas_ctid}::tid
              AND (${checkExpr})
            LIMIT 1
          `.execute(trx);

          if (checkRes.rows.length === 0) {
            throw new AppError('FORBIDDEN', 'Email violates policy checkFilter rules');
          }
        }

        const createdAtIso = formatCreatedAtIso(insertedRow.created_at);

        return {
          id: insertedRow.id,
          status: insertedRow.status,
          to_address: insertedRow.to_address,
          subject: insertedRow.subject,
          created_at: createdAtIso,
        };
      });
    } catch (err: unknown) {
      throw mapDatabaseError(err);
    }

    wake();
    return queued;
  };

  const enqueueSystemEmail = async (input: SendEmailInput): Promise<void> => {
    if (!deps.config.enableSystemTables) {
      throw new AppError('NOT_FOUND');
    }

    const validated = validateSendEmailPayload(input);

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
            sent_by_user_id
          )
          VALUES (
            'pending',
            ${validated.to},
            ${validated.subject},
            ${validated.text ?? null},
            ${validated.html ?? null},
            ${null}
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

export function validateSendEmailPayload(raw: unknown): SendEmailInput {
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

  const rawTo = record.to;
  if (
    typeof rawTo !== 'string' ||
    rawTo.includes('\r') ||
    rawTo.includes('\n') ||
    rawTo.includes('\0')
  ) {
    throw new AppError(
      'VALIDATION_ERROR',
      'A valid single recipient email address ("to") is required',
      { field: 'to' },
    );
  }

  const to = rawTo.trim();
  if (
    to.length === 0 ||
    to.length > MAX_EMAIL_TO_LENGTH ||
    !SINGLE_EMAIL_ADDRESS_PATTERN.test(to)
  ) {
    throw new AppError(
      'VALIDATION_ERROR',
      'A valid single recipient email address ("to") is required',
      { field: 'to' },
    );
  }

  const rawSubject = record.subject;
  if (typeof rawSubject !== 'string' || rawSubject.includes('\0')) {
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

  const subject = rawSubject.trim();
  if (subject.length === 0 || subject.length > MAX_EMAIL_SUBJECT_LENGTH) {
    throw new AppError(
      'VALIDATION_ERROR',
      subject.length === 0
        ? 'Email "subject" must not be empty'
        : `Email "subject" must be at most ${MAX_EMAIL_SUBJECT_LENGTH} characters`,
      { field: 'subject' },
    );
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
  if (!hasText && !hasHtml) {
    throw new AppError(
      'VALIDATION_ERROR',
      'At least one of "text" or "html" must be provided',
    );
  }

  return {
    to,
    subject,
    ...(hasText ? { text: rawText } : {}),
    ...(hasHtml ? { html: rawHtml } : {}),
  };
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
    case 'subject':
      return fieldSet.has('subject');
    case 'text_body':
      return fieldSet.has('text_body') || fieldSet.has('text');
    case 'html_body':
      return fieldSet.has('html_body') || fieldSet.has('html');
  }
}

function resolveEmailCreatePolicyFilter(
  validated: SendEmailInput,
  decision: AccessDecision,
  isAdmin: boolean,
): FilterNode | null {
  if (isAdmin) {
    return null;
  }

  const writtenColumns: EmailWritableColumn[] = ['to_address', 'subject'];
  if (validated.text !== undefined) {
    writtenColumns.push('text_body');
  }
  if (validated.html !== undefined) {
    writtenColumns.push('html_body');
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

function sanitizeDeliveryErrorMessage(
  err: unknown,
  secrets: readonly (string | undefined)[],
): string {
  const rawErrText =
    err instanceof Error && err.message.trim().length > 0
      ? err.message.trim()
      : 'Email delivery failed';
  let message = rawErrText.includes('\0') ? rawErrText.replace(/\0/g, '') : rawErrText;

  for (const rawSecret of secrets) {
    if (typeof rawSecret === 'string' && rawSecret.length > 0) {
      message = message.split(rawSecret).join('[REDACTED]');
      const trimmedSecret = rawSecret.trim();
      if (trimmedSecret.length > 0 && trimmedSecret !== rawSecret) {
        message = message.split(trimmedSecret).join('[REDACTED]');
      }
    }
  }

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

type EmailWritableColumn = 'to_address' | 'subject' | 'text_body' | 'html_body';

interface EmailWorkerState {
  pollTimer: ReturnType<typeof setInterval> | null;
  isStarted: boolean;
  isStopping: boolean;
  isDraining: boolean;
  hasPendingWake: boolean;
  needsDrainOnSlotFree: boolean;
}

interface RawInsertedEmailDbRow {
  __baas_ctid: string;
  id: string;
  status: EmailStatus;
  to_address: string;
  subject: string;
  created_at: unknown;
}

interface RawClaimedEmailDbRow {
  id: string;
  to_address: string;
  subject: string;
  text_body: string | null;
  html_body: string | null;
  attempts: number | string;
}

interface ClaimedEmailRow {
  id: string;
  to_address: string;
  subject: string;
  text_body: string | null;
  html_body: string | null;
  attempts: number;
}
