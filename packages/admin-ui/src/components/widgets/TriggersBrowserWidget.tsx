import { DataTable, type DataColumn } from '@ds/components/displays/DataTable';
import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Text } from '@ds/components/primitives/Text';
import { ModuleWorkspace } from '@ds/components/widgets/ModuleWorkspace';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { queryKeys } from '../../api/query-keys';
import { deleteTrigger, updateTrigger } from '../../api/triggers';
import type {
  SystemTriggerRecord,
  TriggerHealthStats,
  TriggerKind,
} from '../../api/types';
import { getTriggerKindIcon } from './WebhooksWorkspaceWidget';
import styles from './TriggersBrowserWidget.module.css';

export type TriggersViewMode = 'grid' | 'list';

export interface TriggersBrowserWidgetProps {
  triggers: SystemTriggerRecord[];
  statsByTriggerId?: ReadonlyMap<string, TriggerHealthStats>;
  totalTriggersCount: number;
  categoryLabel: string;
  activeTriggerId?: string;
  isLoading: boolean;
  viewMode: TriggersViewMode;
  hasActiveFilters: boolean;
  onClearFilters: () => void;
  onSelectTrigger: (triggerId: string) => void;
  onDeletedTrigger: (deletedId: string) => void;
}

const KIND_LABELS: Record<TriggerKind, string> = {
  data: 'Data',
  auth: 'Auth',
  schedule: 'Schedule',
  endpoint: 'Endpoint',
};

function getTriggerSubtitle(trigger: SystemTriggerRecord): string {
  if (trigger.kind === 'data') {
    const actionsText =
      trigger.actions && trigger.actions.length > 0 ? trigger.actions.join(', ') : null;
    const parts = [trigger.table_name, actionsText].filter(Boolean);
    return parts.length > 0 ? parts.join(' · ') : trigger.target_url;
  }
  if (trigger.kind === 'auth') {
    return trigger.actions && trigger.actions.length > 0
      ? trigger.actions.join(', ')
      : trigger.target_url;
  }
  if (trigger.kind === 'schedule') {
    return trigger.cron ?? trigger.target_url;
  }
  return trigger.slug ? `/system/automations/${trigger.slug}` : trigger.target_url;
}

