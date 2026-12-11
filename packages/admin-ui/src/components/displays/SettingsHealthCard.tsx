import { MetricList, type MetricRow } from '@ds/components/displays/MetricList';
import { Card } from '@ds/components/primitives/Card';
import { Reveal } from '@ds/components/primitives/Reveal';
import { Text } from '@ds/components/primitives/Text';
import { useMemo } from 'react';
import type { HealthResponse, SchemaWarning } from '../../api/types';
import styles from './SettingsHealthCard.module.css';

export interface SettingsHealthCardProps {
  health: HealthResponse | undefined;
  isHealthPending: boolean;
  tableCount: number | null;
  isSchemaPending: boolean;
  warnings: SchemaWarning[];
  refreshedAt: string | null;
}

function isHealthyStatus(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return (
    normalized === 'ok' ||
    normalized === 'healthy' ||
    normalized === 'connected' ||
    normalized === 'up'
  );
}

function formatShortTime(value: string | null | undefined): string {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString();
}

export function SettingsHealthCard({
  health,
  isHealthPending,
  tableCount,
  isSchemaPending,
  warnings,
  refreshedAt,
}: SettingsHealthCardProps) {
  const rows: MetricRow[] = useMemo(
    () => [
      {
        label: 'API',
        value: health
          ? isHealthyStatus(health.status)
            ? 'Healthy'
            : health.status
          : isHealthPending
            ? 'Checking…'
            : 'Unavailable',
      },
      {
        label: 'Postgres',
        value: health
          ? isHealthyStatus(health.database)
            ? 'Connected'
            : health.database
          : isHealthPending
            ? 'Checking…'
            : 'Unavailable',
      },
      {
        label: 'Tables',
        value: tableCount !== null ? String(tableCount) : '—',
      },
      {
        label: 'Missing FK indexes',
        value: isSchemaPending && tableCount === null ? '—' : String(warnings.length),
      },
      {
        label: 'Last schema sync',
        value: formatShortTime(refreshedAt),
      },
    ],
    [health, isHealthPending, tableCount, isSchemaPending, warnings.length, refreshedAt],
  );

  return (
    <div className={styles.root}>
      <MetricList rows={rows} />

      <Reveal open={warnings.length > 0} spaced="lg">
        <Card>
          <div className={styles.warningsCard}>
            <Text preset="label-base">Missing foreign-key indexes</Text>
            <div className={styles.warningList}>
              {warnings.map((warning) => (
                <div
                  key={`${warning.table}:${warning.columns.join(',')}:${warning.referencedTable}`}
                  className={styles.warningRow}
                >
                  <span className={styles.mono}>
                    {warning.table} ({warning.columns.join(', ')}) →{' '}
                    {warning.referencedTable}
                  </span>
                  <Text preset="body-sm" color="muted">
                    {warning.message}
                  </Text>
                </div>
              ))}
            </div>
          </div>
        </Card>
      </Reveal>
    </div>
  );
}
