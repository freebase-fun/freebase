import { InputBoolean } from '@ds/components/inputs/InputBoolean';
import { Button } from '@ds/components/primitives/Button';
import { Checkbox } from '@ds/components/primitives/Checkbox';
import { Input } from '@ds/components/primitives/Input';
import { Select } from '@ds/components/primitives/Select';
import { Textarea } from '@ds/components/primitives/Textarea';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { queryKeys } from '../../api/query-keys';
import { createRecord, updateRecord } from '../../api/records';
import { updateSettings } from '../../api/settings';
import type { ManagedColumnMetadata, ManagedTableMetadata } from '../../api/types';
import { formatScalarValue } from '../displays/DataCellValue';
import styles from './DataRowFormDrawer.module.css';

export interface DataRowFormDrawerProps {
  table: ManagedTableMetadata;
  mode: 'create' | 'edit';
  initialRow?: Record<string, unknown>;
  onClose: () => void;
  onSaved?: () => void;
}

const WRITE_ONLY_COLUMNS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['system_users', new Set(['password_hash'])],
  ['system_sessions', new Set(['refresh_token_hash'])],
  ['system_password_resets', new Set(['token_hash'])],
  ['system_auth_codes', new Set(['token_hash'])],
  ['system_api_tokens', new Set(['token_hash'])],
  ['system_triggers', new Set(['signing_secret', 'webhook_secret_hash'])],
  ['system_emails', new Set(['text_body', 'html_body'])],
]);

const IMMUTABLE_TABLE_COLUMNS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['system_users', new Set(['kind'])],
  [
    'system_files',
    new Set([
      'id',
      'storage',
      'storage_key',
      'size_bytes',
      'checksum_sha256',
      'mime_type',
      'uploaded_by',
      'created_at',
      'updated_at',
    ]),
  ],
  [
    'system_api_tokens',
    new Set([
      'id',
      'user_id',
      'token_prefix',
      'token_hash',
      'last_used_at',
      'created_at',
    ]),
  ],
  ['system_settings', new Set(['id'])],
  ['system_tables', new Set(['id', 'name'])],
  ['system_triggers', new Set(['id', 'last_scheduled_at', 'created_at', 'updated_at'])],
]);

export function isHiddenColumn(tableName: string, columnName: string): boolean {
  if (tableName === 'system_settings' && columnName === 'id') {
    return true;
  }
  return WRITE_ONLY_COLUMNS.get(tableName)?.has(columnName) === true;
}

export function isColumnWritableInForm(
  table: ManagedTableMetadata,
  col: ManagedColumnMetadata,
  mode: 'create' | 'edit',
): boolean {
  if (table.isView) {
    return false;
  }
  if (table.name === 'system_jobs' || table.name === 'system_emails') {
    return false;
  }
  if (isHiddenColumn(table.name, col.name)) {
    return false;
  }
  if (table.name === 'system_triggers' && col.name === 'last_scheduled_at') {
    return false;
  }
  if (mode === 'edit' && col.isPrimaryKey) {
    return false;
  }
  if (
    mode === 'edit' &&
    IMMUTABLE_TABLE_COLUMNS.get(table.name)?.has(col.name) === true
  ) {
    return false;
  }
  if (
    mode === 'edit' &&
    (col.name === 'created_at' || col.name === 'updated_at') &&
    col.hasDefault
  ) {
    return false;
  }
  return true;
}

function isJsonCol(col: ManagedColumnMetadata): boolean {
  return (
    col.udtName === 'jsonb' ||
    col.udtName === 'json' ||
    col.dataType === 'jsonb' ||
    col.dataType === 'json' ||
    col.jsonType === 'object' ||
    col.jsonType === 'array'
  );
}

interface FieldDraftState {
  isNull: boolean;
  boolVal: boolean;
  textVal: string;
  touched: boolean;
}

function extractPgLiteralDefault(rawDefault: string | null): string | null {
  if (!rawDefault) {
    return null;
  }
  const match = /^'([^']*)'(?:::[a-zA-Z0-9_.\s[\]"]+)?$/.exec(rawDefault.trim());
  if (match && typeof match[1] === 'string') {
    return match[1];
  }
  return null;
}

