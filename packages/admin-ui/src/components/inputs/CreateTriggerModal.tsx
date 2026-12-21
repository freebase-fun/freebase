import { Button } from '@ds/components/primitives/Button';
import { Checkbox } from '@ds/components/primitives/Checkbox';
import { Dialog } from '@ds/components/primitives/Dialog';
import { Input } from '@ds/components/primitives/Input';
import { Notice } from '@ds/components/primitives/Notice';
import { Select, type SelectOption } from '@ds/components/primitives/Select';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { queryKeys } from '../../api/query-keys';
import {
  createTrigger,
  listTriggerPresets,
  type CreateTriggerInput,
} from '../../api/triggers';
import type {
  EndpointAuthMode,
  EndpointMode,
  ManagedTableMetadata,
  SystemTriggerPresetRecord,
  SystemTriggerRecord,
  SystemUserRecord,
  TriggerKind,
  TriggerRunAs,
} from '../../api/types';
import { useNotificationsStore } from '../../state/notifications-store';
import {
  DirectWebhookEditor,
  formatPayloadTemplateJson,
  headerEntriesToRecord,
  headersRecordToEntries,
  parsePayloadTemplateJson,
  validateHeaderEntries,
  validatePayloadTemplateJson,
  type HeaderEntry,
} from './DirectWebhookEditor';
import { TriggerFilterEditor } from './TriggerFilterEditor';
import styles from './CreateTriggerModal.module.css';

export interface CreateTriggerModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tables: ManagedTableMetadata[];
  users: SystemUserRecord[];
  onCreated: (created: SystemTriggerRecord) => void;
}

type DataTriggerAction = 'create' | 'update' | 'delete';
type AuthTriggerAction = 'login' | 'logout' | 'password_reset';

const CUSTOM_PRESET_SLUG = '__custom__';

interface PresetCardOption {
  slug: string;
  name: string;
  description: string;
  preset: SystemTriggerPresetRecord | null;
}

const KIND_OPTIONS: SelectOption[] = [
  { value: 'data', label: 'Database event' },
  { value: 'auth', label: 'Auth event' },
  { value: 'schedule', label: 'Cron schedule' },
  { value: 'endpoint', label: 'Custom endpoint' },
];

const DATA_ACTION_OPTIONS: Array<{ value: DataTriggerAction; label: string }> = [
  { value: 'create', label: 'create' },
  { value: 'update', label: 'update' },
  { value: 'delete', label: 'delete' },
];

const AUTH_ACTION_OPTIONS: Array<{ value: AuthTriggerAction; label: string }> = [
  { value: 'login', label: 'login' },
  { value: 'logout', label: 'logout' },
  { value: 'password_reset', label: 'password_reset' },
];

const ENDPOINT_AUTH_OPTIONS: SelectOption[] = [
  { value: 'policy', label: 'Policy (RBAC)' },
  { value: 'authenticated', label: 'Authenticated user' },
  { value: 'public', label: 'Public (no auth)' },
  { value: 'secret', label: 'Shared secret' },
];

const ENDPOINT_MODE_OPTIONS: SelectOption[] = [
  { value: 'async', label: 'Async (queued job)' },
  { value: 'sync', label: 'Sync (wait for response)' },
];

const ALL_RUN_AS_OPTIONS: SelectOption[] = [
  { value: 'actor', label: 'Triggering actor' },
  { value: 'user', label: 'Specific user' },
  { value: 'none', label: 'None (no user token)' },
];

const SCHEDULE_RUN_AS_OPTIONS: SelectOption[] = [
  { value: 'none', label: 'None (no user token)' },
  { value: 'user', label: 'Specific user' },
];

const DEFAULT_CRON = '0 2 * * *';

