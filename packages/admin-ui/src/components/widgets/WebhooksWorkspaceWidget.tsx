/**
 * Item Page Layout Contract (3-zone standard):
 * 1. Top    — Controls (Send Ping, Save as preset, Resume, Edit/Save/Cancel/Delete) + notices / hero.
 * 2. Middle — Schema-driven Item Form (DataRowFormDrawer on system_triggers).
 * 3. Bottom — Additional Tooling (WebhookHealthStatsCard + WebhookDeliveriesCard via extraCards).
 */
import { Button } from '@ds/components/primitives/Button';
import { Checkbox } from '@ds/components/primitives/Checkbox';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Input } from '@ds/components/primitives/Input';
import { Notice } from '@ds/components/primitives/Notice';
import { Reveal } from '@ds/components/primitives/Reveal';
import { Select, type SelectOption } from '@ds/components/primitives/Select';
import { Text } from '@ds/components/primitives/Text';
import { Tooltip } from '@ds/components/primitives/Tooltip';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FREEBASE_BASE_URL } from '../../api/client';
import { queryKeys } from '../../api/query-keys';
import {
  createTrigger,
  createTriggerPreset,
  listTriggerPresets,
  pingTrigger,
  resumeTrigger,
  updateTrigger,
  type CreateTriggerInput,
  type UpdateTriggerInput,
} from '../../api/triggers';
import type {
  EndpointAuthMode,
  EndpointMode,
  ManagedTableMetadata,
  PingTriggerMode,
  PingTriggerResult,
  SystemJobRecord,
  SystemTriggerPresetRecord,
  SystemTriggerRecord,
  SystemUserRecord,
  TriggerKind,
  TriggerRunAs,
} from '../../api/types';
import { useNotificationsStore } from '../../state/notifications-store';
import {
  formatTriggerDateTime,
  generateHexSecret,
  getJobStatusTone,
  getTriggerKindIcon,
  getTriggerKindLabel,
} from '../../utils/webhook-formatters';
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
import { DataRowFormDrawer, type DataRowFieldOverrideContext } from './DataRowFormDrawer';
import {
  ItemDetailsWidget,
  type ItemDetailsExtraCard,
  type ItemFieldDef,
} from './ItemDetailsWidget';
import { RelationPickerField, type RelationPickerRequest } from './RelationPickerField';
import {
  PingResultBanner,
  SavePresetDialog,
  SendPingDialog,
} from './WebhookActionDialogs';
import { WebhookDeliveriesCard } from './WebhookDeliveriesCard';
import { WebhookHealthStatsCard } from './WebhookHealthStatsCard';
import styles from './WebhooksWorkspaceWidget.module.css';

export {
  formatTriggerDateTime,
  getJobStatusTone,
  getTriggerKindIcon,
  getTriggerKindLabel,
};

const CUSTOM_PRESET_SLUG = '__custom__';
const DEFAULT_CRON = '0 2 * * *';
const ENV_REF_PATTERN = /^\$ENV\.[A-Za-z_][A-Za-z0-9_]*$/;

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

const EXCLUDED_TRIGGER_TABLES = new Set([
  'system_jobs',
  'system_job_attempts',
  'system_trigger_stats_hourly',
]);

function isTriggerKind(value: unknown): value is TriggerKind {
  return (
    value === 'data' || value === 'auth' || value === 'schedule' || value === 'endpoint'
  );
}

function isTriggerRunAs(value: unknown): value is TriggerRunAs {
  return value === 'actor' || value === 'user' || value === 'none';
}

function isEndpointAuthMode(value: unknown): value is EndpointAuthMode {
  return (
    value === 'policy' ||
    value === 'authenticated' ||
    value === 'public' ||
    value === 'secret'
  );
}

function isEndpointMode(value: unknown): value is EndpointMode {
  return value === 'async' || value === 'sync';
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

function formatFilterJson(filter: Record<string, unknown> | null | undefined): string {
  if (!filter || Object.keys(filter).length === 0) {
    return '';
  }
  try {
    return JSON.stringify(filter, null, 2);
  } catch {
    return '';
  }
}

function validateIntRange(
  value: unknown,
  min: number,
  max: number,
  label: string,
  unit?: string,
): string | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const num =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isInteger(num) || num < min || num > max) {
    return `${label} must be an integer between ${min} and ${max}${unit ? ` ${unit}` : ''}.`;
  }
  return null;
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

