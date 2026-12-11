import { DataTable, type DataColumn } from '@ds/components/displays/DataTable';
import { CollectionControls } from '@ds/components/inputs/CollectionControls';
import { matchesCollectionFilter } from '@ds/components/inputs/collectionQuery';
import type {
  FilterFieldDefinition,
  FilterGroupValue,
} from '@ds/components/inputs/FilterBuilder';
import { InputBoolean } from '@ds/components/inputs/InputBoolean';
import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Notice } from '@ds/components/primitives/Notice';
import { Reveal } from '@ds/components/primitives/Reveal';
import { StatusIndicator } from '@ds/components/primitives/StatusIndicator';
import { Text } from '@ds/components/primitives/Text';
import { ModuleWorkspace } from '@ds/components/widgets/ModuleWorkspace';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { queryKeys } from '../../api/query-keys';
import { fetchSchema, refreshSchema } from '../../api/schema';
import {
  fetchHealth,
  fetchSettings,
  listTableSwitches,
  updateSettings,
  updateTableSwitch,
} from '../../api/settings';
import type {
  SchemaRefreshResponse,
  SchemaWarning,
  SystemSettingsRecord,
  SystemTableSwitchRecord,
} from '../../api/types';
import { SettingsHealthCard } from '../displays/SettingsHealthCard';
import styles from './SettingsWorkspaceWidget.module.css';

export type SettingsSectionId = 'singleton' | 'health';

export interface SettingsWorkspaceWidgetProps {
  section: SettingsSectionId;
}

const TABLE_FILTER_FIELDS: readonly FilterFieldDefinition[] = [
  {
    id: 'scope',
    label: 'Scope',
    type: 'enum',
    operators: ['_eq', '_neq'],
    choices: [
      { label: 'User', value: 'user' },
      { label: 'System', value: 'system' },
    ],
  },
];

function getTableSwitchFieldValue(
  row: SystemTableSwitchRecord,
  fieldId: string,
): unknown {
  if (fieldId === 'scope') {
    return row.name.startsWith('system_') ? 'system' : 'user';
  }
  return (row as unknown as Record<string, unknown>)[fieldId];
}

function useLatchedText(value: string | null): string {
  const [latched, setLatched] = useState<string>('');

  useEffect(() => {
    if (value !== null) {
      setLatched(value);
    }
  }, [value]);

  return value ?? latched;
}

