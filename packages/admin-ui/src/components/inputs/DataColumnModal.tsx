import { InputBoolean } from '@ds/components/inputs/InputBoolean';
import { Button } from '@ds/components/primitives/Button';
import { Checkbox } from '@ds/components/primitives/Checkbox';
import { Dialog } from '@ds/components/primitives/Dialog';
import { Input } from '@ds/components/primitives/Input';
import { Select } from '@ds/components/primitives/Select';
import { Textarea } from '@ds/components/primitives/Textarea';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { queryKeys } from '../../api/query-keys';
import { createField, updateField } from '../../api/schema';
import type {
  CreateFieldInput,
  FieldDefaultValueInput,
  ManagedColumnMetadata,
  ManagedFieldType,
  ManagedTableMetadata,
  MutableForeignKeyOnDelete,
  UpdateFieldRequest,
} from '../../api/types';
import styles from './DataColumnModal.module.css';

export interface DataColumnModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  table: ManagedTableMetadata;
  allTables: ManagedTableMetadata[];
  mode: 'create' | 'edit';
  column?: ManagedColumnMetadata;
}

const FIELD_TYPE_OPTIONS: Array<{ label: string; value: ManagedFieldType }> = [
  { label: 'text', value: 'text' },
  { label: 'uuid', value: 'uuid' },
  { label: 'integer', value: 'integer' },
  { label: 'bigint', value: 'bigint' },
  { label: 'numeric', value: 'numeric' },
  { label: 'boolean', value: 'boolean' },
  { label: 'jsonb', value: 'jsonb' },
  { label: 'timestamptz', value: 'timestamptz' },
  { label: 'date', value: 'date' },
  { label: 'enum', value: 'enum' },
];

const ON_DELETE_OPTIONS: Array<{ label: string; value: MutableForeignKeyOnDelete }> = [
  { label: 'restrict (prevent parent delete)', value: 'restrict' },
  { label: 'cascade (delete child rows)', value: 'cascade' },
  { label: 'set_null (nullify FK column)', value: 'set_null' },
];

const EXTENSIBLE_SYSTEM_TARGET_TABLES = new Set([
  'system_users',
  'system_files',
  'system_roles',
]);

function isManagedFieldType(val: string): val is ManagedFieldType {
  return FIELD_TYPE_OPTIONS.some((opt) => opt.value === val);
}

function isMutableOnDelete(val: string): val is MutableForeignKeyOnDelete {
  return val === 'restrict' || val === 'cascade' || val === 'set_null';
}

function getExactManagedFieldType(col: ManagedColumnMetadata): ManagedFieldType | null {
  if (col.isEnum) {
    return 'enum';
  }
  const udt = col.udtName.toLowerCase();
  if (udt === 'text') {
    return 'text';
  }
  if (udt === 'uuid') {
    return 'uuid';
  }
  if (udt === 'int4') {
    return 'integer';
  }
  if (udt === 'int8') {
    return 'bigint';
  }
  if (udt === 'numeric' && col.dataType.toLowerCase() === 'numeric') {
    return 'numeric';
  }
  if (udt === 'bool') {
    return 'boolean';
  }
  if (udt === 'jsonb') {
    return 'jsonb';
  }
  if (udt === 'timestamptz') {
    return 'timestamptz';
  }
  if (udt === 'date') {
    return 'date';
  }
  return null;
}

