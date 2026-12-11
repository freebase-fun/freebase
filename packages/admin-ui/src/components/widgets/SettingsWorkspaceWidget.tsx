import { DataTable, type DataColumn } from '@ds/components/displays/DataTable';
import { CollectionControls } from '@ds/components/inputs/CollectionControls';
import { InputBoolean } from '@ds/components/inputs/InputBoolean';
import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { Icon } from '@ds/components/primitives/Icon';
import { Notice } from '@ds/components/primitives/Notice';
import { Reveal } from '@ds/components/primitives/Reveal';
import { StatusIndicator } from '@ds/components/primitives/StatusIndicator';
import { Text } from '@ds/components/primitives/Text';
import { ModuleWorkspace } from '@ds/components/widgets/ModuleWorkspace';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { queryKeys } from '../../api/query-keys';
import {
  fetchSettings,
  listTableSwitches,
  updateSettings,
  updateTableSwitch,
} from '../../api/settings';
import type { SystemSettingsRecord, SystemTableSwitchRecord } from '../../api/types';
import { SettingsHealthCard } from '../displays/SettingsHealthCard';
import styles from './SettingsWorkspaceWidget.module.css';

export type SettingsSectionId = 'singleton' | 'health';

type TableScopeFilter = 'all' | 'user' | 'system';

export interface SettingsWorkspaceWidgetProps {
  section: SettingsSectionId;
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
  const [scopeFilter, setScopeFilter] = useState<TableScopeFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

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

  const systemTableRows = useMemo(
    () => tableRows.filter((row) => row.name.startsWith('system_')),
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
      const isSystem = row.name.startsWith('system_');
      if (scopeFilter === 'user' && isSystem) return false;
      if (scopeFilter === 'system' && !isSystem) return false;
      if (normalizedSearch && !row.name.toLowerCase().includes(normalizedSearch)) {
        return false;
      }
      return true;
    });
  }, [tableRows, scopeFilter, searchQuery]);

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

  const latchedSettingsError = useLatchedText(settingsError);
  const latchedTablesLoadError = useLatchedText(tablesLoadError);
  const latchedTableSwitchError = useLatchedText(tableSwitchError);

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
        headerRender: () => masterSwitchNode,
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
    [
      isGateLocked,
      pendingTableIds,
      bulkPending,
      handleToggleTableSwitch,
      globalEnabled,
      settingsQuery.isPending,
      updateSettingsMutation.isPending,
    ],
  );

  if (section === 'health') {
    return (
      <ModuleWorkspace
        layout="padded"
        icon={<Icon name="check-circle" size={18} />}
        title="Health & Schema Sync"
        subtitle="Check API and Postgres health, review schema warnings, and trigger manual schema introspection."
      >
        <SettingsHealthCard />
      </ModuleWorkspace>
    );
  }

  const isPaused = !settingsQuery.isPending && !globalEnabled;
  const isBleedTable = !tableSwitchesQuery.isPending && filteredTableRows.length > 0;
  const hasAnyNotice = Boolean(
    settingsError || tablesLoadError || tableSwitchError || isPaused,
  );

  return (
    <ModuleWorkspace
      layout={isBleedTable ? 'bleed' : 'padded'}
      icon={<Icon name="sliders" size={18} />}
      title="WebSockets"
      subtitle="Control server-wide WebSockets and choose which tables stream live row events."
      count={`${enabledTableCount} / ${tableRows.length} enabled`}
      actions={!isBleedTable ? <div className={styles.masterSwitch}>{masterSwitchNode}</div> : undefined}
      toolbar={
        <div className={styles.toolbarFilters}>
          <div
            className={styles.segmentedControl}
            role="tablist"
            aria-label="Filter tables by scope"
          >
            <button
              type="button"
              role="tab"
              aria-selected={scopeFilter === 'all'}
              className={[
                styles.segmentBtn,
                scopeFilter === 'all' && styles.segmentBtnActive,
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => setScopeFilter('all')}
            >
              <span>All</span>
              <span className={styles.segmentCount}>{tableRows.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scopeFilter === 'user'}
              className={[
                styles.segmentBtn,
                scopeFilter === 'user' && styles.segmentBtnActive,
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => setScopeFilter('user')}
            >
              <span>User</span>
              <span className={styles.segmentCount}>{userTableRows.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scopeFilter === 'system'}
              className={[
                styles.segmentBtn,
                scopeFilter === 'system' && styles.segmentBtnActive,
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => setScopeFilter('system')}
            >
              <span>System</span>
              <span className={styles.segmentCount}>{systemTableRows.length}</span>
            </button>
          </div>

          <div className={styles.searchWrap}>
            <CollectionControls
              search={{
                value: searchQuery,
                onChange: setSearchQuery,
                placeholder: 'Search tables…',
                label: 'Search tables by name',
              }}
            />
          </div>
        </div>
      }
      toolbarEnd={
        !isGateLocked ? (
          <div className={styles.bulkActions}>
            <Button
              type="button"
              outlined
              small
              disabled={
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
        ) : undefined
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
            </Reveal>

            <Reveal
              open={Boolean(tablesLoadError)}
              duration={500}
              className={styles.smoothReveal}
            >
              <Notice type="danger" title="Failed to load tables">
                <div className={styles.noticeActionRow}>
                  <Text preset="body-sm">{latchedTablesLoadError}</Text>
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
            </Reveal>

            <Reveal
              open={Boolean(tableSwitchError)}
              duration={500}
              className={styles.smoothReveal}
            >
              <Notice type="danger" title="Unable to update table WebSockets">
                <div className={styles.noticeActionRow}>
                  <Text preset="body-sm">{latchedTableSwitchError}</Text>
                  <Button
                    type="button"
                    outlined
                    small
                    onClick={() => {
                      setTableSwitchError(null);
                    }}
                  >
                    Dismiss
                  </Button>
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
          <div className={styles.emptyBox}>
            <Text preset="body-sm" color="muted">
              No registered tables found.
            </Text>
          </div>
        ) : filteredTableRows.length === 0 ? (
          <div className={styles.emptyBox}>
            <Text preset="body-sm" color="muted">
              No tables match the active filter.
            </Text>
            <Button
              type="button"
              outlined
              small
              onClick={() => {
                setScopeFilter('all');
                setSearchQuery('');
              }}
            >
              Reset filters
            </Button>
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