export function SettingsWorkspaceWidget({ section }: SettingsWorkspaceWidgetProps) {
  const queryClient = useQueryClient();
  const [pendingTableIds, setPendingTableIds] = useState<Set<string>>(() => new Set());
  const [bulkPending, setBulkPending] = useState(false);
  const [tableSwitchError, setTableSwitchError] = useState<string | null>(null);
  const [tableFilters, setTableFilters] = useState<FilterGroupValue | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [lastRefresh, setLastRefresh] = useState<SchemaRefreshResponse | null>(null);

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

  const healthQuery = useQuery({
    queryKey: queryKeys.health,
    queryFn: fetchHealth,
    enabled: section === 'health',
  });

  const schemaQuery = useQuery({
    queryKey: queryKeys.schema,
    queryFn: fetchSchema,
    enabled: section === 'health',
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

  const updateSettingsMutation = useMutation({
    mutationFn: (websocketsEnabled: boolean) =>
      updateSettings({ websockets_enabled: websocketsEnabled }),
    onMutate: async (websocketsEnabled: boolean) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.settings });
      const previous = queryClient.getQueryData<SystemSettingsRecord>(queryKeys.settings);
      queryClient.setQueryData<SystemSettingsRecord>(queryKeys.settings, {
        websockets_enabled: websocketsEnabled,
      });
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(queryKeys.settings, context.previous);
      }
    },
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
          err instanceof Error
            ? err.message
            : 'Failed to update table WebSockets switch.',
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

  const handleBulkToggle = useCallback(
    async (targets: SystemTableSwitchRecord[], nextEnabled: boolean) => {
      if (targets.length === 0) return;

      setTableSwitchError(null);
      setBulkPending(true);
      setPendingTableIds((prev) => {
        const next = new Set(prev);
        for (const row of targets) {
          next.add(row.id);
        }
        return next;
      });

      try {
        await Promise.all(targets.map((row) => updateTableSwitch(row.id, nextEnabled)));
      } catch (err: unknown) {
        setTableSwitchError(
          err instanceof Error
            ? err.message
            : 'Failed to update one or more table WebSockets switches.',
        );
      } finally {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.tableSwitches }),
          queryClient.invalidateQueries({ queryKey: queryKeys.schema }),
        ]);
        setPendingTableIds((prev) => {
          const next = new Set(prev);
          for (const row of targets) {
            next.delete(row.id);
          }
          return next;
        });
        setBulkPending(false);
      }
    },
    [queryClient],
  );

  const tableRows = useMemo(
    () => tableSwitchesQuery.data ?? [],
    [tableSwitchesQuery.data],
  );

  const userTableRows = useMemo(
    () => tableRows.filter((row) => !row.name.startsWith('system_')),
    [tableRows],
  );

  const enabledTableCount = useMemo(
    () => tableRows.filter((row) => row.websockets_enabled).length,
    [tableRows],
  );

  const userTablesPendingEnable = useMemo(
    () => userTableRows.filter((row) => !row.websockets_enabled),
    [userTableRows],
  );

  const currentlyEnabledRows = useMemo(
    () => tableRows.filter((row) => row.websockets_enabled),
    [tableRows],
  );

  const filteredTableRows = useMemo(() => {
    const normalizedSearch = searchQuery.trim().toLowerCase();
    return tableRows.filter((row) => {
      if (!matchesCollectionFilter(row, tableFilters, getTableSwitchFieldValue)) {
        return false;
      }
      if (normalizedSearch && !row.name.toLowerCase().includes(normalizedSearch)) {
        return false;
      }
      return true;
    });
  }, [tableRows, tableFilters, searchQuery]);

  const globalEnabled = settingsQuery.data?.websockets_enabled ?? false;
  const isGateLocked = settingsQuery.isPending || !globalEnabled;

  const settingsError = settingsQuery.error
    ? settingsQuery.error.message
    : updateSettingsMutation.error
      ? updateSettingsMutation.error.message
      : null;

  const tablesLoadError = tableSwitchesQuery.error
    ? tableSwitchesQuery.error.message
    : null;

  const healthError = healthQuery.error
    ? healthQuery.error.message
    : refreshMutation.error
      ? refreshMutation.error.message
      : schemaQuery.error
        ? schemaQuery.error.message
        : null;

  const latchedSettingsError = useLatchedText(settingsError);
  const latchedTablesLoadError = useLatchedText(tablesLoadError);
  const latchedTableSwitchError = useLatchedText(tableSwitchError);
  const latchedHealthError = useLatchedText(healthError);

  const masterSwitchNode = (
    <div className={styles.masterHeaderSwitch}>
      <InputBoolean
        checked={globalEnabled}
        disabled={settingsQuery.isPending || updateSettingsMutation.isPending}
        label={
          settingsQuery.isPending ? 'Loading…' : globalEnabled ? 'Online' : 'Paused'
        }
        onChange={(next) => {
          updateSettingsMutation.mutate(next);
        }}
      />
      {settingsQuery.isPending ? (
        <span className={styles.mutedDot} aria-hidden />
      ) : globalEnabled ? (
        <StatusIndicator variant="live" size="sm" label="WebSockets online" />
      ) : (
        <span className={styles.mutedDot} aria-hidden />
      )}
    </div>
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
        label: 'Scope',
        width: '140px',
        render: (row) => {
          const isSystem = row.name.startsWith('system_');
          return (
            <Chip label={isSystem ? 'System' : 'User'} tone="neutral" small outlined />
          );
        },
      },
      {
        key: 'websockets_enabled',
        label: 'WebSockets',
        width: '180px',
        render: (row) => {
          const isRowBusy = pendingTableIds.has(row.id) || bulkPending;
          return (
            <div
              className={[styles.switchCell, isGateLocked && styles.switchCellLocked]
                .filter(Boolean)
                .join(' ')}
            >
              <InputBoolean
                checked={row.websockets_enabled}
                disabled={isGateLocked || isRowBusy}
                label={row.websockets_enabled ? 'On' : 'Off'}
                onChange={(next) => {
                  if (isGateLocked) return;
                  void handleToggleTableSwitch(row.id, next);
                }}
              />
            </div>
          );
        },
      },
    ],
    [isGateLocked, pendingTableIds, bulkPending, handleToggleTableSwitch],
  );

  if (section === 'health') {
    const refreshedAt = lastRefresh?.refreshed_at ?? schemaQuery.data?.refreshedAt ?? null;
    const tableCount = lastRefresh?.table_count ?? schemaQuery.data?.tables.length ?? null;
    const warnings: SchemaWarning[] =
      lastRefresh?.warnings ?? schemaQuery.data?.warnings ?? [];

    return (
      <ModuleWorkspace
        layout="padded"
        icon={<Icon name="check-circle" size={18} />}
        title="Health & Schema Sync"
        subtitle="Check API and Postgres health, review schema warnings, and trigger manual schema introspection."
        actions={
          <div className={styles.healthActions}>
            <IconButton
              icon={healthQuery.isFetching ? 'loader' : 'check-circle'}
              size="sm"
              variant="ghost"
              disabled={healthQuery.isFetching}
              label={healthQuery.isFetching ? 'Checking health…' : 'Check health'}
              onClick={() => {
                void healthQuery.refetch();
              }}
            />
            <IconButton
              icon={refreshMutation.isPending ? 'loader' : 'rotate-cw'}
              size="sm"
              variant="ghost"
              disabled={refreshMutation.isPending}
              label={refreshMutation.isPending ? 'Syncing schema…' : 'Sync schema'}
              onClick={() => {
                refreshMutation.mutate();
              }}
            />
          </div>
        }
        notices={
          healthError ? (
            <Reveal
              open={Boolean(healthError)}
              duration={500}
              className={styles.smoothReveal}
            >
              <Notice type="danger" title="Health & schema error">
                <div className={styles.noticeActionRow}>
                  <Text preset="body-sm">{latchedHealthError}</Text>
                  <IconButton
                    icon="rotate-cw"
                    size="sm"
                    variant="ghost"
                    label="Retry health and schema checks"
                    onClick={() => {
                      void healthQuery.refetch();
                      void schemaQuery.refetch();
                    }}
                  />
                </div>
              </Notice>
            </Reveal>
          ) : undefined
        }
      >
        <SettingsHealthCard
          health={healthQuery.data}
          isHealthPending={healthQuery.isPending}
          tableCount={tableCount}
          isSchemaPending={schemaQuery.isPending && !lastRefresh}
          warnings={warnings}
          refreshedAt={refreshedAt}
        />
      </ModuleWorkspace>
    );
  }

  const isPaused = !settingsQuery.isPending && !globalEnabled;
  const hasAnyNotice = Boolean(
    settingsError || tablesLoadError || tableSwitchError || isPaused,
  );

  return (
    <ModuleWorkspace
      layout="bleed"
      icon={<Icon name="sliders" size={18} />}
      title="WebSockets"
      subtitle="Control server-wide WebSockets and choose which tables stream live row events."
      count={`${enabledTableCount} / ${tableRows.length} enabled`}
      actions={<div className={styles.masterSwitch}>{masterSwitchNode}</div>}
      toolbar={
        <CollectionControls
          search={{
            value: searchQuery,
            onChange: setSearchQuery,
            placeholder: 'Search tables…',
            label: 'Search tables by name',
          }}
          filter={{
            value: tableFilters,
            fields: TABLE_FILTER_FIELDS,
            onChange: setTableFilters,
          }}
        />
      }
      toolbarEnd={
        <div className={styles.bulkActions}>
          <Button
            type="button"
            outlined
            small
            disabled={
              isGateLocked ||
              bulkPending ||
              tableSwitchesQuery.isPending ||
              userTablesPendingEnable.length === 0
            }
            onClick={() => {
              void handleBulkToggle(userTablesPendingEnable, true);
            }}
          >
            {bulkPending ? 'Updating…' : 'Enable user tables'}
          </Button>
          <Button
            type="button"
            secondary
            small
            disabled={
              isGateLocked ||
              bulkPending ||
              tableSwitchesQuery.isPending ||
              currentlyEnabledRows.length === 0
            }
            onClick={() => {
              void handleBulkToggle(currentlyEnabledRows, false);
            }}
          >
            Disable all
          </Button>
        </div>
      }
      notices={
        hasAnyNotice ? (
          <>
            <Reveal
              open={Boolean(settingsError)}
              duration={500}
              className={styles.smoothReveal}
            >
              <Notice type="danger" title="WebSockets settings error">
                <div className={styles.noticeActionRow}>
                  <Text preset="body-sm">{latchedSettingsError}</Text>
                  <IconButton
                    icon="rotate-cw"
                    size="sm"
                    variant="ghost"
                    label="Retry loading WebSockets settings"
                    onClick={() => {
                      void settingsQuery.refetch();
                    }}
                  />
                </div>
              </Notice>
            </Reveal>

            <Reveal
              open={Boolean(tablesLoadError)}
              duration={500}
              className={styles.smoothReveal}
            >
              <Notice type="danger" title="Failed to load tables">
                <div className={styles.noticeActionRow}>
                  <Text preset="body-sm">{latchedTablesLoadError}</Text>
                  <IconButton
                    icon="rotate-cw"
                    size="sm"
                    variant="ghost"
                    label="Retry loading tables"
                    onClick={() => {
                      void tableSwitchesQuery.refetch();
                    }}
                  />
                </div>
              </Notice>
            </Reveal>

            <Reveal
              open={Boolean(tableSwitchError)}
              duration={500}
              className={styles.smoothReveal}
            >
              <Notice type="danger" title="Unable to update table WebSockets">
                <div className={styles.noticeActionRow}>
                  <Text preset="body-sm">{latchedTableSwitchError}</Text>
                  <IconButton
                    icon="x"
                    size="sm"
                    variant="ghost"
                    label="Dismiss error"
                    onClick={() => {
                      setTableSwitchError(null);
                    }}
                  />
                </div>
              </Notice>
            </Reveal>

            <Reveal open={isPaused} duration={500} className={styles.smoothReveal}>
              <Notice type="warning" title="WebSockets are paused">
                <Text preset="body-sm">
                  WebSocket connections are closed and table switches are locked. Saved
                  opt-ins resume automatically when turned back on.
                </Text>
              </Notice>
            </Reveal>
          </>
        ) : undefined
      }
    >
      <div
        className={[styles.tableSection, isGateLocked && styles.tableSectionLocked]
          .filter(Boolean)
          .join(' ')}
      >
        {tableSwitchesQuery.isPending ? (
          <div className={styles.loadingBox}>
            <Icon name="loader" size={16} color="var(--fg-muted)" />
            <Text preset="body-sm" color="muted">
              Loading tables…
            </Text>
          </div>
        ) : tableRows.length === 0 ? (
          <div className={styles.emptyBoxWrap}>
            <div className={styles.emptyBox}>
              <Text preset="body-sm" color="muted">
                No registered tables found.
              </Text>
            </div>
          </div>
        ) : filteredTableRows.length === 0 ? (
          <div className={styles.emptyBoxWrap}>
            <div className={styles.emptyBox}>
              <Text preset="body-sm" color="muted">
                No tables match the active filter.
              </Text>
              <Button
                type="button"
                outlined
                small
                onClick={() => {
                  setTableFilters(null);
                  setSearchQuery('');
                }}
              >
                Reset filters
              </Button>
            </div>
          </div>
        ) : (
          <DataTable
            bleed
            stickyHeader
            gridLines
            density="compact"
            headerCase="normal"
            columns={columns}
            rows={filteredTableRows}
            rowKey={(row) => row.id}
          />
        )}
      </div>
    </ModuleWorkspace>
  );
}
