import { DataTable, type DataColumn } from '@ds/components/displays/DataTable';
import { InputBoolean } from '@ds/components/inputs/InputBoolean';
import { Button } from '@ds/components/primitives/Button';
import { Card } from '@ds/components/primitives/Card';
import { Chip } from '@ds/components/primitives/Chip';
import { Icon } from '@ds/components/primitives/Icon';
import { Notice } from '@ds/components/primitives/Notice';
import { Text } from '@ds/components/primitives/Text';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { queryKeys } from '../../api/query-keys';
import {
  fetchSettings,
  listTableSwitches,
  updateSettings,
  updateTableSwitch,
} from '../../api/settings';
import type { SystemTableSwitchRecord } from '../../api/types';
import { SettingsHealthCard } from '../displays/SettingsHealthCard';
import styles from './SettingsWorkspaceWidget.module.css';

export type SettingsSectionId = 'singleton' | 'health';

export interface SettingsWorkspaceWidgetProps {
  section: SettingsSectionId;
}

export function SettingsWorkspaceWidget({ section }: SettingsWorkspaceWidgetProps) {
  const queryClient = useQueryClient();
  const [pendingTableIds, setPendingTableIds] = useState<Set<string>>(() => new Set());
  const [tableSwitchError, setTableSwitchError] = useState<string | null>(null);

  const settingsQuery = useQuery({
    queryKey: queryKeys.settings,
    queryFn: fetchSettings,
    enabled: section === 'singleton',
  });

  const tableSwitchesQuery = useQuery({
    queryKey: queryKeys.tableSwitches,
    queryFn: listTableSwitches,
    enabled: section === 'singleton',
  });

  const updateSettingsMutation = useMutation({
    mutationFn: (websocketsEnabled: boolean) =>
      updateSettings({ websockets_enabled: websocketsEnabled }),
    onSuccess: async (updated) => {
      queryClient.setQueryData(queryKeys.settings, updated);
      await queryClient.invalidateQueries({ queryKey: queryKeys.settings });
    },
  });

  const handleToggleTableSwitch = useCallback(
    async (tableId: string, nextEnabled: boolean) => {
      setTableSwitchError(null);
      setPendingTableIds((prev) => {
        const next = new Set(prev);
        next.add(tableId);
        return next;
      });

      try {
        await updateTableSwitch(tableId, nextEnabled);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.tableSwitches }),
          queryClient.invalidateQueries({ queryKey: queryKeys.schema }),
        ]);
      } catch (err: unknown) {
        setTableSwitchError(
          err instanceof Error ? err.message : 'Failed to update table WebSocket switch.',
        );
      } finally {
        setPendingTableIds((prev) => {
          const next = new Set(prev);
          next.delete(tableId);
          return next;
        });
      }
    },
    [queryClient],
  );

  const tableRows = useMemo(
    () => tableSwitchesQuery.data ?? [],
    [tableSwitchesQuery.data],
  );

  const enabledTableCount = useMemo(
    () => tableRows.filter((row) => row.websockets_enabled).length,
    [tableRows],
  );

  const columns: DataColumn<SystemTableSwitchRecord>[] = useMemo(
    () => [
      {
        key: 'name',
        label: 'Table',
        render: (row) => <span className={styles.tableNameCell}>{row.name}</span>,
      },
      {
        key: 'kind',
        label: 'Kind',
        width: '140px',
        render: (row) => {
          const isSystem = row.name.startsWith('system_');
          return (
            <Chip
              label={isSystem ? 'System' : 'User'}
              tone={isSystem ? 'neutral' : 'primary'}
              small
              outlined
            />
          );
        },
      },
      {
        key: 'websockets_enabled',
        label: 'WebSocket Broadcasts',
        width: '200px',
        render: (row) => (
          <InputBoolean
            checked={row.websockets_enabled}
            disabled={pendingTableIds.has(row.id)}
            label={row.websockets_enabled ? 'Enabled' : 'Disabled'}
            onChange={(next) => {
              void handleToggleTableSwitch(row.id, next);
            }}
          />
        ),
      },
    ],
    [pendingTableIds, handleToggleTableSwitch],
  );

  if (section === 'health') {
    return (
      <div className={styles.workspace}>
        <div className={styles.header}>
          <Text preset="heading-xl">Health & Schema Sync</Text>
          <Text preset="body-sm" color="muted">
            Inspect live API + Postgres health and reload the server schema snapshot.
          </Text>
        </div>
        <SettingsHealthCard />
      </div>
    );
  }

  const settingsError = settingsQuery.error
    ? settingsQuery.error.message
    : updateSettingsMutation.error
      ? updateSettingsMutation.error.message
      : null;

  const tablesLoadError = tableSwitchesQuery.error
    ? tableSwitchesQuery.error.message
    : null;

  const globalEnabled = settingsQuery.data?.websockets_enabled ?? false;

  return (
    <div className={styles.workspace}>
      <div className={styles.header}>
        <Text preset="heading-xl">Singleton & Realtime</Text>
        <Text preset="body-sm" color="muted">
          Configure global system_settings and per-table WebSocket subscription switches.
        </Text>
      </div>

      <div className={styles.stack}>
        <Card>
          <div className={styles.cardBody}>
            <Text preset="heading-lg">Global Singleton (system_settings)</Text>

            {settingsError ? (
              <Notice type="danger" title="Singleton settings error">
                <div className={styles.singletonTitleRow}>
                  <Text preset="body-sm">{settingsError}</Text>
                  <Button
                    type="button"
                    outlined
                    small
                    onClick={() => {
                      void settingsQuery.refetch();
                    }}
                  >
                    Retry
                  </Button>
                </div>
              </Notice>
            ) : null}

            {settingsQuery.isPending ? (
              <div className={styles.loadingBox}>
                <Icon name="loader" size={16} color="var(--fg-muted)" />
                <Text preset="body-sm" color="muted">
                  Loading /system/settings…
                </Text>
              </div>
            ) : (
              <div className={styles.singletonRow}>
                <div className={styles.singletonInfo}>
                  <div className={styles.singletonTitleRow}>
                    <Text preset="label-lg">Global WebSockets</Text>
                    <span className={styles.monoCode}>websockets_enabled</span>
                    <Chip
                      label={globalEnabled ? 'LIVE' : 'PAUSED'}
                      tone={globalEnabled ? 'success' : 'warning'}
                      small
                      outlined
                    />
                  </div>
                  <Text preset="body-sm" color="muted">
                    Turning websockets_enabled off immediately closes active table
                    subscriptions across the server while preserving your per-table
                    switches below.
                  </Text>
                </div>

                <InputBoolean
                  checked={globalEnabled}
                  disabled={updateSettingsMutation.isPending}
                  label={globalEnabled ? 'Enabled' : 'Disabled'}
                  onChange={(next) => {
                    updateSettingsMutation.mutate(next);
                  }}
                />
              </div>
            )}

            {!settingsQuery.isPending && !globalEnabled ? (
              <Notice type="warning" title="Realtime subscriptions paused globally">
                <Text preset="body-sm">
                  Per-table switches below can still be edited and will take effect as
                  soon as global WebSockets are re-enabled.
                </Text>
              </Notice>
            ) : null}
          </div>
        </Card>

        <Card>
          <div className={styles.cardBody}>
            <div className={styles.tableHeader}>
              <div className={styles.header}>
                <Text preset="heading-lg">
                  Per-Table WebSocket Switches (system_tables)
                </Text>
                <Text preset="body-sm" color="muted">
                  Control which Postgres tables emit realtime row events over PATCH
                  /system/tables/:id.
                </Text>
              </div>
              <div className={styles.tableHeaderMeta}>
                <Chip
                  label={`${enabledTableCount} / ${tableRows.length} enabled`}
                  tone="neutral"
                  small
                  outlined
                />
              </div>
            </div>

            {tablesLoadError ? (
              <Notice type="danger" title="Failed to load table switches">
                <div className={styles.singletonTitleRow}>
                  <Text preset="body-sm">{tablesLoadError}</Text>
                  <Button
                    type="button"
                    outlined
                    small
                    onClick={() => {
                      void tableSwitchesQuery.refetch();
                    }}
                  >
                    Retry
                  </Button>
                </div>
              </Notice>
            ) : null}

            {tableSwitchError ? (
              <Notice type="danger" title="Unable to toggle table switch">
                <Text preset="body-sm">{tableSwitchError}</Text>
              </Notice>
            ) : null}

            {tableSwitchesQuery.isPending ? (
              <div className={styles.loadingBox}>
                <Icon name="loader" size={16} color="var(--fg-muted)" />
                <Text preset="body-sm" color="muted">
                  Loading /system/tables…
                </Text>
              </div>
            ) : tableRows.length === 0 ? (
              <Text preset="body-sm" color="muted">
                No registered tables found in /system/tables.
              </Text>
            ) : (
              <DataTable columns={columns} rows={tableRows} rowKey={(row) => row.id} />
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
