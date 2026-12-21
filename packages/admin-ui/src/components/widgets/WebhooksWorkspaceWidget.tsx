/**
 * Item Page Layout Contract (3-zone standard):
 * 1. Top    — Controls (primary actions, status toggles, delete).
 * 2. Middle — Item form fields (trigger configuration & editable properties).
 * 3. Bottom — Additional tooling (health stats, delivery history, diagnostics).
 */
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
import { Dialog } from '@ds/components/primitives/Dialog';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Input } from '@ds/components/primitives/Input';
import { Notice } from '@ds/components/primitives/Notice';
import { Reveal } from '@ds/components/primitives/Reveal';
import type { SelectOption } from '@ds/components/primitives/Select';
import { Text } from '@ds/components/primitives/Text';
import { Tooltip } from '@ds/components/primitives/Tooltip';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { FREEBASE_BASE_URL } from '../../api/client';
import { queryKeys } from '../../api/query-keys';
import {
  createTriggerPreset,
  deleteJob,
  deleteTrigger,
  getTriggerStat,
  listJobs,
  pingTrigger,
  resumeTrigger,
  retryJob,
  updateTrigger,
  type UpdateTriggerInput,
} from '../../api/triggers';
import type {
  EndpointAuthMode,
  EndpointMode,
  JobStatus,
  ManagedTableMetadata,
  PingTriggerMode,
  PingTriggerResult,
  SystemJobRecord,
  SystemTriggerRecord,
  SystemUserRecord,
  TriggerKind,
  TriggerRunAs,
  TriggerStatsWindow,
} from '../../api/types';
import { useNotificationsStore } from '../../state/notifications-store';
import {
  DirectWebhookEditor,
  formatPayloadTemplateJson,
  headerEntriesToRecord,
  headersRecordToEntries,
  parsePayloadTemplateJson,
  sameHeadersRecord,
  samePayloadTemplate,
  validateCustomHeadersRecord,
  validateHeaderEntries,
  validatePayloadTemplateJson,
  type HeaderEntry,
} from '../inputs/DirectWebhookEditor';
import { TriggerFilterEditor } from '../inputs/TriggerFilterEditor';
import { ItemDetailsWidget, type ItemFieldDef } from './ItemDetailsWidget';
import styles from './WebhooksWorkspaceWidget.module.css';

type WorkspaceView = 'config' | 'jobs';

