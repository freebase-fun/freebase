import { Button } from '@ds/components/primitives/Button';
import { Checkbox } from '@ds/components/primitives/Checkbox';
import { Chip } from '@ds/components/primitives/Chip';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Dialog } from '@ds/components/primitives/Dialog';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Notice } from '@ds/components/primitives/Notice';
import { Select, type SelectOption } from '@ds/components/primitives/Select';
import { Tooltip } from '@ds/components/primitives/Tooltip';
import { useEffect, useMemo, useState } from 'react';
import { FreebaseApiError } from '../../api/client';
import { deleteRelationship, deleteTable, updateRelationship } from '../../api/schema';
import type {
  ManagedColumnMetadata,
  ManagedForeignKeyMetadata,
  ManagedTableMetadata,
  MutableForeignKeyOnDelete,
  PolymorphicRelation,
  SchemaWarning,
} from '../../api/types';
import { useUiStore } from '../../state/ui-store';
import styles from './SchemaInspectorPane.module.css';

export interface SchemaInspectorPaneProps {
  table: ManagedTableMetadata;
  allTables: ManagedTableMetadata[];
  warnings: SchemaWarning[];
  onOpenTableData: (tableName: string) => void;
  onOpenRelationshipModal: (sourceTable: string) => void;
  onSchemaChanged: () => Promise<void>;
  onTableDeleted: (deletedTable: string) => void;
}

const EXTENSIBLE_SYSTEM_TABLES = new Set([
  'system_users',
  'system_files',
  'system_roles',
]);

const ON_DELETE_OPTIONS: SelectOption[] = [
  { label: 'restrict', value: 'restrict' },
  { label: 'cascade', value: 'cascade' },
  { label: 'set_null', value: 'set_null' },
];

interface PendingRelationshipDeleteState {
  constraintOrRelName: string;
  displayLabel: string;
  columnLabel: string;
  dropColumn: boolean;
  needsForceConfirm: boolean;
  conflictMessage: string | null;
}

function isTableEditable(table: ManagedTableMetadata): boolean {
  if (table.isView) {
    return false;
  }
  if (table.isSystem) {
    return EXTENSIBLE_SYSTEM_TABLES.has(table.name);
  }
  return true;
}

