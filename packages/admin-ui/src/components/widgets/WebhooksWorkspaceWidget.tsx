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
import { Card } from '@ds/components/primitives/Card';
import { Checkbox } from '@ds/components/primitives/Checkbox';
import { Chip } from '@ds/components/primitives/Chip';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Notice } from '@ds/components/primitives/Notice';
import { Reveal } from '@ds/components/primitives/Reveal';
import type { SelectOption } from '@ds/components/primitives/Select';
import { Text } from '@ds/components/primitives/Text';
import { ModuleWorkspace } from '@ds/components/widgets/ModuleWorkspace';
import {
  RecordFormWidget,
  type RecordFieldDef,
} from '@ds/components/widgets/RecordFormWidget';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FREEBASE_BASE_URL } from '../../api/client';
import { queryKeys } from '../../api/query-keys';
import {
  deleteJob,
  deleteTrigger,
  listJobs,
  retryJob,
  updateTrigger,
  type UpdateTriggerInput,
} from '../../api/triggers';
import type {
  EndpointAuthMode,
  EndpointMode,
  JobStatus,
  ManagedTableMetadata,
  SystemJobRecord,
  SystemTriggerRecord,
  SystemUserRecord,
  TriggerKind,
  TriggerRunAs,
} from '../../api/types';
import { useNotificationsStore } from '../../state/notifications-store';
import styles from './WebhooksWorkspaceWidget.module.css';

type WorkspaceView = 'config' | 'jobs';
type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';
type JobStatusFilter = 'all' | JobStatus;

const VIEW_MODE_OPTIONS: readonly ViewModeOption<WorkspaceView>[] = [
  { value: 'config', label: 'Config', icon: 'sliders' },
  { value: 'jobs', label: 'Deliveries', icon: 'activity' },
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

const JOB_STATUS_CHIPS: readonly { id: JobStatusFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'failed', label: 'Failed' },
  { id: 'pending', label: 'Pending' },
  { id: 'running', label: 'Running' },
  { id: 'completed', label: 'Completed' },
];

