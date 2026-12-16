import { Chip } from '@ds/components/primitives/Chip';
import { Icon } from '@ds/components/primitives/Icon';
import { Notice } from '@ds/components/primitives/Notice';
import { Text } from '@ds/components/primitives/Text';
import type { JobAttemptRecord } from '../../api/types';
import styles from './JobAttemptHistory.module.css';

function formatAttemptDateTime(iso: string | null | undefined): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export interface JobAttemptHistoryProps {
  attempts: readonly JobAttemptRecord[];
  isLoading: boolean;
  errorMessage?: string | null;
}

function getAttemptStatusTone(
  attempt: JobAttemptRecord,
): 'success' | 'danger' | 'warning' | 'neutral' {
  if (attempt.status_code !== null) {
    if (attempt.status_code >= 200 && attempt.status_code < 300) {
      return 'success';
    }
    if (attempt.status_code >= 400) {
      return 'danger';
    }
    return 'warning';
  }
  return attempt.error ? 'danger' : 'neutral';
}

function formatResponseBody(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string') {
    return value.trim().length > 0 ? value : null;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '[unserializable response body]';
  }
}

export function JobAttemptHistory({
  attempts,
  isLoading,
  errorMessage,
}: JobAttemptHistoryProps) {
  if (isLoading) {
    return (
      <div className={styles.stateRow}>
        <Icon name="loader" size={16} color="var(--fg-muted)" />
        <Text preset="body-sm" color="muted">
          Loading attempt history…
        </Text>
      </div>
    );
  }

  if (errorMessage) {
    return (
      <Notice type="warning" title="Could not load attempts">
        <Text preset="body-sm">{errorMessage}</Text>
      </Notice>
    );
  }

  if (attempts.length === 0) {
    return (
      <Text preset="body-sm" color="muted">
        No individual delivery attempts recorded yet.
      </Text>
    );
  }

  return (
    <div className={styles.list}>
      {attempts.map((attempt) => {
        const formattedBody = formatResponseBody(attempt.response_body);
        const statusLabel =
          attempt.status_code !== null
            ? `HTTP ${attempt.status_code}`
            : attempt.error
              ? 'Error'
              : 'No status';

        return (
          <div key={attempt.id} className={styles.item}>
            <div className={styles.itemHeader}>
              <div className={styles.itemMetaLeft}>
                <span className={styles.attemptNum}>#{attempt.attempt_number}</span>
                <Chip
                  label={statusLabel}
                  tone={getAttemptStatusTone(attempt)}
                  small
                  outlined
                />
                <span className={styles.latency}>{attempt.duration_ms} ms</span>
              </div>
              <span className={styles.timestamp}>
                {formatAttemptDateTime(attempt.started_at)}
              </span>
            </div>

            {attempt.error ? (
              <div className={styles.errorBox}>{attempt.error}</div>
            ) : null}

            {formattedBody ? (
              <div className={styles.responseDetails}>
                <span className={styles.responseLabel}>Response body</span>
                <pre className={styles.responsePre}>
                  <code>{formattedBody}</code>
                </pre>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