const JOBS_PAGE_LIMIT = 25;
const IS_DEV = import.meta.env.DEV;
const STATS_WINDOWS: readonly TriggerStatsWindow[] = ['24h', '7d', '30d'];
const PRESET_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function toPresetSlug(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

const VIEW_MODE_OPTIONS: readonly ViewModeOption<WorkspaceView>[] = [
  { value: 'config', label: 'Config', icon: 'sliders' },
  { value: 'jobs', label: 'Deliveries', icon: 'send' },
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

function formatPingResponseBody(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string') {
    return value.trim().length > 0 ? value : null;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '[unserializable response body]';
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
  const [runAsUserEnv, setRunAsUserEnv] = useState('');
  const [maxAttempts, setMaxAttempts] = useState('5');
  const [timeoutMs, setTimeoutMs] = useState('10000');
  const [tokenTtlSeconds, setTokenTtlSeconds] = useState('600');
  const [newSigningSecret, setNewSigningSecret] = useState('');
  const [customHeaders, setCustomHeaders] = useState<HeaderEntry[]>([]);
  const [payloadTemplateJson, setPayloadTemplateJson] = useState('');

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

  // Save / delete / resume state
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isResuming, setIsResuming] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);

  // Health stats & ping state
  const [statsWindow, setStatsWindow] = useState<TriggerStatsWindow>('24h');
  const [pingModalOpen, setPingModalOpen] = useState(false);
  const [pingMode, setPingMode] = useState<PingTriggerMode>('ping');
  const [isPinging, setIsPinging] = useState(false);
  const [pingError, setPingError] = useState<string | null>(null);
  const [pingResult, setPingResult] = useState<PingTriggerResult | null>(null);

  // Save as preset state
  const [savePresetModalOpen, setSavePresetModalOpen] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [presetSlug, setPresetSlug] = useState('');
  const [presetSlugTouched, setPresetSlugTouched] = useState(false);
  const [presetDescription, setPresetDescription] = useState('');
  const [isSavingPreset, setIsSavingPreset] = useState(false);
  const [savePresetError, setSavePresetError] = useState<string | null>(null);

  // Deliveries state
  const [jobSearch, setJobSearch] = useState('');
  const [jobFilters, setJobFilters] = useState<FilterGroupValue | null>(null);
  const [jobSort, setJobSort] = useState<CollectionSortRule | null>({
    fieldId: 'created_at',
    direction: 'desc',
  });
  const [jobCursorStack, setJobCursorStack] = useState<Array<string | null>>([null]);
  const [jobPageIndex, setJobPageIndex] = useState(0);
  const [selectedJobIds, setSelectedJobIds] = useState<Set<string>>(new Set());
  const [jobsActionBusy, setJobsActionBusy] = useState(false);
  const [jobActionError, setJobActionError] = useState<string | null>(null);

  const lastTriggerIdRef = useRef<string | undefined>(undefined);

  const hydrateFromTrigger = (t: SystemTriggerRecord) => {
    setName(t.name);
    setEnabled(t.enabled);
    setTargetUrl(t.target_url);
    setRunAs(t.run_as);
    setRunAsUserId(t.run_as_user_id ?? '');
    setRunAsUserEnv(t.run_as_user_env ?? '');
    setMaxAttempts(String(t.max_attempts));
    setTimeoutMs(String(t.timeout_ms));
    setTokenTtlSeconds(String(t.token_ttl_seconds));
    setNewSigningSecret('');
    setCustomHeaders(headersRecordToEntries(t.custom_headers));
    setPayloadTemplateJson(formatPayloadTemplateJson(t.payload_template));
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
    setResumeError(null);
  };

  useEffect(() => {
    if (!trigger) {
      lastTriggerIdRef.current = undefined;
      return;
    }
    if (lastTriggerIdRef.current !== trigger.id) {
      lastTriggerIdRef.current = trigger.id;
      hydrateFromTrigger(trigger);
      setJobSearch('');
      setJobFilters(null);
      setJobCursorStack([null]);
      setJobPageIndex(0);
      setSelectedJobIds(new Set());
      setJobActionError(null);
      setPingModalOpen(false);
      setPingMode('ping');
      setPingError(null);
      setPingResult(null);
      setSavePresetModalOpen(false);
      setSavePresetError(null);
    }
  }, [trigger]);

  const statsQuery = useQuery({
    queryKey: queryKeys.triggerStat(trigger?.id ?? '', statsWindow),
    queryFn: () => {
      if (!trigger) {
        throw new Error('No trigger selected');
      }
      return getTriggerStat(trigger.id, statsWindow);
    },
    enabled: Boolean(trigger),
    retry: false,
  });

  const currentJobCursor = jobCursorStack[jobPageIndex] ?? null;

  const jobsQuery = useQuery({
    queryKey: queryKeys.jobsPage(trigger?.id ?? '', {
      cursor: currentJobCursor ?? 'first',
      limit: JOBS_PAGE_LIMIT,
    }),
    queryFn: () =>
      listJobs({
        triggerId: trigger?.id,
        limit: JOBS_PAGE_LIMIT,
        cursor: currentJobCursor,
        count: true,
      }),
    enabled: Boolean(trigger) && viewMode === 'jobs',
  });

  const allJobs = useMemo(() => jobsQuery.data?.data ?? [], [jobsQuery.data]);
  const nextJobCursor = jobsQuery.data?.nextCursor ?? null;
  const totalJobsCount = jobsQuery.data?.total;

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
    const candidates = tables.filter(
      (t) =>
        !t.isView &&
        t.name !== 'system_jobs' &&
        t.name !== 'system_job_attempts' &&
        t.name !== 'system_trigger_stats_hourly',
    );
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

  const selectedTable = useMemo(
    () => writableTables.find((t) => t.name === tableName),
    [writableTables, tableName],
  );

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

  const headersError = useMemo(
    () => validateHeaderEntries(customHeaders),
    [customHeaders],
  );

  const payloadTemplateError = useMemo(
    () => validatePayloadTemplateJson(payloadTemplateJson),
    [payloadTemplateJson],
  );

  const isDirty = useMemo(() => {
    if (!trigger) {
      return false;
    }
    if (name.trim() !== trigger.name) return true;
    if (enabled !== trigger.enabled) return true;
    if (targetUrl.trim() !== trigger.target_url) return true;
    if (runAs !== trigger.run_as) return true;
    if (runAs === 'user' && runAsUserId !== (trigger.run_as_user_id ?? '')) return true;
    if (runAs === 'user' && runAsUserEnv.trim() !== (trigger.run_as_user_env ?? '')) {
      return true;
    }
    if (maxAttempts.trim() !== String(trigger.max_attempts)) return true;
    if (timeoutMs.trim() !== String(trigger.timeout_ms)) return true;
    if (tokenTtlSeconds.trim() !== String(trigger.token_ttl_seconds)) return true;
    if (newSigningSecret.length > 0) return true;
    if (
      !sameHeadersRecord(headerEntriesToRecord(customHeaders), trigger.custom_headers)
    ) {
      return true;
    }
    if (!samePayloadTemplate(payloadTemplateJson, trigger.payload_template)) {
      return true;
    }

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
    runAsUserEnv,
    maxAttempts,
    timeoutMs,
    tokenTtlSeconds,
    newSigningSecret,
    customHeaders,
    payloadTemplateJson,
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
    if (runAs === 'user') {
      const trimmedEnv = runAsUserEnv.trim();
      if (!runAsUserId && trimmedEnv.length === 0) {
        return 'Select a user or enter a $ENV.VAR_NAME reference when Run As is set to user.';
      }
      if (trimmedEnv.length > 0 && !/^\$ENV\.[A-Za-z_][A-Za-z0-9_]*$/.test(trimmedEnv)) {
        return 'Run As User Env must match $ENV.VAR_NAME.';
      }
    }
    const parsedAttempts = Number(maxAttempts);
    if (!Number.isInteger(parsedAttempts) || parsedAttempts < 1 || parsedAttempts > 20) {
      return 'Max attempts must be an integer between 1 and 20.';
    }
    const parsedTimeout = Number(timeoutMs);
    if (
      !Number.isInteger(parsedTimeout) ||
      parsedTimeout < 500 ||
      parsedTimeout > 30000
    ) {
      return 'Timeout must be an integer between 500 and 30000 ms.';
    }
    const parsedTtl = Number(tokenTtlSeconds);
    if (!Number.isInteger(parsedTtl) || parsedTtl < 10 || parsedTtl > 86400) {
      return 'Token TTL must be an integer between 10 and 86400 seconds.';
    }
    if (headersError) {
      return headersError;
    }
    if (payloadTemplateError) {
      return payloadTemplateError;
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
    runAsUserEnv,
    maxAttempts,
    timeoutMs,
    tokenTtlSeconds,
    headersError,
    payloadTemplateError,
    tableName,
    actions,
    filterJsonError,
    cron,
  ]);

  const retainedLoadError = useRetainedMessage(loadError);
  const retainedSaveError = useRetainedMessage(saveError);
  const retainedResumeError = useRetainedMessage(resumeError);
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
      const trimmedRunAsEnv = runAsUserEnv.trim();
      const useRunAsEnv = runAs === 'user' && trimmedRunAsEnv.length > 0;
      const patch: UpdateTriggerInput = {
        name: name.trim(),
        enabled,
        target_url: targetUrl.trim(),
        run_as: runAs,
        run_as_user_id: runAs === 'user' && !useRunAsEnv ? runAsUserId : null,
        run_as_user_env: useRunAsEnv ? trimmedRunAsEnv : null,
        max_attempts: Number(maxAttempts),
        timeout_ms: Number(timeoutMs),
        token_ttl_seconds: Number(tokenTtlSeconds),
        custom_headers: headerEntriesToRecord(customHeaders),
        payload_template: parsePayloadTemplateJson(payloadTemplateJson),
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

  const handleResumeTrigger = async () => {
    if (!trigger || isResuming) {
      return;
    }
    setIsResuming(true);
    setResumeError(null);
    try {
      const updated = await resumeTrigger(trigger.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.triggers }),
        queryClient.invalidateQueries({ queryKey: ['system-triggers-stats'] }),
        queryClient.invalidateQueries({
          queryKey: ['system-trigger-stat', trigger.id],
        }),
      ]);
      useNotificationsStore.getState().pushNotification({
        id: 'trigger-resume',
        variant: 'info',
        message: `Resumed webhook "${updated.name}".`,
      });
    } catch (err) {
      setResumeError(err instanceof Error ? err.message : 'Failed to resume webhook.');
    } finally {
      setIsResuming(false);
    }
  };

  const selectedJobs = useMemo(
    () => filteredJobs.filter((j) => selectedJobIds.has(j.id)),
    [filteredJobs, selectedJobIds],
  );
  const retryableSelectedJobs = useMemo(
    () => selectedJobs.filter((j) => j.status === 'failed' || j.status === 'completed'),
    [selectedJobs],
  );
  const deletableSelectedJobs = useMemo(
    () => selectedJobs.filter((j) => j.status !== 'running'),
    [selectedJobs],
  );

  const handleSendPing = async () => {
    if (!trigger || isPinging) {
      return;
    }
    setIsPinging(true);
    setPingError(null);
    try {
      const mode: PingTriggerMode = IS_DEV ? pingMode : 'ping';
      const result = await pingTrigger(trigger.id, mode);
      setPingResult(result);
      setPingModalOpen(false);
      useNotificationsStore.getState().pushNotification({
        id: 'trigger-ping',
        variant: result.ok ? 'info' : 'warning',
        message: result.ok
          ? `Ping succeeded (${result.status_code ?? 'OK'} in ${result.duration_ms} ms).`
          : `Ping failed${result.status_code !== null ? ` (HTTP ${result.status_code})` : ''}.`,
      });
    } catch (err) {
      setPingError(err instanceof Error ? err.message : 'Failed to send ping.');
    } finally {
      setIsPinging(false);
    }
  };

  const handleOpenSavePresetModal = () => {
    if (!trigger) {
      return;
    }
    const baseName = name.trim() || trigger.name;
    setPresetName(baseName);
    setPresetSlug(toPresetSlug(baseName));
    setPresetSlugTouched(false);
    setPresetDescription('');
    setSavePresetError(null);
    setSavePresetModalOpen(true);
  };

  const trimmedPresetName = presetName.trim();
  const trimmedPresetSlug = presetSlug.trim();
  const presetSlugValid =
    trimmedPresetSlug.length > 0 &&
    trimmedPresetSlug.length <= 64 &&
    PRESET_SLUG_PATTERN.test(trimmedPresetSlug);

  const handleSaveAsPreset = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!trigger || isSavingPreset) {
      return;
    }
    if (trimmedPresetName.length === 0) {
      setSavePresetError('Preset name is required.');
      return;
    }
    if (!presetSlugValid) {
      setSavePresetError(
        'Slug must use lowercase letters, numbers, and hyphens (e.g. slack-alerts).',
      );
      return;
    }
    if (headersError) {
      setSavePresetError(headersError);
      return;
    }
    if (payloadTemplateError) {
      setSavePresetError(payloadTemplateError);
      return;
    }

    setIsSavingPreset(true);
    setSavePresetError(null);
    try {
      const trimmedUrl = targetUrl.trim();
      const created = await createTriggerPreset({
        slug: trimmedPresetSlug,
        name: trimmedPresetName,
        description: presetDescription.trim(),
        kind: trigger.kind,
        default_trigger_name: name.trim() || trigger.name,
        target_url_placeholder: trimmedUrl.startsWith('$ENV.') ? trimmedUrl : null,
        custom_headers: headerEntriesToRecord(customHeaders),
        payload_template: parsePayloadTemplateJson(payloadTemplateJson),
        sort_order: 100,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.triggerPresets });
      useNotificationsStore.getState().pushNotification({
        id: `trigger-preset-created-${created.id}`,
        variant: 'info',
        message: `Saved preset "${created.name}".`,
      });
      setSavePresetModalOpen(false);
    } catch (err) {
      setSavePresetError(err instanceof Error ? err.message : 'Failed to save preset.');
    } finally {
      setIsSavingPreset(false);
    }
  };

  const handlePrevJobsPage = () => {
    if (jobPageIndex === 0) return;
    setJobPageIndex((prev) => prev - 1);
    setSelectedJobIds(new Set());
  };

  const handleNextJobsPage = () => {
    if (!nextJobCursor) return;
    setJobCursorStack((prev) => {
      const next = prev.slice(0, jobPageIndex + 1);
      next.push(nextJobCursor);
      return next;
    });
    setJobPageIndex((prev) => prev + 1);
    setSelectedJobIds(new Set());
  };

  const handleRetrySelectedJobs = async () => {
    if (!trigger || jobsActionBusy || retryableSelectedJobs.length === 0) {
      return;
    }
    const allCompleted = retryableSelectedJobs.every((j) => j.status === 'completed');
    const allFailed = retryableSelectedJobs.every((j) => j.status === 'failed');
    setJobsActionBusy(true);
    setJobActionError(null);
    try {
      const updatedJobs = await Promise.all(
        retryableSelectedJobs.map((job) => retryJob(job.id)),
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.jobs(trigger.id) }),
        queryClient.invalidateQueries({ queryKey: ['system-jobs-failed'] }),
        queryClient.invalidateQueries({ queryKey: ['system-triggers-stats'] }),
        queryClient.invalidateQueries({
          queryKey: ['system-trigger-stat', trigger.id],
        }),
      ]);
      for (const updated of updatedJobs) {
        onJobUpdated?.(updated);
      }
      setSelectedJobIds(new Set());
      const actionNoun = allCompleted ? 'replay' : allFailed ? 'retry' : 'retry/replay';
      useNotificationsStore.getState().pushNotification({
        id: 'job-retry',
        variant: 'info',
        message:
          updatedJobs.length === 1
            ? `Queued ${actionNoun} for job ${updatedJobs[0].id.slice(0, 8)}.`
            : `Queued ${actionNoun} for ${updatedJobs.length} jobs.`,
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
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.jobs(trigger.id) }),
        queryClient.invalidateQueries({ queryKey: ['system-jobs-failed'] }),
        queryClient.invalidateQueries({ queryKey: ['system-triggers-stats'] }),
        queryClient.invalidateQueries({
          queryKey: ['system-trigger-stat', trigger.id],
        }),
      ]);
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

  // Empty / loading / error states when no trigger is selected
  if (!trigger) {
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

  const sharedFields: ItemFieldDef[] = [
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
            const nextId = typeof next === 'string' ? next : '';
            setRunAsUserId(nextId);
            if (nextId.length > 0) {
              setRunAsUserEnv('');
            }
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
    ...(runAs === 'user'
      ? [
          {
            name: 'run_as_user_env',
            label: 'Run As User Env',
            type: 'text' as const,
            value: runAsUserEnv,
            placeholder: '$ENV.BOT_USER_ID',
            width: 'half' as const,
            onChange: (next: unknown) => {
              const nextEnv = typeof next === 'string' ? next : '';
              setRunAsUserEnv(nextEnv);
              if (nextEnv.trim().length > 0) {
                setRunAsUserId('');
              }
              setSaveError(null);
            },
          },
        ]
      : []),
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
    {
      name: 'custom_headers',
      label: 'Custom Headers',
      type: 'custom',
      value: customHeaders,
      width: 'full',
      render: (isReadOnly) => (
        <DirectWebhookEditor
          sectionMode="headers"
          headers={customHeaders}
          onChangeHeaders={(next) => {
            setCustomHeaders(next);
            setSaveError(null);
          }}
          payloadTemplateJson={payloadTemplateJson}
          onChangePayloadTemplateJson={setPayloadTemplateJson}
          kind={trigger.kind}
          table={selectedTable}
          readOnly={Boolean(isReadOnly)}
          disabled={isSaving}
          headersError={headersError}
        />
      ),
    },
    {
      name: 'payload_template',
      label: 'Payload Template (JSON)',
      type: 'custom',
      value: payloadTemplateJson,
      width: 'full',
      render: (isReadOnly) => (
        <DirectWebhookEditor
          sectionMode="payload"
          headers={customHeaders}
          onChangeHeaders={setCustomHeaders}
          payloadTemplateJson={payloadTemplateJson}
          onChangePayloadTemplateJson={(next) => {
            setPayloadTemplateJson(next);
            setSaveError(null);
          }}
          kind={trigger.kind}
          table={selectedTable}
          readOnly={Boolean(isReadOnly)}
          disabled={isSaving}
          payloadTemplateError={payloadTemplateError}
        />
      ),
    },
  ];

  const kindFields: ItemFieldDef[] = [];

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
        render: (isReadOnly) => (
          <div className={styles.checkboxGroup}>
            {DATA_ACTION_OPTIONS.map((opt) => (
              <Checkbox
                key={opt.value}
                label={opt.label}
                checked={actions.includes(opt.value)}
                disabled={Boolean(isReadOnly) || isSaving}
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
        label: 'Filter',
        type: 'custom',
        value: filterJsonText,
        width: 'full',
        render: (isReadOnly) => (
          <TriggerFilterEditor
            table={selectedTable}
            valueJson={filterJsonText}
            readOnly={Boolean(isReadOnly)}
            disabled={isSaving}
            error={filterJsonError}
            onChangeJson={(next) => {
              setFilterJsonText(next);
              setSaveError(null);
            }}
          />
        ),
      },
    );
  } else if (trigger.kind === 'auth') {
    kindFields.push({
      name: 'auth_events',
      label: 'Auth Events',
      type: 'custom',
      value: actions,
      width: 'full',
      render: (isReadOnly) => (
        <div className={styles.checkboxGroup}>
          {AUTH_EVENT_OPTIONS.map((opt) => (
            <Checkbox
              key={opt.value}
              label={opt.label}
              checked={actions.includes(opt.value)}
              disabled={Boolean(isReadOnly) || isSaving}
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

  const fields: ItemFieldDef[] = [...sharedFields, ...kindFields];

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

  const hasNotices = Boolean(
    loadError ||
    resumeError ||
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

      <Reveal open={Boolean(resumeError)} duration={400}>
        <Notice type="danger" title="Could not resume webhook">
          <p className={styles.noticeText}>{retainedResumeError}</p>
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
          {(() => {
            const allCompleted =
              retryableSelectedJobs.length > 0 &&
              retryableSelectedJobs.every((j) => j.status === 'completed');
            const allFailed =
              retryableSelectedJobs.length > 0 &&
              retryableSelectedJobs.every((j) => j.status === 'failed');
            const retryLabel =
              retryableSelectedJobs.length > 0
                ? allCompleted
                  ? `Replay ${retryableSelectedJobs.length} completed ${retryableSelectedJobs.length === 1 ? 'job' : 'jobs'}`
                  : allFailed
                    ? `Retry ${retryableSelectedJobs.length} failed ${retryableSelectedJobs.length === 1 ? 'job' : 'jobs'}`
                    : `Retry / replay ${retryableSelectedJobs.length} selected ${retryableSelectedJobs.length === 1 ? 'job' : 'jobs'}`
                : 'Select failed or completed jobs to retry or replay';
            return (
              <Tooltip content={retryLabel} side="bottom">
                <IconButton
                  icon={jobsActionBusy ? 'loader' : 'rotate-cw'}
                  size="sm"
                  variant="ghost"
                  disabled={retryableSelectedJobs.length === 0 || jobsActionBusy}
                  label={retryLabel}
                  onClick={() => void handleRetrySelectedJobs()}
                />
              </Tooltip>
            );
          })()}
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

  const validateTriggerJson = (parsed: Record<string, unknown>): string | null => {
    if (
      parsed.name !== undefined &&
      (typeof parsed.name !== 'string' || parsed.name.trim().length === 0)
    ) {
      return '"name" must be a non-empty string.';
    }
    if (
      parsed.target_url !== undefined &&
      (typeof parsed.target_url !== 'string' || parsed.target_url.trim().length === 0)
    ) {
      return '"target_url" must be a non-empty string.';
    }
    if (parsed.enabled !== undefined && typeof parsed.enabled !== 'boolean') {
      return '"enabled" must be a boolean.';
    }
    if (parsed.custom_headers !== undefined && parsed.custom_headers !== null) {
      if (
        typeof parsed.custom_headers !== 'object' ||
        Array.isArray(parsed.custom_headers)
      ) {
        return '"custom_headers" must be a JSON object or null.';
      }
      const headerErr = validateCustomHeadersRecord(
        parsed.custom_headers as Record<string, unknown>,
      );
      if (headerErr) {
        return headerErr;
      }
    }
    if (parsed.payload_template !== undefined && parsed.payload_template !== null) {
      if (
        typeof parsed.payload_template !== 'object' ||
        Array.isArray(parsed.payload_template)
      ) {
        return '"payload_template" must be a JSON object or null.';
      }
    }
    return null;
  };

  const handleSaveTriggerJson = async (
    parsed: Record<string, unknown>,
  ): Promise<boolean> => {
    setIsSaving(true);
    setSaveError(null);
    try {
      const patch: UpdateTriggerInput = {
        ...(typeof parsed.name === 'string' ? { name: parsed.name.trim() } : {}),
        ...(typeof parsed.enabled === 'boolean' ? { enabled: parsed.enabled } : {}),
        ...(typeof parsed.target_url === 'string'
          ? { target_url: parsed.target_url.trim() }
          : {}),
        ...(typeof parsed.max_attempts === 'number'
          ? { max_attempts: parsed.max_attempts }
          : {}),
        ...(typeof parsed.timeout_ms === 'number'
          ? { timeout_ms: parsed.timeout_ms }
          : {}),
        ...(typeof parsed.token_ttl_seconds === 'number'
          ? { token_ttl_seconds: parsed.token_ttl_seconds }
          : {}),
        ...(parsed.run_as === 'actor' ||
        parsed.run_as === 'user' ||
        parsed.run_as === 'none'
          ? { run_as: parsed.run_as }
          : {}),
        ...(typeof parsed.run_as_user_id === 'string' || parsed.run_as_user_id === null
          ? { run_as_user_id: parsed.run_as_user_id }
          : {}),
        ...(typeof parsed.run_as_user_env === 'string' || parsed.run_as_user_env === null
          ? { run_as_user_env: parsed.run_as_user_env }
          : {}),
        ...(typeof parsed.table_name === 'string' || parsed.table_name === null
          ? { table_name: parsed.table_name }
          : {}),
        ...(Array.isArray(parsed.actions) || parsed.actions === null
          ? { actions: parsed.actions as string[] | null }
          : {}),
        ...(Array.isArray(parsed.watch_columns) || parsed.watch_columns === null
          ? { watch_columns: parsed.watch_columns as string[] | null }
          : {}),
        ...(parsed.filter === null ||
        (typeof parsed.filter === 'object' && !Array.isArray(parsed.filter))
          ? { filter: parsed.filter as Record<string, unknown> | null }
          : {}),
        ...(typeof parsed.cron === 'string' || parsed.cron === null
          ? { cron: parsed.cron }
          : {}),
        ...(typeof parsed.slug === 'string' || parsed.slug === null
          ? { slug: parsed.slug }
          : {}),
        ...(parsed.endpoint_mode === 'async' || parsed.endpoint_mode === 'sync'
          ? { endpoint_mode: parsed.endpoint_mode }
          : {}),
        ...(parsed.endpoint_auth === 'public' ||
        parsed.endpoint_auth === 'authenticated' ||
        parsed.endpoint_auth === 'policy' ||
        parsed.endpoint_auth === 'secret'
          ? { endpoint_auth: parsed.endpoint_auth }
          : {}),
        ...(typeof parsed.signing_secret === 'string' &&
        parsed.signing_secret.trim().length > 0
          ? { signing_secret: parsed.signing_secret.trim() }
          : {}),
        ...(typeof parsed.webhook_secret === 'string' &&
        parsed.webhook_secret.trim().length > 0
          ? { webhook_secret: parsed.webhook_secret.trim() }
          : {}),
        ...(parsed.custom_headers === null ||
        (typeof parsed.custom_headers === 'object' &&
          !Array.isArray(parsed.custom_headers))
          ? { custom_headers: parsed.custom_headers as Record<string, string> | null }
          : {}),
        ...(parsed.payload_template === null ||
        (typeof parsed.payload_template === 'object' &&
          !Array.isArray(parsed.payload_template))
          ? {
              payload_template: parsed.payload_template as Record<string, unknown> | null,
            }
          : {}),
        ...(parsed.paused_at === null ? { paused_at: null } : {}),
      };
      const updated = await updateTrigger(trigger.id, patch);
      hydrateFromTrigger(updated);
      await queryClient.invalidateQueries({ queryKey: queryKeys.triggers });
      return true;
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save JSON changes.');
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  const jobsBody =
    viewMode === 'jobs' ? (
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
          <>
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
            {allJobs.length > 0 || jobPageIndex > 0 ? (
              <div className={styles.paginationBar}>
                <span className={styles.paginationMeta}>
                  Page {jobPageIndex + 1}
                  {totalJobsCount !== undefined ? ` · ${totalJobsCount} total` : ''}
                </span>
                <div className={styles.paginationButtons}>
                  <Button
                    type="button"
                    kind="info"
                    outlined
                    small
                    disabled={jobPageIndex === 0 || jobsQuery.isFetching}
                    onClick={handlePrevJobsPage}
                  >
                    Previous
                  </Button>
                  <Button
                    type="button"
                    kind="info"
                    outlined
                    small
                    disabled={!nextJobCursor || jobsQuery.isFetching}
                    onClick={handleNextJobsPage}
                  >
                    Next
                  </Button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </>
    ) : undefined;

  const stat = statsQuery.data;
  const hasStatsDeliveries =
    stat !== undefined && stat.success_count + stat.failed_count > 0;
  const successRatePct =
    stat && stat.success_rate !== null ? Math.round(stat.success_rate * 100) : null;
  const successRateClassName =
    successRatePct === null
      ? styles.statValue
      : successRatePct >= 95
        ? styles.statValueSuccess
        : successRatePct < 80
          ? styles.statValueDanger
          : styles.statValue;
  const pingResponseFormatted = pingResult
    ? formatPingResponseBody(pingResult.response_body)
    : null;

  const heroContent = (
    <div className={styles.heroStack}>
      {trigger.paused_at ? (
        <Notice type="warning" title="Webhook auto-paused">
          <div className={styles.pausedBannerRow}>
            <div className={styles.pausedBannerCopy}>
              <p className={styles.noticeText}>
                {trigger.disabled_reason ?? 'Auto-paused after consecutive failures'}
              </p>
              <span className={styles.pausedMeta}>
                {trigger.consecutive_failures}{' '}
                {trigger.consecutive_failures === 1
                  ? 'consecutive failure'
                  : 'consecutive failures'}{' '}
                · Paused {formatTriggerDateTime(trigger.paused_at)}
              </span>
            </div>
            <Button
              type="button"
              kind="primary"
              small
              disabled={isResuming}
              onClick={() => void handleResumeTrigger()}
            >
              {isResuming ? 'Resuming…' : 'Resume Webhook'}
            </Button>
          </div>
        </Notice>
      ) : null}

      <div className={styles.healthCard}>
        <div className={styles.healthHeader}>
          <span className={styles.healthTitle}>Health ({statsWindow})</span>
          <div className={styles.windowToggle} role="group" aria-label="Health window">
            {STATS_WINDOWS.map((win) => (
              <Button
                key={win}
                type="button"
                kind={statsWindow === win ? 'primary' : 'info'}
                outlined={statsWindow !== win}
                small
                onClick={() => setStatsWindow(win)}
              >
                {win}
              </Button>
            ))}
          </div>
        </div>

        <div className={styles.healthGrid}>
          <div className={styles.statItem}>
            <span className={styles.statLabel}>Last fired</span>
            <span className={styles.statValue} title={stat?.last_fired_at ?? undefined}>
              {statsQuery.isPending
                ? '…'
                : stat?.last_fired_at
                  ? formatTriggerDateTime(stat.last_fired_at)
                  : 'Never'}
            </span>
          </div>

          <div className={styles.statItem}>
            <span className={styles.statLabel}>Success rate</span>
            <span className={successRateClassName}>
              {statsQuery.isPending
                ? '…'
                : hasStatsDeliveries && successRatePct !== null
                  ? `${successRatePct}%`
                  : '—'}
            </span>
          </div>

          <div className={styles.statItem}>
            <span className={styles.statLabel}>Avg latency</span>
            <span className={styles.statValue}>
              {statsQuery.isPending
                ? '…'
                : stat && stat.avg_duration_ms !== null
                  ? `${Math.round(stat.avg_duration_ms)} ms`
                  : '—'}
            </span>
          </div>

          <div className={styles.statItem}>
            <span className={styles.statLabel}>Failed</span>
            <span
              className={
                stat && stat.failed_count > 0 ? styles.statValueDanger : styles.statValue
              }
            >
              {statsQuery.isPending ? '…' : stat ? String(stat.failed_count) : '0'}
            </span>
          </div>
        </div>
      </div>

      {pingResult ? (
        <div className={styles.pingResultCard}>
          <div className={styles.pingResultHeader}>
            <div className={styles.pingResultMeta}>
              <Chip
                label={pingResult.ok ? 'Ping OK' : 'Ping Failed'}
                tone={pingResult.ok ? 'success' : 'danger'}
                small
                outlined
              />
              {pingResult.status_code !== null ? (
                <Chip
                  label={`HTTP ${pingResult.status_code}`}
                  tone={
                    pingResult.status_code >= 200 && pingResult.status_code < 300
                      ? 'success'
                      : 'danger'
                  }
                  small
                  outlined
                />
              ) : null}
              <span className={styles.pingLatency}>{pingResult.duration_ms} ms</span>
            </div>
            <IconButton
              icon="x"
              size="sm"
              variant="ghost"
              label="Dismiss ping result"
              onClick={() => setPingResult(null)}
            />
          </div>

          {pingResult.error ? (
            <div className={styles.pingErrorText}>{pingResult.error}</div>
          ) : null}

          {pingResponseFormatted ? (
            <pre className={styles.pingResponsePre}>
              <code>{pingResponseFormatted}</code>
            </pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  return (
    <>
      <ItemDetailsWidget
        itemKey={trigger.id}
        hero={heroContent}
        topBarExtra={
          <ViewModeToggle
            options={VIEW_MODE_OPTIONS}
            value={viewMode}
            ariaLabel="Trigger workspace view"
            onChange={setViewMode}
          />
        }
        extraActions={
          <>
            <Tooltip content="Save as preset" side="bottom">
              <IconButton
                icon="bookmark"
                size="sm"
                variant="ghost"
                disabled={isSavingPreset}
                label="Save as preset"
                onClick={handleOpenSavePresetModal}
              />
            </Tooltip>
            <Tooltip content="Send ping" side="bottom">
              <IconButton
                icon="send"
                size="sm"
                variant="ghost"
                disabled={isPinging}
                label="Send ping"
                onClick={() => {
                  setPingError(null);
                  setPingModalOpen(true);
                }}
              />
            </Tooltip>
            <IconButton
              icon={jobsQuery.isFetching ? 'loader' : 'rotate-cw'}
              size="sm"
              variant="ghost"
              disabled={viewMode !== 'jobs' || jobsQuery.isFetching}
              label="Refresh delivery jobs"
              onClick={() => void jobsQuery.refetch()}
            />
          </>
        }
        notices={workspaceNotices}
        fields={viewMode === 'config' ? fields : undefined}
        rawJson={viewMode === 'config' ? trigger : undefined}
        customBody={jobsBody}
        isDirty={isDirty}
        isSaving={isSaving}
        saveDisabled={Boolean(filterJsonError || headersError || payloadTemplateError)}
        onDiscard={handleDiscard}
        onSave={async () => {
          await handleSave();
        }}
        validateJson={validateTriggerJson}
        onSaveJson={handleSaveTriggerJson}
        onDelete={handleConfirmDelete}
        deleteTitle="Delete trigger?"
        deleteDescription={`Permanently delete "${trigger.name}"? Pending and historical delivery jobs for this trigger will also be removed.`}
        deleteConfirmLabel="Delete trigger"
      />

      <Dialog
        open={pingModalOpen}
        onOpenChange={isPinging ? undefined : setPingModalOpen}
        title={`Send ping to "${trigger.name}"`}
        maxWidth="480px"
        portal
      >
        <div className={`fb-base ${styles.pingModalBody}`}>
          <Text preset="body-sm" color="muted">
            Sends a signed test event directly to this trigger&apos;s target URL without
            queuing real workflow deliveries.
          </Text>

          <div className={styles.pingTargetPreview}>{trigger.target_url}</div>

          {IS_DEV ? (
            <Checkbox
              label="Send fake sample payload (Dev only)"
              checked={pingMode === 'sample'}
              disabled={isPinging}
              onChange={(checked) => setPingMode(checked ? 'sample' : 'ping')}
            />
          ) : null}

          {pingError ? (
            <Notice type="danger" title="Ping failed">
              <p className={styles.noticeText}>{pingError}</p>
            </Notice>
          ) : null}

          <div className={styles.pingModalActions}>
            <Button
              type="button"
              kind="info"
              outlined
              disabled={isPinging}
              onClick={() => setPingModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              kind="primary"
              disabled={isPinging}
              onClick={() => void handleSendPing()}
            >
              {isPinging ? 'Sending…' : 'Send ping'}
            </Button>
          </div>
        </div>
      </Dialog>

      <Dialog
        open={savePresetModalOpen}
        onOpenChange={isSavingPreset ? undefined : setSavePresetModalOpen}
        title="Save as preset"
        maxWidth="460px"
        portal
      >
        <form
          className={`fb-base ${styles.presetModalBody}`}
          onSubmit={(e) => void handleSaveAsPreset(e)}
        >
          <Text preset="body-sm" color="muted">
            Save this webhook&apos;s kind, custom headers, and payload template as a
            reusable starter preset.
          </Text>

          <div className={styles.presetField}>
            <label className={styles.presetLabel} htmlFor="save-preset-name">
              Name
            </label>
            <Input
              id="save-preset-name"
              value={presetName}
              placeholder="Slack order alert"
              disabled={isSavingPreset}
              onChange={(e) => {
                const next = e.target.value;
                setPresetName(next);
                if (!presetSlugTouched) {
                  setPresetSlug(toPresetSlug(next));
                }
                setSavePresetError(null);
              }}
            />
          </div>

          <div className={styles.presetField}>
            <label className={styles.presetLabel} htmlFor="save-preset-slug">
              Slug
            </label>
            <Input
              id="save-preset-slug"
              value={presetSlug}
              placeholder="slack-order-alert"
              spellCheck={false}
              disabled={isSavingPreset}
              onChange={(e) => {
                setPresetSlugTouched(true);
                setPresetSlug(e.target.value);
                setSavePresetError(null);
              }}
            />
          </div>

          <div className={styles.presetField}>
            <label className={styles.presetLabel} htmlFor="save-preset-description">
              Description (optional)
            </label>
            <Input
              id="save-preset-description"
              value={presetDescription}
              placeholder="Posts new orders to #ops"
              disabled={isSavingPreset}
              onChange={(e) => {
                setPresetDescription(e.target.value);
                setSavePresetError(null);
              }}
            />
          </div>

          {savePresetError ? (
            <Notice type="danger" title="Could not save preset">
              <p className={styles.noticeText}>{savePresetError}</p>
            </Notice>
          ) : null}

          <div className={styles.pingModalActions}>
            <Button
              type="button"
              kind="info"
              outlined
              disabled={isSavingPreset}
              onClick={() => setSavePresetModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              kind="primary"
              disabled={
                isSavingPreset || trimmedPresetName.length === 0 || !presetSlugValid
              }
            >
              {isSavingPreset ? 'Saving…' : 'Save preset'}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
