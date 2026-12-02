import { DataTable, type DataColumn } from '@ds/components/displays/DataTable';
import { InputBoolean } from '@ds/components/inputs/InputBoolean';
import { SearchBar } from '@ds/components/inputs/SearchBar';
import { Button } from '@ds/components/primitives/Button';
import { Card } from '@ds/components/primitives/Card';
import { Chip } from '@ds/components/primitives/Chip';
import { Icon } from '@ds/components/primitives/Icon';
import { Notice } from '@ds/components/primitives/Notice';
import { Reveal } from '@ds/components/primitives/Reveal';
import { StatusIndicator } from '@ds/components/primitives/StatusIndicator';
import { Text } from '@ds/components/primitives/Text';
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
          err instanceof Error ? err.message : 'Failed to update table broadcast switch.',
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
            : 'Failed to update one or more table broadcast switches.',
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

  const columns: DataColumn<SystemTableSwitchRecord>[] = useMemo(
    () => [
      {
        key: 'name',
        label: 'Table',
        render: (row) => (
          <div className={styles.tableNameWrap}>
            <span className={styles.tableNameCell}>{row.name}</span>
          </div>
        ),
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
        label: 'Row Event Broadcasts',
        width: '240px',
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
                label={row.websockets_enabled ? 'Enabled' : 'Disabled'}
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
    return (
      <div className={styles.workspace}>
        <SettingsHealthCard />
      </div>
    );
  }

  return (
    <div className={styles.workspace}>
      <div className={styles.header}>
        <Text preset="heading-xl">Singleton & Realtime</Text>
        <Text preset="body-sm" color="muted">
          Control the master WebSocket engine and choose which tables stream live row
          events.
        </Text>
      </div>

      <div className={styles.stack}>
        <Card>
          <div className={styles.cardBody}>
            <div className={styles.cardTitleBar}>
              <div className={styles.singletonTitleRow}>
                <Text preset="heading-lg">Realtime Engine</Text>
                <span className={styles.monoBadge}>
                  system_settings.websockets_enabled
                </span>
              </div>
              <span className={styles.endpointHint}>/system/websockets</span>
            </div>

            <Reveal
              open={Boolean(settingsError)}
              duration={500}
              className={styles.smoothReveal}
            >
              <div className={styles.revealSlot}>
                <Notice type="danger" title="Singleton settings error">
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
              </div>
            </Reveal>

            <div className={styles.masterGateBox}>
              <div className={styles.singletonInfo}>
                <div className={styles.singletonTitleRow}>
                  {settingsQuery.isPending ? (
                    <span className={styles.mutedDot} aria-hidden />
                  ) : globalEnabled ? (
                    <StatusIndicator
                      variant="live"
                      size="sm"
                      label="Realtime engine online"
                    />
                  ) : (
                    <span className={styles.mutedDot} aria-hidden />
                  )}
                  <Text preset="label-lg">Master Server Gate</Text>
                  <Chip
                    label={
                      settingsQuery.isPending
                        ? 'LOADING'
                        : globalEnabled
                          ? 'ONLINE'
                          : 'PAUSED'
                    }
                    tone={globalEnabled ? 'neutral' : 'warning'}
                    small
                    outlined
                  />
                </div>
                <Text preset="body-sm" color="muted">
                  Controls server-wide WebSocket connections; individual tables opt in to
                  live row event streaming below.
                </Text>
              </div>

              <div className={styles.masterSwitchControl}>
                <InputBoolean
                  checked={globalEnabled}
                  disabled={settingsQuery.isPending || updateSettingsMutation.isPending}
                  label={
                    settingsQuery.isPending
                      ? 'Loading…'
                      : globalEnabled
                        ? 'Enabled'
                        : 'Disabled'
                  }
                  onChange={(next) => {
                    updateSettingsMutation.mutate(next);
                  }}
                />
              </div>
            </div>

            <Reveal
              open={!settingsQuery.isPending && !globalEnabled}
              duration={500}
              className={styles.smoothReveal}
            >
              <div className={styles.revealSlot}>
                <Notice type="warning" title="Realtime engine paused globally">
                  <Text preset="body-sm">
                    Active WebSocket subscriptions are closed across the server and
                    per-table broadcast switches below are locked. Saved table opt-ins are
                    preserved and resume automatically when the engine returns online.
                  </Text>
                </Notice>
              </div>
            </Reveal>
          </div>
        </Card>

        <Card>
          <div className={styles.cardBody}>
            <div className={styles.tableHeader}>
              <div className={styles.header}>
                <div className={styles.singletonTitleRow}>
                  <Text preset="heading-lg">Per-Table Broadcasts</Text>
                  <span className={styles.monoBadge}>
                    system_tables.websockets_enabled
                  </span>
                </div>
                <Text preset="body-sm" color="muted">
                  Each table is off by default — opt tables in to broadcast INSERT,
                  UPDATE, and DELETE events when the Realtime Engine is online.
                </Text>
              </div>

              <div className={styles.tableHeaderMeta}>
                {!settingsQuery.isPending && !globalEnabled ? (
                  <span className={styles.gateLockedPill}>
                    <Icon name="lock" size={12} color="var(--fg-muted)" />
                    <span>Gate paused</span>
                  </span>
                ) : null}
                <Chip
                  label={`${enabledTableCount} / ${tableRows.length} enabled`}
                  tone="neutral"
                  small
                  outlined
                />
              </div>
            </div>

            <Reveal
              open={Boolean(tablesLoadError)}
              duration={500}
              className={styles.smoothReveal}
            >
              <div className={styles.revealSlot}>
                <Notice type="danger" title="Failed to load table switches">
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
              </div>
            </Reveal>

            <Reveal
              open={Boolean(tableSwitchError)}
              duration={500}
              className={styles.smoothReveal}
            >
              <div className={styles.revealSlot}>
                <Notice type="danger" title="Unable to update broadcast switch">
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
              </div>
            </Reveal>

            <div className={styles.toolbar}>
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
                    <span>User tables</span>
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
                    <span>System tables</span>
                    <span className={styles.segmentCount}>{systemTableRows.length}</span>
                  </button>
                </div>

                <div className={styles.searchWrap}>
                  <SearchBar
                    placeholder="Filter tables…"
                    value={searchQuery}
                    onChange={setSearchQuery}
                    ariaLabel="Filter tables by name"
                  />
                </div>
              </div>

              <div
                className={[styles.bulkActions, isGateLocked && styles.bulkActionsHidden]
                  .filter(Boolean)
                  .join(' ')}
                aria-hidden={isGateLocked}
              >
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
            </div>

            <div
              className={[styles.tableSection, isGateLocked && styles.tableSectionLocked]
                .filter(Boolean)
                .join(' ')}
            >
              {tableSwitchesQuery.isPending ? (
                <div className={styles.loadingBox}>
                  <Icon name="loader" size={16} color="var(--fg-muted)" />
                  <Text preset="body-sm" color="muted">
                    Loading /system/tables…
                  </Text>
                </div>
              ) : tableRows.length === 0 ? (
                <div className={styles.emptyBox}>
                  <Text preset="body-sm" color="muted">
                    No registered tables found in /system/tables.
                  </Text>
                </div>
              ) : filteredTableRows.length === 0 ? (
                <div className={styles.emptyBox}>
                  <Text preset="body-sm" color="muted">
                    No tables match the active scope or search filter.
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
                  columns={columns}
                  rows={filteredTableRows}
                  rowKey={(row) => row.id}
                />
              )}
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