export function TriggersBrowserWidget({
  triggers,
  statsByTriggerId,
  totalTriggersCount,
  categoryLabel,
  activeTriggerId,
  isLoading,
  viewMode,
  hasActiveFilters,
  onClearFilters,
  onSelectTrigger,
  onDeletedTrigger,
}: TriggersBrowserWidgetProps) {
  const queryClient = useQueryClient();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);

  const tableColumns = useMemo<DataColumn<SystemTriggerRecord>[]>(
    () => [
      {
        key: 'name',
        label: 'Name',
        meta: 'text',
        cellClassName: styles.tdName,
        editable: true,
        onCommitEdit: async (trigger, nextRaw) => {
          const trimmed = nextRaw.trim();
          if (!trimmed) return;
          await updateTrigger(trigger.id, { name: trimmed });
          await queryClient.invalidateQueries({ queryKey: queryKeys.triggers });
        },
      },
      {
        key: 'kind',
        label: 'Kind',
        meta: 'text',
      },
      {
        key: 'source',
        label: 'Source',
        meta: 'text',
        cellClassName: styles.tdMuted,
        render: (trigger) => {
          const source =
            trigger.kind === 'data'
              ? trigger.table_name
              : trigger.kind === 'schedule'
                ? trigger.cron
                : trigger.kind === 'endpoint'
                  ? trigger.slug
                  : null;
          return <span className={styles.monoTrunc}>{source ?? 'null'}</span>;
        },
      },
      {
        key: 'actions',
        label: 'Events',
        meta: 'text[]',
        cellClassName: styles.tdMuted,
      },
      {
        key: 'enabled',
        label: 'Status',
        meta: 'bool',
        render: (trigger) => (
          <div className={styles.statusChips}>
            <Chip
              label={trigger.enabled ? 'Enabled' : 'Paused'}
              tone="neutral"
              small
              active={!trigger.enabled}
              outlined={trigger.enabled}
            />
            {trigger.paused_at ? (
              <span
                title={
                  trigger.disabled_reason ?? 'Auto-paused after consecutive failures'
                }
              >
                <Chip label="Auto-paused" tone="warning" small />
              </span>
            ) : null}
          </div>
        ),
      },
      {
        key: 'health',
        label: 'Health (24h)',
        render: (trigger) => {
          const stat = statsByTriggerId?.get(trigger.id);
          if (!stat || (stat.success_count === 0 && stat.failed_count === 0)) {
            return <span className={styles.tdMuted}>—</span>;
          }
          if (stat.failed_count > 0) {
            return (
              <Chip
                label={`${stat.failed_count} failed`}
                tone="danger"
                small
                outlined
              />
            );
          }
          const pct =
            stat.success_rate !== null ? Math.round(stat.success_rate * 100) : 100;
          return <Chip label={`${pct}% ok`} tone="success" small outlined />;
        },
      },
      {
        key: 'target_url',
        label: 'Target URL',
        meta: 'text',
        cellClassName: styles.tdMuted,
        editable: true,
        onCommitEdit: async (trigger, nextRaw) => {
          const trimmed = nextRaw.trim();
          if (!trimmed) return;
          await updateTrigger(trigger.id, { target_url: trimmed });
          await queryClient.invalidateQueries({ queryKey: queryKeys.triggers });
        },
      },
      {
        key: 'created_at',
        label: 'Created',
        meta: 'timestamptz',
        cellClassName: styles.tdMuted,
      },
    ],
    [queryClient, statsByTriggerId],
  );

  const handleBulkDelete = async () => {
    const targets = triggers.filter((t) => selectedIds.has(t.id));
    await Promise.all(targets.map((t) => deleteTrigger(t.id)));
    for (const t of targets) {
      onDeletedTrigger(t.id);
    }
    setSelectedIds(new Set());
    await queryClient.invalidateQueries({ queryKey: queryKeys.triggers });
  };

  const isBleedTable =
    !isLoading && totalTriggersCount > 0 && triggers.length > 0 && viewMode === 'list';

  const selectedTriggers = triggers.filter((t) => selectedIds.has(t.id));
  const singleSelectedTrigger =
    selectedTriggers.length === 1 ? selectedTriggers[0] : undefined;

  const headerActions = (
    <>
      <IconButton
        icon="pencil"
        size="sm"
        variant="ghost"
        label={
          singleSelectedTrigger
            ? `Edit ${singleSelectedTrigger.name}`
            : 'Select a trigger to edit'
        }
        disabled={!singleSelectedTrigger}
        onClick={() => {
          if (singleSelectedTrigger) onSelectTrigger(singleSelectedTrigger.id);
        }}
      />
      <IconButton
        icon="trash-2"
        size="sm"
        variant="ghost"
        label={
          selectedTriggers.length > 0
            ? `Delete ${selectedTriggers.length} selected ${selectedTriggers.length === 1 ? 'trigger' : 'triggers'}`
            : 'Select triggers to delete'
        }
        disabled={selectedTriggers.length === 0}
        onClick={() => setBulkDeleteOpen(true)}
      />
    </>
  );

  return (
    <div className={styles.workspace}>
      <ModuleWorkspace
        layout={isBleedTable ? 'bleed' : 'padded'}
        title={categoryLabel}
        count={`${triggers.length} ${triggers.length === 1 ? 'trigger' : 'triggers'}`}
        actions={headerActions}
      >
        {isLoading ? (
          <div className={styles.emptyState}>
            <Icon name="loader" size={22} color="var(--fg-muted)" />
            <Text preset="body-sm" color="muted">
              Loading triggers…
            </Text>
          </div>
        ) : totalTriggersCount === 0 ? (
          <div className={styles.emptyState}>
            <span className={styles.emptyIconCircle} aria-hidden>
              <Icon name="repeat" size={22} color="var(--fg-muted)" />
            </span>
            <Text preset="label-base">No triggers yet</Text>
            <Text preset="body-sm" color="muted">
              Create your first webhook trigger for data events, auth events, schedules,
              or HTTP endpoints.
            </Text>
          </div>
        ) : triggers.length === 0 ? (
          <div className={styles.emptyState}>
            <span className={styles.emptyIconCircle} aria-hidden>
              <Icon name="repeat" size={22} color="var(--fg-muted)" />
            </span>
            <Text preset="label-base">No triggers match the current filter</Text>
            <Text preset="body-sm" color="muted">
              Try a different search term or switch categories.
            </Text>
            {hasActiveFilters ? (
              <Button type="button" outlined small onClick={onClearFilters}>
                Clear filters
              </Button>
            ) : null}
          </div>
        ) : viewMode === 'grid' ? (
          <div className={styles.grid}>
            {triggers.map((trigger) => {
              const isSelected = trigger.id === activeTriggerId;
              const subtitle = getTriggerSubtitle(trigger);

              return (
                <div
                  key={trigger.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  className={isSelected ? styles.gridCardSelected : styles.gridCard}
                  onClick={() => {
                    setSelectedIds(new Set([trigger.id]));
                    onSelectTrigger(trigger.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedIds(new Set([trigger.id]));
                      onSelectTrigger(trigger.id);
                    }
                  }}
                >
                  <div className={styles.cardTopRow}>
                    <div className={styles.cardIdentity}>
                      <span className={styles.avatarBadge} aria-hidden>
                        <Icon name={getTriggerKindIcon(trigger.kind)} size={16} />
                      </span>
                      <div className={styles.cardNameBlock}>
                        <span className={styles.cardTitle} title={trigger.name}>
                          {trigger.name}
                        </span>
                        <span className={styles.cardMonoSub} title={subtitle}>
                          {subtitle}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className={styles.cardChips}>
                    <Chip
                      label={KIND_LABELS[trigger.kind]}
                      tone="neutral"
                      small
                      outlined
                    />
                    <Chip
                      label={trigger.enabled ? 'Enabled' : 'Paused'}
                      tone="neutral"
                      small
                      active={!trigger.enabled}
                      outlined={trigger.enabled}
                    />
                    {trigger.paused_at ? (
                      <span
                        title={
                          trigger.disabled_reason ??
                          'Auto-paused after consecutive failures'
                        }
                      >
                        <Chip label="Auto-paused" tone="warning" small />
                      </span>
                    ) : null}
                    {(() => {
                      const stat = statsByTriggerId?.get(trigger.id);
                      if (!stat || (stat.success_count === 0 && stat.failed_count === 0)) {
                        return null;
                      }
                      if (stat.failed_count > 0) {
                        return (
                          <Chip
                            label={`${stat.failed_count} failed`}
                            tone="danger"
                            small
                            outlined
                          />
                        );
                      }
                      const pct =
                        stat.success_rate !== null
                          ? Math.round(stat.success_rate * 100)
                          : 100;
                      return (
                        <Chip
                          label={`${pct}% ok`}
                          tone="success"
                          small
                          outlined
                        />
                      );
                    })()}
                  </div>

                  <div className={styles.cardFooter}>
                    <span className={styles.cardUrl} title={trigger.target_url}>
                      {trigger.target_url}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <DataTable<SystemTriggerRecord>
            selectable
            selectedKeys={selectedIds}
            onSelectChange={setSelectedIds}
            columns={tableColumns}
            rows={triggers}
            rowKey={(trigger) => trigger.id}
            activeRowKey={activeTriggerId}
            onRowClick={(trigger) => onSelectTrigger(trigger.id)}
          />
        )}
      </ModuleWorkspace>

      <ConfirmDialog
        open={bulkDeleteOpen}
        onOpenChange={setBulkDeleteOpen}
        title={`Delete ${selectedIds.size} selected ${selectedIds.size === 1 ? 'trigger' : 'triggers'}?`}
        description="Permanently delete the selected triggers and their delivery configurations? This cannot be undone."
        confirmLabel={`Delete ${selectedIds.size} ${selectedIds.size === 1 ? 'trigger' : 'triggers'}`}
        variant="destructive"
        onConfirm={handleBulkDelete}
      />
    </div>
  );
}
