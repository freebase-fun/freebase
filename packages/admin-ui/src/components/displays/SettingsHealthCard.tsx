import { MetricList, type MetricRow } from '@ds/components/displays/MetricList';
import { Button } from '@ds/components/primitives/Button';
import { Card } from '@ds/components/primitives/Card';
import { Icon } from '@ds/components/primitives/Icon';
import { Notice } from '@ds/components/primitives/Notice';
import { Reveal } from '@ds/components/primitives/Reveal';
import { Text } from '@ds/components/primitives/Text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { queryKeys } from '../../api/query-keys';
import { fetchSchema, refreshSchema } from '../../api/schema';
import { fetchHealth } from '../../api/settings';
import type { SchemaRefreshResponse, SchemaWarning } from '../../api/types';
import styles from './SettingsHealthCard.module.css';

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

export function SettingsHealthCard() {
  const queryClient = useQueryClient();
  const [lastRefresh, setLastRefresh] = useState<SchemaRefreshResponse | null>(null);

  const healthQuery = useQuery({
    queryKey: queryKeys.health,
    queryFn: fetchHealth,
  });

  const schemaQuery = useQuery({
    queryKey: queryKeys.schema,
    queryFn: fetchSchema,
  });

  const refreshMutation = useMutation({
    mutationFn: refreshSchema,
    onSuccess: async (result) => {
      setLastRefresh(result);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.schema }),
        queryClient.invalidateQueries({ queryKey: queryKeys.tableSwitches }),
      ]);
    },
  });

  const errorMessage = healthQuery.error
    ? healthQuery.error.message
    : refreshMutation.error
      ? refreshMutation.error.message
      : schemaQuery.error
        ? schemaQuery.error.message
        : null;

  const refreshedAt = lastRefresh?.refreshed_at ?? schemaQuery.data?.refreshedAt ?? null;
  const tableCount = lastRefresh?.table_count ?? schemaQuery.data?.tables.length ?? null;
  const warnings: SchemaWarning[] =
    lastRefresh?.warnings ?? schemaQuery.data?.warnings ?? [];

  const rows: MetricRow[] = useMemo(
    () => [
      {
        label: 'API',
        value: healthQuery.data
          ? isHealthyStatus(healthQuery.data.status)
            ? 'Healthy'
            : healthQuery.data.status
          : healthQuery.isPending
            ? 'Checking…'
            : 'Unavailable',
      },
      {
        label: 'Postgres',
        value: healthQuery.data
          ? isHealthyStatus(healthQuery.data.database)
            ? 'Connected'
            : healthQuery.data.database
          : healthQuery.isPending
            ? 'Checking…'
            : 'Unavailable',
      },
      {
        label: 'Tables',
        value: tableCount !== null ? String(tableCount) : '—',
      },
      {
        label: 'Missing FK indexes',
        value: schemaQuery.isPending && !lastRefresh ? '—' : String(warnings.length),
      },
      {
        label: 'Last schema sync',
        value: formatShortTime(refreshedAt),
      },
    ],
    [
      healthQuery.data,
      healthQuery.isPending,
      tableCount,
      schemaQuery.isPending,
      lastRefresh,
      warnings.length,
      refreshedAt,
    ],
  );

  return (
    <div className={styles.root}>
      <div className={styles.header}>
        <Text preset="heading-xl">Health & Schema</Text>

        <div className={styles.actions}>
          <Button
            type="button"
            outlined
            small
            disabled={healthQuery.isFetching}
            onClick={() => {
              void healthQuery.refetch();
            }}
          >
            <span className={styles.buttonInner}>
              <Icon name={healthQuery.isFetching ? 'loader' : 'rotate-cw'} size={14} />
              <span>{healthQuery.isFetching ? 'Checking…' : 'Check health'}</span>
            </span>
          </Button>
          <Button
            type="button"
            small
            disabled={refreshMutation.isPending}
            onClick={() => {
              refreshMutation.mutate();
            }}
          >
            <span className={styles.buttonInner}>
              <Icon name={refreshMutation.isPending ? 'loader' : 'rotate-cw'} size={14} />
              <span>{refreshMutation.isPending ? 'Syncing…' : 'Sync schema'}</span>
            </span>
          </Button>
        </div>
      </div>

      <Reveal open={Boolean(errorMessage)} spaced="md">
        {errorMessage ? (
          <Notice type="danger" title="Error">
            <Text preset="body-sm">{errorMessage}</Text>
          </Notice>
        ) : null}
      </Reveal>

      <div className={styles.section}>
        <MetricList rows={rows} />
      </div>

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
