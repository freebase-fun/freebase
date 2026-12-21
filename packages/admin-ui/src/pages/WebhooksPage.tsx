import type {
  CollectionSortField,
  CollectionSortRule,
} from '@ds/components/inputs/CollectionControls';
import {
  matchesCollectionFilter,
  sortCollection,
} from '@ds/components/inputs/collectionQuery';
import type {
  FilterFieldDefinition,
  FilterGroupValue,
} from '@ds/components/inputs/FilterBuilder';
import {
  ViewModeToggle,
  type ViewModeOption,
} from '@ds/components/inputs/ViewModeToggle';
import { AlertBanner } from '@ds/components/primitives/AlertBanner';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { ModuleSidebar, type SidebarRow } from '@ds/components/widgets/ModuleSidebar';
import type { RecordFieldDef } from '@ds/components/widgets/RecordFormWidget';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { listUsers } from '../api/access';
import { queryKeys } from '../api/query-keys';
import { fetchSchema } from '../api/schema';
import {
  getTriggerStats,
  listJobAttempts,
  listJobs,
  listTriggers,
  retryJob,
} from '../api/triggers';
import type {
  SystemJobRecord,
  SystemTriggerRecord,
  TriggerHealthStats,
  TriggerKind,
} from '../api/types';
import { JobAttemptHistory } from '../components/displays/JobAttemptHistory';
import { AdminAppShell } from '../components/shells/AdminAppShell';
import { FailedDeliveriesWidget } from '../components/widgets/FailedDeliveriesWidget';
import { ItemDetailsWidget } from '../components/widgets/ItemDetailsWidget';
import {
  TriggersBrowserWidget,
  type TriggersViewMode,
} from '../components/widgets/TriggersBrowserWidget';
import {
  WebhooksWorkspaceWidget,
  formatTriggerDateTime,
  getJobStatusTone,
} from '../components/widgets/WebhooksWorkspaceWidget';
import { useAdminShellProps } from '../hooks/useAdminShellProps';
import { useNotificationsStore } from '../state/notifications-store';

export interface WebhooksPageProps {
  triggerId?: string;
  onSelectTrigger: (triggerId: string | undefined) => void;
  onNavigateTable?: (targetTable: string, targetFilter?: string) => void;
}

type TriggerCategory = 'all' | TriggerKind | 'paused' | 'failed-deliveries';

const CATEGORY_LABELS: Record<TriggerCategory, string> = {
  all: 'All triggers',
  data: 'Data',
  auth: 'Auth',
  schedule: 'Schedule',
  endpoint: 'Endpoint',
  paused: 'Paused',
  'failed-deliveries': 'Failed Deliveries',
};

const TRIGGERS_VIEW_MODE_STORAGE_KEY = 'freebase:triggers:view-mode';

const TRIGGERS_VIEW_MODE_OPTIONS: readonly ViewModeOption<TriggersViewMode>[] = [
  { value: 'grid', label: 'Grid view', icon: 'layout-dashboard' },
  { value: 'list', label: 'List view', icon: 'list' },
];

function loadTriggersViewMode(): TriggersViewMode {
  try {
    const stored = localStorage.getItem(TRIGGERS_VIEW_MODE_STORAGE_KEY);
    if (stored === 'grid' || stored === 'list') return stored;
  } catch {
    /* ignore storage errors */
  }
  return 'grid';
}

function matchesCategory(
  trigger: SystemTriggerRecord,
  category: TriggerCategory,
): boolean {
  switch (category) {
    case 'all':
    case 'failed-deliveries':
      return true;
    case 'paused':
      return !trigger.enabled || Boolean(trigger.paused_at);
    default:
      return trigger.kind === category;
  }
}

const INSPECTOR_TABS = [{ id: 'details', label: 'Details', icon: 'sliders' }];

