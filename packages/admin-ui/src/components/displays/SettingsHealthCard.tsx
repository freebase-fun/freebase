import { Button } from '@ds/components/primitives/Button';
import { Card } from '@ds/components/primitives/Card';
import { Chip } from '@ds/components/primitives/Chip';
import { Icon } from '@ds/components/primitives/Icon';
import { Notice } from '@ds/components/primitives/Notice';
import { Text } from '@ds/components/primitives/Text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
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

export function SettingsHealthCard() {
  const queryClient = useQueryClient();
  const [lastRefresh, setLastRefresh] = useState<SchemaRefreshResponse | null>(null);

  const healthQuery = useQuery({
    queryKey: queryKeys.health,
    queryFn: fetchHealth,
  });

  const schemaSnapshotQuery = useQuery({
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

  const healthError = healthQuery.error ? healthQuery.error.message : null;
  const refreshError = refreshMutation.error ? refreshMutation.error.message : null;

  const refreshedAt =
    lastRefresh?.refreshed_at ?? schemaSnapshotQuery.data?.refreshedAt ?? null;
  const tableCount =
    lastRefresh?.table_count ?? schemaSnapshotQuery.data?.tables.length ?? null;
  const warnings: SchemaWarning[] =
    lastRefresh?.warnings ?? schemaSnapshotQuery.data?.warnings ?? [];

  return (
    <div className={styles.stack}>
      <Card>
        <div className={styles.cardBody}>
          <div className={styles.cardHeader}>
            <div className={styles.headerText}>
              <Text preset="heading-lg">System Health</Text>
              <Text preset="body-sm" color="muted">
                Live API and Postgres connectivity probe via GET /system/health.
              </Text>
            </div>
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
          </div>

          {healthError ? (
            <Notice type="danger" title="Health check failed">
              <Text preset="body-sm">{healthError}</Text>
            </Notice>
          ) : null}

          {healthQuery.data ? (
            <div className={styles.metricsGrid}>
              <div className={styles.metricTile}>
                <Text preset="label-sm" color="muted">
                  API Status
                </Text>
                <div className={styles.metricValueRow}>
                  <Chip
                    label={healthQuery.data.status.toUpperCase()}
                    tone={
                      isHealthyStatus(healthQuery.data.status) ? 'success' : 'warning'
                    }
                    small
                  />
                </div>
              </div>

              <div className={styles.metricTile}>
                <Text preset="label-sm" color="muted">
                  Database
                </Text>
                <div className={styles.metricValueRow}>
                  <Chip
                    label={healthQuery.data.database.toUpperCase()}
                    tone={
                      isHealthyStatus(healthQuery.data.database) ? 'success' : 'danger'
                    }
                    small
                    outlined
                  />
                </div>
              </div>

              <div className={styles.metricTile}>
                <Text preset="label-sm" color="muted">
                  Timestamp
                </Text>
                <span className={styles.monoText}>{healthQuery.data.timestamp}</span>
              </div>
            </div>
          ) : healthQuery.isPending ? (
            <Text preset="body-sm" color="muted">
              Checking /system/health…
            </Text>
          ) : null}
        </div>
      </Card>

      <Card>
        <div className={styles.cardBody}>
          <div className={styles.cardHeader}>
            <div className={styles.headerText}>
              <Text preset="heading-lg">Postgres Schema Reload</Text>
              <Text preset="body-sm" color="muted">
                Re-introspects Postgres catalog tables, foreign keys, and indexes via POST
                /system/schema/refresh.
              </Text>
            </div>
            <Button
              type="button"
              small
              disabled={refreshMutation.isPending}
              onClick={() => {
                refreshMutation.mutate();
              }}
            >
              <span className={styles.buttonInner}>
                <Icon
                  name={refreshMutation.isPending ? 'loader' : 'rotate-cw'}
                  size={14}
                />
                <span>{refreshMutation.isPending ? 'Reloading…' : 'Reload schema'}</span>
              </span>
            </Button>
          </div>

          {refreshError ? (
            <Notice type="danger" title="Schema reload failed">
              <Text preset="body-sm">{refreshError}</Text>
            </Notice>
          ) : null}

          {lastRefresh ? (
            <Notice type="success" title="Schema cache refreshed">
              <Text preset="body-sm">
                Loaded {lastRefresh.table_count}{' '}
                {lastRefresh.table_count === 1 ? 'table' : 'tables'} at{' '}
                {lastRefresh.refreshed_at}.
              </Text>
            </Notice>
          ) : null}

          <div className={styles.metricsGrid}>
            <div className={styles.metricTile}>
              <Text preset="label-sm" color="muted">
                Managed tables
              </Text>
              <Text preset="heading-lg">
                {tableCount !== null ? String(tableCount) : '—'}
              </Text>
            </div>

            <div className={styles.metricTile}>
              <Text preset="label-sm" color="muted">
                Last refreshed at
              </Text>
              <span className={styles.monoText}>{refreshedAt ?? '—'}</span>
            </div>

            <div className={styles.metricTile}>
              <Text preset="label-sm" color="muted">
                Schema warnings
              </Text>
              <div className={styles.metricValueRow}>
                <Chip
                  label={
                    warnings.length === 0
                      ? '0 warnings'
                      : `${warnings.length} ${warnings.length === 1 ? 'warning' : 'warnings'}`
                  }
                  tone={warnings.length === 0 ? 'success' : 'warning'}
                  small
                  outlined
                />
              </div>
            </div>
          </div>

          <div className={styles.warningsSection}>
            <Text preset="label-base">Foreign-Key Index Diagnostics</Text>
            {warnings.length === 0 ? (
              <Text preset="body-sm" color="muted">
                No MISSING_FK_INDEX warnings detected in the current Postgres schema.
              </Text>
            ) : (
              warnings.map((warning) => (
                <div
                  key={`${warning.table}:${warning.columns.join(',')}:${warning.referencedTable}`}
                  className={styles.warningItem}
                >
                  <div className={styles.warningHeader}>
                    <Chip label={warning.code} tone="warning" small outlined />
                    <span className={styles.monoText}>
                      {warning.table} ({warning.columns.join(', ')}) →{' '}
                      {warning.referencedTable}
                    </span>
                  </div>
                  <Text preset="body-sm" color="muted">
                    {warning.message}
                  </Text>
                </div>
              ))
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}
