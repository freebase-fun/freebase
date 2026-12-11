import { Button } from '@ds/components/primitives/Button';
import { Checkbox } from '@ds/components/primitives/Checkbox';
import { Chip } from '@ds/components/primitives/Chip';
import { Dialog } from '@ds/components/primitives/Dialog';
import { Input } from '@ds/components/primitives/Input';
import { Notice } from '@ds/components/primitives/Notice';
import { Select, type SelectOption } from '@ds/components/primitives/Select';
import { useEffect, useMemo, useState } from 'react';
import { createRelationship } from '../../api/schema';
import type {
  CreateRelationshipRequest,
  ManagedTableMetadata,
  MutableForeignKeyOnDelete,
} from '../../api/types';
import styles from './SchemaRelationshipModal.module.css';

export interface SchemaRelationshipModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tables: ManagedTableMetadata[];
  defaultSourceTable?: string;
  defaultTargetTable?: string;
  defaultSourceColumn?: string;
  onCreated: () => Promise<void> | void;
}

type RelationshipKind = 'many-to-one' | 'many-to-many' | 'polymorphic';

const EXTENSIBLE_SYSTEM_TABLES = new Set([
  'system_users',
  'system_files',
  'system_roles',
]);

const ON_DELETE_OPTIONS: SelectOption[] = [
  { label: 'restrict (prevent delete)', value: 'restrict' },
  { label: 'cascade (delete child rows)', value: 'cascade' },
  { label: 'set_null (nullify FK)', value: 'set_null' },
];

function suggestFkColumnName(targetTable: string): string {
  if (!targetTable) {
    return '';
  }
  const stripped = targetTable.replace(/^system_/, '');
  const singular = stripped.endsWith('ies')
    ? `${stripped.slice(0, -3)}y`
    : stripped.endsWith('s') && !stripped.endsWith('ss')
      ? stripped.slice(0, -1)
      : stripped;
  return `${singular}_id`;
}