export function SchemaInspectorPane({
  table,
  allTables,
  warnings,
  onOpenTableData,
  onOpenRelationshipModal,
  onSchemaChanged,
  onTableDeleted,
}: SchemaInspectorPaneProps) {
  const removeErdPosition = useUiStore((s) => s.removeErdPosition);
  const editable = isTableEditable(table);
  const isUserTable = !table.isSystem && !table.isView;

  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Relationship Delete confirmation state
  const [pendingRelDelete, setPendingRelDelete] =
    useState<PendingRelationshipDeleteState | null>(null);
  const [relDeleteBusy, setRelDeleteBusy] = useState(false);
  const [updatingConstraint, setUpdatingConstraint] = useState<string | null>(null);

  // Polymorphic allowedTables inline editing state
  const [editingPolyName, setEditingPolyName] = useState<string | null>(null);
  const [polyDraftTargets, setPolyDraftTargets] = useState<string[]>([]);
  const [polySaveBusy, setPolySaveBusy] = useState(false);

  // Table Drop confirmation state
  const [confirmDropTableOpen, setConfirmDropTableOpen] = useState(false);

  useEffect(() => {
    setErrorMessage(null);
    setPendingRelDelete(null);
    setEditingPolyName(null);
    setPolyDraftTargets([]);
    setPolySaveBusy(false);
    setConfirmDropTableOpen(false);
  }, [table.name]);

  const columnMap = useMemo(() => {
    const map = new Map<string, ManagedColumnMetadata>();
    for (const col of table.columns) {
      map.set(col.name, col);
    }
    return map;
  }, [table.columns]);

  const polymorphicRelations = useMemo(
    () =>
      table.relations.filter(
        (rel): rel is PolymorphicRelation => rel.kind === 'polymorphic',
      ),
    [table.relations],
  );

  const manyToManyRelations = useMemo(
    () => table.relations.filter((rel) => rel.kind === 'many-to-many'),
    [table.relations],
  );

  const eligiblePolymorphicTargetNames = useMemo(() => {
    const names = allTables
      .filter(
        (t) =>
          !t.isView &&
          t.primaryKey.length === 1 &&
          (!t.isSystem || EXTENSIBLE_SYSTEM_TABLES.has(t.name)),
      )
      .map((t) => t.name);
    return names;
  }, [allTables]);

  const tableWarnings = useMemo(
    () => warnings.filter((w) => w.table === table.name),
    [warnings, table.name],
  );

  const canMutateFk = (fk: ManagedForeignKeyMetadata): boolean => {
    if (!editable) {
      return false;
    }
    return !fk.columns.some((colName) => columnMap.get(colName)?.isSystem === true);
  };

  const handleUpdateFkOnDelete = async (
    fk: ManagedForeignKeyMetadata,
    nextAction: MutableForeignKeyOnDelete,
  ) => {
    if (updatingConstraint || nextAction === fk.onDelete) {
      return;
    }
    setUpdatingConstraint(fk.constraintName);
    setErrorMessage(null);
    try {
      await updateRelationship(table.name, fk.constraintName, {
        onDelete: nextAction,
      });
      await onSchemaChanged();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to update onDelete rule.',
      );
    } finally {
      setUpdatingConstraint(null);
    }
  };

  const handleStartEditPolymorphic = (rel: PolymorphicRelation) => {
    setEditingPolyName(rel.name);
    setPolyDraftTargets([...rel.allowedTables]);
    setErrorMessage(null);
  };

  const handleTogglePolyTarget = (targetName: string, checked: boolean) => {
    setPolyDraftTargets((prev) => {
      if (checked) {
        return prev.includes(targetName) ? prev : [...prev, targetName];
      }
      return prev.filter((item) => item !== targetName);
    });
  };

  const handleSavePolymorphicTargets = async (relName: string) => {
    if (polySaveBusy || polyDraftTargets.length === 0) {
      return;
    }
    setPolySaveBusy(true);
    setErrorMessage(null);
    try {
      await updateRelationship(table.name, relName, {
        allowedTables: polyDraftTargets,
      });
      await onSchemaChanged();
      setEditingPolyName(null);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to update allowed target tables.',
      );
    } finally {
      setPolySaveBusy(false);
    }
  };

  const handleConfirmRelationshipDelete = async () => {
    if (!pendingRelDelete || relDeleteBusy) {
      return;
    }
    setRelDeleteBusy(true);
    setErrorMessage(null);
    try {
      await deleteRelationship(table.name, pendingRelDelete.constraintOrRelName, {
        dropColumn: pendingRelDelete.dropColumn ? true : undefined,
        confirmDelete: pendingRelDelete.needsForceConfirm ? true : undefined,
      });
      setPendingRelDelete(null);
      await onSchemaChanged();
    } catch (err) {
      if (
        err instanceof FreebaseApiError &&
        err.status === 409 &&
        !pendingRelDelete.needsForceConfirm
      ) {
        const countMsg =
          err.conflictRowCount !== null
            ? `Table "${table.name}" has ${err.conflictRowCount} existing rows.`
            : err.message;
        setPendingRelDelete({
          ...pendingRelDelete,
          needsForceConfirm: true,
          conflictMessage: `${countMsg} Confirm permanent deletion.`,
        });
      } else {
        setErrorMessage(
          err instanceof Error ? err.message : 'Failed to delete relationship.',
        );
        setPendingRelDelete(null);
      }
    } finally {
      setRelDeleteBusy(false);
    }
  };

  const handleConfirmTableDrop = async () => {
    setErrorMessage(null);
    try {
      const droppedName = table.name;
      await deleteTable(droppedName, { confirmDelete: true, cascade: true });
      removeErdPosition(droppedName);
      setConfirmDropTableOpen(false);
      await onSchemaChanged();
      onTableDeleted(droppedName);
    } catch (err) {
      setConfirmDropTableOpen(false);
      setErrorMessage(err instanceof Error ? err.message : 'Failed to drop table.');
    }
  };

  return (
    <div className={styles.root}>
      {/* Header */}
      <div className={styles.topBar}>
        <div className={styles.tableIdentity}>
          <h3 className={styles.tableName}>{table.name}</h3>
          <div className={styles.metaBadges}>
            {table.isView ? (
              <Chip small label="View" tone="info" outlined />
            ) : table.isSystem ? (
              <Chip small label="System" tone="neutral" outlined />
            ) : (
              <Chip small label="User Table" tone="primary" outlined />
            )}
            {!editable ? <Chip small label="Read-only" tone="neutral" outlined /> : null}
          </div>
        </div>

        <Tooltip side="left" content="View data">
          <IconButton
            icon="table"
            size="sm"
            variant="ghost"
            label={`View data for ${table.name}`}
            onClick={() => onOpenTableData(table.name)}
          />
        </Tooltip>
      </div>

      {errorMessage ? (
        <Notice type="danger" title="Schema error">
          <div className={styles.noticeRow}>
            <p className={styles.noticeText}>{errorMessage}</p>
            <IconButton
              icon="x"
              size="sm"
              variant="ghost"
              label="Dismiss error"
              onClick={() => setErrorMessage(null)}
            />
          </div>
        </Notice>
      ) : null}

      {/* 1. Relationships & Foreign Keys */}
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h4 className={styles.sectionTitle}>
            <Icon name="link-2" size={13} />
            <span>
              Relationships (
              {table.foreignKeys.length +
                polymorphicRelations.length +
                manyToManyRelations.length}
              )
            </span>
          </h4>
          <Tooltip
            side="left"
            content={
              editable
                ? 'Add relationship'
                : table.isView
                  ? 'Read-only view — relationships cannot be added'
                  : 'Built-in system table — relationships cannot be added'
            }
          >
            <IconButton
              icon="plus"
              size="sm"
              variant="ghost"
              label="Add relationship"
              disabled={!editable}
              onClick={() => onOpenRelationshipModal(table.name)}
            />
          </Tooltip>
        </div>

        {table.foreignKeys.length === 0 &&
        polymorphicRelations.length === 0 &&
        manyToManyRelations.length === 0 ? (
          <p className={styles.emptyText}>
            No foreign keys or polymorphic relationships on this table.
          </p>
        ) : null}

        {table.foreignKeys.map((fk) => {
          const mutable = canMutateFk(fk);
          const colLabel = fk.columns.join(', ');
          const refLabel = `${fk.referencedTable}.${fk.referencedColumns.join(', ')}`;
          const hasNonNullableColumn = fk.columns.some(
            (colName) => columnMap.get(colName)?.nullable === false,
          );
          const fkOnDeleteOptions = hasNonNullableColumn
            ? ON_DELETE_OPTIONS.filter((opt) => opt.value !== 'set_null')
            : ON_DELETE_OPTIONS;
          const isUpdatingThisFk = updatingConstraint === fk.constraintName;

          return (
            <div key={fk.constraintName} className={styles.relCard}>
              <div className={styles.relHeader}>
                <span className={styles.relPath}>
                  {colLabel} → {refLabel}
                </span>
                {mutable ? (
                  <IconButton
                    icon="trash-2"
                    size="sm"
                    variant="ghost"
                    label={`Delete relationship ${fk.constraintName}`}
                    onClick={() =>
                      setPendingRelDelete({
                        constraintOrRelName: fk.constraintName,
                        displayLabel: `${colLabel} → ${refLabel}`,
                        columnLabel: colLabel,
                        dropColumn: false,
                        needsForceConfirm: false,
                        conflictMessage: null,
                      })
                    }
                  />
                ) : (
                  <Tooltip
                    side="left"
                    content={
                      table.isView
                        ? 'Read-only view — relationships cannot be deleted'
                        : 'Built-in system relationship — cannot be deleted'
                    }
                  >
                    <IconButton
                      icon="trash-2"
                      size="sm"
                      variant="ghost"
                      disabled
                      label="Built-in system relationship cannot be deleted"
                    />
                  </Tooltip>
                )}
              </div>
              <p className={styles.relSubtle}>{fk.constraintName}</p>
              <div className={styles.relRuleRow}>
                <span className={styles.relRuleLabel}>On delete</span>
                {mutable ? (
                  <div
                    className={isUpdatingThisFk ? styles.selectDisabled : undefined}
                    inert={isUpdatingThisFk || undefined}
                  >
                    <Select
                      small
                      open={isUpdatingThisFk ? false : undefined}
                      value={fk.onDelete}
                      placeholder={fk.onDelete}
                      options={fkOnDeleteOptions}
                      ariaLabel={`On delete rule for ${fk.constraintName}`}
                      onChange={(val) =>
                        void handleUpdateFkOnDelete(fk, val as MutableForeignKeyOnDelete)
                      }
                    />
                  </div>
                ) : (
                  <Chip small label={fk.onDelete} tone="neutral" outlined />
                )}
              </div>
            </div>
          );
        })}

        {polymorphicRelations.map((rel) => {
          const isEditingPoly = editingPolyName === rel.name;
          const candidateTargets = Array.from(
            new Set([...eligiblePolymorphicTargetNames, ...rel.allowedTables]),
          );

          return (
            <div key={rel.name} className={styles.relCard}>
              <div className={styles.relHeader}>
                <span className={styles.relPath}>{rel.name} (polymorphic)</span>
                <div className={styles.relActions}>
                  {isEditingPoly ? (
                    <>
                      <Tooltip side="left" content="Cancel">
                        <IconButton
                          icon="x"
                          size="sm"
                          variant="ghost"
                          label="Cancel editing targets"
                          disabled={polySaveBusy}
                          onClick={() => setEditingPolyName(null)}
                        />
                      </Tooltip>
                      <Tooltip
                        side="left"
                        content={
                          polyDraftTargets.length === 0
                            ? 'Select at least one target table'
                            : 'Save targets'
                        }
                      >
                        <IconButton
                          icon="check"
                          size="sm"
                          variant="default"
                          label="Save targets"
                          disabled={polySaveBusy || polyDraftTargets.length === 0}
                          onClick={() => void handleSavePolymorphicTargets(rel.name)}
                        />
                      </Tooltip>
                    </>
                  ) : (
                    <>
                      <Tooltip
                        side="left"
                        content={
                          editable
                            ? 'Edit targets'
                            : table.isView
                              ? 'Read-only view — targets cannot be edited'
                              : 'Built-in system table — targets cannot be edited'
                        }
                      >
                        <IconButton
                          icon="edit-2"
                          size="sm"
                          variant="ghost"
                          label={`Edit targets for ${rel.name}`}
                          disabled={!editable || polySaveBusy}
                          onClick={() => handleStartEditPolymorphic(rel)}
                        />
                      </Tooltip>
                      <Tooltip
                        side="left"
                        content={
                          editable
                            ? `Delete polymorphic relation ${rel.name}`
                            : table.isView
                              ? 'Read-only view — relationships cannot be deleted'
                              : 'Built-in system table — relationships cannot be deleted'
                        }
                      >
                        <IconButton
                          icon="trash-2"
                          size="sm"
                          variant="ghost"
                          label={`Delete polymorphic relation ${rel.name}`}
                          disabled={!editable}
                          onClick={() =>
                            setPendingRelDelete({
                              constraintOrRelName: rel.name,
                              displayLabel: `${rel.name} (${rel.typeColumn}, ${rel.keyColumn})`,
                              columnLabel: `${rel.typeColumn}, ${rel.keyColumn}`,
                              dropColumn: false,
                              needsForceConfirm: false,
                              conflictMessage: null,
                            })
                          }
                        />
                      </Tooltip>
                    </>
                  )}
                </div>
              </div>
              <p className={styles.relSubtle}>
                {rel.typeColumn} + {rel.keyColumn}
              </p>

              {isEditingPoly ? (
                <div className={styles.polyEditor}>
                  <div className={styles.polyCheckboxes}>
                    {candidateTargets.map((targetName) => (
                      <Checkbox
                        key={targetName}
                        checked={polyDraftTargets.includes(targetName)}
                        disabled={polySaveBusy}
                        label={targetName}
                        onChange={(checked) =>
                          handleTogglePolyTarget(targetName, checked)
                        }
                      />
                    ))}
                  </div>
                  {polyDraftTargets.length === 0 ? (
                    <p className={styles.polyErrorText}>
                      Select at least one allowed target table.
                    </p>
                  ) : null}
                </div>
              ) : (
                <div className={styles.tagsRow}>
                  {rel.allowedTables.map((target) => (
                    <Chip key={target} small label={`→ ${target}`} tone="info" outlined />
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {manyToManyRelations.map((rel) => (
          <div key={rel.name} className={styles.relCard}>
            <div className={styles.relHeader}>
              <span className={styles.relPath}>
                {rel.name} → {rel.targetTable}
              </span>
              <div className={styles.relActions}>
                <Chip small label="M2M" tone="primary" outlined />
                <Tooltip
                  side="left"
                  content={`Managed via ${rel.junctionTable} — delete its FK there to unlink`}
                >
                  <IconButton
                    icon="trash-2"
                    size="sm"
                    variant="ghost"
                    disabled
                    label={`Managed via ${rel.junctionTable}`}
                  />
                </Tooltip>
              </div>
            </div>
            <p className={styles.relSubtle}>via {rel.junctionTable}</p>
          </div>
        ))}
      </section>

      {/* 3. Schema Warnings */}
      <section className={styles.section}>
        <h4 className={styles.sectionTitle}>
          <Icon name="alert-triangle" size={13} />
          <span>Schema Warnings ({tableWarnings.length})</span>
        </h4>
        {tableWarnings.length === 0 ? (
          <p className={styles.emptyText}>
            No missing foreign-key index warnings on this table.
          </p>
        ) : (
          tableWarnings.map((warning) => (
            <Notice
              key={`${warning.table}-${warning.columns.join(',')}-${warning.referencedTable}`}
              type="warning"
              title={warning.code}
            >
              <p className={styles.noticeText}>{warning.message}</p>
            </Notice>
          ))
        )}
      </section>

      {/* 4. Danger Zone (User tables only) */}
      {isUserTable ? (
        <section className={styles.dangerZone}>
          <h4 className={styles.dangerTitle}>Danger Zone</h4>
          <p className={styles.dangerDesc}>
            Dropping this table permanently deletes its Postgres table definition and
            rows.
          </p>
          <div>
            <Button
              kind="danger"
              outlined
              small
              onClick={() => setConfirmDropTableOpen(true)}
            >
              <span className={styles.btnInline}>
                <Icon name="trash-2" size={13} />
                <span>Drop table</span>
              </span>
            </Button>
          </div>
        </section>
      ) : null}

      {/* Relationship Delete Dialog (supports dropColumn checkbox + 409 confirmDelete) */}
      <Dialog
        open={pendingRelDelete !== null}
        onOpenChange={
          relDeleteBusy
            ? undefined
            : (open) => {
                if (!open) {
                  setPendingRelDelete(null);
                }
              }
        }
        preventClose={relDeleteBusy}
        portal
        maxWidth="440px"
        title="Delete Relationship"
        actions={
          <>
            <Button
              kind="info"
              outlined
              disabled={relDeleteBusy}
              onClick={() => setPendingRelDelete(null)}
            >
              Cancel
            </Button>
            <Button
              kind="danger"
              disabled={relDeleteBusy}
              onClick={() => void handleConfirmRelationshipDelete()}
            >
              {relDeleteBusy
                ? 'Deleting…'
                : pendingRelDelete?.needsForceConfirm
                  ? 'Confirm & Delete'
                  : 'Delete Relationship'}
            </Button>
          </>
        }
      >
        {pendingRelDelete ? (
          <div className={styles.dialogBody}>
            <p className={styles.dialogDesc}>
              Remove relationship <strong>{pendingRelDelete.displayLabel}</strong> from{' '}
              <strong>{table.name}</strong>?
            </p>
            <div className={styles.checkboxBox}>
              <Checkbox
                checked={pendingRelDelete.dropColumn}
                disabled={relDeleteBusy}
                label={`Also drop column(s): ${pendingRelDelete.columnLabel}`}
                onChange={(checked) =>
                  setPendingRelDelete((prev) =>
                    prev
                      ? {
                          ...prev,
                          dropColumn: checked,
                          needsForceConfirm: false,
                          conflictMessage: null,
                        }
                      : null,
                  )
                }
              />
            </div>
            {pendingRelDelete.conflictMessage ? (
              <Notice type="warning" title="Non-empty table confirmation required">
                <p className={styles.noticeText}>{pendingRelDelete.conflictMessage}</p>
              </Notice>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      {/* Table Drop ConfirmDialog */}
      <ConfirmDialog
        open={confirmDropTableOpen}
        onOpenChange={setConfirmDropTableOpen}
        variant="destructive"
        title={`Drop table "${table.name}"?`}
        description={`Permanently drop "${table.name}" with CASCADE and delete all of its rows? This action cannot be undone.`}
        confirmLabel="Drop Table"
        onConfirm={handleConfirmTableDrop}
      />
    </div>
  );
}
