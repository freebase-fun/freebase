import { DataTable, type DataColumn } from '@ds/components/displays/DataTable';
import {
  CollectionControls,
  type CollectionSortField,
  type CollectionSortRule,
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
import { Button } from '@ds/components/primitives/Button';
import { Checkbox } from '@ds/components/primitives/Checkbox';
import { Chip } from '@ds/components/primitives/Chip';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Notice } from '@ds/components/primitives/Notice';
import { Reveal } from '@ds/components/primitives/Reveal';
import type { SelectOption } from '@ds/components/primitives/Select';
import { Text } from '@ds/components/primitives/Text';
import { Tooltip } from '@ds/components/primitives/Tooltip';
import type { RecordFieldDef } from '@ds/components/widgets/RecordFormWidget';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { FREEBASE_BASE_URL } from '../../api/client';
import { queryKeys } from '../../api/query-keys';
import { createRecord } from '../../api/records';
import { deleteJob, listJobs, retryJob } from '../../api/triggers';
import type {
  JobStatus,
  ManagedTableMetadata,
  SystemJobRecord,
  SystemTriggerRecord,
  SystemUserRecord,
  TriggerKind,
  TriggerRunAs,
} from '../../api/types';
import { useNotificationsStore } from '../../state/notifications-store';
import {
  DataRowFormDrawer,
  type DataRowFieldOverrideContext,
} from './DataRowFormDrawer';
import { ItemDetailsWidget } from './ItemDetailsWidget';
import styles from './WebhooksWorkspaceWidget.module.css';

type WorkspaceView = 'config' | 'jobs';

const NULL_SELECT_SENTINEL = '__freebase_null__';

const VIEW_MODE_OPTIONS: readonly ViewModeOption<WorkspaceView>[] = [
  { value: 'config', label: 'Config', icon: 'sliders' },
  { value: 'jobs', label: 'Deliveries', icon: 'send' },
];

const KIND_OPTIONS: SelectOption[] = [
  { value: 'data', label: 'Data' },
  { value: 'auth', label: 'Auth' },
  { value: 'schedule', label: 'Schedule' },
  { value: 'endpoint', label: 'Endpoint' },
];

const DATA_ACTION_OPTIONS = [
  { value: 'create', label: 'create' },
  { value: 'update', label: 'update' },
  { value: 'delete', label: 'delete' },
] as const;

const AUTH_EVENT_OPTIONS = [
  { value: 'login', label: 'login' },
  { value: 'logout', label: 'logout' },
  { value: 'password_reset', label: 'password_reset' },
] as const;

const ENDPOINT_MODE_OPTIONS: SelectOption[] = [
  { value: 'async', label: 'Async (queued job)' },
  { value: 'sync', label: 'Sync (return response)' },
];

const ENDPOINT_AUTH_OPTIONS: SelectOption[] = [
  { value: 'policy', label: 'Policy' },
  { value: 'authenticated', label: 'Authenticated' },
  { value: 'public', label: 'Public' },
  { value: 'secret', label: 'Webhook Secret' },
];

const JOB_FILTER_FIELDS: readonly FilterFieldDefinition[] = [
  {
    id: 'status',
    label: 'Status',
    type: 'enum',
    operators: ['_eq', '_neq'],
    choices: [
      { label: 'Pending', value: 'pending' },
      { label: 'Running', value: 'running' },
      { label: 'Completed', value: 'completed' },
      { label: 'Failed', value: 'failed' },
    ],
  },
  {
    id: 'event_type',
    label: 'Event',
    type: 'text',
    operators: ['_icontains', '_eq'],
  },
  {
    id: 'last_error',
    label: 'Error',
    type: 'text',
    operators: ['_icontains', '_nempty', '_empty'],
  },
];

const JOB_SORT_FIELDS: readonly CollectionSortField[] = [
  { id: 'created_at', label: 'Created', kind: 'date' },
  { id: 'status', label: 'Status', kind: 'alpha' },
  { id: 'attempts', label: 'Attempts', kind: 'numeric' },
];

export function getTriggerKindIcon(kind: TriggerKind): string {
  switch (kind) {
    case 'data':
      return 'table';
    case 'auth':
      return 'lock';
    case 'schedule':
      return 'clock';
    case 'endpoint':
      return 'globe';
  }
}