function buildInitialDrafts(
  table: ManagedTableMetadata,
  mode: 'create' | 'edit',
  initialRow?: Record<string, unknown>,
): Record<string, FieldDraftState> {
  const drafts: Record<string, FieldDraftState> = {};

  for (const col of table.columns) {
    if (isHiddenColumn(table.name, col.name)) {
      continue;
    }

    const emptyJson = col.jsonType === 'array' ? '[]' : '{}';

    if (mode === 'edit' && initialRow) {
      const val = initialRow[col.name];
      const currentlyNull = val === null || val === undefined;
      drafts[col.name] = {
        isNull: currentlyNull && col.nullable,
        boolVal: typeof val === 'boolean' ? val : false,
        textVal: currentlyNull
          ? col.isEnum && col.enumValues?.[0]
            ? col.enumValues[0]
            : isJsonCol(col)
              ? emptyJson
              : ''
          : isJsonCol(col)
            ? JSON.stringify(val, null, 2)
            : formatScalarValue(val),
        touched: false,
      };
    } else {
      const literalDefault = extractPgLiteralDefault(col.defaultValue);
      const defaultBool =
        col.defaultValue?.trim().toLowerCase() === 'true' || literalDefault === 'true';
      const enumInitial =
        col.isEnum && col.enumValues && col.enumValues.length > 0
          ? literalDefault && col.enumValues.includes(literalDefault)
            ? literalDefault
            : (col.enumValues[0] ?? '')
          : '';

      drafts[col.name] = {
        isNull: col.nullable && !col.hasDefault,
        boolVal: defaultBool,
        textVal: col.isEnum
          ? enumInitial
          : isJsonCol(col) && !col.hasDefault
            ? emptyJson
            : '',
        touched: false,
      };
    }
  }

  return drafts;
}

function parseFieldDraftValue(
  col: ManagedColumnMetadata,
  draft: FieldDraftState,
): unknown {
  if (draft.isNull && col.nullable) {
    return null;
  }
  if (col.jsonType === 'boolean') {
    return draft.boolVal;
  }
  if (isJsonCol(col)) {
    const trimmed = draft.textVal.trim();
    if (!trimmed) {
      throw new Error(`"${col.name}" requires valid JSON.`);
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return parsed;
    } catch {
      throw new Error(`"${col.name}" must be valid JSON.`);
    }
  }

  const udt = col.udtName.toLowerCase();
  if (
    udt === 'int2' ||
    udt === 'int4' ||
    (col.jsonType === 'integer' && !col.isLargeInteger)
  ) {
    const trimmed = draft.textVal.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new Error(`"${col.name}" must be an integer.`);
    }
    return Number.parseInt(trimmed, 10);
  }
  if (udt === 'int8' || col.isLargeInteger) {
    const trimmed = draft.textVal.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new Error(`"${col.name}" must be a bigint integer.`);
    }
    return trimmed;
  }
  if (udt === 'numeric' || col.dataType === 'numeric' || col.dataType === 'decimal') {
    const trimmed = draft.textVal.trim();
    if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      throw new Error(`"${col.name}" must be a numeric value.`);
    }
    return trimmed;
  }
  if (col.jsonType === 'number') {
    const trimmed = draft.textVal.trim();
    const num = Number(trimmed);
    if (!trimmed || Number.isNaN(num) || !Number.isFinite(num)) {
      throw new Error(`"${col.name}" must be a valid number.`);
    }
    return num;
  }

  return draft.textVal;
}