function generateHexSecret(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function isTriggerKind(value: string): value is TriggerKind {
  return (
    value === 'data' || value === 'auth' || value === 'schedule' || value === 'endpoint'
  );
}

function isEndpointAuthMode(value: string): value is EndpointAuthMode {
  return (
    value === 'policy' ||
    value === 'authenticated' ||
    value === 'public' ||
    value === 'secret'
  );
}

function isEndpointMode(value: string): value is EndpointMode {
  return value === 'async' || value === 'sync';
}

function isTriggerRunAs(value: string): value is TriggerRunAs {
  return value === 'actor' || value === 'user' || value === 'none';
}

export function CreateTriggerModal({
  open,
  onOpenChange,
  tables,
  users,
  onCreated,
}: CreateTriggerModalProps) {
  const queryClient = useQueryClient();

  const writableTables = useMemo(
    () =>
      tables.filter(
        (t) =>
          !t.isView &&
          t.name !== 'system_jobs' &&
          t.name !== 'system_job_attempts' &&
          t.name !== 'system_trigger_stats_hourly',
      ),
    [tables],
  );

  const tableOptions = useMemo<SelectOption[]>(
    () => writableTables.map((t) => ({ value: t.name, label: t.name })),
    [writableTables],
  );

  const activeUsers = useMemo(() => users.filter((u) => u.status === 'active'), [users]);

  const userOptions = useMemo<SelectOption[]>(
    () =>
      activeUsers.map((u) => {
        const display = u.email ?? u.id;
        return {
          value: u.id,
          label: u.kind === 'ai' ? `${display} (AI)` : display,
        };
      }),
    [activeUsers],
  );

  const [preset, setPreset] = useState<string>(CUSTOM_PRESET_SLUG);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<TriggerKind>('data');
  const [targetUrl, setTargetUrl] = useState('');
  const [signingSecret, setSigningSecret] = useState('');
  const [customHeaders, setCustomHeaders] = useState<HeaderEntry[]>([]);
  const [payloadTemplateJson, setPayloadTemplateJson] = useState('');

  const presetsQuery = useQuery({
    queryKey: queryKeys.triggerPresets,
    queryFn: listTriggerPresets,
    enabled: open,
  });

  const presetOptions = useMemo<PresetCardOption[]>(() => {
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

  // Kind-specific state
  const [tableName, setTableName] = useState('');
  const [dataActions, setDataActions] = useState<DataTriggerAction[]>(['create']);
  const [filterJsonText, setFilterJsonText] = useState('');
  const [authActions, setAuthActions] = useState<AuthTriggerAction[]>(['login']);
  const [cron, setCron] = useState(DEFAULT_CRON);
  const [slug, setSlug] = useState('');
  const [endpointAuth, setEndpointAuth] = useState<EndpointAuthMode>('policy');
  const [endpointMode, setEndpointMode] = useState<EndpointMode>('async');
  const [webhookSecret, setWebhookSecret] = useState('');

  // Run-as state
  const [runAs, setRunAs] = useState<TriggerRunAs>('actor');
  const [runAsUserId, setRunAsUserId] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const defaultTableNameRef = useRef(writableTables[0]?.name ?? '');
  defaultTableNameRef.current = writableTables[0]?.name ?? '';
  const defaultUserIdRef = useRef(activeUsers[0]?.id ?? '');
  defaultUserIdRef.current = activeUsers[0]?.id ?? '';

  useEffect(() => {
    if (open) {
      setPreset(CUSTOM_PRESET_SLUG);
      setName('');
      setKind('data');
      setTargetUrl('');
      setSigningSecret('');
      setCustomHeaders([]);
      setPayloadTemplateJson('');
      setTableName(defaultTableNameRef.current);
      setDataActions(['create']);
      setFilterJsonText('');
      setAuthActions(['login']);
      setCron(DEFAULT_CRON);
      setSlug('');
      setEndpointAuth('policy');
      setEndpointMode('async');
      setWebhookSecret('');
      setRunAs('actor');
      setRunAsUserId(defaultUserIdRef.current);
      setSubmitting(false);
      setError(null);
    }
  }, [open]);

  useEffect(() => {
    if (open && !tableName && writableTables[0]) {
      setTableName(writableTables[0].name);
    }
  }, [open, tableName, writableTables]);

  useEffect(() => {
    if (open && !runAsUserId && activeUsers[0]) {
      setRunAsUserId(activeUsers[0].id);
    }
  }, [open, runAsUserId, activeUsers]);

  const handleSelectPreset = (nextPresetSlug: string) => {
    const selected = presetOptions.find((p) => p.slug === nextPresetSlug);
    if (!selected) {
      return;
    }
    setPreset(selected.slug);
    if (!selected.preset) {
      setName('');
      setKind('data');
      setTargetUrl('');
      setCustomHeaders([]);
      setPayloadTemplateJson('');
      return;
    }
    const dbPreset = selected.preset;
    setName(dbPreset.default_trigger_name ?? '');
    setKind(dbPreset.kind);
    if (dbPreset.kind === 'schedule' && runAs === 'actor') {
      setRunAs('none');
    }
    setTargetUrl(dbPreset.target_url_placeholder ?? '');
    setCustomHeaders(headersRecordToEntries(dbPreset.custom_headers));
    setPayloadTemplateJson(formatPayloadTemplateJson(dbPreset.payload_template));
  };

  const activePreset = useMemo(
    () => presetOptions.find((p) => p.slug === preset)?.preset ?? null,
    [presetOptions, preset],
  );

  const handleKindChange = (next: string) => {
    if (!isTriggerKind(next)) {
      return;
    }
    setKind(next);
    if (next === 'schedule' && runAs === 'actor') {
      setRunAs('none');
    }
  };

  const handleRunAsChange = (next: string) => {
    if (!isTriggerRunAs(next)) {
      return;
    }
    setRunAs(next);
    if (next === 'user' && !runAsUserId && activeUsers[0]) {
      setRunAsUserId(activeUsers[0].id);
    }
  };

  const toggleDataAction = (action: DataTriggerAction, checked: boolean) => {
    setDataActions((prev) => {
      if (checked) {
        return prev.includes(action) ? prev : [...prev, action];
      }
      return prev.filter((item) => item !== action);
    });
  };

  const toggleAuthAction = (action: AuthTriggerAction, checked: boolean) => {
    setAuthActions((prev) => {
      if (checked) {
        return prev.includes(action) ? prev : [...prev, action];
      }
      return prev.filter((item) => item !== action);
    });
  };

  const trimmedName = name.trim();
  const trimmedTargetUrl = targetUrl.trim();
  const trimmedSigningSecret = signingSecret.trim();
  const trimmedCron = cron.trim();
  const trimmedSlug = slug.trim();
  const trimmedWebhookSecret = webhookSecret.trim();

  const selectedTable = useMemo(
    () => writableTables.find((t) => t.name === tableName),
    [writableTables, tableName],
  );

  const filterJsonError = useMemo<string | undefined>(() => {
    if (kind !== 'data') {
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
  }, [kind, filterJsonText]);

  const headersError = useMemo(
    () => validateHeaderEntries(customHeaders),
    [customHeaders],
  );

  const payloadTemplateError = useMemo(
    () => validatePayloadTemplateJson(payloadTemplateJson),
    [payloadTemplateJson],
  );

  const kindValid =
    (kind === 'data' &&
      tableName.length > 0 &&
      dataActions.length > 0 &&
      !filterJsonError) ||
    (kind === 'auth' && authActions.length > 0) ||
    (kind === 'schedule' && trimmedCron.length > 0) ||
    (kind === 'endpoint' &&
      (endpointAuth !== 'secret' || trimmedWebhookSecret.length > 0));

  const runAsValid = runAs !== 'user' || runAsUserId.length > 0;

  const canSubmit =
    !submitting &&
    trimmedName.length > 0 &&
    trimmedTargetUrl.length > 0 &&
    trimmedSigningSecret.length > 0 &&
    kindValid &&
    runAsValid &&
    !headersError &&
    !payloadTemplateError;

  const handleSubmit = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canSubmit) {
      return;
    }

    setSubmitting(true);
    setError(null);

    const parsedHeaders = headerEntriesToRecord(customHeaders);
    const parsedPayloadTemplate = parsePayloadTemplateJson(payloadTemplateJson);

    const payload: CreateTriggerInput = {
      name: trimmedName,
      kind,
      target_url: trimmedTargetUrl,
      signing_secret: trimmedSigningSecret,
      run_as: runAs,
      ...(runAs === 'user' ? { run_as_user_id: runAsUserId } : {}),
      ...(parsedHeaders ? { custom_headers: parsedHeaders } : {}),
      ...(parsedPayloadTemplate ? { payload_template: parsedPayloadTemplate } : {}),
    };

    if (kind === 'data') {
      payload.table_name = tableName;
      payload.actions = dataActions;
      const trimmedFilter = filterJsonText.trim();
      if (trimmedFilter.length > 0) {
        payload.filter = JSON.parse(trimmedFilter) as Record<string, unknown>;
      }
    } else if (kind === 'auth') {
      payload.actions = authActions;
    } else if (kind === 'schedule') {
      payload.cron = trimmedCron;
    } else {
      payload.slug = trimmedSlug.length > 0 ? trimmedSlug : null;
      payload.endpoint_auth = endpointAuth;
      payload.endpoint_mode = endpointMode;
      if (endpointAuth === 'secret') {
        payload.webhook_secret = trimmedWebhookSecret;
      }
    }

    try {
      const created = await createTrigger(payload);
      await queryClient.invalidateQueries({ queryKey: queryKeys.triggers });
      useNotificationsStore.getState().pushNotification({
        id: `trigger-created-${created.id}`,
        variant: 'info',
        message: `Created trigger "${created.name}".`,
      });
      onCreated(created);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create trigger');
    } finally {
      setSubmitting(false);
    }
  };

  const runAsOptions = kind === 'schedule' ? SCHEDULE_RUN_AS_OPTIONS : ALL_RUN_AS_OPTIONS;

  return (
    <Dialog
      open={open}
      onOpenChange={submitting ? undefined : onOpenChange}
      title="New trigger"
      maxWidth="580px"
      portal
    >
      <form className={`fb-base ${styles.form}`} onSubmit={(e) => void handleSubmit(e)}>
        <div className={styles.field}>
          <span className={styles.label}>Starter Template</span>
          <Select
            value={preset}
            options={presetOptions.map((item) => ({
              value: item.slug,
              label: item.name,
            }))}
            ariaLabel="Starter template"
            onChange={handleSelectPreset}
          />
          {activePreset?.description ? (
            <span className={styles.hint}>{activePreset.description}</span>
          ) : null}
          {activePreset?.helper_note ? (
            <div className={styles.presetHelperNote}>
              <span className={styles.presetHelperLabel}>{activePreset.name} setup:</span>{' '}
              <code className={styles.presetHelperCode}>{activePreset.helper_note}</code>
            </div>
          ) : null}
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="create-trigger-name">
            Name
          </label>
          <Input
            id="create-trigger-name"
            value={name}
            placeholder="Notify Slack on new order"
            disabled={submitting}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        <div className={styles.field}>
          <span className={styles.label}>Kind</span>
          <Select
            value={kind}
            options={KIND_OPTIONS}
            ariaLabel="Trigger kind"
            onChange={handleKindChange}
          />
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="create-trigger-target-url">
            Target URL
          </label>
          <Input
            id="create-trigger-target-url"
            value={targetUrl}
            placeholder="https://hooks.example.com/webhook or $ENV.WEBHOOK_URL"
            spellCheck={false}
            disabled={submitting}
            onChange={(e) => setTargetUrl(e.target.value)}
          />
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="create-trigger-signing-secret">
            Signing Secret
          </label>
          <div className={styles.inputWithAction}>
            <div className={styles.inputGrow}>
              <Input
                id="create-trigger-signing-secret"
                type="text"
                value={signingSecret}
                placeholder="32-char hex secret or $ENV.SIGNING_SECRET"
                autoComplete="off"
                spellCheck={false}
                disabled={submitting}
                onChange={(e) => setSigningSecret(e.target.value)}
              />
            </div>
            <Button
              type="button"
              kind="info"
              outlined
              disabled={submitting}
              onClick={() => setSigningSecret(generateHexSecret(16))}
            >
              Generate
            </Button>
          </div>
          <span className={styles.hint}>
            Used to sign outbound webhook deliveries with HMAC-SHA256.
          </span>
        </div>

        <div className={styles.section}>
          {kind === 'data' ? (
            <>
              <div className={styles.field}>
                <span className={styles.label}>Table</span>
                {tableOptions.length > 0 ? (
                  <Select
                    value={tableName}
                    options={tableOptions}
                    ariaLabel="Target table"
                    onChange={(nextTable) => {
                      setTableName(nextTable);
                      setFilterJsonText('');
                    }}
                  />
                ) : (
                  <span className={styles.hint}>
                    No writable tables available for database triggers.
                  </span>
                )}
              </div>

              <div className={styles.field}>
                <span className={styles.label}>Actions</span>
                <div className={styles.checkboxGroup}>
                  {DATA_ACTION_OPTIONS.map((opt) => (
                    <Checkbox
                      key={opt.value}
                      checked={dataActions.includes(opt.value)}
                      disabled={submitting}
                      label={opt.label}
                      onChange={(checked) => toggleDataAction(opt.value, checked)}
                    />
                  ))}
                </div>
                {dataActions.length === 0 ? (
                  <span className={styles.errorText}>
                    Select at least one database action.
                  </span>
                ) : null}
              </div>

              <div className={styles.field}>
                <span className={styles.label}>Filter (optional)</span>
                <TriggerFilterEditor
                  table={selectedTable}
                  valueJson={filterJsonText}
                  disabled={submitting}
                  error={filterJsonError}
                  onChangeJson={setFilterJsonText}
                />
              </div>
            </>
          ) : null}

          {kind === 'auth' ? (
            <div className={styles.field}>
              <span className={styles.label}>Auth Events</span>
              <div className={styles.checkboxGroup}>
                {AUTH_ACTION_OPTIONS.map((opt) => (
                  <Checkbox
                    key={opt.value}
                    checked={authActions.includes(opt.value)}
                    disabled={submitting}
                    label={opt.label}
                    onChange={(checked) => toggleAuthAction(opt.value, checked)}
                  />
                ))}
              </div>
              {authActions.length === 0 ? (
                <span className={styles.errorText}>Select at least one auth event.</span>
              ) : null}
            </div>
          ) : null}

          {kind === 'schedule' ? (
            <div className={styles.field}>
              <label className={styles.label} htmlFor="create-trigger-cron">
                Cron (UTC)
              </label>
              <Input
                id="create-trigger-cron"
                value={cron}
                placeholder={DEFAULT_CRON}
                spellCheck={false}
                disabled={submitting}
                onChange={(e) => setCron(e.target.value)}
              />
              <span className={styles.hint}>
                Standard 5-field cron expression evaluated in UTC (e.g. 0 2 * * *).
              </span>
            </div>
          ) : null}

          {kind === 'endpoint' ? (
            <>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="create-trigger-slug">
                  Slug (optional)
                </label>
                <Input
                  id="create-trigger-slug"
                  value={slug}
                  placeholder="refund-order"
                  spellCheck={false}
                  disabled={submitting}
                  onChange={(e) => setSlug(e.target.value)}
                />
                <span className={styles.hint}>
                  URL-safe identifier for invoking /system/automations/&lt;slug&gt;.
                </span>
              </div>

              <div className={styles.fieldRow}>
                <div className={styles.field}>
                  <span className={styles.label}>Auth Mode</span>
                  <Select
                    value={endpointAuth}
                    options={ENDPOINT_AUTH_OPTIONS}
                    ariaLabel="Endpoint auth mode"
                    onChange={(next) => {
                      if (isEndpointAuthMode(next)) {
                        setEndpointAuth(next);
                      }
                    }}
                  />
                </div>

                <div className={styles.field}>
                  <span className={styles.label}>Mode</span>
                  <Select
                    value={endpointMode}
                    options={ENDPOINT_MODE_OPTIONS}
                    ariaLabel="Endpoint execution mode"
                    onChange={(next) => {
                      if (isEndpointMode(next)) {
                        setEndpointMode(next);
                      }
                    }}
                  />
                </div>
              </div>

              {endpointAuth === 'secret' ? (
                <div className={styles.field}>
                  <label className={styles.label} htmlFor="create-trigger-webhook-secret">
                    Webhook Secret
                  </label>
                  <div className={styles.inputWithAction}>
                    <div className={styles.inputGrow}>
                      <Input
                        id="create-trigger-webhook-secret"
                        type="text"
                        value={webhookSecret}
                        placeholder="Incoming secret (8+ chars) or $ENV.WEBHOOK_SECRET"
                        autoComplete="off"
                        spellCheck={false}
                        disabled={submitting}
                        onChange={(e) => setWebhookSecret(e.target.value)}
                      />
                    </div>
                    <Button
                      type="button"
                      kind="info"
                      outlined
                      disabled={submitting}
                      onClick={() => setWebhookSecret(generateHexSecret(16))}
                    >
                      Generate
                    </Button>
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </div>

        <div className={styles.field}>
          <span className={styles.label}>Run As</span>
          <Select
            value={runAs}
            options={runAsOptions}
            ariaLabel="Run as"
            onChange={handleRunAsChange}
          />
          <span className={styles.hint}>
            Controls which user identity token is minted for the webhook callback.
          </span>
        </div>

        {runAs === 'user' ? (
          <div className={styles.field}>
            <span className={styles.label}>Run As User</span>
            {userOptions.length > 0 ? (
              <Select
                value={runAsUserId}
                options={userOptions}
                ariaLabel="Run as user"
                onChange={setRunAsUserId}
              />
            ) : (
              <span className={styles.errorText}>
                No active users available. Create an active user first or choose another
                Run As option.
              </span>
            )}
          </div>
        ) : null}

        <div className={styles.section}>
          <DirectWebhookEditor
            headers={customHeaders}
            onChangeHeaders={setCustomHeaders}
            payloadTemplateJson={payloadTemplateJson}
            onChangePayloadTemplateJson={setPayloadTemplateJson}
            kind={kind}
            table={selectedTable}
            disabled={submitting}
            headersError={headersError}
            payloadTemplateError={payloadTemplateError}
          />
        </div>

        {error ? (
          <Notice type="danger" title="Could not create trigger">
            <p>{error}</p>
          </Notice>
        ) : null}

        <div className={styles.actions}>
          <Button
            type="button"
            kind="info"
            outlined
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button type="submit" kind="primary" disabled={!canSubmit}>
            {submitting ? 'Creating…' : 'Create trigger'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