export function getTriggerKindIcon(kind: TriggerKind): string {
  switch (kind) {
    case 'data':
      return 'database';
    case 'auth':
      return 'lock';
    case 'schedule':
      return 'clock';
    case 'endpoint':
      return 'zap';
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

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const setB = new Set(b);
  return a.every((item) => setB.has(item));
}

function parseWatchColumns(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function formatFilterJson(filter: Record<string, unknown> | null): string {
  if (!filter || Object.keys(filter).length === 0) {
    return '';
  }
  try {
    return JSON.stringify(filter, null, 2);
  } catch {
    return '';
  }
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
  trigger: SystemTriggerRecord | null;
  tables: ManagedTableMetadata[];
  users: SystemUserRecord[];
  isLoading: boolean;
  loadError?: string | null;
  onRetryLoad?: () => void;
  onCreateTriggerClick: () => void;
  onTriggerDeleted: (deletedTriggerId: string) => void;
  selectedJobId?: string;
  onSelectJob: (job: SystemJobRecord) => void;
  onJobUpdated?: (job: SystemJobRecord) => void;
  onJobDeleted?: (deletedJobId: string) => void;
}

export function WebhooksWorkspaceWidget({
  trigger,
  tables,
  users,
  isLoading,
  loadError,
  onRetryLoad,
  onCreateTriggerClick,
  onTriggerDeleted,
  selectedJobId,
  onSelectJob,
  onJobUpdated,
  onJobDeleted,
}: WebhooksWorkspaceWidgetProps) {
  const queryClient = useQueryClient();

  const [viewMode, setViewMode] = useState<WorkspaceView>('config');

  // Shared draft fields
  const [name, setName] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [targetUrl, setTargetUrl] = useState('');
  const [runAs, setRunAs] = useState<TriggerRunAs>('none');
  const [runAsUserId, setRunAsUserId] = useState('');
  const [maxAttempts, setMaxAttempts] = useState('5');
  const [timeoutMs, setTimeoutMs] = useState('10000');
  const [tokenTtlSeconds, setTokenTtlSeconds] = useState('600');
  const [newSigningSecret, setNewSigningSecret] = useState('');

  // Kind-specific draft fields
  const [tableName, setTableName] = useState('');
  const [actions, setActions] = useState<string[]>([]);
  const [watchColumnsText, setWatchColumnsText] = useState('');
  const [filterJsonText, setFilterJsonText] = useState('');
  const [cron, setCron] = useState('');
  const [slug, setSlug] = useState('');
  const [endpointMode, setEndpointMode] = useState<EndpointMode>('async');
  const [endpointAuth, setEndpointAuth] = useState<EndpointAuthMode>('policy');
  const [newWebhookSecret, setNewWebhookSecret] = useState('');

  // Save / delete state
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  // Deliveries state
  const [jobSearch, setJobSearch] = useState('');
  const [jobFilters, setJobFilters] = useState<FilterGroupValue | null>(null);
  const [jobSort, setJobSort] = useState<CollectionSortRule | null>({
    fieldId: 'created_at',
    direction: 'desc',
  });
  const [jobStatusFilter, setJobStatusFilter] = useState<JobStatusFilter>('all');
  const [busyJobId, setBusyJobId] = useState<string | null>(null);
  const [jobActionError, setJobActionError] = useState<string | null>(null);

  const lastTriggerIdRef = useRef<string | undefined>(undefined);

  const hydrateFromTrigger = (t: SystemTriggerRecord) => {
    setName(t.name);
    setEnabled(t.enabled);
    setTargetUrl(t.target_url);
    setRunAs(t.run_as);
    setRunAsUserId(t.run_as_user_id ?? '');
    setMaxAttempts(String(t.max_attempts));
    setTimeoutMs(String(t.timeout_ms));
    setTokenTtlSeconds(String(t.token_ttl_seconds));
    setNewSigningSecret('');
    setTableName(t.table_name ?? '');
    setActions(t.actions ? [...t.actions] : []);
    setWatchColumnsText((t.watch_columns ?? []).join(', '));
    setFilterJsonText(formatFilterJson(t.filter));
    setCron(t.cron ?? '');
    setSlug(t.slug ?? '');
    setEndpointMode(t.endpoint_mode);
    setEndpointAuth(t.endpoint_auth);
    setNewWebhookSecret('');
    setSaveError(null);
  };

  useEffect(() => {
    if (!trigger) {
      lastTriggerIdRef.current = undefined;
      return;
    }
    if (lastTriggerIdRef.current !== trigger.id) {
      lastTriggerIdRef.current = trigger.id;
      hydrateFromTrigger(trigger);
      setDeleteDialogOpen(false);
      setJobSearch('');
      setJobStatusFilter('all');
      setJobActionError(null);
    }
  }, [trigger]);

  const jobsQuery = useQuery({
    queryKey: queryKeys.jobs(trigger?.id),
    queryFn: () => listJobs(trigger?.id),
    enabled: Boolean(trigger) && viewMode === 'jobs',
  });

  const allJobs = useMemo(() => jobsQuery.data ?? [], [jobsQuery.data]);

  const filteredJobs = useMemo(() => {
    const q = jobSearch.trim().toLowerCase();
    const matched = allJobs.filter((job) => {
      if (jobStatusFilter !== 'all' && job.status !== jobStatusFilter) {
        return false;
      }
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
  }, [allJobs, jobStatusFilter, jobSearch, jobFilters, jobSort]);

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

  const tableOptions = useMemo<SelectOption[]>(() => {
    const opts = writableTables.map((t) => ({ value: t.name, label: t.name }));
    if (tableName && !opts.some((o) => o.value === tableName)) {
      opts.unshift({ value: tableName, label: tableName });
    }
    return opts;
  }, [writableTables, tableName]);

  const userOptions = useMemo<SelectOption[]>(() => {
    const opts = users.map((u) => ({
      value: u.id,
      label: u.email ? `${u.email} (${u.kind})` : `${u.id.slice(0, 8)} (${u.kind})`,
    }));
    if (runAsUserId && !opts.some((o) => o.value === runAsUserId)) {
      opts.unshift({ value: runAsUserId, label: runAsUserId });
    }
    return [{ value: '', label: 'Select user…' }, ...opts];
  }, [users, runAsUserId]);

  const filterJsonError = useMemo<string | undefined>(() => {
    if (!trigger || trigger.kind !== 'data') {
      return undefined;
    }
    const trimmed = filterJsonText.trim();
    if (trimmed.length === 0) {
      return undefined;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return 'Filter JSON must be a JSON object.';
      }
      return undefined;
    } catch {
      return 'Invalid JSON syntax.';
    }
  }, [trigger, filterJsonText]);

  const isDirty = useMemo(() => {
    if (!trigger) {
      return false;
    }
    if (name.trim() !== trigger.name) return true;
    if (enabled !== trigger.enabled) return true;
    if (targetUrl.trim() !== trigger.target_url) return true;
    if (runAs !== trigger.run_as) return true;
    if (runAs === 'user' && runAsUserId !== (trigger.run_as_user_id ?? '')) return true;
    if (maxAttempts.trim() !== String(trigger.max_attempts)) return true;
    if (timeoutMs.trim() !== String(trigger.timeout_ms)) return true;
    if (tokenTtlSeconds.trim() !== String(trigger.token_ttl_seconds)) return true;
    if (newSigningSecret.length > 0) return true;

    if (trigger.kind === 'data') {
      if (tableName !== (trigger.table_name ?? '')) return true;
      if (!sameStringSet(actions, trigger.actions ?? [])) return true;
      if (
        !sameStringSet(parseWatchColumns(watchColumnsText), trigger.watch_columns ?? [])
      ) {
        return true;
      }
      if (filterJsonText.trim() !== formatFilterJson(trigger.filter).trim()) {
        return true;
      }
    } else if (trigger.kind === 'auth') {
      if (!sameStringSet(actions, trigger.actions ?? [])) return true;
    } else if (trigger.kind === 'schedule') {
      if (cron.trim() !== (trigger.cron ?? '')) return true;
    } else {
      if (slug.trim() !== (trigger.slug ?? '')) return true;
      if (endpointMode !== trigger.endpoint_mode) return true;
      if (endpointAuth !== trigger.endpoint_auth) return true;
      if (newWebhookSecret.length > 0) return true;
    }

    return false;
  }, [
    trigger,
    name,
    enabled,
    targetUrl,
    runAs,
    runAsUserId,
    maxAttempts,
    timeoutMs,
    tokenTtlSeconds,
    newSigningSecret,
    tableName,
    actions,
    watchColumnsText,
    filterJsonText,
    cron,
    slug,
    endpointMode,
    endpointAuth,
    newWebhookSecret,
  ]);

  const validationError = useMemo<string | null>(() => {
    if (!trigger) {
      return null;
    }
    if (name.trim().length === 0) {
      return 'Trigger name is required.';
    }
    if (targetUrl.trim().length === 0) {
      return 'Target URL is required.';
    }
    if (runAs === 'user' && !runAsUserId) {
      return 'Select a user when Run As is set to user.';
    }
    const parsedAttempts = Number(maxAttempts);
    if (!Number.isInteger(parsedAttempts) || parsedAttempts < 1) {
      return 'Max attempts must be a positive integer.';
    }
    const parsedTimeout = Number(timeoutMs);
    if (!Number.isInteger(parsedTimeout) || parsedTimeout < 500) {
      return 'Timeout must be at least 500 ms.';
    }
    const parsedTtl = Number(tokenTtlSeconds);
    if (!Number.isInteger(parsedTtl) || parsedTtl < 10) {
      return 'Token TTL must be at least 10 seconds.';
    }
    if (trigger.kind === 'data') {
      if (!tableName) {
        return 'Select a target table.';
      }
      if (actions.length === 0) {
        return 'Select at least one data action.';
      }
      if (filterJsonError) {
        return filterJsonError;
      }
    } else if (trigger.kind === 'auth') {
      if (actions.length === 0) {
        return 'Select at least one auth event.';
      }
    } else if (trigger.kind === 'schedule') {
      if (cron.trim().length === 0) {
        return 'Cron expression is required.';
      }
    }
    return null;
  }, [
    trigger,
    name,
    targetUrl,
    runAs,
    runAsUserId,
    maxAttempts,
    timeoutMs,
    tokenTtlSeconds,
    tableName,
    actions,
    filterJsonError,
    cron,
  ]);

  const retainedLoadError = useRetainedMessage(loadError);
  const retainedSaveError = useRetainedMessage(saveError);
  const retainedJobsError = useRetainedMessage(
    jobsQuery.error instanceof Error ? jobsQuery.error.message : null,
  );
  const retainedJobActionError = useRetainedMessage(jobActionError);

  const toggleAction = (value: string, checked: boolean) => {
    setActions((prev) => {
      if (checked) {
        return prev.includes(value) ? prev : [...prev, value];
      }
      return prev.filter((item) => item !== value);
    });
    setSaveError(null);
  };

  const handleDiscard = () => {
    if (!trigger) {
      return;
    }
    hydrateFromTrigger(trigger);
  };

  const handleSave = async () => {
    if (!trigger || !isDirty || isSaving) {
      return;
    }
    if (validationError) {
      setSaveError(validationError);
      return;
    }

    setIsSaving(true);
    setSaveError(null);

    try {
      const patch: UpdateTriggerInput = {
        name: name.trim(),
        enabled,
        target_url: targetUrl.trim(),
        run_as: runAs,
        run_as_user_id: runAs === 'user' ? runAsUserId : null,
        max_attempts: Number(maxAttempts),
        timeout_ms: Number(timeoutMs),
        token_ttl_seconds: Number(tokenTtlSeconds),
      };

      if (newSigningSecret.trim().length > 0) {
        patch.signing_secret = newSigningSecret.trim();
      }

      if (trigger.kind === 'data') {
        const parsedCols = parseWatchColumns(watchColumnsText);
        const trimmedFilter = filterJsonText.trim();
        patch.table_name = tableName;
        patch.actions = actions;
        patch.watch_columns = parsedCols.length > 0 ? parsedCols : null;
        patch.filter =
          trimmedFilter.length > 0
            ? (JSON.parse(trimmedFilter) as Record<string, unknown>)
            : null;
      } else if (trigger.kind === 'auth') {
        patch.actions = actions;
      } else if (trigger.kind === 'schedule') {
        patch.cron = cron.trim();
      } else {
        const trimmedSlug = slug.trim();
        patch.slug = trimmedSlug.length > 0 ? trimmedSlug : null;
        patch.endpoint_mode = endpointMode;
        patch.endpoint_auth = endpointAuth;
        if (endpointAuth === 'secret' && newWebhookSecret.trim().length > 0) {
          patch.webhook_secret = newWebhookSecret.trim();
        }
      }

      const updated = await updateTrigger(trigger.id, patch);
      hydrateFromTrigger(updated);
      await queryClient.invalidateQueries({ queryKey: queryKeys.triggers });
      useNotificationsStore.getState().pushNotification({
        id: 'trigger-save',
        variant: 'info',
        message: `Saved trigger "${updated.name}".`,
      });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save trigger.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!trigger) {
      return;
    }
    await deleteTrigger(trigger.id);
    await queryClient.invalidateQueries({ queryKey: queryKeys.triggers });
    useNotificationsStore.getState().pushNotification({
      id: 'trigger-delete',
      variant: 'info',
      message: `Deleted trigger "${trigger.name}".`,
    });
    onTriggerDeleted(trigger.id);
  };

  const handleRetryJob = async (job: SystemJobRecord) => {
    if (!trigger || busyJobId) {
      return;
    }
    setBusyJobId(job.id);
    setJobActionError(null);
    try {
      const updated = await retryJob(job.id);
      await queryClient.invalidateQueries({ queryKey: queryKeys.jobs(trigger.id) });
      onJobUpdated?.(updated);
      useNotificationsStore.getState().pushNotification({
        id: 'job-retry',
        variant: 'info',
        message: `Queued retry for job ${job.id.slice(0, 8)}.`,
      });
    } catch (err) {
      setJobActionError(err instanceof Error ? err.message : 'Failed to retry job.');
    } finally {
      setBusyJobId(null);
    }
  };

  const handleDeleteJob = async (job: SystemJobRecord) => {
    if (!trigger || busyJobId) {
      return;
    }
    setBusyJobId(job.id);
    setJobActionError(null);
    try {
      await deleteJob(job.id);
      await queryClient.invalidateQueries({ queryKey: queryKeys.jobs(trigger.id) });
      onJobDeleted?.(job.id);
      useNotificationsStore.getState().pushNotification({
        id: 'job-delete',
        variant: 'info',
        message: `Deleted job ${job.id.slice(0, 8)}.`,
      });
    } catch (err) {
      setJobActionError(err instanceof Error ? err.message : 'Failed to delete job.');
    } finally {
      setBusyJobId(null);
    }
  };

  // Empty / loading / error states when no trigger is selected
  if (!trigger) {
    return (
      <ModuleWorkspace
        icon={<Icon name="repeat" size={16} />}
        title="Webhooks & Triggers"
        layout="padded"
      >
        <div className={styles.emptyState}>
          {isLoading ? (
            <div className={styles.emptyBody}>
              <div className={styles.emptyIcon}>
                <Icon name="loader" size={20} color="var(--fg-muted)" />
              </div>
              <Text preset="body-sm" color="muted">
                Loading triggers…
              </Text>
            </div>
          ) : loadError ? (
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
          ) : (
            <Card>
              <div className={styles.emptyBody}>
                <div className={styles.emptyIcon}>
                  <Icon name="repeat" size={20} color="var(--fg-muted)" />
                </div>
                <Text preset="heading-lg">No triggers configured yet</Text>
                <Text preset="body-sm" color="muted">
                  Create a data, auth, scheduled, or custom endpoint trigger to deliver
                  signed webhooks to your services.
                </Text>
                <Button type="button" kind="primary" small onClick={onCreateTriggerClick}>
                  <span className={styles.btnInline}>
                    <Icon name="plus" size={14} />
                    <span>New Trigger</span>
                  </span>
                </Button>
              </div>
            </Card>
          )}
        </div>
      </ModuleWorkspace>
    );
  }

  const saveStatus: SaveStatus = isSaving
    ? 'saving'
    : saveError
      ? 'error'
      : isDirty
        ? 'dirty'
        : 'saved';

  const statusLabel =
    saveStatus === 'saving'
      ? 'Saving…'
      : saveStatus === 'error'
        ? 'Error'
        : saveStatus === 'dirty'
          ? 'Unsaved'
          : 'Saved';

  const runAsOptions: SelectOption[] =
    trigger.kind === 'schedule'
      ? [
          { value: 'user', label: 'User' },
          { value: 'none', label: 'None' },
        ]
      : [
          { value: 'actor', label: 'Actor' },
          { value: 'user', label: 'User' },
          { value: 'none', label: 'None' },
        ];

  const endpointUrl = `${FREEBASE_BASE_URL}/system/automations/${slug.trim() || trigger.id}`;

  const sharedFields: RecordFieldDef[] = [
    {
      name: 'name',
      label: 'Name',
      type: 'text',
      value: name,
      placeholder: 'Notify billing on order create',
      width: 'full',
      onChange: (next) => {
        setName(typeof next === 'string' ? next : '');
        setSaveError(null);
      },
    },
    {
      name: 'enabled',
      label: 'Enabled',
      type: 'boolean',
      value: enabled,
      booleanLabel: enabled ? 'Enabled' : 'Paused',
      width: 'half',
      onChange: (next) => {
        setEnabled(Boolean(next));
        setSaveError(null);
      },
    },
    {
      name: 'kind',
      label: 'Kind',
      type: 'text',
      value: getTriggerKindLabel(trigger.kind),
      readOnly: true,
      width: 'half',
    },
    {
      name: 'target_url',
      label: 'Target URL',
      type: 'text',
      value: targetUrl,
      mono: true,
      placeholder: 'https://api.example.com/webhooks/freebase or $ENV.WEBHOOK_URL',
      width: 'full',
      onChange: (next) => {
        setTargetUrl(typeof next === 'string' ? next : '');
        setSaveError(null);
      },
    },
    {
      name: 'run_as',
      label: 'Run As',
      type: 'select',
      value: runAs,
      options: runAsOptions,
      width: 'half',
      onChange: (next) => {
        if (next === 'actor' || next === 'user' || next === 'none') {
          setRunAs(next);
          setSaveError(null);
        }
      },
    },
    runAs === 'user'
      ? {
          name: 'run_as_user_id',
          label: 'Run As User',
          type: 'select',
          value: runAsUserId,
          options: userOptions,
          width: 'half',
          onChange: (next) => {
            setRunAsUserId(typeof next === 'string' ? next : '');
            setSaveError(null);
          },
        }
      : {
          name: 'run_as_user_id',
          label: 'Run As User',
          type: 'text',
          value: '—',
          readOnly: true,
          width: 'half',
        },
    {
      name: 'max_attempts',
      label: 'Max Attempts',
      type: 'number',
      value: maxAttempts,
      width: 'half',
      onChange: (next) => {
        setMaxAttempts(
          typeof next === 'string' ? next : typeof next === 'number' ? String(next) : '',
        );
        setSaveError(null);
      },
    },
    {
      name: 'timeout_ms',
      label: 'Timeout (ms)',
      type: 'number',
      value: timeoutMs,
      width: 'half',
      onChange: (next) => {
        setTimeoutMs(
          typeof next === 'string' ? next : typeof next === 'number' ? String(next) : '',
        );
        setSaveError(null);
      },
    },
    {
      name: 'token_ttl_seconds',
      label: 'Token TTL (seconds)',
      type: 'number',
      value: tokenTtlSeconds,
      width: 'half',
      onChange: (next) => {
        setTokenTtlSeconds(
          typeof next === 'string' ? next : typeof next === 'number' ? String(next) : '',
        );
        setSaveError(null);
      },
    },
    {
      name: 'created_at',
      label: 'Created',
      type: 'text',
      value: formatTriggerDateTime(trigger.created_at),
      readOnly: true,
      width: 'half',
    },
    {
      name: 'id',
      label: 'Trigger ID',
      type: 'text',
      value: trigger.id,
      readOnly: true,
      mono: true,
      copyable: true,
      width: 'full',
    },
    {
      name: 'signing_secret',
      label: 'Rotate Signing Secret',
      type: 'password',
      value: newSigningSecret,
      placeholder: 'Leave blank to keep current signing secret',
      width: 'full',
      onChange: (next) => {
        setNewSigningSecret(typeof next === 'string' ? next : '');
        setSaveError(null);
      },
    },
  ];

  const kindFields: RecordFieldDef[] = [];

  if (trigger.kind === 'data') {
    kindFields.push(
      {
        name: 'table_name',
        label: 'Table',
        type: 'select',
        value: tableName,
        options: tableOptions,
        width: 'half',
        onChange: (next) => {
          setTableName(typeof next === 'string' ? next : '');
          setSaveError(null);
        },
      },
      {
        name: 'actions',
        label: 'Actions',
        type: 'custom',
        value: actions,
        width: 'half',
        render: () => (
          <div className={styles.checkboxGroup}>
            {DATA_ACTION_OPTIONS.map((opt) => (
              <Checkbox
                key={opt.value}
                label={opt.label}
                checked={actions.includes(opt.value)}
                disabled={isSaving}
                onChange={(checked) => toggleAction(opt.value, checked)}
              />
            ))}
          </div>
        ),
      },
      {
        name: 'watch_columns',
        label: 'Watch Columns',
        type: 'text',
        value: watchColumnsText,
        placeholder: 'status, assignee_id (leave blank to watch all columns)',
        width: 'full',
        onChange: (next) => {
          setWatchColumnsText(typeof next === 'string' ? next : '');
          setSaveError(null);
        },
      },
      {
        name: 'filter',
        label: 'Filter JSON',
        type: 'json',
        value: filterJsonText,
        placeholder: '{"status": {"_equals": "paid"}}',
        rows: 5,
        error: filterJsonError,
        width: 'full',
        onChange: (next) => {
          setFilterJsonText(typeof next === 'string' ? next : '');
          setSaveError(null);
        },
      },
    );
  } else if (trigger.kind === 'auth') {
    kindFields.push({
      name: 'auth_events',
      label: 'Auth Events',
      type: 'custom',
      value: actions,
      width: 'full',
      render: () => (
        <div className={styles.checkboxGroup}>
          {AUTH_EVENT_OPTIONS.map((opt) => (
            <Checkbox
              key={opt.value}
              label={opt.label}
              checked={actions.includes(opt.value)}
              disabled={isSaving}
              onChange={(checked) => toggleAction(opt.value, checked)}
            />
          ))}
        </div>
      ),
    });
  } else if (trigger.kind === 'schedule') {
    kindFields.push({
      name: 'cron',
      label: 'Cron Expression (UTC)',
      type: 'text',
      value: cron,
      mono: true,
      placeholder: '0 9 * * *',
      width: 'full',
      onChange: (next) => {
        setCron(typeof next === 'string' ? next : '');
        setSaveError(null);
      },
    });
  } else {
    kindFields.push(
      {
        name: 'endpoint_url',
        label: 'Endpoint URL',
        type: 'text',
        value: endpointUrl,
        readOnly: true,
        mono: true,
        copyable: true,
        width: 'full',
      },
      {
        name: 'slug',
        label: 'Slug',
        type: 'text',
        value: slug,
        mono: true,
        placeholder: 'my-automation-slug',
        width: 'half',
        onChange: (next) => {
          setSlug(typeof next === 'string' ? next : '');
          setSaveError(null);
        },
      },
      {
        name: 'endpoint_mode',
        label: 'Execution Mode',
        type: 'select',
        value: endpointMode,
        options: ENDPOINT_MODE_OPTIONS,
        width: 'half',
        onChange: (next) => {
          if (next === 'async' || next === 'sync') {
            setEndpointMode(next);
            setSaveError(null);
          }
        },
      },
      {
        name: 'endpoint_auth',
        label: 'Endpoint Auth',
        type: 'select',
        value: endpointAuth,
        options: ENDPOINT_AUTH_OPTIONS,
        width: 'half',
        onChange: (next) => {
          if (
            next === 'policy' ||
            next === 'authenticated' ||
            next === 'public' ||
            next === 'secret'
          ) {
            setEndpointAuth(next);
            setSaveError(null);
          }
        },
      },
      ...(endpointAuth === 'secret'
        ? [
            {
              name: 'webhook_secret',
              label: 'Rotate Webhook Secret',
              type: 'password' as const,
              value: newWebhookSecret,
              placeholder: 'Leave blank to keep current webhook secret',
              width: 'half' as const,
              onChange: (next: unknown) => {
                setNewWebhookSecret(typeof next === 'string' ? next : '');
                setSaveError(null);
              },
            },
          ]
        : []),
    );
  }

  const fields: RecordFieldDef[] = [...sharedFields, ...kindFields];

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
    {
      key: 'actions',
      label: 'Actions',
      width: '92px',
      align: 'right',
      render: (job) => {
        const rowBusy = busyJobId === job.id;
        return (
          <div className={styles.rowActions} onClick={(e) => e.stopPropagation()}>
            {job.status === 'failed' ? (
              <IconButton
                icon="rotate-cw"
                size="sm"
                variant="ghost"
                disabled={rowBusy}
                label={`Retry job ${job.id.slice(0, 8)}`}
                onClick={() => void handleRetryJob(job)}
              />
            ) : null}
            {job.status !== 'running' ? (
              <IconButton
                icon="trash-2"
                size="sm"
                variant="ghost"
                disabled={rowBusy}
                label={`Delete job ${job.id.slice(0, 8)}`}
                onClick={() => void handleDeleteJob(job)}
              />
            ) : null}
          </div>
        );
      },
    },
  ];

  const headerBadges = (
    <>
      <Chip label={getTriggerKindLabel(trigger.kind)} tone="neutral" small outlined />
      <Chip
        label={trigger.enabled ? 'Enabled' : 'Paused'}
        tone={trigger.enabled ? 'success' : 'neutral'}
        small
        outlined={!trigger.enabled}
      />
    </>
  );

  const headerActions = (
    <>
      <ViewModeToggle
        options={VIEW_MODE_OPTIONS}
        value={viewMode}
        ariaLabel="Trigger workspace view"
        onChange={setViewMode}
      />

      <span className={styles.actionDivider} aria-hidden />

      {viewMode === 'config' ? (
        <>
          <span
            className={styles.saveIndicator}
            data-status={saveStatus}
            aria-live="polite"
          >
            {statusLabel}
          </span>

          {isDirty ? (
            <Button
              type="button"
              kind="info"
              outlined
              small
              disabled={isSaving}
              onClick={handleDiscard}
            >
              <span className={styles.btnInline}>
                <Icon name="undo-2" size={13} />
                <span>Discard</span>
              </span>
            </Button>
          ) : null}

          <IconButton
            icon="trash-2"
            size="sm"
            variant="ghost"
            disabled={isSaving}
            label="Delete trigger"
            onClick={() => setDeleteDialogOpen(true)}
          />

          <Button
            type="button"
            kind="primary"
            small
            disabled={!isDirty || isSaving || Boolean(filterJsonError)}
            onClick={() => void handleSave()}
          >
            <span className={styles.btnInline}>
              <Icon name="check" size={14} />
              <span>{isSaving ? 'Saving…' : 'Save'}</span>
            </span>
          </Button>
        </>
      ) : (
        <Button
          type="button"
          outlined
          small
          disabled={jobsQuery.isFetching}
          onClick={() => void jobsQuery.refetch()}
        >
          <span className={styles.btnInline}>
            <Icon name={jobsQuery.isFetching ? 'loader' : 'rotate-cw'} size={14} />
            <span>{jobsQuery.isFetching ? 'Refreshing…' : 'Refresh'}</span>
          </span>
        </Button>
      )}
    </>
  );

  const hasNotices = Boolean(
    loadError ||
    (viewMode === 'config' && saveError) ||
    (viewMode === 'jobs' && (jobsQuery.isError || jobActionError)),
  );

  const workspaceNotices = hasNotices ? (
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

      <Reveal open={viewMode === 'config' && Boolean(saveError)} duration={400}>
        <Notice type="danger" title="Could not save trigger">
          <p className={styles.noticeText}>{retainedSaveError}</p>
        </Notice>
      </Reveal>

      <Reveal open={viewMode === 'jobs' && jobsQuery.isError} duration={400}>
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

      <Reveal open={viewMode === 'jobs' && Boolean(jobActionError)} duration={400}>
        <Notice type="danger" title="Job action failed">
          <p className={styles.noticeText}>{retainedJobActionError}</p>
        </Notice>
      </Reveal>
    </>
  ) : undefined;

  const jobsToolbar =
    viewMode === 'jobs' ? (
      <CollectionControls
        search={{
          value: jobSearch,
          onChange: setJobSearch,
          placeholder: 'Search jobs by event or error…',
          label: 'Search delivery jobs',
        }}
        filter={{
          value: jobFilters,
          fields: [
            {
              id: 'status',
              label: 'Status',
              type: 'enum',
              operators: ['_eq', '_neq'],
              choices: [
                { label: 'Pending', value: 'pending' },
                { label: 'Running', value: 'running' },
                { label: 'Succeeded', value: 'succeeded' },
                { label: 'Failed', value: 'failed' },
                { label: 'Dead', value: 'dead' },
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
          ] satisfies readonly FilterFieldDefinition[],
          onChange: setJobFilters,
        }}
        sort={{
          value: jobSort,
          fields: [
            { id: 'created_at', label: 'Created', kind: 'date' },
            { id: 'status', label: 'Status', kind: 'alpha' },
            { id: 'attempts', label: 'Attempts', kind: 'numeric' },
          ] satisfies readonly CollectionSortField[],
          onChange: setJobSort,
          label: 'Sort jobs',
        }}
      />
    ) : undefined;

  const jobsToolbarEnd =
    viewMode === 'jobs' ? (
      <div className={styles.statusChips} role="group" aria-label="Filter jobs by status">
        {JOB_STATUS_CHIPS.map((chip) => {
          const active = jobStatusFilter === chip.id;
          return (
            <Chip
              key={chip.id}
              label={chip.label}
              tone={active ? 'primary' : 'neutral'}
              small
              active={active}
              outlined={!active}
              onClick={() => setJobStatusFilter(chip.id)}
            />
          );
        })}
      </div>
    ) : undefined;

  return (
    <>
      <ModuleWorkspace
        className={viewMode === 'config' ? styles.cardFit : undefined}
        icon={<Icon name={getTriggerKindIcon(trigger.kind)} size={16} />}
        title={trigger.name}
        badges={headerBadges}
        actions={headerActions}
        toolbar={jobsToolbar}
        toolbarEnd={jobsToolbarEnd}
        notices={workspaceNotices}
        layout="padded"
      >
        {viewMode === 'config' ? (
          <div className={styles.workspace}>
            <RecordFormWidget fields={fields} disabled={isSaving} />
          </div>
        ) : jobsQuery.isPending ? (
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
            gridLines
            density="compact"
            headerCase="normal"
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
      </ModuleWorkspace>

      <ConfirmDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        variant="destructive"
        title="Delete trigger?"
        description={`Permanently delete "${trigger.name}"? Pending and historical delivery jobs for this trigger will also be removed.`}
        confirmLabel="Delete trigger"
        onConfirm={handleConfirmDelete}
      />
    </>
  );
}