export function getTriggerKindLabel(kind: TriggerKind): string {
  switch (kind) {
    case 'data':
      return 'Data';
    case 'auth':
      return 'Auth';
    case 'schedule':
      return 'Schedule';
    case 'endpoint':
      return 'Endpoint';
  }
}

export function getJobStatusTone(
  status: JobStatus,
): 'neutral' | 'info' | 'success' | 'warning' | 'danger' {
  switch (status) {
    case 'completed':
      return 'success';
    case 'failed':
      return 'danger';
    case 'running':
      return 'info';
    case 'pending':
      return 'warning';
  }
}

export function formatTriggerDateTime(iso: string | null | undefined): string {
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

function isTriggerKind(value: unknown): value is TriggerKind {
  return (
    value === 'data' || value === 'auth' || value === 'schedule' || value === 'endpoint'
  );
}

function isTriggerRunAs(value: unknown): value is TriggerRunAs {
  return value === 'actor' || value === 'user' || value === 'none';
}

function parseWatchColumns(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === 'string');
      }
    } catch {
      return parseWatchColumns(trimmed);
    }
  }
  return [];
}

function useRetainedMessage(message: string | null | undefined): string {
  const [retained, setRetained] = useState(message ?? '');

  useEffect(() => {
    if (message) {
      setRetained(message);
    }
  }, [message]);

  return message ?? retained;
}

export interface WebhooksWorkspaceWidgetProps {
  mode: 'create' | 'edit';
  trigger: SystemTriggerRecord | null;
  triggersTable?: ManagedTableMetadata;
  tables: ManagedTableMetadata[];
  users: SystemUserRecord[];
  isLoading: boolean;
  loadError?: string | null;
  onRetryLoad?: () => void;
  onCreateTriggerClick: () => void;
  onClose?: () => void;
  onSaved?: (savedRow?: Record<string, unknown>) => void;
  onTriggerDeleted: (deletedTriggerId: string) => void;
  selectedJobId?: string;
  onSelectJob: (job: SystemJobRecord) => void;
  onJobUpdated?: (job: SystemJobRecord) => void;
  onJobDeleted?: (deletedJobId: string) => void;
}