function inferManagedFieldType(col: ManagedColumnMetadata): ManagedFieldType {
  if (col.isEnum) {
    return 'enum';
  }
  const udt = col.udtName.toLowerCase();
  if (udt === 'uuid') {
    return 'uuid';
  }
  if (udt === 'int8') {
    return 'bigint';
  }
  if (udt === 'int2' || udt === 'int4') {
    return 'integer';
  }
  if (udt === 'numeric' || col.dataType.toLowerCase() === 'numeric') {
    return 'numeric';
  }
  if (udt === 'bool' || col.jsonType === 'boolean') {
    return 'boolean';
  }
  if (udt === 'jsonb' || udt === 'json') {
    return 'jsonb';
  }
  if (udt === 'timestamptz' || udt === 'timestamp') {
    return 'timestamptz';
  }
  if (udt === 'date') {
    return 'date';
  }
  return 'text';
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function parseDefaultValueInput(
  type: ManagedFieldType,
  rawText: string,
  boolVal: boolean,
): FieldDefaultValueInput {
  if (type === 'boolean') {
    return boolVal;
  }
  if (type === 'jsonb') {
    const trimmed = rawText.trim();
    if (!trimmed) {
      throw new Error('Default JSON value cannot be empty.');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('Default JSON value must be valid JSON.');
    }
    if (isPlainObject(parsed) || Array.isArray(parsed)) {
      return parsed;
    }
    throw new Error('Default jsonb value must be a JSON object or array.');
  }
  if (type === 'integer') {
    const trimmed = rawText.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new Error('Default integer value must be a whole number.');
    }
    return Number.parseInt(trimmed, 10);
  }
  if (type === 'bigint') {
    const trimmed = rawText.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new Error('Default bigint value must be a whole number.');
    }
    const asNum = Number(trimmed);
    return Number.isSafeInteger(asNum) ? asNum : trimmed;
  }
  if (type === 'numeric') {
    const trimmed = rawText.trim();
    if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      throw new Error('Default numeric value must be a valid number.');
    }
    const asNum = Number(trimmed);
    return Number.isFinite(asNum) ? asNum : trimmed;
  }
  return rawText;
}