export function DataRowFormDrawer({
  table,
  mode,
  initialRow,
  onClose,
  onSaved,
}: DataRowFormDrawerProps) {
  const queryClient = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, FieldDraftState>>(() =>
    buildInitialDrafts(table, mode, initialRow),
  );
  const [password, setPassword] = useState('');
  const [clearPassword, setClearPassword] = useState(false);
  const [signingSecret, setSigningSecret] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDrafts(buildInitialDrafts(table, mode, initialRow));
    setPassword('');
    setClearPassword(false);
    setSigningSecret('');
    setWebhookSecret('');
    setBusy(false);
    setError(null);
  }, [table, mode, initialRow]);

  const visibleColumns = table.columns.filter((col) => {
    if (isHiddenColumn(table.name, col.name)) {
      return false;
    }
    if (mode === 'create') {
      if (col.isPrimaryKey && col.hasDefault) {
        return false;
      }
      if ((col.name === 'created_at' || col.name === 'updated_at') && col.hasDefault) {
        return false;
      }
      if (table.name === 'system_triggers' && col.name === 'last_scheduled_at') {
        return false;
      }
    }
    return true;
  });

  const hasTouchedColumn = visibleColumns.some(
    (col) =>
      isColumnWritableInForm(table, col, mode) &&
      Object.prototype.hasOwnProperty.call(drafts, col.name) &&
      drafts[col.name].touched,
  );
  const hasVirtualSecretChange =
    (table.name === 'system_users' && (clearPassword || password.length > 0)) ||
    (table.name === 'system_triggers' &&
      (signingSecret.length > 0 || webhookSecret.length > 0));
  const hasAnyTouchedField = hasTouchedColumn || hasVirtualSecretChange;

  const updateDraft = (colName: string, patch: Partial<FieldDraftState>) => {
    setDrafts((prev) => {
      const existing = prev[colName] ?? {
        isNull: false,
        boolVal: false,
        textVal: '',
        touched: false,
      };
      return {
        ...prev,
        [colName]: {
          ...existing,
          ...patch,
          touched: true,
        },
      };
    });
  };

  const handleSubmit = async () => {
    if (busy || (mode === 'edit' && !hasAnyTouchedField)) {
      return;
    }
    setError(null);

    if (
      table.name === 'system_users' &&
      !clearPassword &&
      password.length > 0 &&
      password.length < 8
    ) {
      setError('Password must be at least 8 characters.');
      return;
    }

    if (table.name === 'system_triggers') {
      if (mode === 'create' && signingSecret.length < 8) {
        setError('signing_secret is required and must be at least 8 characters.');
        return;
      }
      if (mode === 'edit' && signingSecret.length > 0 && signingSecret.length < 8) {
        setError('signing_secret must be at least 8 characters.');
        return;
      }
      if (webhookSecret.length > 0 && webhookSecret.length < 8) {
        setError('webhook_secret must be at least 8 characters.');
        return;
      }
    }

    const payload: Record<string, unknown> = {};

    try {
      for (const col of visibleColumns) {
        if (!isColumnWritableInForm(table, col, mode)) {
          continue;
        }
        if (!Object.prototype.hasOwnProperty.call(drafts, col.name)) {
          continue;
        }
        const draft = drafts[col.name];

        if (mode === 'edit' && !draft.touched) {
          continue;
        }

        if (
          mode === 'create' &&
          col.hasDefault &&
          !draft.touched &&
          col.jsonType !== 'boolean' &&
          !col.isEnum &&
          draft.textVal.trim().length === 0
        ) {
          continue;
        }

        payload[col.name] = parseFieldDraftValue(col, draft);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid field value.');
      return;
    }

    if (table.name === 'system_users') {
      if (mode === 'edit' && clearPassword) {
        payload.password = null;
      } else if (password.length > 0) {
        payload.password = password;
      }
    }

    if (table.name === 'system_triggers') {
      if (signingSecret.length > 0) {
        payload.signing_secret = signingSecret;
      }
      if (webhookSecret.length > 0) {
        payload.webhook_secret = webhookSecret;
      }
    }

    setBusy(true);
    try {
      if (mode === 'create') {
        await createRecord(table.routePath, payload);
      } else if (table.name === 'system_settings') {
        await updateSettings(payload);
      } else {
        const pkCol = table.primaryKey[0];
        const rawId = pkCol && initialRow ? initialRow[pkCol] : undefined;
        const id = formatScalarValue(rawId);
        if (!id) {
          throw new Error('Cannot update row without a primary key value.');
        }
        await updateRecord(table.routePath, id, payload);
      }

      const invalidations: Array<Promise<unknown>> = [
        queryClient.invalidateQueries({ queryKey: ['table-rows', table.routePath] }),
      ];
      if (table.name === 'system_settings') {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: queryKeys.settings }),
        );
      } else if (table.name === 'system_users') {
        invalidations.push(queryClient.invalidateQueries({ queryKey: ['system-users'] }));
      } else if (table.name === 'system_roles') {
        invalidations.push(queryClient.invalidateQueries({ queryKey: queryKeys.roles }));
      } else if (table.name === 'system_files') {
        invalidations.push(queryClient.invalidateQueries({ queryKey: ['system-files'] }));
      }
      await Promise.all(invalidations);

      onSaved?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save record.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.drawerRoot}>
      <div className={styles.fieldsScroll}>
        {visibleColumns.map((col) => {
          const writable = isColumnWritableInForm(table, col, mode);
          const draft = drafts[col.name] ?? {
            isNull: false,
            boolVal: false,
            textVal: '',
            touched: false,
          };

          const fk = table.foreignKeys.find(
            (f) => f.columns.length === 1 && f.columns[0] === col.name,
          );

          const placeholder =
            mode === 'create' && col.hasDefault
              ? `Default: ${col.defaultValue ?? 'auto'}`
              : fk
                ? `${fk.referencedTable}.${fk.referencedColumns[0] ?? 'id'}`
                : col.udtName === 'uuid'
                  ? 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'
                  : col.udtName === 'date'
                    ? 'YYYY-MM-DD'
                    : col.udtName === 'timestamptz'
                      ? 'YYYY-MM-DDTHH:mm:ssZ'
                      : '';

          return (
            <div key={col.name} className={styles.fieldBlock}>
              <div className={styles.fieldHeader}>
                <div className={styles.fieldNameRow}>
                  <span className={styles.fieldName}>{col.name}</span>
                  <span className={styles.fieldType}>
                    {col.isPrimaryKey
                      ? 'PK · '
                      : fk
                        ? `FK → ${fk.referencedTable} · `
                        : ''}
                    {col.type}
                  </span>
                </div>
                {writable && col.nullable ? (
                  <Checkbox
                    checked={draft.isNull}
                    label="null"
                    disabled={busy}
                    onChange={(checked) => updateDraft(col.name, { isNull: checked })}
                  />
                ) : null}
              </div>

              {draft.isNull && writable ? (
                <div className={styles.unsetPill}>unset (null)</div>
              ) : col.jsonType === 'boolean' ? (
                <InputBoolean
                  checked={draft.boolVal}
                  label={draft.boolVal ? 'true' : 'false'}
                  disabled={busy || !writable}
                  onChange={(checked) =>
                    updateDraft(col.name, { boolVal: checked, isNull: false })
                  }
                />
              ) : col.isEnum &&
                col.enumValues &&
                col.enumValues.length > 0 &&
                writable ? (
                <Select
                  small
                  value={draft.textVal}
                  options={col.enumValues.map((ev) => ({ label: ev, value: ev }))}
                  onChange={(val) =>
                    updateDraft(col.name, { textVal: val, isNull: false })
                  }
                  ariaLabel={col.name}
                />
              ) : isJsonCol(col) ? (
                <Textarea
                  rows={4}
                  value={draft.textVal}
                  placeholder={placeholder || (col.jsonType === 'array' ? '[]' : '{}')}
                  aria-label={col.name}
                  disabled={busy || !writable}
                  onChange={(e) =>
                    updateDraft(col.name, { textVal: e.target.value, isNull: false })
                  }
                />
              ) : (
                <Input
                  small
                  value={draft.textVal}
                  placeholder={placeholder}
                  aria-label={col.name}
                  disabled={busy || !writable}
                  onChange={(e) =>
                    updateDraft(col.name, { textVal: e.target.value, isNull: false })
                  }
                />
              )}
            </div>
          );
        })}

        {table.name === 'system_users' ? (
          <div className={styles.fieldBlock}>
            <div className={styles.fieldHeader}>
              <div className={styles.fieldNameRow}>
                <span className={styles.fieldName}>password</span>
                <span className={styles.fieldType}>virtual · hashed</span>
              </div>
              {mode === 'edit' ? (
                <Checkbox
                  checked={clearPassword}
                  label="clear"
                  disabled={busy}
                  onChange={(checked) => {
                    setClearPassword(checked);
                    if (checked) {
                      setPassword('');
                    }
                  }}
                />
              ) : null}
            </div>

            {clearPassword ? (
              <div className={styles.unsetPill}>Clears password hash (null)</div>
            ) : (
              <Input
                small
                type="password"
                value={password}
                placeholder={
                  mode === 'create'
                    ? 'Optional password (min 8 chars)'
                    : 'New password (leave blank to keep)'
                }
                aria-label="User password"
                disabled={busy}
                onChange={(e) => setPassword(e.target.value)}
              />
            )}
          </div>
        ) : null}

        {table.name === 'system_triggers' ? (
          <>
            <div className={styles.fieldBlock}>
              <div className={styles.fieldHeader}>
                <div className={styles.fieldNameRow}>
                  <span className={styles.fieldName}>signing_secret</span>
                  <span className={styles.fieldType}>
                    {mode === 'create' ? 'write-only · required' : 'write-only'}
                  </span>
                </div>
              </div>
              <Input
                small
                type="password"
                value={signingSecret}
                placeholder={
                  mode === 'create'
                    ? 'Required signing secret (min 8 chars)'
                    : 'Leave blank to keep existing'
                }
                aria-label="signing_secret"
                disabled={busy}
                onChange={(e) => setSigningSecret(e.target.value)}
              />
            </div>

            <div className={styles.fieldBlock}>
              <div className={styles.fieldHeader}>
                <div className={styles.fieldNameRow}>
                  <span className={styles.fieldName}>webhook_secret</span>
                  <span className={styles.fieldType}>
                    virtual · endpoint_auth=&quot;secret&quot;
                  </span>
                </div>
              </div>
              <Input
                small
                type="password"
                value={webhookSecret}
                placeholder={
                  mode === 'create'
                    ? 'Optional (min 8 chars, used when endpoint_auth="secret")'
                    : 'Leave blank to keep existing'
                }
                aria-label="webhook_secret"
                disabled={busy}
                onChange={(e) => setWebhookSecret(e.target.value)}
              />
            </div>
          </>
        ) : null}

        {error ? <p className={styles.errorText}>{error}</p> : null}
      </div>

      <div className={styles.footer}>
        <Button kind="info" outlined small disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button
          kind="primary"
          small
          disabled={busy || (mode === 'edit' && !hasAnyTouchedField)}
          onClick={() => void handleSubmit()}
        >
          {busy ? 'Saving…' : mode === 'create' ? 'Create row' : 'Save changes'}
        </Button>
      </div>
    </div>
  );
}