interface PresetOption {
  slug: string;
  name: string;
  description: string;
  preset: SystemTriggerPresetRecord | null;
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
  onNavigateTable?: (targetTable: string, targetFilter?: string) => void;
  onOpenRelationPicker?: (request: RelationPickerRequest) => void;
  scrollToDeliveries?: boolean;
  onScrolledToDeliveries?: () => void;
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
  onNavigateTable,
  onOpenRelationPicker,
  scrollToDeliveries = false,
  onScrolledToDeliveries,
}: WebhooksWorkspaceWidgetProps) {
  const queryClient = useQueryClient();
  const deliveriesCardRef = useRef<HTMLDivElement>(null);

  const writableTables = useMemo(() => {
    const candidates = tables.filter(
      (t) => !t.isView && !EXCLUDED_TRIGGER_TABLES.has(t.name),
    );
    const userTables = candidates
      .filter((t) => !t.isSystem)
      .sort((a, b) => a.name.localeCompare(b.name));
    const systemTables = candidates
      .filter((t) => t.isSystem)
      .sort((a, b) => a.name.localeCompare(b.name));
    return [...userTables, ...systemTables];
  }, [tables]);

  const usersTableMeta = useMemo(
    () => tables.find((t) => t.name === 'system_users'),
    [tables],
  );

  const defaultWritableTableName = writableTables[0]?.name ?? '';

  // Create-mode starter template preset state
  const [selectedPresetSlug, setSelectedPresetSlug] = useState(CUSTOM_PRESET_SLUG);
  const [createInitialRow, setCreateInitialRow] = useState<
    Record<string, unknown> | undefined
  >(() => ({
    kind: 'data',
    run_as: 'actor',
    ...(defaultWritableTableName ? { table_name: defaultWritableTableName } : {}),
    actions: ['create'],
  }));

  // Cross-field tracked state
  const [draftKind, setDraftKind] = useState<TriggerKind>(
    mode === 'edit' && trigger ? trigger.kind : 'data',
  );
  const [draftRunAs, setDraftRunAs] = useState<TriggerRunAs>(
    mode === 'edit' && trigger ? trigger.run_as : 'actor',
  );
  const [draftRunAsUserId, setDraftRunAsUserId] = useState<string>(
    mode === 'edit' && trigger ? (trigger.run_as_user_id ?? '') : '',
  );
  const [draftRunAsUserEnv, setDraftRunAsUserEnv] = useState<string>(
    mode === 'edit' && trigger ? (trigger.run_as_user_env ?? '') : '',
  );
  const [draftTableName, setDraftTableName] = useState<string>(
    mode === 'edit' && trigger ? (trigger.table_name ?? '') : defaultWritableTableName,
  );
  const [draftEndpointAuth, setDraftEndpointAuth] = useState<EndpointAuthMode>(
    mode === 'edit' && trigger ? trigger.endpoint_auth : 'policy',
  );
  const [draftSlug, setDraftSlug] = useState<string>(
    mode === 'edit' && trigger ? (trigger.slug ?? '') : '',
  );
  const [watchColumnsText, setWatchColumnsText] = useState<string>(
    mode === 'edit' && trigger ? (trigger.watch_columns ?? []).join(', ') : '',
  );
  const [filterJsonText, setFilterJsonText] = useState<string>(
    mode === 'edit' && trigger ? formatFilterJson(trigger.filter) : '',
  );
  const [customHeaders, setCustomHeaders] = useState<HeaderEntry[]>(
    mode === 'edit' && trigger ? headersRecordToEntries(trigger.custom_headers) : [],
  );
  const [payloadTemplateJson, setPayloadTemplateJson] = useState<string>(
    mode === 'edit' && trigger ? formatPayloadTemplateJson(trigger.payload_template) : '',
  );

  // Zone 1 action state (Ping, Save as Preset, Resume)
  const [isResuming, setIsResuming] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [pingModalOpen, setPingModalOpen] = useState(false);
  const [isPinging, setIsPinging] = useState(false);
  const [pingError, setPingError] = useState<string | null>(null);
  const [pingResult, setPingResult] = useState<PingTriggerResult | null>(null);
  const [savePresetModalOpen, setSavePresetModalOpen] = useState(false);
  const [isSavingPreset, setIsSavingPreset] = useState(false);
  const [savePresetError, setSavePresetError] = useState<string | null>(null);

  const presetsQuery = useQuery({
    queryKey: queryKeys.triggerPresets,
    queryFn: listTriggerPresets,
    enabled: mode === 'create',
  });

  const presetOptions = useMemo<PresetOption[]>(() => {
    const dbPresets = [...(presetsQuery.data ?? [])].sort(
      (a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name),
    );
    return [
      {
        slug: CUSTOM_PRESET_SLUG,
        name: 'Custom',
        description: 'Start blank with the default envelope',
        preset: null,
      },
      ...dbPresets.map((item) => ({
        slug: item.slug,
        name: item.name,
        description: item.description || 'Saved preset',
        preset: item,
      })),
    ];
  }, [presetsQuery.data]);

  const activePreset = useMemo(
    () => presetOptions.find((p) => p.slug === selectedPresetSlug)?.preset ?? null,
    [presetOptions, selectedPresetSlug],
  );

  const resetLocalDrafts = () => {
    if (mode === 'create') {
      setSelectedPresetSlug(CUSTOM_PRESET_SLUG);
      setCreateInitialRow({
        kind: 'data',
        run_as: 'actor',
        ...(defaultWritableTableName ? { table_name: defaultWritableTableName } : {}),
        actions: ['create'],
      });
      setDraftKind('data');
      setDraftRunAs('actor');
      setDraftRunAsUserId('');
      setDraftRunAsUserEnv('');
      setDraftTableName(defaultWritableTableName);
      setDraftEndpointAuth('policy');
      setDraftSlug('');
      setWatchColumnsText('');
      setFilterJsonText('');
      setCustomHeaders([]);
      setPayloadTemplateJson('');
    } else if (trigger) {
      setDraftKind(trigger.kind);
      setDraftRunAs(trigger.run_as);
      setDraftRunAsUserId(trigger.run_as_user_id ?? '');
      setDraftRunAsUserEnv(trigger.run_as_user_env ?? '');
      setDraftTableName(trigger.table_name ?? '');
      setDraftEndpointAuth(trigger.endpoint_auth);
      setDraftSlug(trigger.slug ?? '');
      setWatchColumnsText((trigger.watch_columns ?? []).join(', '));
      setFilterJsonText(formatFilterJson(trigger.filter));
      setCustomHeaders(headersRecordToEntries(trigger.custom_headers));
      setPayloadTemplateJson(formatPayloadTemplateJson(trigger.payload_template));
    }
    setResumeError(null);
  };

  useEffect(() => {
    resetLocalDrafts();
    setPingModalOpen(false);
    setPingError(null);
    setPingResult(null);
    setSavePresetModalOpen(false);
    setSavePresetError(null);
  }, [mode, trigger?.id, trigger]);

  useEffect(() => {
    if (mode === 'create' && !draftTableName && defaultWritableTableName) {
      setDraftTableName(defaultWritableTableName);
      setCreateInitialRow((prev) =>
        prev && !prev.table_name
          ? { ...prev, table_name: defaultWritableTableName }
          : prev,
      );
    }
  }, [mode, draftTableName, defaultWritableTableName]);

  useEffect(() => {
    if (scrollToDeliveries && mode === 'edit' && trigger) {
      const raf = requestAnimationFrame(() => {
        deliveriesCardRef.current?.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
        });
        onScrolledToDeliveries?.();
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [scrollToDeliveries, mode, trigger, onScrolledToDeliveries]);

  const handleSelectPreset = (nextPresetSlug: string) => {
    const selected = presetOptions.find((p) => p.slug === nextPresetSlug);
    if (!selected) {
      return;
    }
    setSelectedPresetSlug(selected.slug);

    if (!selected.preset) {
      setDraftKind('data');
      setDraftRunAs('actor');
      setDraftTableName(defaultWritableTableName);
      setDraftEndpointAuth('policy');
      setDraftSlug('');
      setWatchColumnsText('');
      setFilterJsonText('');
      setCustomHeaders([]);
      setPayloadTemplateJson('');
      setCreateInitialRow({
        kind: 'data',
        run_as: 'actor',
        ...(defaultWritableTableName ? { table_name: defaultWritableTableName } : {}),
        actions: ['create'],
      });
      return;
    }

    const dbPreset = selected.preset;
    const nextRunAs: TriggerRunAs = dbPreset.kind === 'schedule' ? 'none' : 'actor';
    const nextHeaders = headersRecordToEntries(dbPreset.custom_headers);
    const nextTemplateJson = formatPayloadTemplateJson(dbPreset.payload_template);

    setDraftKind(dbPreset.kind);
    setDraftRunAs(nextRunAs);
    setDraftTableName(dbPreset.kind === 'data' ? defaultWritableTableName : '');
    setDraftEndpointAuth('policy');
    setDraftSlug('');
    setWatchColumnsText('');
    setFilterJsonText('');
    setCustomHeaders(nextHeaders);
    setPayloadTemplateJson(nextTemplateJson);

    setCreateInitialRow({
      name: dbPreset.default_trigger_name ?? '',
      kind: dbPreset.kind,
      target_url: dbPreset.target_url_placeholder ?? '',
      run_as: nextRunAs,
      ...(dbPreset.kind === 'data'
        ? {
            ...(defaultWritableTableName ? { table_name: defaultWritableTableName } : {}),
            actions: ['create'],
          }
        : dbPreset.kind === 'auth'
          ? { actions: ['login'] }
          : dbPreset.kind === 'schedule'
            ? { cron: DEFAULT_CRON }
            : { endpoint_auth: 'policy', endpoint_mode: 'async' }),
      custom_headers: dbPreset.custom_headers ?? null,
      payload_template: dbPreset.payload_template ?? null,
    });
  };

  const tableOptions = useMemo<SelectOption[]>(() => {
    const opts = writableTables.map((t) => ({ value: t.name, label: t.name }));
    if (draftTableName && !opts.some((o) => o.value === draftTableName)) {
      opts.unshift({ value: draftTableName, label: draftTableName });
    }
    return opts;
  }, [writableTables, draftTableName]);

  const selectedTable = useMemo(
    () => writableTables.find((t) => t.name === draftTableName),
    [writableTables, draftTableName],
  );

  const userOptions = useMemo<SelectOption[]>(() => {
    const opts = users.map((u) => ({
      value: u.id,
      label: u.email ? `${u.email} (${u.kind})` : `${u.id.slice(0, 8)} (${u.kind})`,
    }));
    if (draftRunAsUserId && !opts.some((o) => o.value === draftRunAsUserId)) {
      opts.unshift({ value: draftRunAsUserId, label: draftRunAsUserId });
    }
    return [{ value: '', label: 'Select user…' }, ...opts];
  }, [users, draftRunAsUserId]);

  const filterJsonError = useMemo<string | undefined>(() => {
    if (draftKind !== 'data') {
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
  }, [draftKind, filterJsonText]);

  const headersError = useMemo(
    () => validateHeaderEntries(customHeaders),
    [customHeaders],
  );

  const payloadTemplateError = useMemo(
    () => validatePayloadTemplateJson(payloadTemplateJson),
    [payloadTemplateJson],
  );

  const extraDirty = useMemo(() => {
    if (mode !== 'edit' || !trigger) {
      return false;
    }
    if (
      !sameHeadersRecord(headerEntriesToRecord(customHeaders), trigger.custom_headers)
    ) {
      return true;
    }
    if (!samePayloadTemplate(payloadTemplateJson, trigger.payload_template)) {
      return true;
    }
    if (draftRunAs === 'user') {
      if (draftRunAsUserId !== (trigger.run_as_user_id ?? '')) return true;
      if (draftRunAsUserEnv.trim() !== (trigger.run_as_user_env ?? '')) return true;
    }
    if (draftKind === 'data') {
      if (filterJsonText.trim() !== formatFilterJson(trigger.filter).trim()) {
        return true;
      }
    }
    return false;
  }, [
    mode,
    trigger,
    customHeaders,
    payloadTemplateJson,
    draftRunAs,
    draftRunAsUserId,
    draftRunAsUserEnv,
    draftKind,
    filterJsonText,
  ]);

  const retainedLoadError = useRetainedMessage(loadError);
  const retainedResumeError = useRetainedMessage(resumeError);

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

  const handleSendPing = async (pingMode: PingTriggerMode) => {
    if (!trigger || isPinging) {
      return;
    }
    setIsPinging(true);
    setPingError(null);
    try {
      const result = await pingTrigger(trigger.id, pingMode);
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

  const handleSaveAsPreset = async (input: {
    name: string;
    slug: string;
    description: string;
  }) => {
    if (!trigger || isSavingPreset) {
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
      const trimmedUrl = trigger.target_url.trim();
      const created = await createTriggerPreset({
        slug: input.slug,
        name: input.name,
        description: input.description,
        kind: trigger.kind,
        default_trigger_name: trigger.name,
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

  // Empty / loading / missing metadata state
  if ((mode === 'edit' && !trigger) || !triggersTable) {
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
    draftKind === 'schedule'
      ? [
          { value: 'user', label: 'User' },
          { value: 'none', label: 'None' },
        ]
      : [
          { value: 'actor', label: 'Actor' },
          { value: 'user', label: 'User' },
          { value: 'none', label: 'None' },
        ];

  const hasDirectWebhookConfig =
    customHeaders.some((h) => h.key.trim().length > 0 || h.value.trim().length > 0) ||
    payloadTemplateJson.trim().length > 0;
  const hasFilterConfig =
    filterJsonText.trim().length > 0 || watchColumnsText.trim().length > 0;

  const fieldOverrides: Record<
    string,
    (ctx: DataRowFieldOverrideContext) => ItemFieldDef
  > = {
    id: (ctx) => ({
      ...ctx.defaultField,
      group: 'System',
      groupOrder: 40,
      width: 'full',
    }),

    enabled: (ctx) => ({
      ...ctx.defaultField,
      width: 'half',
    }),

    kind: (ctx) => {
      if (mode === 'edit') {
        return {
          ...ctx.defaultField,
          type: 'text',
          value: getTriggerKindLabel(draftKind),
          readOnly: true,
          width: 'half',
        };
      }
      return {
        ...ctx.defaultField,
        type: 'select',
        value: draftKind,
        options: KIND_OPTIONS,
        width: 'half',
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
      if (draftKind !== 'data') {
        return { ...ctx.defaultField, hidden: true };
      }
      return {
        ...ctx.defaultField,
        type: 'select',
        value: draftTableName,
        options: tableOptions,
        width: 'full',
        onChange: (next) => {
          const val = typeof next === 'string' ? next : '';
          setDraftTableName(val);
          ctx.setValue(val || null);
        },
      };
    },

    actions: (ctx) => {
      if (draftKind !== 'data' && draftKind !== 'auth') {
        return { ...ctx.defaultField, hidden: true };
      }
      const actionOptions =
        draftKind === 'data' ? DATA_ACTION_OPTIONS : AUTH_EVENT_OPTIONS;
      const currentActions = parseStringArray(ctx.value);

      return {
        ...ctx.defaultField,
        label: draftKind === 'auth' ? 'auth_events' : 'actions',
        type: 'custom',
        value: currentActions,
        width: 'full',
        render: (isReadOnly) => (
          <div className={styles.checkboxGroup}>
            {actionOptions.map((opt) => (
              <Checkbox
                key={opt.value}
                label={opt.label}
                checked={currentActions.includes(opt.value)}
                disabled={Boolean(isReadOnly) || ctx.isSaving}
                onChange={(checked) => {
                  const next = checked
                    ? currentActions.includes(opt.value)
                      ? currentActions
                      : [...currentActions, opt.value]
                    : currentActions.filter((item) => item !== opt.value);
                  ctx.setValue(next);
                }}
              />
            ))}
          </div>
        ),
      };
    },

    watch_columns: (ctx) => {
      if (draftKind !== 'data') {
        return { ...ctx.defaultField, hidden: true };
      }
      return {
        ...ctx.defaultField,
        type: 'text',
        value: watchColumnsText,
        group: 'Filtering',
        groupOrder: 20,
        groupDefaultOpen: hasFilterConfig,
        placeholder: 'status, assignee_id (leave blank to watch all columns)',
        onChange: (next) => {
          const raw = typeof next === 'string' ? next : '';
          setWatchColumnsText(raw);
          const cols = parseWatchColumns(raw);
          ctx.setValue(cols.length > 0 ? cols : null);
        },
      };
    },

    filter: (ctx) => {
      if (draftKind !== 'data') {
        return { ...ctx.defaultField, hidden: true };
      }
      return {
        ...ctx.defaultField,
        type: 'custom',
        value: filterJsonText,
        group: 'Filtering',
        groupOrder: 20,
        groupDefaultOpen: hasFilterConfig,
        error: filterJsonError ?? ctx.defaultField.error,
        render: (isReadOnly) => (
          <TriggerFilterEditor
            table={selectedTable}
            valueJson={filterJsonText}
            readOnly={Boolean(isReadOnly)}
            disabled={ctx.isSaving}
            error={filterJsonError}
            onChangeJson={(next) => {
              setFilterJsonText(next);
              ctx.setValue(next.trim().length > 0 ? next : null);
            }}
          />
        ),
      };
    },

    cron: (ctx) => {
      if (draftKind !== 'schedule') {
        return { ...ctx.defaultField, hidden: true };
      }
      return {
        ...ctx.defaultField,
        mono: true,
        placeholder: DEFAULT_CRON,
      };
    },

    slug: (ctx) => {
      if (draftKind !== 'endpoint') {
        return { ...ctx.defaultField, hidden: true };
      }
      return {
        ...ctx.defaultField,
        mono: true,
        width: 'half',
        placeholder: 'my-automation-slug',
        onChange: (next) => {
          const raw = typeof next === 'string' ? next : '';
          setDraftSlug(raw);
          ctx.setValue(raw.trim().length > 0 ? raw : null);
        },
      };
    },

    endpoint_mode: (ctx) => {
      if (draftKind !== 'endpoint') {
        return { ...ctx.defaultField, hidden: true };
      }
      return {
        ...ctx.defaultField,
        type: 'select',
        width: 'half',
        options: ENDPOINT_MODE_OPTIONS,
        onChange: (next) => {
          if (isEndpointMode(next)) {
            ctx.setValue(next);
          }
        },
      };
    },

    endpoint_auth: (ctx) => {
      if (draftKind !== 'endpoint') {
        return { ...ctx.defaultField, hidden: true };
      }
      return {
        ...ctx.defaultField,
        type: 'select',
        width: 'half',
        value: draftEndpointAuth,
        options: ENDPOINT_AUTH_OPTIONS,
        onChange: (next) => {
          if (isEndpointAuthMode(next)) {
            setDraftEndpointAuth(next);
            ctx.setValue(next);
          }
        },
      };
    },

    run_as: (ctx) => ({
      ...ctx.defaultField,
      type: 'select',
      value: draftRunAs,
      options: runAsOptions,
      width: 'half',
      group: 'Permissions & Retries',
      groupOrder: 30,
      onChange: (next) => {
        if (isTriggerRunAs(next)) {
          setDraftRunAs(next);
          ctx.setValue(next);
        }
      },
    }),

    run_as_user_id: (ctx) => {
      if (draftRunAs !== 'user') {
        return { ...ctx.defaultField, hidden: true };
      }
      if (usersTableMeta) {
        const currentVal = draftRunAsUserId.length > 0 ? draftRunAsUserId : null;
        return {
          ...ctx.defaultField,
          type: 'custom',
          value: currentVal,
          width: 'half',
          group: 'Permissions & Retries',
          render: (isReadOnly) => (
            <RelationPickerField
              value={currentVal}
              fieldLabel="run_as_user_id"
              referencedTable={usersTableMeta}
              referencedColumn="id"
              nullable
              readOnly={Boolean(isReadOnly)}
              disabled={ctx.isSaving}
              onNavigateTable={onNavigateTable}
              onRequestOpenPicker={onOpenRelationPicker}
              onChange={(nextVal) => {
                const nextId = nextVal ?? '';
                setDraftRunAsUserId(nextId);
                ctx.setValue(nextVal);
                if (nextId.length > 0) {
                  setDraftRunAsUserEnv('');
                }
              }}
            />
          ),
        };
      }
      return {
        ...ctx.defaultField,
        type: 'select',
        value: draftRunAsUserId,
        options: userOptions,
        width: 'half',
        group: 'Permissions & Retries',
        onChange: (next) => {
          const nextId = typeof next === 'string' ? next : '';
          setDraftRunAsUserId(nextId);
          ctx.setValue(nextId || null);
          if (nextId.length > 0) {
            setDraftRunAsUserEnv('');
          }
        },
      };
    },

    run_as_user_env: (ctx) => {
      if (draftRunAs !== 'user') {
        return { ...ctx.defaultField, hidden: true };
      }
      const trimmed = draftRunAsUserEnv.trim();
      const envError =
        trimmed.length > 0 && !ENV_REF_PATTERN.test(trimmed)
          ? 'Must match $ENV.VAR_NAME.'
          : undefined;
      return {
        ...ctx.defaultField,
        type: 'text',
        value: draftRunAsUserEnv,
        mono: true,
        width: 'half',
        group: 'Permissions & Retries',
        placeholder: '$ENV.BOT_USER_ID',
        error: envError ?? ctx.defaultField.error,
        onChange: (next) => {
          const nextEnv = typeof next === 'string' ? next : '';
          setDraftRunAsUserEnv(nextEnv);
          ctx.setValue(nextEnv.trim().length > 0 ? nextEnv : null);
          if (nextEnv.trim().length > 0) {
            setDraftRunAsUserId('');
          }
        },
      };
    },

    max_attempts: (ctx) => ({
      ...ctx.defaultField,
      width: 'half',
      group: 'Permissions & Retries',
      error: validateIntRange(ctx.value, 1, 20, 'Max attempts') ?? ctx.defaultField.error,
    }),

    timeout_ms: (ctx) => ({
      ...ctx.defaultField,
      width: 'half',
      group: 'Permissions & Retries',
      error:
        validateIntRange(ctx.value, 500, 30000, 'Timeout', 'ms') ??
        ctx.defaultField.error,
    }),

    token_ttl_seconds: (ctx) => ({
      ...ctx.defaultField,
      width: 'half',
      group: 'Permissions & Retries',
      error:
        validateIntRange(ctx.value, 10, 86400, 'Token TTL', 'seconds') ??
        ctx.defaultField.error,
    }),

    custom_headers: (ctx) => ({
      ...ctx.defaultField,
      type: 'custom',
      value: customHeaders,
      group: 'Direct Webhook',
      groupOrder: 10,
      groupDefaultOpen: hasDirectWebhookConfig,
      render: (isReadOnly) => (
        <DirectWebhookEditor
          sectionMode="headers"
          headers={customHeaders}
          onChangeHeaders={(next) => {
            setCustomHeaders(next);
            ctx.setValue(headerEntriesToRecord(next));
          }}
          payloadTemplateJson={payloadTemplateJson}
          onChangePayloadTemplateJson={setPayloadTemplateJson}
          kind={draftKind}
          table={selectedTable}
          readOnly={Boolean(isReadOnly)}
          disabled={ctx.isSaving}
          headersError={headersError}
        />
      ),
    }),

    payload_template: (ctx) => ({
      ...ctx.defaultField,
      type: 'custom',
      value: payloadTemplateJson,
      group: 'Direct Webhook',
      groupDefaultOpen: hasDirectWebhookConfig,
      render: (isReadOnly) => (
        <DirectWebhookEditor
          sectionMode="payload"
          headers={customHeaders}
          onChangeHeaders={setCustomHeaders}
          payloadTemplateJson={payloadTemplateJson}
          onChangePayloadTemplateJson={(next) => {
            setPayloadTemplateJson(next);
            ctx.setValue(next.trim().length > 0 ? next : null);
          }}
          kind={draftKind}
          table={selectedTable}
          readOnly={Boolean(isReadOnly)}
          disabled={ctx.isSaving}
          payloadTemplateError={payloadTemplateError}
        />
      ),
    }),

    consecutive_failures: (ctx) => ({
      ...ctx.defaultField,
      width: 'half',
      group: 'System',
    }),

    paused_at: (ctx) => ({
      ...ctx.defaultField,
      width: 'half',
      group: 'System',
    }),

    disabled_reason: (ctx) => ({
      ...ctx.defaultField,
      width: 'full',
      group: 'System',
    }),

    last_scheduled_at: (ctx) => ({
      ...ctx.defaultField,
      width: 'half',
      group: 'System',
    }),

    created_at: (ctx) => ({
      ...ctx.defaultField,
      width: 'half',
      group: 'System',
    }),

    updated_at: (ctx) => ({
      ...ctx.defaultField,
      width: 'half',
      group: 'System',
    }),

    __virtual_signing_secret: (ctx) => {
      const currentVal = typeof ctx.value === 'string' ? ctx.value : '';
      return {
        ...ctx.defaultField,
        label: mode === 'create' ? 'signing_secret' : 'rotate signing_secret',
        type: 'custom',
        render: (isReadOnly) =>
          isReadOnly ? (
            <span className={styles.secretMasked}>•••••••• (write-only)</span>
          ) : (
            <div className={styles.secretRow}>
              <div className={styles.secretInputWrap}>
                <Input
                  type={mode === 'create' ? 'text' : 'password'}
                  value={currentVal}
                  placeholder={
                    mode === 'create'
                      ? '32-char hex secret or $ENV.SIGNING_SECRET'
                      : 'Leave blank to keep current signing secret'
                  }
                  autoComplete="off"
                  spellCheck={false}
                  disabled={ctx.isSaving}
                  onChange={(e) => ctx.setValue(e.target.value)}
                />
              </div>
              <Button
                type="button"
                kind="info"
                outlined
                small
                disabled={ctx.isSaving}
                onClick={() => ctx.setValue(generateHexSecret(16))}
              >
                Generate
              </Button>
            </div>
          ),
      };
    },

    __virtual_webhook_secret: (ctx) => {
      if (draftKind !== 'endpoint' || draftEndpointAuth !== 'secret') {
        return { ...ctx.defaultField, hidden: true };
      }
      const currentVal = typeof ctx.value === 'string' ? ctx.value : '';
      return {
        ...ctx.defaultField,
        label: mode === 'create' ? 'webhook_secret' : 'rotate webhook_secret',
        type: 'custom',
        width: 'half',
        render: (isReadOnly) =>
          isReadOnly ? (
            <span className={styles.secretMasked}>•••••••• (write-only)</span>
          ) : (
            <div className={styles.secretRow}>
              <div className={styles.secretInputWrap}>
                <Input
                  type={mode === 'create' ? 'text' : 'password'}
                  value={currentVal}
                  placeholder={
                    mode === 'create'
                      ? 'Incoming secret (8+ chars) or $ENV.WEBHOOK_SECRET'
                      : 'Leave blank to keep current webhook secret'
                  }
                  autoComplete="off"
                  spellCheck={false}
                  disabled={ctx.isSaving}
                  onChange={(e) => ctx.setValue(e.target.value)}
                />
              </div>
              <Button
                type="button"
                kind="info"
                outlined
                small
                disabled={ctx.isSaving}
                onClick={() => ctx.setValue(generateHexSecret(16))}
              >
                Generate
              </Button>
            </div>
          ),
      };
    },
  };

  const extraFields: ItemFieldDef[] | undefined =
    mode === 'edit' && trigger && draftKind === 'endpoint'
      ? [
          {
            name: 'endpoint_url',
            label: 'endpoint_url',
            type: 'text',
            value: `${FREEBASE_BASE_URL}/system/automations/${draftSlug.trim() || trigger.id}`,
            readOnly: true,
            mono: true,
            copyable: true,
            meta: 'computed',
          },
        ]
      : undefined;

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
    const attemptsErr = validateIntRange(parsed.max_attempts, 1, 20, 'max_attempts');
    if (attemptsErr) return attemptsErr;
    const timeoutErr = validateIntRange(
      parsed.timeout_ms,
      500,
      30000,
      'timeout_ms',
      'ms',
    );
    if (timeoutErr) return timeoutErr;
    const ttlErr = validateIntRange(
      parsed.token_ttl_seconds,
      10,
      86400,
      'token_ttl_seconds',
      'seconds',
    );
    if (ttlErr) return ttlErr;
    if (
      typeof parsed.run_as_user_env === 'string' &&
      parsed.run_as_user_env.trim().length > 0 &&
      !ENV_REF_PATTERN.test(parsed.run_as_user_env.trim())
    ) {
      return '"run_as_user_env" must match $ENV.VAR_NAME.';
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

  const handleCustomSubmit = async (
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    const effectiveKind: TriggerKind =
      mode === 'edit' && trigger
        ? trigger.kind
        : isTriggerKind(payload.kind)
          ? payload.kind
          : draftKind;

    const effectiveName =
      typeof payload.name === 'string'
        ? payload.name.trim()
        : mode === 'edit' && trigger
          ? trigger.name
          : '';
    if (effectiveName.length === 0) {
      throw new Error('Trigger name is required.');
    }

    const effectiveTargetUrl =
      typeof payload.target_url === 'string'
        ? payload.target_url.trim()
        : mode === 'edit' && trigger
          ? trigger.target_url
          : '';
    if (effectiveTargetUrl.length === 0) {
      throw new Error('Target URL is required.');
    }

    const attemptsErr = validateIntRange(payload.max_attempts, 1, 20, 'Max attempts');
    if (attemptsErr) throw new Error(attemptsErr);
    const timeoutErr = validateIntRange(payload.timeout_ms, 500, 30000, 'Timeout', 'ms');
    if (timeoutErr) throw new Error(timeoutErr);
    const ttlErr = validateIntRange(
      payload.token_ttl_seconds,
      10,
      86400,
      'Token TTL',
      'seconds',
    );
    if (ttlErr) throw new Error(ttlErr);

    if (headersError) throw new Error(headersError);
    if (payloadTemplateError) throw new Error(payloadTemplateError);
    if (filterJsonError) throw new Error(filterJsonError);

    const effectiveRunAs: TriggerRunAs =
      effectiveKind === 'schedule' && draftRunAs === 'actor' ? 'none' : draftRunAs;

    const trimmedRunAsEnv = draftRunAsUserEnv.trim();
    if (effectiveRunAs === 'user') {
      if (!draftRunAsUserId && trimmedRunAsEnv.length === 0) {
        throw new Error(
          'Select a user or enter a $ENV.VAR_NAME reference when Run As is set to user.',
        );
      }
      if (trimmedRunAsEnv.length > 0 && !ENV_REF_PATTERN.test(trimmedRunAsEnv)) {
        throw new Error('Run As User Env must match $ENV.VAR_NAME.');
      }
    }

    const useRunAsEnv = effectiveRunAs === 'user' && trimmedRunAsEnv.length > 0;
    const parsedHeaders = headerEntriesToRecord(customHeaders);
    const parsedTemplate = parsePayloadTemplateJson(payloadTemplateJson);
    const trimmedFilter = filterJsonText.trim();
    const parsedFilter =
      effectiveKind === 'data' && trimmedFilter.length > 0
        ? (JSON.parse(trimmedFilter) as Record<string, unknown>)
        : null;
    const parsedWatchCols = parseWatchColumns(watchColumnsText);

    if (mode === 'create') {
      const signingSecret =
        typeof payload.signing_secret === 'string' ? payload.signing_secret.trim() : '';
      if (signingSecret.length < 8) {
        throw new Error('Signing secret is required and must be at least 8 characters.');
      }

      const createPayload: CreateTriggerInput = {
        name: effectiveName,
        kind: effectiveKind,
        target_url: effectiveTargetUrl,
        signing_secret: signingSecret,
        enabled: typeof payload.enabled === 'boolean' ? payload.enabled : true,
        run_as: effectiveRunAs,
        run_as_user_id:
          effectiveRunAs === 'user' && !useRunAsEnv ? draftRunAsUserId : null,
        run_as_user_env: useRunAsEnv ? trimmedRunAsEnv : null,
        ...(typeof payload.max_attempts === 'number'
          ? { max_attempts: payload.max_attempts }
          : {}),
        ...(typeof payload.timeout_ms === 'number'
          ? { timeout_ms: payload.timeout_ms }
          : {}),
        ...(typeof payload.token_ttl_seconds === 'number'
          ? { token_ttl_seconds: payload.token_ttl_seconds }
          : {}),
        ...(parsedHeaders ? { custom_headers: parsedHeaders } : {}),
        ...(parsedTemplate ? { payload_template: parsedTemplate } : {}),
      };

      if (effectiveKind === 'data') {
        const effectiveTable =
          typeof payload.table_name === 'string' ? payload.table_name : draftTableName;
        const effectiveActions = parseStringArray(payload.actions);
        if (!effectiveTable) {
          throw new Error('Select a target table.');
        }
        if (effectiveActions.length === 0) {
          throw new Error('Select at least one data action.');
        }
        createPayload.table_name = effectiveTable;
        createPayload.actions = effectiveActions;
        if (parsedWatchCols.length > 0) {
          createPayload.watch_columns = parsedWatchCols;
        }
        if (parsedFilter) {
          createPayload.filter = parsedFilter;
        }
      } else if (effectiveKind === 'auth') {
        const effectiveActions = parseStringArray(payload.actions);
        if (effectiveActions.length === 0) {
          throw new Error('Select at least one auth event.');
        }
        createPayload.actions = effectiveActions;
      } else if (effectiveKind === 'schedule') {
        const effectiveCron = typeof payload.cron === 'string' ? payload.cron.trim() : '';
        if (effectiveCron.length === 0) {
          throw new Error('Cron expression is required.');
        }
        createPayload.cron = effectiveCron;
      } else {
        const effectiveSlug = typeof payload.slug === 'string' ? payload.slug.trim() : '';
        const effectiveMode = isEndpointMode(payload.endpoint_mode)
          ? payload.endpoint_mode
          : 'async';
        createPayload.slug = effectiveSlug.length > 0 ? effectiveSlug : null;
        createPayload.endpoint_mode = effectiveMode;
        createPayload.endpoint_auth = draftEndpointAuth;
        if (draftEndpointAuth === 'secret') {
          const webhookSec =
            typeof payload.webhook_secret === 'string'
              ? payload.webhook_secret.trim()
              : '';
          if (webhookSec.length < 8) {
            throw new Error(
              'Webhook secret is required (min 8 chars) when Endpoint Auth is "secret".',
            );
          }
          createPayload.webhook_secret = webhookSec;
        }
      }

      return createTrigger(createPayload);
    }

    if (!trigger) {
      throw new Error('No trigger selected.');
    }

    const patch: UpdateTriggerInput = {
      ...(typeof payload.name === 'string' ? { name: payload.name.trim() } : {}),
      ...(typeof payload.enabled === 'boolean' ? { enabled: payload.enabled } : {}),
      ...(typeof payload.target_url === 'string'
        ? { target_url: payload.target_url.trim() }
        : {}),
      ...(typeof payload.max_attempts === 'number'
        ? { max_attempts: payload.max_attempts }
        : {}),
      ...(typeof payload.timeout_ms === 'number'
        ? { timeout_ms: payload.timeout_ms }
        : {}),
      ...(typeof payload.token_ttl_seconds === 'number'
        ? { token_ttl_seconds: payload.token_ttl_seconds }
        : {}),
      run_as: effectiveRunAs,
      run_as_user_id: effectiveRunAs === 'user' && !useRunAsEnv ? draftRunAsUserId : null,
      run_as_user_env: useRunAsEnv ? trimmedRunAsEnv : null,
      custom_headers: parsedHeaders,
      payload_template: parsedTemplate,
    };

    if (typeof payload.signing_secret === 'string' && payload.signing_secret.trim()) {
      patch.signing_secret = payload.signing_secret.trim();
    }

    if (effectiveKind === 'data') {
      const effectiveTable =
        typeof payload.table_name === 'string'
          ? payload.table_name
          : (trigger.table_name ?? '');
      const effectiveActions =
        payload.actions !== undefined
          ? parseStringArray(payload.actions)
          : (trigger.actions ?? []);
      if (!effectiveTable) {
        throw new Error('Select a target table.');
      }
      if (effectiveActions.length === 0) {
        throw new Error('Select at least one data action.');
      }
      patch.table_name = effectiveTable;
      patch.actions = effectiveActions;
      patch.watch_columns = parsedWatchCols.length > 0 ? parsedWatchCols : null;
      patch.filter = parsedFilter;
    } else if (effectiveKind === 'auth') {
      const effectiveActions =
        payload.actions !== undefined
          ? parseStringArray(payload.actions)
          : (trigger.actions ?? []);
      if (effectiveActions.length === 0) {
        throw new Error('Select at least one auth event.');
      }
      patch.actions = effectiveActions;
    } else if (effectiveKind === 'schedule') {
      const effectiveCron =
        typeof payload.cron === 'string' ? payload.cron.trim() : (trigger.cron ?? '');
      if (effectiveCron.length === 0) {
        throw new Error('Cron expression is required.');
      }
      patch.cron = effectiveCron;
    } else {
      if (payload.slug !== undefined) {
        const trimmedSlug = typeof payload.slug === 'string' ? payload.slug.trim() : '';
        patch.slug = trimmedSlug.length > 0 ? trimmedSlug : null;
      }
      if (isEndpointMode(payload.endpoint_mode)) {
        patch.endpoint_mode = payload.endpoint_mode;
      }
      patch.endpoint_auth = draftEndpointAuth;
      if (
        draftEndpointAuth === 'secret' &&
        typeof payload.webhook_secret === 'string' &&
        payload.webhook_secret.trim()
      ) {
        patch.webhook_secret = payload.webhook_secret.trim();
      }
    }

    return updateTrigger(trigger.id, patch);
  };

  // Zone 1 Hero: Starter Template on create, Ping result banner on edit
  const heroContent =
    mode === 'create' ? (
      <div className={styles.presetHero}>
        <span className={styles.presetHeroLabel}>Starter Template</span>
        <Select
          value={selectedPresetSlug}
          options={presetOptions.map((item) => ({
            value: item.slug,
            label: item.name,
          }))}
          ariaLabel="Starter template"
          onChange={handleSelectPreset}
        />
        {activePreset?.description ? (
          <span className={styles.presetHint}>{activePreset.description}</span>
        ) : null}
        {activePreset?.helper_note ? (
          <div className={styles.presetHelperNote}>
            <span className={styles.presetHelperLabel}>{activePreset.name} setup:</span>{' '}
            <code className={styles.presetHelperCode}>{activePreset.helper_note}</code>
          </div>
        ) : null}
      </div>
    ) : pingResult ? (
      <PingResultBanner result={pingResult} onDismiss={() => setPingResult(null)} />
    ) : undefined;

  // Zone 1 Notices: Auto-paused circuit breaker warning + load / resume errors
  const hasNotices = Boolean(
    loadError || resumeError || (mode === 'edit' && trigger?.paused_at),
  );
  const extraNotices = hasNotices ? (
    <>
      {mode === 'edit' && trigger?.paused_at ? (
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
    </>
  ) : undefined;

  // Zone 1 Extra Actions: Resume (when auto-paused), Save as preset, Send ping
  const extraActions =
    mode === 'edit' && trigger ? (
      <>
        {trigger.paused_at ? (
          <Tooltip content="Resume webhook" side="bottom">
            <IconButton
              icon={isResuming ? 'loader' : 'play'}
              size="sm"
              variant="ghost"
              disabled={isResuming}
              label="Resume webhook"
              onClick={() => void handleResumeTrigger()}
            />
          </Tooltip>
        ) : null}
        <Tooltip content="Save as preset" side="bottom">
          <IconButton
            icon="bookmark"
            size="sm"
            variant="ghost"
            disabled={isSavingPreset}
            label="Save as preset"
            onClick={() => {
              setSavePresetError(null);
              setSavePresetModalOpen(true);
            }}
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
      </>
    ) : undefined;

  // Zone 3 Extra Cards: Health Stats + Delivery History
  const extraCards: ItemDetailsExtraCard[] | undefined =
    mode === 'edit' && trigger
      ? [
          {
            id: 'webhook-health-stats',
            title: 'Health Stats',
            content: <WebhookHealthStatsCard triggerId={trigger.id} />,
          },
          {
            id: 'webhook-delivery-history',
            title: 'Delivery History',
            content: (
              <div ref={deliveriesCardRef}>
                <WebhookDeliveriesCard
                  triggerId={trigger.id}
                  selectedJobId={selectedJobId}
                  onSelectJob={onSelectJob}
                  onJobUpdated={onJobUpdated}
                  onJobDeleted={onJobDeleted}
                />
              </div>
            ),
          },
        ]
      : undefined;

  return (
    <>
      <DataRowFormDrawer
        table={triggersTable}
        mode={mode}
        initialRow={mode === 'edit' && trigger ? trigger : createInitialRow}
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
            message: trigger ? `Deleted trigger "${trigger.name}".` : 'Deleted trigger.',
          });
          onTriggerDeleted(deletedId);
        }}
        onDiscardExtra={resetLocalDrafts}
        onCustomSubmit={handleCustomSubmit}
        onValidateJson={validateTriggerJson}
        hero={heroContent}
        extraActions={extraActions}
        extraNotices={extraNotices}
        extraCards={extraCards}
        fieldOverrides={fieldOverrides}
        extraFields={extraFields}
        extraDirty={extraDirty}
        saveDisabled={Boolean(filterJsonError || headersError || payloadTemplateError)}
        extraInvalidateKeys={[queryKeys.triggers]}
        closeOnSave={false}
        onNavigateTable={onNavigateTable}
        onOpenRelationPicker={onOpenRelationPicker}
        deleteTitle="Delete trigger?"
        deleteDescription={
          trigger
            ? `Permanently delete "${trigger.name}"? Pending and historical delivery jobs for this trigger will also be removed.`
            : undefined
        }
        deleteConfirmLabel="Delete trigger"
      />

      {mode === 'edit' && trigger ? (
        <>
          <SendPingDialog
            open={pingModalOpen}
            onOpenChange={setPingModalOpen}
            triggerName={trigger.name}
            targetUrl={trigger.target_url}
            isPinging={isPinging}
            pingError={pingError}
            onSend={handleSendPing}
          />

          <SavePresetDialog
            open={savePresetModalOpen}
            onOpenChange={setSavePresetModalOpen}
            defaultName={trigger.name}
            isSaving={isSavingPreset}
            error={savePresetError}
            onClearError={() => setSavePresetError(null)}
            onSave={handleSaveAsPreset}
          />
        </>
      ) : null}
    </>
  );
}
