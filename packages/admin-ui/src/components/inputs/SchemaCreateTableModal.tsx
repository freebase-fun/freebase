import { Button } from '@ds/components/primitives/Button';
import { Checkbox } from '@ds/components/primitives/Checkbox';
import { Dialog } from '@ds/components/primitives/Dialog';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Input } from '@ds/components/primitives/Input';
import { Notice } from '@ds/components/primitives/Notice';
import { Select, type SelectOption } from '@ds/components/primitives/Select';
import { Toggle } from '@ds/components/primitives/Toggle';
import { useEffect, useState } from 'react';
import { createTable } from '../../api/schema';
import type {
  CreateFieldInput,
  ManagedFieldType,
  ManagedPrimaryKeyKind,
  ManagedTableMetadata,
} from '../../api/types';
import styles from './SchemaCreateTableModal.module.css';

export interface SchemaCreateTableModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (table: ManagedTableMetadata) => Promise<void> | void;
}

interface StarterColumnDraft {
  id: string;
  name: string;
  type: ManagedFieldType;
  nullable: boolean;
  unique: boolean;
  indexed: boolean;
  enumValuesText: string;
}

const PK_OPTIONS: SelectOption[] = [
  { label: 'UUID (uuid v4)', value: 'uuid' },
  { label: 'BigInt (int8 identity)', value: 'bigint' },
];