const TRIGGER_FILTER_FIELDS: readonly FilterFieldDefinition[] = [
  {
    id: 'name',
    label: 'Name',
    type: 'text',
    operators: ['_icontains', '_starts_with', '_eq'],
  },
  {
    id: 'kind',
    label: 'Kind',
    type: 'enum',
    operators: ['_eq', '_neq'],
    choices: [
      { label: 'Data', value: 'data' },
      { label: 'Auth', value: 'auth' },
      { label: 'Schedule', value: 'schedule' },
      { label: 'Endpoint', value: 'endpoint' },
    ],
  },
  {
    id: 'enabled',
    label: 'Enabled',
    type: 'boolean',
    operators: ['_eq'],
  },
  {
    id: 'table_name',
    label: 'Table',
    type: 'text',
    operators: ['_icontains', '_eq'],
  },
];

const TRIGGER_SORT_FIELDS: readonly CollectionSortField[] = [
  { id: 'name', label: 'Name', kind: 'alpha' },
  { id: 'kind', label: 'Kind', kind: 'alpha' },
  { id: 'enabled', label: 'Enabled', kind: 'alpha' },
];

function formatJsonBlock(value: unknown): string {
  if (value === null || value === undefined) {
    return '—';
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '—';
  }
}

export function WebhooksPage({
  triggerId,
  onSelectTrigger,
  onNavigateTable,
}: WebhooksPageProps) {
  const shellProps = useAdminShellProps('webhooks');
  const queryClient = useQueryClient();

  const [activeCategory, setActiveCategory] = useState<TriggerCategory>('all');
  const [search, setSearch] = useState('');
  const [triggerFilters, setTriggerFilters] = useState<FilterGroupValue | null>(null);
  const [triggerSort, setTriggerSort] = useState<CollectionSortRule | null>(null);
  const [viewMode, setViewMode] = useState<TriggersViewMode>(loadTriggersViewMode);
  const [creatingTrigger, setCreatingTrigger] = useState(false);
  const [selectedJob, setSelectedJob] = useState<SystemJobRecord | null>(null);
  const [scrollToDeliveries, setScrollToDeliveries] = useState(false);
  const [retryingJob, setRetryingJob] = useState(false);

  const handleViewModeChange = (nextMode: TriggersViewMode) => {
    setViewMode(nextMode);
    try {
      localStorage.setItem(TRIGGERS_VIEW_MODE_STORAGE_KEY, nextMode);
    } catch {
      /* ignore storage errors */
    }
  };

  const triggersQuery = useQuery({
    queryKey: queryKeys.triggers,
    queryFn: listTriggers,
  });

  const triggerStatsQuery = useQuery({
    queryKey: queryKeys.triggerStats('24h'),
    queryFn: () => getTriggerStats('24h'),
    retry: false,
  });

  const failedCountQuery = useQuery({
    queryKey: queryKeys.failedJobs({ summary: true }),
    queryFn: () => listJobs({ status: 'failed', limit: 1, count: true }),
    retry: false,
  });

  const jobAttemptsQuery = useQuery({
    queryKey: queryKeys.jobAttempts(selectedJob?.id ?? ''),
    queryFn: () => {
      if (!selectedJob) {
        throw new Error('No job selected');
      }
      return listJobAttempts(selectedJob.id);
    },
    enabled: Boolean(selectedJob),
    retry: false,
  });

  const schemaQuery = useQuery({
    queryKey: queryKeys.schema,
    queryFn: fetchSchema,
  });

  const usersQuery = useQuery({
    queryKey: queryKeys.users(),
    queryFn: () => listUsers(),
  });

  const allTriggers = useMemo(() => triggersQuery.data ?? [], [triggersQuery.data]);
  const allTables = useMemo(() => schemaQuery.data?.tables ?? [], [schemaQuery.data]);
  const triggersTable = useMemo(
    () => allTables.find((t) => t.name === 'system_triggers'),
    [allTables],
  );
  const allUsers = useMemo(() => usersQuery.data?.data ?? [], [usersQuery.data]);

  const statsByTriggerId = useMemo<ReadonlyMap<string, TriggerHealthStats>>(() => {
    const map = new Map<string, TriggerHealthStats>();
    for (const stat of triggerStatsQuery.data ?? []) {
      map.set(stat.trigger_id, stat);
    }
    return map;
  }, [triggerStatsQuery.data]);

  const failedDeliveriesBadge = failedCountQuery.data?.total;

  const triggerStats = useMemo(() => {
    let data = 0;
    let auth = 0;
    let schedule = 0;
    let endpoint = 0;
    let paused = 0;
    for (const t of allTriggers) {
      if (t.kind === 'data') data += 1;
      else if (t.kind === 'auth') auth += 1;
      else if (t.kind === 'schedule') schedule += 1;
      else endpoint += 1;
      if (!t.enabled || Boolean(t.paused_at)) paused += 1;
    }
    return {
      all: allTriggers.length,
      data,
      auth,
      schedule,
      endpoint,
      paused,
    };
  }, [allTriggers]);

  const selectedTrigger = useMemo(() => {
    if (!triggerId) {
      return null;
    }
    return allTriggers.find((t) => t.id === triggerId) ?? null;
  }, [allTriggers, triggerId]);

  useEffect(() => {
    setSelectedJob(null);
  }, [selectedTrigger?.id]);

  const filteredTriggers = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matched = allTriggers.filter((t) => {
      if (!matchesCategory(t, activeCategory)) {
        return false;
      }
      if (!matchesCollectionFilter(t, triggerFilters)) {
        return false;
      }
      if (query.length === 0) {
        return true;
      }
      const inName = t.name.toLowerCase().includes(query);
      const inSlug = (t.slug ?? '').toLowerCase().includes(query);
      const inTable = (t.table_name ?? '').toLowerCase().includes(query);
      const inUrl = t.target_url.toLowerCase().includes(query);
      return inName || inSlug || inTable || inUrl;
    });
    return sortCollection(matched, triggerSort);
  }, [allTriggers, activeCategory, search, triggerFilters, triggerSort]);

  const categoryRows = useMemo<SidebarRow[]>(
    () => [
      {
        id: 'all',
        label: 'All triggers',
        icon: <Icon name="repeat" size={14} />,
        badge: triggerStats.all,
        active: activeCategory === 'all',
        onClick: () => setActiveCategory('all'),
      },
      {
        id: 'data',
        label: 'Data',
        icon: <Icon name="table" size={14} />,
        badge: triggerStats.data,
        active: activeCategory === 'data',
        onClick: () => setActiveCategory('data'),
      },
      {
        id: 'auth',
        label: 'Auth',
        icon: <Icon name="shield" size={14} />,
        badge: triggerStats.auth,
        active: activeCategory === 'auth',
        onClick: () => setActiveCategory('auth'),
      },
      {
        id: 'schedule',
        label: 'Schedule',
        icon: <Icon name="clock" size={14} />,
        badge: triggerStats.schedule,
        active: activeCategory === 'schedule',
        onClick: () => setActiveCategory('schedule'),
      },
      {
        id: 'endpoint',
        label: 'Endpoint',
        icon: <Icon name="globe" size={14} />,
        badge: triggerStats.endpoint,
        active: activeCategory === 'endpoint',
        onClick: () => setActiveCategory('endpoint'),
      },
      {
        id: 'paused',
        label: 'Paused',
        icon: <Icon name="eye-off" size={14} />,
        badge: triggerStats.paused,
        active: activeCategory === 'paused',
        onClick: () => setActiveCategory('paused'),
      },
      {
        id: 'failed-deliveries',
        label: 'Failed Deliveries',
        icon: <Icon name="alert-triangle" size={14} />,
        badge: failedDeliveriesBadge,
        active: activeCategory === 'failed-deliveries',
        onClick: () => setActiveCategory('failed-deliveries'),
      },
    ],
    [triggerStats, activeCategory, failedDeliveriesBadge],
  );

  const handleTriggerDeletedFromOverlay = () => {
    setSelectedJob(null);
    onSelectTrigger(undefined);
  };

  const handleTriggerDeletedFromBrowser = (deletedTriggerId: string) => {
    if (triggerId === deletedTriggerId) {
      setSelectedJob(null);
      onSelectTrigger(undefined);
    }
  };

  const handleInspectorRetry = async () => {
    if (
      !selectedJob ||
      retryingJob ||
      (selectedJob.status !== 'failed' && selectedJob.status !== 'completed')
    ) {
      return;
    }
    const isReplay = selectedJob.status === 'completed';
    setRetryingJob(true);
    try {
      const updated = await retryJob(selectedJob.id);
      setSelectedJob(updated);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.jobs(selectedJob.trigger_id),
        }),
        queryClient.invalidateQueries({ queryKey: ['system-jobs-failed'] }),
        queryClient.invalidateQueries({ queryKey: ['system-triggers-stats'] }),
        queryClient.invalidateQueries({
          queryKey: ['system-trigger-stat', selectedJob.trigger_id],
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.jobAttempts(selectedJob.id),
        }),
      ]);
      useNotificationsStore.getState().pushNotification({
        id: 'job-retry',
        variant: 'info',
        message: isReplay
          ? `Queued replay for job ${selectedJob.id.slice(0, 8)}.`
          : `Queued retry for job ${selectedJob.id.slice(0, 8)}.`,
      });
    } catch (err) {
      useNotificationsStore.getState().pushNotification({
        id: 'job-retry-error',
        variant: 'warning',
        message:
          err instanceof Error
            ? `${isReplay ? 'Replay' : 'Retry'} failed: ${err.message}`
            : `${isReplay ? 'Replay' : 'Retry'} failed.`,
      });
    } finally {
      setRetryingJob(false);
    }
  };

  const jobInspectorFields = useMemo<RecordFieldDef[]>(() => {
    if (!selectedJob) {
      return [];
    }
    return [
      {
        name: 'job_id',
        label: 'Job ID',
        type: 'text',
        value: selectedJob.id,
        mono: true,
        copyable: true,
        width: 'full',
      },
      {
        name: 'status',
        label: 'Status',
        type: 'badge',
        value: selectedJob.status,
        badgeTone: getJobStatusTone(selectedJob.status),
        width: 'half',
      },
      {
        name: 'event_type',
        label: 'Event Type',
        type: 'text',
        value: selectedJob.event_type,
        mono: true,
        width: 'half',
      },
      {
        name: 'http_status',
        label: 'HTTP Status',
        type: 'text',
        value:
          selectedJob.last_status_code !== null
            ? String(selectedJob.last_status_code)
            : '—',
        mono: true,
        width: 'half',
      },
      {
        name: 'attempts',
        label: 'Attempts',
        type: 'text',
        value: `${selectedJob.attempts} / ${selectedJob.max_attempts}`,
        mono: true,
        width: 'half',
      },
      {
        name: 'created_at',
        label: 'Created',
        type: 'text',
        value: formatTriggerDateTime(selectedJob.created_at),
        width: 'full',
      },
      {
        name: 'last_error',
        label: 'Last Error',
        type: 'textarea',
        value: selectedJob.last_error ?? '—',
        rows: 3,
        width: 'full',
      },
      {
        name: 'payload',
        label: 'Payload JSON',
        type: 'json',
        value: formatJsonBlock(selectedJob.payload),
        rows: 7,
        width: 'full',
      },
      {
        name: 'response_body',
        label: 'Response JSON',
        type: 'json',
        value: formatJsonBlock(selectedJob.response_body),
        rows: 6,
        width: 'full',
      },
    ];
  }, [selectedJob]);

  const triggersErrorMessage = triggersQuery.error ? triggersQuery.error.message : null;
  const hasActiveFilters =
    activeCategory !== 'all' ||
    search.trim().length > 0 ||
    Boolean(triggerFilters && triggerFilters.children.length > 0);

  return (
    <AdminAppShell
      {...shellProps}
      topBarBanner={
        triggersErrorMessage ? (
          <AlertBanner
            variant="warning"
            action={{
              label: 'Retry',
              onClick: () => {
                void triggersQuery.refetch();
              },
            }}
          >
            Failed to load triggers: {triggersErrorMessage}
          </AlertBanner>
        ) : undefined
      }
      sideBar={
        <ModuleSidebar
          title="Webhooks"
          titleAccessory={
            <ViewModeToggle
              options={TRIGGERS_VIEW_MODE_OPTIONS}
              value={viewMode}
              onChange={handleViewModeChange}
            />
          }
          headerAction={
            <IconButton
              icon="plus"
              size="sm"
              variant="ghost"
              label="New trigger"
              onClick={() => {
                setSelectedJob(null);
                setScrollToDeliveries(false);
                onSelectTrigger(undefined);
                setCreatingTrigger(true);
              }}
            />
          }
          searchPlaceholder="Search triggers…"
          searchValue={search}
          onSearchChange={setSearch}
          collectionFilter={{
            value: triggerFilters,
            fields: TRIGGER_FILTER_FIELDS,
            onChange: setTriggerFilters,
          }}
          collectionSort={{
            value: triggerSort,
            fields: TRIGGER_SORT_FIELDS,
            onChange: setTriggerSort,
            label: 'Sort triggers',
          }}
          rows={categoryRows}
        />
      }
      inspectorTitle={
        creatingTrigger
          ? 'New trigger'
          : selectedJob
            ? `Delivery ${selectedJob.id.slice(0, 8)}`
            : (selectedTrigger?.name ?? 'Details')
      }
      inspectorOpen={Boolean(selectedTrigger || selectedJob || creatingTrigger)}
      onInspectorOpenChange={(open) => {
        if (!open) {
          setCreatingTrigger(false);
          setSelectedJob(null);
          setScrollToDeliveries(false);
          onSelectTrigger(undefined);
        }
      }}
      inspectorTabs={
        selectedJob
          ? [{ id: 'details', label: 'Delivery', icon: 'send' }]
          : INSPECTOR_TABS
      }
      inspectorPanels={
        creatingTrigger
          ? {
              details: (
                <WebhooksWorkspaceWidget
                  mode="create"
                  trigger={null}
                  triggersTable={triggersTable}
                  tables={allTables}
                  users={allUsers}
                  isLoading={triggersQuery.isLoading || schemaQuery.isLoading}
                  loadError={triggersErrorMessage}
                  onRetryLoad={() => void triggersQuery.refetch()}
                  onCreateTriggerClick={() => setCreatingTrigger(true)}
                  onClose={() => setCreatingTrigger(false)}
                  onSaved={(savedRow) => {
                    setCreatingTrigger(false);
                    if (
                      typeof savedRow?.id === 'string' ||
                      typeof savedRow?.id === 'number'
                    ) {
                      onSelectTrigger(String(savedRow.id));
                    }
                  }}
                  onTriggerDeleted={handleTriggerDeletedFromOverlay}
                  selectedJobId={undefined}
                  onSelectJob={(job) => setSelectedJob(job)}
                  onNavigateTable={onNavigateTable}
                />
              ),
            }
          : selectedJob || selectedTrigger
            ? {
                details: selectedJob ? (
                  <ItemDetailsWidget
                    itemKey={`job:${selectedJob.id}`}
                    canEdit={false}
                    topBarExtra={
                      selectedTrigger ? (
                        <IconButton
                          icon="arrow-left"
                          size="sm"
                          variant="ghost"
                          label="Back to trigger"
                          onClick={() => {
                            setSelectedJob(null);
                            setScrollToDeliveries(true);
                          }}
                        />
                      ) : undefined
                    }
                    extraActions={(() => {
                      const isReplay = selectedJob.status === 'completed';
                      const canRetryOrReplay =
                        selectedJob.status === 'failed' || isReplay;
                      const actionLabel = retryingJob
                        ? isReplay
                          ? 'Replaying…'
                          : 'Retrying…'
                        : isReplay
                          ? 'Replay job'
                          : 'Retry job';
                      return (
                        <IconButton
                          icon={retryingJob ? 'loader' : 'rotate-cw'}
                          size="sm"
                          variant="ghost"
                          disabled={!canRetryOrReplay || retryingJob}
                          label={actionLabel}
                          onClick={() => void handleInspectorRetry()}
                        />
                      );
                    })()}
                    fields={jobInspectorFields}
                    rawJson={selectedJob}
                    extraCards={[
                      {
                        id: 'attempt-history',
                        title: 'Attempt History',
                        subtitle: jobAttemptsQuery.isPending
                          ? 'Loading…'
                          : `${(jobAttemptsQuery.data ?? []).length} ${(jobAttemptsQuery.data ?? []).length === 1 ? 'attempt' : 'attempts'}`,
                        content: (
                          <JobAttemptHistory
                            attempts={jobAttemptsQuery.data ?? []}
                            isLoading={jobAttemptsQuery.isPending}
                            errorMessage={
                              jobAttemptsQuery.error instanceof Error
                                ? jobAttemptsQuery.error.message
                                : null
                            }
                          />
                        ),
                      },
                    ]}
                  />
                ) : (
                  <WebhooksWorkspaceWidget
                    mode="edit"
                    trigger={selectedTrigger}
                    triggersTable={triggersTable}
                    tables={allTables}
                    users={allUsers}
                    isLoading={triggersQuery.isLoading || schemaQuery.isLoading}
                    loadError={triggersErrorMessage}
                    onRetryLoad={() => void triggersQuery.refetch()}
                    onCreateTriggerClick={() => {
                      setSelectedJob(null);
                      setScrollToDeliveries(false);
                      onSelectTrigger(undefined);
                      setCreatingTrigger(true);
                    }}
                    onClose={() => {
                      setSelectedJob(null);
                      setScrollToDeliveries(false);
                      onSelectTrigger(undefined);
                    }}
                    onTriggerDeleted={handleTriggerDeletedFromOverlay}
                    selectedJobId={undefined}
                    onSelectJob={(job) => setSelectedJob(job)}
                    onJobUpdated={(updated) => {
                      setSelectedJob((prev) =>
                        prev?.id === updated.id ? updated : prev,
                      );
                    }}
                    onJobDeleted={(deletedId) => {
                      setSelectedJob((prev) => (prev?.id === deletedId ? null : prev));
                    }}
                    onNavigateTable={onNavigateTable}
                    scrollToDeliveries={scrollToDeliveries}
                    onScrolledToDeliveries={() => setScrollToDeliveries(false)}
                  />
                ),
              }
            : undefined
      }
    >
      {activeCategory === 'failed-deliveries' ? (
        <FailedDeliveriesWidget
          triggers={allTriggers}
          activeJobId={selectedJob?.id}
          onSelectJob={(job) => {
            setCreatingTrigger(false);
            setScrollToDeliveries(false);
            if (triggerId) {
              onSelectTrigger(undefined);
            }
            setSelectedJob(job);
          }}
          onJobUpdated={(updated) => {
            setSelectedJob((prev) => (prev?.id === updated.id ? updated : prev));
          }}
          onJobDeleted={(deletedId) => {
            setSelectedJob((prev) => (prev?.id === deletedId ? null : prev));
          }}
        />
      ) : (
        <TriggersBrowserWidget
          triggers={filteredTriggers}
          statsByTriggerId={statsByTriggerId}
          totalTriggersCount={allTriggers.length}
          categoryLabel={CATEGORY_LABELS[activeCategory]}
          activeTriggerId={selectedTrigger?.id}
          isLoading={triggersQuery.isPending}
          viewMode={viewMode}
          hasActiveFilters={hasActiveFilters}
          onClearFilters={() => {
            setActiveCategory('all');
            setSearch('');
            setTriggerFilters(null);
          }}
          onSelectTrigger={(nextId) => {
            setCreatingTrigger(false);
            setScrollToDeliveries(false);
            onSelectTrigger(nextId);
          }}
          onDeletedTrigger={handleTriggerDeletedFromBrowser}
        />
      )}
    </AdminAppShell>
  );
}
