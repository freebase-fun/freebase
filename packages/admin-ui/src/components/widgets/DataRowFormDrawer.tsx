import { AlertBanner } from '@ds/components/primitives/AlertBanner';
import type { RecordFieldDef } from '@ds/components/widgets/RecordFormWidget';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { queryKeys } from '../../api/query-keys';
import { createRecord, updateRecord } from '../../api/records';
import { updateSettings } from '../../api/settings';
import type { ManagedColumnMetadata, ManagedTableMetadata } from '../../api/types';
import { formatScalarValue } from '../displays/DataCellValue';
import { ItemDetailsWidget } from './ItemDetailsWidget';

export interface DataRowFormDrawerProps {
  table: ManagedTableMetadata;
  mode: 'create' | 'edit';
  initialRow?: Record<string, unknown>;
  onClose: () => void;
  onSaved?: () => void;
}

const NULL_SELECT_SENTINEL = '__freebase_null__';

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
  if (mode === 'edit' && table.uiConfig?.readonlyColumns?.includes(col.name) === true) {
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

function isStandardNumericInput(col: ManagedColumnMetadata): boolean {
  const udt = col.udtName.toLowerCase();
  if (
    col.isLargeInteger ||
    udt === 'int8' ||
    udt === 'numeric' ||
    col.dataType === 'numeric' ||
    col.dataType === 'decimal'
  ) {
    return false;
  }
  return (
    udt === 'int2' ||
    udt === 'int4' ||
    col.jsonType === 'integer' ||
    col.jsonType === 'number'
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
          ? col.nullable
            ? ''
            : col.isEnum && col.enumValues?.[0]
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
      const startsNull = col.nullable && !col.hasDefault;

      drafts[col.name] = {
        isNull: startsNull,
        boolVal: defaultBool,
        textVal: startsNull
          ? ''
          : col.isEnum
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
      if (col.nullable) {
        return null;
      }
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
    if (!trimmed && col.nullable) {
      return null;
    }
    if (!/^-?\d+$/.test(trimmed)) {
      throw new Error(`"${col.name}" must be an integer.`);
    }
    return Number.parseInt(trimmed, 10);
  }
  if (udt === 'int8' || col.isLargeInteger) {
    const trimmed = draft.textVal.trim();
    if (!trimmed && col.nullable) {
      return null;
    }
    if (!/^-?\d+$/.test(trimmed)) {
      throw new Error(`"${col.name}" must be a bigint integer.`);
    }
    return trimmed;
  }
  if (udt === 'numeric' || col.dataType === 'numeric' || col.dataType === 'decimal') {
    const trimmed = draft.textVal.trim();
    if (!trimmed && col.nullable) {
      return null;
    }
    if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      throw new Error(`"${col.name}" must be a numeric value.`);
    }
    return trimmed;
  }
  if (col.jsonType === 'number') {
    const trimmed = draft.textVal.trim();
    if (!trimmed && col.nullable) {
      return null;
    }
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
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    setDrafts(buildInitialDrafts(table, mode, initialRow));
    setPassword('');
    setClearPassword(false);
    setSigningSecret('');
    setWebhookSecret('');
    setBusy(false);
    setError(null);
    setFieldErrors({});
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

  const clearFieldError = (name: string) => {
    setFieldErrors((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, name)) {
        return prev;
      }
      return Object.fromEntries(Object.entries(prev).filter(([key]) => key !== name));
    });
  };

  const updateDraft = (colName: string, patch: Partial<FieldDraftState>) => {
    clearFieldError(colName);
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

  const handleReset = () => {
    setDrafts(buildInitialDrafts(table, mode, initialRow));
    setPassword('');
    setClearPassword(false);
    setSigningSecret('');
    setWebhookSecret('');
    setError(null);
    setFieldErrors({});
  };

  const handleSubmit = async () => {
    if (busy || (mode === 'edit' && !hasAnyTouchedField)) {
      return;
    }
    setError(null);
    setFieldErrors({});

    const nextFieldErrors: Record<string, string> = {};

    if (
      table.name === 'system_users' &&
      !clearPassword &&
      password.length > 0 &&
      password.length < 8
    ) {
      nextFieldErrors.__virtual_password = 'Password must be at least 8 characters.';
    }

    if (table.name === 'system_triggers') {
      if (mode === 'create' && signingSecret.length < 8) {
        nextFieldErrors.__virtual_signing_secret =
          'signing_secret is required and must be at least 8 characters.';
      } else if (
        mode === 'edit' &&
        signingSecret.length > 0 &&
        signingSecret.length < 8
      ) {
        nextFieldErrors.__virtual_signing_secret =
          'signing_secret must be at least 8 characters.';
      }
      if (webhookSecret.length > 0 && webhookSecret.length < 8) {
        nextFieldErrors.__virtual_webhook_secret =
          'webhook_secret must be at least 8 characters.';
      }
    }

    const payload: Record<string, unknown> = {};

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

      try {
        payload[col.name] = parseFieldDraftValue(col, draft);
      } catch (err) {
        nextFieldErrors[col.name] =
          err instanceof Error ? err.message : 'Invalid field value.';
      }
    }

    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      setError(Object.values(nextFieldErrors)[0] ?? 'Please fix validation errors.');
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

  const fields: RecordFieldDef[] = visibleColumns.map((col): RecordFieldDef => {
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

    const hintParts: string[] = [];
    if (col.isPrimaryKey) {
      hintParts.push('PK');
    } else if (fk) {
      hintParts.push(`FK → ${fk.referencedTable}`);
    }
    hintParts.push(col.type);
    if (writable && col.nullable) {
      hintParts.push('nullable');
    }
    const hint = hintParts.join(' · ');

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
                : col.nullable && writable
                  ? 'null'
                  : '';

    const isMono =
      col.isPrimaryKey ||
      Boolean(fk) ||
      col.udtName === 'uuid' ||
      col.udtName === 'int8' ||
      col.isLargeInteger ||
      col.udtName === 'numeric' ||
      col.dataType === 'numeric' ||
      col.dataType === 'decimal' ||
      col.udtName === 'timestamptz' ||
      col.udtName === 'date' ||
      col.name === 'checksum_sha256' ||
      col.name === 'token_prefix' ||
      col.name === 'storage_key';

    const isCopyable = !writable && (col.isPrimaryKey || col.udtName === 'uuid');
    const colError = fieldErrors[col.name];

    if (col.jsonType === 'boolean') {
      if (writable && col.nullable) {
        return {
          name: col.name,
          label: col.name,
          type: 'select',
          value: draft.isNull ? NULL_SELECT_SENTINEL : draft.boolVal ? 'true' : 'false',
          options: [
            { label: 'null (unset)', value: NULL_SELECT_SENTINEL },
            { label: 'true', value: 'true' },
            { label: 'false', value: 'false' },
          ],
          hint,
          error: colError,
          onChange: (next) => {
            const val = String(next);
            if (val === NULL_SELECT_SENTINEL) {
              updateDraft(col.name, { isNull: true });
            } else {
              updateDraft(col.name, { boolVal: val === 'true', isNull: false });
            }
          },
        };
      }

      if (!writable && draft.isNull) {
        return {
          name: col.name,
          label: col.name,
          type: 'text',
          value: '',
          readOnly: true,
          hint,
        };
      }

      return {
        name: col.name,
        label: col.name,
        type: 'boolean',
        value: draft.boolVal,
        booleanLabel: draft.boolVal ? 'true' : 'false',
        readOnly: !writable,
        hint,
        error: colError,
        onChange: (next) =>
          updateDraft(col.name, { boolVal: Boolean(next), isNull: false }),
      };
    }

    if (col.isEnum && col.enumValues && col.enumValues.length > 0) {
      const options = [
        ...(col.nullable ? [{ label: 'null (unset)', value: NULL_SELECT_SENTINEL }] : []),
        ...col.enumValues.map((ev) => ({ label: ev, value: ev })),
      ];

      return {
        name: col.name,
        label: col.name,
        type: 'select',
        value:
          !writable && draft.isNull
            ? ''
            : draft.isNull
              ? NULL_SELECT_SENTINEL
              : draft.textVal,
        options,
        readOnly: !writable,
        hint,
        error: colError,
        onChange: (next) => {
          const val = String(next);
          if (col.nullable && val === NULL_SELECT_SENTINEL) {
            updateDraft(col.name, { isNull: true });
          } else {
            updateDraft(col.name, { textVal: val, isNull: false });
          }
        },
      };
    }

    if (isJsonCol(col)) {
      return {
        name: col.name,
        label: col.name,
        type: 'json',
        value: draft.isNull ? '' : draft.textVal,
        placeholder: placeholder || (col.jsonType === 'array' ? '[]' : '{}'),
        rows: 4,
        readOnly: !writable,
        hint,
        error: colError,
        onChange: (next) => {
          const val = String(next);
          updateDraft(col.name, {
            textVal: val,
            isNull: col.nullable && val.trim() === '',
          });
        },
      };
    }

    if (writable && isStandardNumericInput(col)) {
      return {
        name: col.name,
        label: col.name,
        type: 'number',
        value: draft.isNull ? '' : draft.textVal,
        placeholder,
        hint,
        error: colError,
        onChange: (next) => {
          const val = String(next);
          updateDraft(col.name, {
            textVal: val,
            isNull: col.nullable && val.trim() === '',
          });
        },
      };
    }

    if (draft.textVal.includes('\n') || draft.textVal.length > 120) {
      return {
        name: col.name,
        label: col.name,
        type: 'textarea',
        value: draft.isNull ? '' : draft.textVal,
        placeholder,
        rows: 4,
        readOnly: !writable,
        mono: isMono,
        hint,
        error: colError,
        onChange: (next) => {
          const val = String(next);
          updateDraft(col.name, {
            textVal: val,
            isNull: col.nullable && val === '',
          });
        },
      };
    }

    return {
      name: col.name,
      label: col.name,
      type: 'text',
      value: draft.isNull ? '' : draft.textVal,
      placeholder,
      readOnly: !writable,
      mono: isMono,
      copyable: isCopyable,
      hint,
      error: colError,
      onChange: (next) => {
        const val = String(next);
        updateDraft(col.name, {
          textVal: val,
          isNull: col.nullable && val === '',
        });
      },
    };
  });

  if (table.name === 'system_users') {
    if (!clearPassword) {
      fields.push({
        name: '__virtual_password',
        label: 'password',
        type: 'password',
        value: password,
        placeholder:
          mode === 'create'
            ? 'Optional password (min 8 chars)'
            : 'New password (leave blank to keep)',
        hint: 'virtual · hashed',
        error: fieldErrors.__virtual_password,
        onChange: (next) => {
          clearFieldError('__virtual_password');
          setPassword(String(next));
        },
      });
    }

    if (mode === 'edit') {
      fields.push({
        name: '__virtual_clear_password',
        label: 'clear password',
        type: 'boolean',
        value: clearPassword,
        booleanLabel: clearPassword
          ? 'Clears password hash (null)'
          : 'Keep existing password',
        hint: 'virtual · sets password_hash to null',
        onChange: (next) => {
          const checked = Boolean(next);
          clearFieldError('__virtual_password');
          setClearPassword(checked);
          if (checked) {
            setPassword('');
          }
        },
      });
    }
  }

  if (table.name === 'system_triggers') {
    fields.push(
      {
        name: '__virtual_signing_secret',
        label: 'signing_secret',
        type: 'password',
        value: signingSecret,
        placeholder:
          mode === 'create'
            ? 'Required signing secret (min 8 chars)'
            : 'Leave blank to keep existing',
        hint: mode === 'create' ? 'write-only · required' : 'write-only',
        error: fieldErrors.__virtual_signing_secret,
        onChange: (next) => {
          clearFieldError('__virtual_signing_secret');
          setSigningSecret(String(next));
        },
      },
      {
        name: '__virtual_webhook_secret',
        label: 'webhook_secret',
        type: 'password',
        value: webhookSecret,
        placeholder:
          mode === 'create'
            ? 'Optional (min 8 chars, used when endpoint_auth="secret")'
            : 'Leave blank to keep existing',
        hint: 'virtual · endpoint_auth="secret"',
        error: fieldErrors.__virtual_webhook_secret,
        onChange: (next) => {
          clearFieldError('__virtual_webhook_secret');
          setWebhookSecret(String(next));
        },
      },
    );
  }

  const hasWritableFields = fields.some((field) => !field.readOnly);
  const pkSummary =
    mode === 'edit' && initialRow
      ? table.primaryKey
          .map((pk) => {
            const val = initialRow[pk];
            if (val === null || val === undefined) return null;
            const formatted =
              typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean'
                ? String(val)
                : JSON.stringify(val);
            return `${pk}:${formatted}`;
          })
          .filter(Boolean)
          .join('|')
      : 'create';

  const writableColNames = new Set(
    table.columns
      .filter((col) => isColumnWritableInForm(table, col, mode))
      .map((col) => col.name),
  );

  const validateRowJson = (parsed: Record<string, unknown>): string | null => {
    const knownCols = new Set(table.columns.map((c) => c.name));
    for (const key of Object.keys(parsed)) {
      if (!knownCols.has(key)) {
        return `Unknown column "${key}" on table "${table.name}".`;
      }
    }
    return null;
  };

  const handleSaveRowJson = async (
    parsed: Record<string, unknown>,
  ): Promise<boolean> => {
    if (!hasWritableFields || mode !== 'edit' || !initialRow) {
      return false;
    }
    const patch: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (writableColNames.has(key) && initialRow[key] !== val) {
        patch[key] = val;
      }
    }
    if (Object.keys(patch).length === 0) {
      return true;
    }

    setBusy(true);
    setError(null);
    try {
      if (table.name === 'system_settings') {
        await updateSettings(patch);
      } else {
        const pk = table.primaryKey[0];
        const pkVal = pk ? initialRow[pk] : undefined;
        if (pkVal === undefined || pkVal === null) {
          throw new Error('Cannot update row without a primary key value.');
        }
        const pkId =
          typeof pkVal === 'string' || typeof pkVal === 'number'
            ? String(pkVal)
            : JSON.stringify(pkVal);
        await updateRecord(table.name, pkId, patch);
      }
      await queryClient.invalidateQueries({ queryKey: ['table-rows', table.routePath] });
      onSaved?.();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save JSON changes.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <ItemDetailsWidget
      itemKey={`${table.name}:${pkSummary}`}
      initialEditing={mode === 'create'}
      canEdit={hasWritableFields}
      notices={
        error ? (
          <AlertBanner variant="warning" onDismiss={() => setError(null)}>
            {error}
          </AlertBanner>
        ) : undefined
      }
      fields={fields}
      rawJson={mode === 'edit' ? initialRow : undefined}
      isDirty={mode === 'create' ? true : hasAnyTouchedField}
      isSaving={busy}
      onDiscard={mode === 'edit' ? handleReset : onClose}
      onSave={async () => {
        await handleSubmit();
      }}
      validateJson={mode === 'edit' && hasWritableFields ? validateRowJson : undefined}
      onSaveJson={mode === 'edit' && hasWritableFields ? handleSaveRowJson : undefined}
    />
  );
}