export function DataColumnModal({
  open,
  onOpenChange,
  table,
  allTables,
  mode,
  column,
}: DataColumnModalProps) {
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [type, setType] = useState<ManagedFieldType>('text');
  const [typeTouched, setTypeTouched] = useState(false);
  const [enumCsv, setEnumCsv] = useState('');
  const [nullable, setNullable] = useState(true);
  const [unique, setUnique] = useState(false);
  const [indexed, setIndexed] = useState(false);

  const [useDefault, setUseDefault] = useState(false);
  const [clearDefault, setClearDefault] = useState(false);
  const [defaultText, setDefaultText] = useState('');
  const [defaultBool, setDefaultBool] = useState(false);

  const [enableReference, setEnableReference] = useState(false);
  const [targetTable, setTargetTable] = useState('');
  const [onDelete, setOnDelete] = useState<MutableForeignKeyOnDelete>('restrict');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const eligibleTargetTables = allTables.filter(
    (t) =>
      !t.isView &&
      t.primaryKey.length === 1 &&
      (!t.isSystem || EXTENSIBLE_SYSTEM_TARGET_TABLES.has(t.name)),
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    setError(null);
    setBusy(false);
    setTypeTouched(false);

    if (mode === 'edit' && column) {
      setName(column.name);
      setType(inferManagedFieldType(column));
      setEnumCsv((column.enumValues ?? []).join(', '));
      setNullable(column.nullable);
      setUnique(column.unique);
      setIndexed(column.indexed);
      setUseDefault(false);
      setClearDefault(false);
      setDefaultText(column.defaultValue ?? '');
      setDefaultBool(column.defaultValue === 'true');
      setEnableReference(false);
      setTargetTable('');
      setOnDelete('restrict');
    } else {
      setName('');
      setType('text');
      setEnumCsv('');
      setNullable(true);
      setUnique(false);
      setIndexed(false);
      setUseDefault(false);
      setClearDefault(false);
      setDefaultText('');
      setDefaultBool(false);
      setEnableReference(false);
      setTargetTable(eligibleTargetTables.length > 0 ? eligibleTargetTables[0].name : '');
      setOnDelete('restrict');
    }
  }, [open, mode, column]);

  const handleSelectTargetTable = (nextTargetName: string) => {
    setTargetTable(nextTargetName);
    const targetMeta = allTables.find((t) => t.name === nextTargetName);
    const pkColName = targetMeta?.primaryKey[0];
    const pkCol = targetMeta?.columns.find((c) => c.name === pkColName);
    if (pkCol) {
      const inferred = inferManagedFieldType(pkCol);
      setType(inferred);
    }
    if (EXTENSIBLE_SYSTEM_TARGET_TABLES.has(nextTargetName) && onDelete === 'restrict') {
      setOnDelete(nullable ? 'set_null' : 'cascade');
    }
  };

  const handleSubmit = async () => {
    if (busy) {
      return;
    }
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Column name is required.');
      return;
    }

    const parsedEnums =
      type === 'enum'
        ? enumCsv
            .split(',')
            .map((v) => v.trim())
            .filter((v) => v.length > 0)
        : undefined;

    if (type === 'enum' && (!parsedEnums || parsedEnums.length === 0)) {
      setError('Provide at least one enum value (comma-separated).');
      return;
    }

    if (mode === 'create' && enableReference && !targetTable) {
      setError('Select a target table for the foreign key reference.');
      return;
    }

    if (mode === 'create' && enableReference && onDelete === 'set_null' && !nullable) {
      setError('onDelete: "set_null" requires the column to be nullable.');
      return;
    }

    let resolvedDefault: FieldDefaultValueInput | undefined;
    if (mode === 'edit' && clearDefault) {
      resolvedDefault = null;
    } else if (useDefault) {
      try {
        resolvedDefault = parseDefaultValueInput(type, defaultText, defaultBool);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Invalid default value.');
        return;
      }
    }

    setBusy(true);
    setError(null);

    try {
      if (mode === 'create') {
        const input: CreateFieldInput = {
          name: trimmedName,
          type,
          nullable,
          unique,
          indexed: enableReference ? true : indexed,
          ...(parsedEnums ? { enumValues: parsedEnums } : {}),
          ...(resolvedDefault !== undefined ? { defaultValue: resolvedDefault } : {}),
          ...(enableReference
            ? {
                references: {
                  table: targetTable,
                  onDelete,
                },
              }
            : {}),
        };
        await createField(table.name, input);
      } else if (column) {
        const exactInitialType = getExactManagedFieldType(column);
        const typeChanged =
          typeTouched && (exactInitialType === null || type !== exactInitialType);
        const initialEnumCsv = (column.enumValues ?? []).join(', ');
        const enumValuesChanged =
          type === 'enum' &&
          (!column.isEnum || (parsedEnums ?? []).join(', ') !== initialEnumCsv);

        const patch: UpdateFieldRequest = {
          ...(trimmedName !== column.name ? { newName: trimmedName } : {}),
          ...(typeChanged || enumValuesChanged
            ? {
                type,
                ...(type === 'enum' && parsedEnums ? { enumValues: parsedEnums } : {}),
              }
            : {}),
          ...(nullable !== column.nullable ? { nullable } : {}),
          ...(unique !== column.unique ? { unique } : {}),
          ...(indexed !== column.indexed ? { indexed } : {}),
          ...(resolvedDefault !== undefined ? { defaultValue: resolvedDefault } : {}),
        };

        if (Object.keys(patch).length === 0) {
          onOpenChange(false);
          return;
        }

        await updateField(table.name, column.name, patch);
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.schema }),
        queryClient.invalidateQueries({ queryKey: ['table-rows', table.routePath] }),
      ]);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save column.');
    } finally {
      setBusy(false);
    }
  };

  const defaultPlaceholder =
    type === 'uuid'
      ? '$UUID or literal UUID'
      : type === 'timestamptz'
        ? '$NOW or ISO-8601 timestamp'
        : type === 'date'
          ? '$NOW or YYYY-MM-DD'
          : type === 'jsonb'
            ? '{}'
            : 'Default literal value';

  return (
    <Dialog
      open={open}
      portal
      preventClose={busy}
      onOpenChange={(next) => {
        if (!busy) {
          onOpenChange(next);
        }
      }}
      title={
        mode === 'create'
          ? `Add column to ${table.name}`
          : `Edit column ${column?.name ?? ''}`
      }
      maxWidth="480px"
      actions={
        <>
          <Button
            kind="info"
            outlined
            small
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            kind="primary"
            small
            disabled={busy || name.trim().length === 0}
            onClick={() => void handleSubmit()}
          >
            {busy ? 'Saving…' : mode === 'create' ? 'Add column' : 'Save changes'}
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        <div className={styles.fieldGroup}>
          <label className={styles.label}>Column name</label>
          <Input
            value={name}
            placeholder="e.g. status, author_id, metadata"
            aria-label="Column name"
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        <div className={styles.fieldGroup}>
          <label className={styles.label}>Data type</label>
          <Select
            value={type}
            options={FIELD_TYPE_OPTIONS}
            onChange={(val) => {
              if (isManagedFieldType(val)) {
                setType(val);
                setTypeTouched(true);
              }
            }}
            ariaLabel="Column type"
          />
        </div>

        {type === 'enum' ? (
          <div className={styles.fieldGroup}>
            <label className={styles.label}>Enum values (comma-separated)</label>
            <Input
              value={enumCsv}
              placeholder="draft, active, archived"
              aria-label="Enum values"
              disabled={busy}
              onChange={(e) => setEnumCsv(e.target.value)}
            />
          </div>
        ) : null}

        <div className={styles.flagsGrid}>
          <Checkbox
            checked={nullable}
            label="Nullable (allow unset)"
            disabled={busy}
            onChange={setNullable}
          />
          <Checkbox
            checked={unique}
            label="Unique constraint"
            disabled={busy}
            onChange={setUnique}
          />
          <Checkbox
            checked={enableReference ? true : indexed}
            label="B-tree index"
            disabled={busy || enableReference}
            onChange={setIndexed}
          />
        </div>

        <div className={styles.sectionBox}>
          <div className={styles.sectionHeader}>
            <Checkbox
              checked={useDefault}
              label={mode === 'create' ? 'Set default value' : 'Change default value'}
              disabled={busy || clearDefault}
              onChange={(checked) => {
                setUseDefault(checked);
                if (checked) {
                  setClearDefault(false);
                }
              }}
            />
            {mode === 'edit' && column?.hasDefault ? (
              <Checkbox
                checked={clearDefault}
                label="Drop default"
                disabled={busy}
                onChange={(checked) => {
                  setClearDefault(checked);
                  if (checked) {
                    setUseDefault(false);
                  }
                }}
              />
            ) : null}
          </div>

          {useDefault && !clearDefault ? (
            <div className={styles.subField}>
              {type === 'boolean' ? (
                <InputBoolean
                  checked={defaultBool}
                  label={defaultBool ? 'true' : 'false'}
                  disabled={busy}
                  onChange={setDefaultBool}
                />
              ) : type === 'jsonb' ? (
                <Textarea
                  rows={3}
                  value={defaultText}
                  placeholder="{}"
                  aria-label="Default JSON value"
                  disabled={busy}
                  onChange={(e) => setDefaultText(e.target.value)}
                />
              ) : (
                <Input
                  small
                  value={defaultText}
                  placeholder={defaultPlaceholder}
                  aria-label="Default value"
                  disabled={busy}
                  onChange={(e) => setDefaultText(e.target.value)}
                />
              )}
            </div>
          ) : null}
        </div>

        {mode === 'create' && eligibleTargetTables.length > 0 ? (
          <div className={styles.sectionBox}>
            <Checkbox
              checked={enableReference}
              label="Foreign key reference (many-to-one)"
              disabled={busy}
              onChange={(checked) => {
                setEnableReference(checked);
                if (checked && targetTable) {
                  handleSelectTargetTable(targetTable);
                }
              }}
            />

            {enableReference ? (
              <div className={styles.fkFields}>
                <div className={styles.fieldGroup}>
                  <label className={styles.subLabel}>Target table</label>
                  <Select
                    small
                    value={targetTable}
                    options={eligibleTargetTables.map((t) => ({
                      label: `${t.name} (${t.primaryKey[0] ?? 'id'})`,
                      value: t.name,
                    }))}
                    onChange={handleSelectTargetTable}
                    ariaLabel="Target table"
                  />
                </div>

                <div className={styles.fieldGroup}>
                  <label className={styles.subLabel}>On delete behavior</label>
                  <Select
                    small
                    value={onDelete}
                    options={ON_DELETE_OPTIONS}
                    onChange={(val) => {
                      if (isMutableOnDelete(val)) {
                        setOnDelete(val);
                        if (val === 'set_null') {
                          setNullable(true);
                        }
                      }
                    }}
                    ariaLabel="On delete action"
                  />
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {error ? <p className={styles.errorText}>{error}</p> : null}
      </div>
    </Dialog>
  );
}