export function WebhooksWorkspaceWidget({
  mode,
  trigger,
  triggersTable,
  tables,
  users,
  isLoading,
  loadError,
  onRetryLoad,
  onCreateTriggerClick,
  onClose,
  onSaved,
  onTriggerDeleted,
  selectedJobId,
  onSelectJob,
  onJobUpdated,
  onJobDeleted,
}: WebhooksWorkspaceWidgetProps) {
  const queryClient = useQueryClient();

  const [viewMode, setViewMode] = useState<WorkspaceView>('config');

  // Tracked draft values for cross-field UI dependencies
  const [draftKind, setDraftKind] = useState<TriggerKind>(
    mode === 'edit' && trigger ? trigger.kind : 'data',
  );
  const [draftRunAs, setDraftRunAs] = useState<TriggerRunAs>(
    mode === 'edit' && trigger ? trigger.run_as : 'actor',
  );
  const [watchColumnsText, setWatchColumnsText] = useState<string>(
    mode === 'edit' && trigger ? (trigger.watch_columns ?? []).join(', ') : '',
  );

  // Deliveries state
  const [jobSearch, setJobSearch] = useState('');
  const [jobFilters, setJobFilters] = useState<FilterGroupValue | null>(null);
  const [jobSort, setJobSort] = useState<CollectionSortRule | null>({
    fieldId: 'created_at',
    direction: 'desc',
  });
  const [selectedJobIds, setSelectedJobIds] = useState<Set<string>>(new Set());
  const [jobsActionBusy, setJobsActionBusy] = useState(false);
  const [jobActionError, setJobActionError] = useState<string | null>(null);

  useEffect(() => {
    if (mode === 'create') {
      setViewMode('config');
      setDraftKind('data');
      setDraftRunAs('actor');
      setWatchColumnsText('');
    } else if (trigger) {
      setDraftKind(trigger.kind);
      setDraftRunAs(trigger.run_as);
      setWatchColumnsText((trigger.watch_columns ?? []).join(', '));
    }
    setJobSearch('');
    setJobFilters(null);
    setSelectedJobIds(new Set());
    setJobActionError(null);
  }, [mode, trigger?.id, trigger]);

  const jobsQuery = useQuery({
    queryKey: queryKeys.jobs(trigger?.id),
    queryFn: () => listJobs(trigger?.id),
    enabled: mode === 'edit' && Boolean(trigger) && viewMode === 'jobs',
  });

  const allJobs = useMemo(() => jobsQuery.data ?? [], [jobsQuery.data]);

  const filteredJobs = useMemo(() => {
    const q = jobSearch.trim().toLowerCase();
    const matched = allJobs.filter((job) => {
      if (!matchesCollectionFilter(job, jobFilters)) {
        return false;
      }
      if (q.length === 0) {
        return true;
      }
      const inEvent = job.event_type.toLowerCase().includes(q);
      const inError = (job.last_error ?? '').toLowerCase().includes(q);
      const inId = job.id.toLowerCase().includes(q);
      const inStatus =
        job.last_status_code !== null && String(job.last_status_code).includes(q);
      return inEvent || inError || inId || inStatus;
    });
    return sortCollection(matched, jobSort, (job, fieldId) => {
      if (fieldId === 'created_at') return new Date(job.created_at).getTime();
      return (job as unknown as Record<string, unknown>)[fieldId];
    });
  }, [allJobs, jobSearch, jobFilters, jobSort]);

  const writableTables = useMemo(() => {
    const candidates = tables.filter((t) => !t.isView);
    const userTables = candidates
      .filter((t) => !t.isSystem)
      .sort((a, b) => a.name.localeCompare(b.name));
    const systemTables = candidates
      .filter((t) => t.isSystem)
      .sort((a, b) => a.name.localeCompare(b.name));
    return [...userTables, ...systemTables];
  }, [tables]);

  const retainedLoadError = useRetainedMessage(loadError);
  const retainedJobsError = useRetainedMessage(
    jobsQuery.error instanceof Error ? jobsQuery.error.message : null,
  );
  const retainedJobActionError = useRetainedMessage(jobActionError);

  const selectedJobs = useMemo(
    () => filteredJobs.filter((j) => selectedJobIds.has(j.id)),
    [filteredJobs, selectedJobIds],
  );
  const retryableSelectedJobs = useMemo(
    () => selectedJobs.filter((j) => j.status === 'failed'),
    [selectedJobs],
  );
  const deletableSelectedJobs = useMemo(
    () => selectedJobs.filter((j) => j.status !== 'running'),
    [selectedJobs],
  );

  const handleRetrySelectedJobs = async () => {
    if (!trigger || jobsActionBusy || retryableSelectedJobs.length === 0) {
      return;
    }
    setJobsActionBusy(true);
    setJobActionError(null);
    try {
      const updatedJobs = await Promise.all(
        retryableSelectedJobs.map((job) => retryJob(job.id)),
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.jobs(trigger.id) });
      for (const updated of updatedJobs) {
        onJobUpdated?.(updated);
      }
      setSelectedJobIds(new Set());
      useNotificationsStore.getState().pushNotification({
        id: 'job-retry',
        variant: 'info',
        message:
          updatedJobs.length === 1
            ? `Queued retry for job ${updatedJobs[0].id.slice(0, 8)}.`
            : `Queued retries for ${updatedJobs.length} failed jobs.`,
      });
    } catch (err) {
      setJobActionError(err instanceof Error ? err.message : 'Failed to retry job.');
    } finally {
      setJobsActionBusy(false);
    }
  };

  const handleDeleteSelectedJobs = async () => {
    if (!trigger || jobsActionBusy || deletableSelectedJobs.length === 0) {
      return;
    }
    setJobsActionBusy(true);
    setJobActionError(null);
    try {
      await Promise.all(deletableSelectedJobs.map((job) => deleteJob(job.id)));
      await queryClient.invalidateQueries({ queryKey: queryKeys.jobs(trigger.id) });
      for (const job of deletableSelectedJobs) {
        onJobDeleted?.(job.id);
      }
      setSelectedJobIds(new Set());
      useNotificationsStore.getState().pushNotification({
        id: 'job-delete',
        variant: 'info',
        message:
          deletableSelectedJobs.length === 1
            ? `Deleted job ${deletableSelectedJobs[0].id.slice(0, 8)}.`
            : `Deleted ${deletableSelectedJobs.length} jobs.`,
      });
    } catch (err) {
      setJobActionError(err instanceof Error ? err.message : 'Failed to delete job.');
    } finally {
      setJobsActionBusy(false);
    }
  };

  // Empty / loading / error states when table metadata or selected trigger is unavailable
  if (!triggersTable || (mode === 'edit' && !trigger)) {
    return (
      <ItemDetailsWidget
        itemKey="webhooks-empty"
        canEdit={false}
        notices={
          !isLoading && loadError ? (
            <Notice type="danger" title="Failed to load triggers">
              <div className={styles.noticeRow}>
                <p className={styles.noticeText}>{retainedLoadError}</p>
                {onRetryLoad ? (
                  <Button type="button" kind="primary" small onClick={onRetryLoad}>
                    Retry
                  </Button>
                ) : null}
              </div>
            </Notice>
          ) : undefined
        }
        extraActions={
          !isLoading && !loadError ? (
            <IconButton
              icon="plus"
              size="sm"
              variant="ghost"
              label="New trigger"
              onClick={onCreateTriggerClick}
            />
          ) : undefined
        }
        customBody={
          isLoading ? (
            <div className={styles.emptyState}>
              <div className={styles.emptyBody}>
                <Icon name="loader" size={20} color="var(--fg-muted)" />
                <Text preset="body-sm" color="muted">
                  Loading triggers…
                </Text>
              </div>
            </div>
          ) : !loadError ? (
            <div className={styles.emptyState}>
              <Text preset="body-sm" color="muted">
                Select a trigger from the browser to inspect or edit.
              </Text>
            </div>
          ) : undefined
        }
      />
    );
  }

  const activeKind: TriggerKind =
    mode === 'edit' && trigger ? trigger.kind : draftKind;

  const fieldOverrides: Record<
    string,
    (ctx: DataRowFieldOverrideContext) => RecordFieldDef
  > = {
    kind: (ctx) => {
      if (ctx.mode === 'edit') {
        return {
          ...ctx.defaultField,
          type: 'badge',
          value: getTriggerKindLabel(activeKind),
          badgeTone: 'neutral',
          readOnly: true,
        };
      }
      const currentKind = isTriggerKind(ctx.value) ? ctx.value : draftKind;
      return {
        ...ctx.defaultField,
        type: 'select',
        value: currentKind,
        options: KIND_OPTIONS,
        onChange: (next) => {
          if (isTriggerKind(next)) {
            setDraftKind(next);
            ctx.setValue(next);
            if (next === 'schedule' && draftRunAs === 'actor') {
              setDraftRunAs('none');
            }
          }
        },
      };
    },

    table_name: (ctx) => {
      const currentVal = typeof ctx.value === 'string' ? ctx.value : '';
      const opts: SelectOption[] = [
        { value: NULL_SELECT_SENTINEL, label: 'None (unset)' },
        ...writableTables.map((t) => ({ value: t.name, label: t.name })),
      ];
      if (currentVal && !opts.some((o) => o.value === currentVal)) {
        opts.splice(1, 0, { value: currentVal, label: currentVal });
      }
      return {
        ...ctx.defaultField,
        type: 'select',
        value:
          !ctx.isEditing && !currentVal
            ? ''
            : currentVal || NULL_SELECT_SENTINEL,
        options: opts,
        onChange: (next) => {
          const val = String(next);
          ctx.setValue(val === NULL_SELECT_SENTINEL ? null : val);
        },
      };
    },

    actions: (ctx) => {
      if (activeKind !== 'data' && activeKind !== 'auth') {
        return {
          ...ctx.defaultField,
          type: 'text',
          value: '—',
          readOnly: true,
        };
      }
      const selectedActions = parseStringArray(ctx.value);
      const actionOptions =
        activeKind === 'data' ? DATA_ACTION_OPTIONS : AUTH_EVENT_OPTIONS;
      return {
        ...ctx.defaultField,
        type: 'custom',
        value: selectedActions,
        render: (isReadOnly) => (
          <div className={styles.checkboxGroup}>
            {actionOptions.map((opt) => (
              <Checkbox
                key={opt.value}
                label={opt.label}
                checked={selectedActions.includes(opt.value)}
                disabled={Boolean(isReadOnly) || ctx.isSaving}
                onChange={(checked) => {
                  const next = checked
                    ? selectedActions.includes(opt.value)
                      ? selectedActions
                      : [...selectedActions, opt.value]
                    : selectedActions.filter((item) => item !== opt.value);
                  ctx.setValue(next.length > 0 ? next : null);
                }}
              />
            ))}
          </div>
        ),
      };
    },

    run_as: (ctx) => {
      const currentRunAs = isTriggerRunAs(ctx.value) ? ctx.value : draftRunAs;
      const runAsOptions: SelectOption[] =
        activeKind === 'schedule'
          ? [
              { value: 'user', label: 'User' },
              { value: 'none', label: 'None' },
            ]
          : [
              { value: 'actor', label: 'Actor' },
              { value: 'user', label: 'User' },
              { value: 'none', label: 'None' },
            ];
      return {
        ...ctx.defaultField,
        type: 'select',
        value: currentRunAs,
        options: runAsOptions,
        onChange: (next) => {
          if (isTriggerRunAs(next)) {
            setDraftRunAs(next);
            ctx.setValue(next);
          }
        },
      };
    },

    run_as_user_id: (ctx) => {
      if (draftRunAs !== 'user') {
        return {
          ...ctx.defaultField,
          type: 'text',
          value: '—',
          readOnly: true,
        };
      }
      const currentVal = typeof ctx.value === 'string' ? ctx.value : '';
      const opts: SelectOption[] = [
        { value: NULL_SELECT_SENTINEL, label: 'Select user…' },
        ...users.map((u) => ({
          value: u.id,
          label: u.email ? `${u.email} (${u.kind})` : `${u.id.slice(0, 8)} (${u.kind})`,
        })),
      ];
      if (currentVal && !opts.some((o) => o.value === currentVal)) {
        opts.splice(1, 0, { value: currentVal, label: currentVal });
      }
      return {
        ...ctx.defaultField,
        type: 'select',
        value:
          !ctx.isEditing && !currentVal
            ? ''
            : currentVal || NULL_SELECT_SENTINEL,
        options: opts,
        onChange: (next) => {
          const val = String(next);
          ctx.setValue(val === NULL_SELECT_SENTINEL ? null : val);
        },
      };
    },

    watch_columns: (ctx) => ({
      ...ctx.defaultField,
      type: 'text',
      value: ctx.isEditing
        ? watchColumnsText
        : parseStringArray(ctx.value).join(', '),
      placeholder: 'status, assignee_id (leave blank to watch all columns)',
      onChange: (next) => {
        const raw = typeof next === 'string' ? next : '';
        setWatchColumnsText(raw);
        const parsed = parseWatchColumns(raw);
        ctx.setValue(parsed.length > 0 ? parsed : null);
      },
    }),

    endpoint_mode: (ctx) => ({
      ...ctx.defaultField,
      type: 'select',
      value:
        typeof ctx.value === 'string' && ctx.value.length > 0
          ? ctx.value
          : 'async',
      options: ENDPOINT_MODE_OPTIONS,
      onChange: (next) => ctx.setValue(String(next)),
    }),

    endpoint_auth: (ctx) => ({
      ...ctx.defaultField,
      type: 'select',
      value:
        typeof ctx.value === 'string' && ctx.value.length > 0
          ? ctx.value
          : 'policy',
      options: ENDPOINT_AUTH_OPTIONS,
      onChange: (next) => ctx.setValue(String(next)),
    }),
  };

  const extraFields: RecordFieldDef[] | undefined =
    mode === 'edit' && trigger?.kind === 'endpoint'
      ? [
          {
            name: 'endpoint_url',
            label: 'Endpoint URL',
            type: 'text',
            value: `${FREEBASE_BASE_URL}/system/automations/${trigger.slug || trigger.id}`,
            readOnly: true,
            mono: true,
            copyable: true,
            width: 'full',
          },
        ]
      : undefined;

  const jobColumns: DataColumn<SystemJobRecord>[] = [
    {
      key: 'status',
      label: 'Status',
      width: '110px',
      render: (job) => (
        <Chip label={job.status} tone={getJobStatusTone(job.status)} small outlined />
      ),
    },
    {
      key: 'event_type',
      label: 'Event',
      render: (job) => <span className={styles.monoCell}>{job.event_type}</span>,
    },
    {
      key: 'attempts',
      label: 'Attempts',
      width: '96px',
      render: (job) => (
        <span className={styles.monoCell}>
          {job.attempts} / {job.max_attempts}
        </span>
      ),
    },
    {
      key: 'last_status_code',
      label: 'HTTP',
      width: '80px',
      render: (job) => (
        <span className={styles.monoCell}>{job.last_status_code ?? '—'}</span>
      ),
    },
    {
      key: 'last_error',
      label: 'Error',
      render: (job) => (
        <span className={styles.errorCell} title={job.last_error ?? undefined}>
          {job.last_error ?? '—'}
        </span>
      ),
    },
    {
      key: 'created_at',
      label: 'Created',
      width: '160px',
      render: (job) => (
        <span className={styles.mutedCell}>{formatTriggerDateTime(job.created_at)}</span>
      ),
    },
  ];

  const isJobsView = mode === 'edit' && viewMode === 'jobs';

  const hasNotices = Boolean(
    loadError || (isJobsView && (jobsQuery.isError || jobActionError)),
  );

  const extraNotices = hasNotices ? (
    <>
      <Reveal open={Boolean(loadError)} duration={400}>
        <Notice type="danger" title="Failed to refresh triggers">
          <div className={styles.noticeRow}>
            <p className={styles.noticeText}>{retainedLoadError}</p>
            {onRetryLoad ? (
              <Button type="button" kind="primary" small onClick={onRetryLoad}>
                Retry
              </Button>
            ) : null}
          </div>
        </Notice>
      </Reveal>

      <Reveal open={isJobsView && jobsQuery.isError} duration={400}>
        <Notice type="danger" title="Failed to load delivery jobs">
          <div className={styles.noticeRow}>
            <p className={styles.noticeText}>{retainedJobsError}</p>
            <Button
              type="button"
              kind="primary"
              small
              onClick={() => void jobsQuery.refetch()}
            >
              Retry
            </Button>
          </div>
        </Notice>
      </Reveal>

      <Reveal open={isJobsView && Boolean(jobActionError)} duration={400}>
        <Notice type="danger" title="Job action failed">
          <p className={styles.noticeText}>{retainedJobActionError}</p>
        </Notice>
      </Reveal>
    </>
  ) : undefined;

  const jobsToolbar = isJobsView ? (
    <div className={styles.jobsToolbarRow}>
      <div className={styles.jobsToolbarControls}>
        <CollectionControls
          search={{
            value: jobSearch,
            onChange: setJobSearch,
            placeholder: 'Search jobs by event or error…',
            label: 'Search delivery jobs',
          }}
          filter={{
            value: jobFilters,
            fields: JOB_FILTER_FIELDS,
            onChange: setJobFilters,
          }}
          sort={{
            value: jobSort,
            fields: JOB_SORT_FIELDS,
            onChange: setJobSort,
            label: 'Sort jobs',
          }}
        />
      </div>
      <div className={styles.jobsToolbarActions}>
        <Tooltip
          content={
            retryableSelectedJobs.length > 0
              ? `Retry ${retryableSelectedJobs.length} failed ${retryableSelectedJobs.length === 1 ? 'job' : 'jobs'}`
              : 'Select failed jobs to retry'
          }
          side="bottom"
        >
          <IconButton
            icon={jobsActionBusy ? 'loader' : 'rotate-cw'}
            size="sm"
            variant="ghost"
            disabled={retryableSelectedJobs.length === 0 || jobsActionBusy}
            label={
              retryableSelectedJobs.length > 0
                ? `Retry ${retryableSelectedJobs.length} failed ${retryableSelectedJobs.length === 1 ? 'job' : 'jobs'}`
                : 'Select failed jobs to retry'
            }
            onClick={() => void handleRetrySelectedJobs()}
          />
        </Tooltip>
        <Tooltip
          content={
            deletableSelectedJobs.length > 0
              ? `Delete ${deletableSelectedJobs.length} selected ${deletableSelectedJobs.length === 1 ? 'job' : 'jobs'}`
              : 'Select non-running jobs to delete'
          }
          side="bottom"
        >
          <IconButton
            icon="trash-2"
            size="sm"
            variant="ghost"
            disabled={deletableSelectedJobs.length === 0 || jobsActionBusy}
            label={
              deletableSelectedJobs.length > 0
                ? `Delete ${deletableSelectedJobs.length} selected ${deletableSelectedJobs.length === 1 ? 'job' : 'jobs'}`
                : 'Select non-running jobs to delete'
            }
            onClick={() => void handleDeleteSelectedJobs()}
          />
        </Tooltip>
      </div>
    </div>
  ) : undefined;

  const jobsBody = isJobsView ? (
    <>
      {jobsToolbar}
      {jobsQuery.isPending ? (
        <div className={styles.emptyState}>
          <div className={styles.emptyBody}>
            <Icon name="loader" size={20} color="var(--fg-muted)" />
            <Text preset="body-sm" color="muted">
              Loading delivery jobs…
            </Text>
          </div>
        </div>
      ) : (
        <DataTable<SystemJobRecord>
          selectable
          selectedKeys={selectedJobIds}
          onSelectChange={setSelectedJobIds}
          columns={jobColumns}
          rows={filteredJobs}
          rowKey={(job) => job.id}
          activeRowKey={selectedJobId}
          onRowClick={onSelectJob}
          emptyState={
            <div className={styles.emptyBody}>
              <Text preset="label-base">
                {allJobs.length === 0
                  ? 'No deliveries yet'
                  : 'No deliveries match the current filter'}
              </Text>
              <Text preset="body-sm" color="muted">
                {allJobs.length === 0
                  ? 'When this trigger fires, delivery attempts and responses will appear here.'
                  : 'Try clearing the search query or selecting a different status.'}
              </Text>
            </div>
          }
        />
      )}
    </>
  ) : undefined;

  return (
    <DataRowFormDrawer
      table={triggersTable}
      mode={mode}
      initialRow={mode === 'edit' && trigger ? trigger : undefined}
      onClose={() => onClose?.()}
      onSaved={(savedRow) => {
        const savedName =
          typeof savedRow?.name === 'string' && savedRow.name.length > 0
            ? savedRow.name
            : trigger?.name;
        useNotificationsStore.getState().pushNotification({
          id: mode === 'create' ? 'trigger-create' : 'trigger-save',
          variant: 'info',
          message:
            mode === 'create'
              ? savedName
                ? `Created trigger "${savedName}".`
                : 'Created trigger.'
              : savedName
                ? `Saved trigger "${savedName}".`
                : 'Saved trigger.',
        });
        onSaved?.(savedRow);
      }}
      onDeleted={(deletedId) => {
        useNotificationsStore.getState().pushNotification({
          id: 'trigger-delete',
          variant: 'info',
          message: trigger
            ? `Deleted trigger "${trigger.name}".`
            : 'Deleted trigger.',
        });
        onTriggerDeleted(deletedId);
      }}
      onDiscardExtra={() => {
        if (mode === 'edit' && trigger) {
          setDraftKind(trigger.kind);
          setDraftRunAs(trigger.run_as);
          setWatchColumnsText((trigger.watch_columns ?? []).join(', '));
        } else {
          setDraftKind('data');
          setDraftRunAs('actor');
          setWatchColumnsText('');
        }
      }}
      onCustomSubmit={
        mode === 'create'
          ? async (payload) => {
              const nextPayload: Record<string, unknown> = {
                ...payload,
                kind:
                  typeof payload.kind === 'string' && payload.kind.length > 0
                    ? payload.kind
                    : draftKind,
              };
              if (
                nextPayload.kind === 'schedule' &&
                (nextPayload.run_as === undefined || nextPayload.run_as === 'actor')
              ) {
                nextPayload.run_as = draftRunAs === 'user' ? 'user' : 'none';
              }
              return createRecord(triggersTable.routePath, nextPayload);
            }
          : undefined
      }
      topBarExtra={
        mode === 'edit' ? (
          <ViewModeToggle
            options={VIEW_MODE_OPTIONS}
            value={viewMode}
            ariaLabel="Trigger workspace view"
            onChange={setViewMode}
          />
        ) : undefined
      }
      extraActions={
        mode === 'edit' ? (
          <IconButton
            icon={jobsQuery.isFetching ? 'loader' : 'rotate-cw'}
            size="sm"
            variant="ghost"
            disabled={viewMode !== 'jobs' || jobsQuery.isFetching}
            label="Refresh delivery jobs"
            onClick={() => void jobsQuery.refetch()}
          />
        ) : undefined
      }
      extraNotices={extraNotices}
      customBody={jobsBody}
      fieldOverrides={fieldOverrides}
      extraFields={extraFields}
      extraInvalidateKeys={[queryKeys.triggers]}
      closeOnSave={false}
      deleteTitle="Delete trigger?"
      deleteDescription={
        trigger
          ? `Permanently delete "${trigger.name}"? Pending and historical delivery jobs for this trigger will also be removed.`
          : undefined
      }
      deleteConfirmLabel="Delete trigger"
    />
  );
}