export function SchemaRelationshipModal({
  open,
  onOpenChange,
  tables,
  defaultSourceTable,
  defaultTargetTable,
  defaultSourceColumn,
  onCreated,
}: SchemaRelationshipModalProps) {
  const eligibleTables = useMemo(
    () =>
      tables.filter(
        (t) => !t.isView && (!t.isSystem || EXTENSIBLE_SYSTEM_TABLES.has(t.name)),
      ),
    [tables],
  );

  const referencableTables = useMemo(
    () => eligibleTables.filter((t) => t.primaryKey.length === 1),
    [eligibleTables],
  );

  const tableOptions = useMemo<SelectOption[]>(
    () => eligibleTables.map((t) => ({ label: t.name, value: t.name })),
    [eligibleTables],
  );

  const targetTableOptions = useMemo<SelectOption[]>(
    () => referencableTables.map((t) => ({ label: t.name, value: t.name })),
    [referencableTables],
  );

  const [kind, setKind] = useState<RelationshipKind>('many-to-one');
  const [sourceTable, setSourceTable] = useState('');
  const [targetTable, setTargetTable] = useState('');
  const [sourceColumn, setSourceColumn] = useState('');
  const [sourceColumnDirty, setSourceColumnDirty] = useState(false);
  const [nullable, setNullable] = useState(true);
  const [onDelete, setOnDelete] = useState<MutableForeignKeyOnDelete>('restrict');

  // Many-to-many fields
  const [junctionTable, setJunctionTable] = useState('');
  const [m2mSourceCol, setM2mSourceCol] = useState('');
  const [m2mTargetCol, setM2mTargetCol] = useState('');

  // Polymorphic fields
  const [polyName, setPolyName] = useState('');
  const [typeColumn, setTypeColumn] = useState('');
  const [keyColumn, setKeyColumn] = useState('');
  const [allowedTables, setAllowedTables] = useState<string[]>([]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const first = eligibleTables.at(0)?.name ?? '';
    const resolvedSource =
      defaultSourceTable && eligibleTables.some((t) => t.name === defaultSourceTable)
        ? defaultSourceTable
        : first;
    const secondTarget =
      referencableTables.find((t) => t.name !== resolvedSource)?.name ??
      referencableTables.at(0)?.name ??
      '';
    const resolvedTarget =
      defaultTargetTable && referencableTables.some((t) => t.name === defaultTargetTable)
        ? defaultTargetTable
        : secondTarget;

    setKind('many-to-one');
    setSourceTable(resolvedSource);
    setTargetTable(resolvedTarget);
    setSourceColumn(defaultSourceColumn || suggestFkColumnName(resolvedTarget));
    setSourceColumnDirty(Boolean(defaultSourceColumn));
    setNullable(true);
    setOnDelete('restrict');
    setJunctionTable('');
    setM2mSourceCol('');
    setM2mTargetCol('');
    setPolyName('subject');
    setTypeColumn('');
    setKeyColumn('');
    setAllowedTables(resolvedTarget ? [resolvedTarget] : []);
    setBusy(false);
    setError(null);
  }, [
    open,
    eligibleTables,
    referencableTables,
    defaultSourceTable,
    defaultTargetTable,
    defaultSourceColumn,
  ]);

  const handleTargetChange = (nextTarget: string) => {
    setTargetTable(nextTarget);
    if (!sourceColumnDirty) {
      setSourceColumn(suggestFkColumnName(nextTarget));
    }
  };

  const toggleAllowedTable = (tableName: string) => {
    setAllowedTables((prev) =>
      prev.includes(tableName)
        ? prev.filter((item) => item !== tableName)
        : [...prev, tableName],
    );
  };

  const canSubmit = useMemo(() => {
    if (busy || !sourceTable) {
      return false;
    }
    if (kind === 'many-to-one') {
      return Boolean(targetTable) && sourceColumn.trim().length > 0;
    }
    if (kind === 'many-to-many') {
      return Boolean(targetTable);
    }
    return polyName.trim().length > 0 && allowedTables.length > 0;
  }, [busy, sourceTable, kind, targetTable, sourceColumn, polyName, allowedTables]);

  const handleSubmit = async () => {
    if (!canSubmit) {
      return;
    }

    let payload: CreateRelationshipRequest;
    if (kind === 'many-to-one') {
      payload = {
        kind: 'many-to-one',
        sourceTable,
        sourceColumn: sourceColumn.trim(),
        targetTable,
        nullable: onDelete === 'set_null' ? true : nullable,
        onDelete,
      };
    } else if (kind === 'many-to-many') {
      payload = {
        kind: 'many-to-many',
        sourceTable,
        targetTable,
        ...(junctionTable.trim() ? { junctionTable: junctionTable.trim() } : {}),
        ...(m2mSourceCol.trim() ? { sourceColumn: m2mSourceCol.trim() } : {}),
        ...(m2mTargetCol.trim() ? { targetColumn: m2mTargetCol.trim() } : {}),
      };
    } else {
      payload = {
        kind: 'polymorphic',
        name: polyName.trim(),
        sourceTable,
        ...(typeColumn.trim() ? { typeColumn: typeColumn.trim() } : {}),
        ...(keyColumn.trim() ? { keyColumn: keyColumn.trim() } : {}),
        allowedTables,
        nullable,
      };
    }

    setBusy(true);
    setError(null);
    try {
      await createRelationship(payload);
      await onCreated();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create relationship.');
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
      maxWidth="560px"
      title="Link Tables (Create Relationship)"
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
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
          >
            {busy ? 'Creating…' : 'Create Relationship'}
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        {error ? (
          <Notice type="danger" title="Could not create relationship">
            <p className={styles.hint}>{error}</p>
          </Notice>
        ) : null}

        <div className={styles.kindTabs} role="tablist" aria-label="Relationship kind">
          <Button
            type="button"
            role="tab"
            aria-selected={kind === 'many-to-one'}
            kind={kind === 'many-to-one' ? 'primary' : 'info'}
            outlined={kind !== 'many-to-one'}
            small
            onClick={() => setKind('many-to-one')}
          >
            Many-to-One (FK)
          </Button>
          <Button
            type="button"
            role="tab"
            aria-selected={kind === 'many-to-many'}
            kind={kind === 'many-to-many' ? 'primary' : 'info'}
            outlined={kind !== 'many-to-many'}
            small
            onClick={() => setKind('many-to-many')}
          >
            Many-to-Many
          </Button>
          <Button
            type="button"
            role="tab"
            aria-selected={kind === 'polymorphic'}
            kind={kind === 'polymorphic' ? 'primary' : 'info'}
            outlined={kind !== 'polymorphic'}
            small
            onClick={() => setKind('polymorphic')}
          >
            Polymorphic
          </Button>
        </div>

        {eligibleTables.length === 0 ? (
          <Notice type="warning" title="No extensible tables yet">
            <p className={styles.hint}>
              Create at least one user table before linking tables.
            </p>
          </Notice>
        ) : kind === 'many-to-one' ? (
          <>
            <div className={styles.rowGrid}>
              <div className={styles.fieldGroup}>
                <span className={styles.label}>Source table (holds FK)</span>
                <Select
                  value={sourceTable}
                  options={tableOptions}
                  ariaLabel="Source table"
                  onChange={setSourceTable}
                />
              </div>
              <div className={styles.fieldGroup}>
                <span className={styles.label}>Target table (referenced PK)</span>
                <Select
                  value={targetTable}
                  options={targetTableOptions}
                  ariaLabel="Target table"
                  onChange={handleTargetChange}
                />
              </div>
            </div>

            <div className={styles.rowGrid}>
              <div className={styles.fieldGroup}>
                <span className={styles.label}>Foreign key column</span>
                <Input
                  value={sourceColumn}
                  placeholder="e.g. author_id"
                  aria-label="Foreign key column"
                  disabled={busy}
                  onChange={(e) => {
                    setSourceColumnDirty(true);
                    setSourceColumn(e.target.value);
                  }}
                />
              </div>
              <div className={styles.fieldGroup}>
                <span className={styles.label}>On delete rule</span>
                <Select
                  value={onDelete}
                  options={ON_DELETE_OPTIONS}
                  ariaLabel="On delete rule"
                  onChange={(val) => {
                    const next = val as MutableForeignKeyOnDelete;
                    setOnDelete(next);
                    if (next === 'set_null') {
                      setNullable(true);
                    }
                  }}
                />
              </div>
            </div>

            <div className={styles.checkboxWrap}>
              <Checkbox
                checked={onDelete === 'set_null' ? true : nullable}
                disabled={busy || onDelete === 'set_null'}
                label="Nullable foreign key (optional relationship)"
                onChange={setNullable}
              />
            </div>
          </>
        ) : kind === 'many-to-many' ? (
          <>
            <div className={styles.rowGrid}>
              <div className={styles.fieldGroup}>
                <span className={styles.label}>Source table</span>
                <Select
                  value={sourceTable}
                  options={targetTableOptions}
                  ariaLabel="Source table"
                  onChange={setSourceTable}
                />
              </div>
              <div className={styles.fieldGroup}>
                <span className={styles.label}>Target table</span>
                <Select
                  value={targetTable}
                  options={targetTableOptions}
                  ariaLabel="Target table"
                  onChange={setTargetTable}
                />
              </div>
            </div>

            <div className={styles.fieldGroup}>
              <span className={styles.label}>Junction table name (optional)</span>
              <Input
                value={junctionTable}
                placeholder={
                  sourceTable && targetTable
                    ? `${sourceTable}_${targetTable}`
                    : 'posts_tags'
                }
                aria-label="Junction table name"
                disabled={busy}
                onChange={(e) => setJunctionTable(e.target.value)}
              />
              <p className={styles.hint}>
                Creates a composite-PK join table with indexed foreign keys to both
                tables.
              </p>
            </div>

            <div className={styles.rowGrid}>
              <div className={styles.fieldGroup}>
                <span className={styles.label}>Source FK column (optional)</span>
                <Input
                  value={m2mSourceCol}
                  placeholder={suggestFkColumnName(sourceTable) || 'source_id'}
                  aria-label="Junction source column"
                  disabled={busy}
                  onChange={(e) => setM2mSourceCol(e.target.value)}
                />
              </div>
              <div className={styles.fieldGroup}>
                <span className={styles.label}>Target FK column (optional)</span>
                <Input
                  value={m2mTargetCol}
                  placeholder={suggestFkColumnName(targetTable) || 'target_id'}
                  aria-label="Junction target column"
                  disabled={busy}
                  onChange={(e) => setM2mTargetCol(e.target.value)}
                />
              </div>
            </div>
          </>
        ) : (
          <>
            <div className={styles.rowGrid}>
              <div className={styles.fieldGroup}>
                <span className={styles.label}>Source table</span>
                <Select
                  value={sourceTable}
                  options={tableOptions}
                  ariaLabel="Polymorphic source table"
                  onChange={setSourceTable}
                />
              </div>
              <div className={styles.fieldGroup}>
                <span className={styles.label}>Relation name</span>
                <Input
                  value={polyName}
                  placeholder="e.g. subject"
                  aria-label="Polymorphic relation name"
                  disabled={busy}
                  onChange={(e) => setPolyName(e.target.value)}
                />
              </div>
            </div>

            <div className={styles.rowGrid}>
              <div className={styles.fieldGroup}>
                <span className={styles.label}>Type column (optional)</span>
                <Input
                  value={typeColumn}
                  placeholder={`${polyName.trim() || 'subject'}_type`}
                  aria-label="Polymorphic type column"
                  disabled={busy}
                  onChange={(e) => setTypeColumn(e.target.value)}
                />
              </div>
              <div className={styles.fieldGroup}>
                <span className={styles.label}>Key column (optional)</span>
                <Input
                  value={keyColumn}
                  placeholder={`${polyName.trim() || 'subject'}_id`}
                  aria-label="Polymorphic key column"
                  disabled={busy}
                  onChange={(e) => setKeyColumn(e.target.value)}
                />
              </div>
            </div>

            <div className={styles.fieldGroup}>
              <span className={styles.label}>
                Allowed target tables ({allowedTables.length} selected)
              </span>
              <div className={styles.allowedGrid}>
                {referencableTables.map((t) => {
                  const selected = allowedTables.includes(t.name);
                  return (
                    <Chip
                      key={t.name}
                      small
                      label={t.name}
                      tone={selected ? 'primary' : 'neutral'}
                      outlined={!selected}
                      active={selected}
                      onClick={() => toggleAllowedTable(t.name)}
                    />
                  );
                })}
              </div>
            </div>

            <div className={styles.checkboxWrap}>
              <Checkbox
                checked={nullable}
                disabled={busy}
                label="Allow null polymorphic reference"
                onChange={setNullable}
              />
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