const FIELD_TYPE_OPTIONS: SelectOption[] = [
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

function parseEnumValues(raw: string): string[] {
  const items = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return items.length > 0 ? items : ['option_1'];
}

export function SchemaCreateTableModal({
  open,
  onOpenChange,
  onCreated,
}: SchemaCreateTableModalProps) {
  const [name, setName] = useState('');
  const [primaryKey, setPrimaryKey] = useState<ManagedPrimaryKeyKind>('uuid');
  const [timestamps, setTimestamps] = useState(true);
  const [columns, setColumns] = useState<StarterColumnDraft[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName('');
      setPrimaryKey('uuid');
      setTimestamps(true);
      setColumns([]);
      setBusy(false);
      setError(null);
    }
  }, [open]);

  const handleAddColumn = () => {
    const nextIndex = columns.length + 1;
    setColumns((prev) => [
      ...prev,
      {
        id: `draft-${Date.now()}-${nextIndex}`,
        name: '',
        type: 'text',
        nullable: true,
        unique: false,
        indexed: false,
        enumValuesText: 'option_1, option_2',
      },
    ]);
  };

  const handleUpdateColumn = (id: string, patch: Partial<StarterColumnDraft>) => {
    setColumns((prev) => prev.map((col) => (col.id === id ? { ...col, ...patch } : col)));
  };

  const handleRemoveColumn = (id: string) => {
    setColumns((prev) => prev.filter((col) => col.id !== id));
  };

  const handleSubmit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName || busy) {
      return;
    }

    const preparedFields: CreateFieldInput[] = [];
    for (const col of columns) {
      const colName = col.name.trim();
      if (!colName) {
        setError('Every starter column must have a column name (or remove empty rows).');
        return;
      }
      const fieldInput: CreateFieldInput = {
        name: colName,
        type: col.type,
        nullable: col.nullable,
        unique: col.unique,
        indexed: col.indexed,
        ...(col.type === 'enum'
          ? { enumValues: parseEnumValues(col.enumValuesText) }
          : {}),
      };
      preparedFields.push(fieldInput);
    }

    setBusy(true);
    setError(null);
    try {
      const created = await createTable({
        name: trimmedName,
        primaryKey,
        timestamps,
        ...(preparedFields.length > 0 ? { columns: preparedFields } : {}),
      });
      await onCreated(created);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create table.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={busy ? undefined : onOpenChange}
      preventClose={busy}
      portal
      maxWidth="620px"
      title="Create New Table"
      actions={
        <>
          <Button
            kind="info"
            outlined
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            kind="primary"
            disabled={busy || name.trim().length === 0}
            onClick={() => void handleSubmit()}
          >
            {busy ? 'Creating…' : 'Create Table'}
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        {error ? (
          <Notice type="danger" title="Could not create table">
            <p className={styles.hint}>{error}</p>
          </Notice>
        ) : null}

        <div className={styles.rowGrid}>
          <div className={styles.fieldGroup}>
            <span className={styles.label}>Table name</span>
            <Input
              value={name}
              placeholder="e.g. customer_orders"
              aria-label="Table name"
              disabled={busy}
              autoFocus
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && columns.length === 0) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
            />
          </div>

          <div className={styles.fieldGroup}>
            <span className={styles.label}>Primary key (`id`)</span>
            <Select
              value={primaryKey}
              options={PK_OPTIONS}
              ariaLabel="Primary key type"
              onChange={(val) => {
                if (val === 'uuid' || val === 'bigint') {
                  setPrimaryKey(val);
                }
              }}
            />
          </div>
        </div>

        <div className={styles.toggleWrap}>
          <Toggle
            checked={timestamps}
            disabled={busy}
            label="Add created_at and updated_at timestamptz columns"
            onChange={setTimestamps}
          />
        </div>

        <div className={styles.columnsSection}>
          <div className={styles.columnsHeader}>
            <span className={styles.label}>Starter columns (optional)</span>
            <Button
              kind="info"
              outlined
              small
              type="button"
              disabled={busy}
              onClick={handleAddColumn}
            >
              <span className={styles.btnContent}>
                <Icon name="plus" size={13} />
                <span>Add column</span>
              </span>
            </Button>
          </div>

          {columns.length === 0 ? (
            <p className={styles.emptyColumns}>
              No starter columns added. You can also add and edit columns from the table
              card or inspector after creation.
            </p>
          ) : (
            <div className={styles.columnsList}>
              {columns.map((col) => (
                <div key={col.id} className={styles.columnDraftCard}>
                  <div className={styles.columnDraftRow}>
                    <Input
                      small
                      value={col.name}
                      placeholder="column_name"
                      aria-label="Starter column name"
                      disabled={busy}
                      onChange={(e) =>
                        handleUpdateColumn(col.id, { name: e.target.value })
                      }
                    />
                    <Select
                      small
                      value={col.type}
                      options={FIELD_TYPE_OPTIONS}
                      ariaLabel="Starter column type"
                      onChange={(val) =>
                        handleUpdateColumn(col.id, {
                          type: val as ManagedFieldType,
                        })
                      }
                    />
                    <div className={styles.columnFlags}>
                      <Checkbox
                        checked={col.nullable}
                        disabled={busy}
                        label="Null"
                        onChange={(checked) =>
                          handleUpdateColumn(col.id, { nullable: checked })
                        }
                      />
                      <Checkbox
                        checked={col.unique}
                        disabled={busy}
                        label="Unique"
                        onChange={(checked) =>
                          handleUpdateColumn(col.id, { unique: checked })
                        }
                      />
                      <Checkbox
                        checked={col.indexed}
                        disabled={busy}
                        label="Index"
                        onChange={(checked) =>
                          handleUpdateColumn(col.id, { indexed: checked })
                        }
                      />
                    </div>
                    <IconButton
                      icon="trash-2"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      label="Remove starter column"
                      onClick={() => handleRemoveColumn(col.id)}
                    />
                  </div>
                  {col.type === 'enum' ? (
                    <div className={styles.enumRow}>
                      <span className={styles.enumLabel}>Enum values:</span>
                      <Input
                        small
                        value={col.enumValuesText}
                        placeholder="option_1, option_2"
                        aria-label="Enum values"
                        disabled={busy}
                        onChange={(e) =>
                          handleUpdateColumn(col.id, {
                            enumValuesText: e.target.value,
                          })
                        }
                      />
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
