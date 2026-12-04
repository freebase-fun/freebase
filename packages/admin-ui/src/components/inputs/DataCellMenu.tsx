import { InputBoolean } from '@ds/components/inputs/InputBoolean';
import { Button } from '@ds/components/primitives/Button';
import { Checkbox } from '@ds/components/primitives/Checkbox';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Dialog } from '@ds/components/primitives/Dialog';
import { Divider } from '@ds/components/primitives/Divider';
import { DropdownItem, DropdownMenu } from '@ds/components/primitives/DropdownMenu';
import { Icon } from '@ds/components/primitives/Icon';
import { Input } from '@ds/components/primitives/Input';
import { Select } from '@ds/components/primitives/Select';
import { Textarea } from '@ds/components/primitives/Textarea';
import { useState } from 'react';
import type { ManagedColumnMetadata, ManagedForeignKeyMetadata } from '../../api/types';
import {
  formatCellClipboardText,
  formatCellPrettyValue,
  formatScalarValue,
} from '../displays/DataCellValue';
import styles from './DataCellMenu.module.css';

export interface DataCellMenuProps {
  column: ManagedColumnMetadata;
  value: unknown;
  row: Record<string, unknown>;
  foreignKey?: ManagedForeignKeyMetadata;
  canEditCell: boolean;
  canEditRow: boolean;
  canDeleteRow: boolean;
  onSaveCellValue: (nextValue: unknown) => Promise<void>;
  onFilterByCell: (columnName: string, value: unknown) => void;
  onNavigateForeignKey?: (
    referencedTable: string,
    referencedColumn: string,
    value: unknown,
  ) => void;
  onEditRow: () => void;
  onDeleteRow: () => Promise<void>;
}

function isJsonColumn(column: ManagedColumnMetadata): boolean {
  return (
    column.udtName === 'jsonb' ||
    column.udtName === 'json' ||
    column.dataType === 'jsonb' ||
    column.dataType === 'json' ||
    column.jsonType === 'object' ||
    column.jsonType === 'array'
  );
}

function parseEditedCellValue(
  column: ManagedColumnMetadata,
  isNull: boolean,
  boolVal: boolean,
  textVal: string,
): unknown {
  if (isNull && column.nullable) {
    return null;
  }
  if (column.jsonType === 'boolean') {
    return boolVal;
  }
  if (isJsonColumn(column)) {
    const trimmed = textVal.trim();
    if (!trimmed) {
      throw new Error('JSON value cannot be empty.');
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return parsed;
    } catch {
      throw new Error('Must be valid JSON.');
    }
  }
  const udt = column.udtName.toLowerCase();
  if (
    udt === 'int2' ||
    udt === 'int4' ||
    (column.jsonType === 'integer' && !column.isLargeInteger)
  ) {
    const trimmed = textVal.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new Error('Must be a valid integer.');
    }
    return Number.parseInt(trimmed, 10);
  }
  if (udt === 'int8' || column.isLargeInteger) {
    const trimmed = textVal.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new Error('Must be a valid bigint integer.');
    }
    return trimmed;
  }
  if (
    udt === 'numeric' ||
    column.dataType === 'numeric' ||
    column.dataType === 'decimal'
  ) {
    const trimmed = textVal.trim();
    if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      throw new Error('Must be a valid numeric value.');
    }
    return trimmed;
  }
  if (column.jsonType === 'number') {
    const trimmed = textVal.trim();
    const num = Number(trimmed);
    if (!trimmed || Number.isNaN(num) || !Number.isFinite(num)) {
      throw new Error('Must be a valid number.');
    }
    return num;
  }
  return textVal;
}

export function DataCellMenu({
  column,
  value,
  row,
  foreignKey,
  canEditCell,
  canEditRow,
  canDeleteRow,
  onSaveCellValue,
  onFilterByCell,
  onNavigateForeignKey,
  onEditRow,
  onDeleteRow,
}: DataCellMenuProps) {
  const [viewOpen, setViewOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  const [draftNull, setDraftNull] = useState(false);
  const [draftBool, setDraftBool] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const openEditModal = () => {
    const currentlyNull = value === null || value === undefined;
    setDraftNull(currentlyNull && column.nullable);
    setDraftBool(typeof value === 'boolean' ? value : false);
    if (isJsonColumn(column)) {
      const emptyJson = column.jsonType === 'array' ? '[]' : '{}';
      setDraftText(currentlyNull ? emptyJson : JSON.stringify(value, null, 2));
    } else if (currentlyNull) {
      setDraftText(column.isEnum && column.enumValues?.[0] ? column.enumValues[0] : '');
    } else {
      setDraftText(formatScalarValue(value));
    }
    setEditError(null);
    setEditOpen(true);
  };

  const handleSaveEdit = async () => {
    if (saving) {
      return;
    }
    setEditError(null);
    let parsed: unknown;
    try {
      parsed = parseEditedCellValue(column, draftNull, draftBool, draftText);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Invalid value');
      return;
    }

    setSaving(true);
    try {
      await onSaveCellValue(parsed);
      setEditOpen(false);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Failed to update cell');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyCell = async () => {
    const text = formatCellClipboardText(value);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard write may fail if permission is denied or context is insecure.
    }
  };

  const handleCopyRow = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(row, null, 2));
    } catch {
      // Clipboard write may fail if permission is denied or context is insecure.
    }
  };

  const isObjectOrArrayColumn =
    isJsonColumn(column) || column.dataType === 'ARRAY' || column.udtName.startsWith('_');
  const canFilterByCell =
    !(value !== null && typeof value === 'object') &&
    (!isObjectOrArrayColumn || value === null || value === undefined);

  const canJumpFk =
    foreignKey !== undefined &&
    value !== null &&
    value !== undefined &&
    onNavigateForeignKey !== undefined;

  return (
    <>
      <div className={styles.menuWrap}>
        <DropdownMenu
          trigger={
            <span className={styles.triggerBtn} title={`Actions for ${column.name}`}>
              <Icon name="more-horizontal" size={14} />
            </span>
          }
        >
          <DropdownItem onClick={() => setViewOpen(true)}>
            <Icon name="eye" size={14} />
            <span>View {column.name}</span>
          </DropdownItem>
          <DropdownItem
            onClick={() => {
              void handleCopyCell();
            }}
          >
            <Icon name="copy" size={14} />
            <span>Copy {column.name}</span>
          </DropdownItem>
          {canEditCell ? (
            <DropdownItem onClick={openEditModal}>
              <Icon name="edit-2" size={14} />
              <span>Edit {column.name}</span>
            </DropdownItem>
          ) : null}
          {canFilterByCell ? (
            <DropdownItem onClick={() => onFilterByCell(column.name, value)}>
              <Icon name="filter" size={14} />
              <span>
                {value === null || value === undefined
                  ? `Filter by ${column.name} (is unset)`
                  : `Filter by ${column.name}`}
              </span>
            </DropdownItem>
          ) : null}
          {canJumpFk ? (
            <DropdownItem
              onClick={() =>
                onNavigateForeignKey(
                  foreignKey.referencedTable,
                  foreignKey.referencedColumns[0] ?? 'id',
                  value,
                )
              }
            >
              <Icon name="link-2" size={14} />
              <span>Go to {foreignKey.referencedTable} →</span>
            </DropdownItem>
          ) : null}

          <div className={styles.dividerWrap}>
            <Divider />
          </div>

          {canEditRow ? (
            <DropdownItem onClick={onEditRow}>
              <Icon name="pencil" size={14} />
              <span>Edit row</span>
            </DropdownItem>
          ) : null}
          <DropdownItem
            onClick={() => {
              void handleCopyRow();
            }}
          >
            <Icon name="code" size={14} />
            <span>Copy row JSON</span>
          </DropdownItem>
          {canDeleteRow ? (
            <DropdownItem danger onClick={() => setDeleteConfirmOpen(true)}>
              <Icon name="trash-2" size={14} />
              <span>Delete row</span>
            </DropdownItem>
          ) : null}
        </DropdownMenu>
      </div>

      {viewOpen ? (
        <Dialog
          open
          portal
          onOpenChange={setViewOpen}
          title={column.name}
          maxWidth="560px"
          actions={
            <>
              <Button
                kind="info"
                outlined
                small
                onClick={() => {
                  void handleCopyCell();
                }}
              >
                Copy value
              </Button>
              <Button kind="primary" small onClick={() => setViewOpen(false)}>
                Close
              </Button>
            </>
          }
        >
          <div className={styles.dialogMeta}>
            <span className={styles.typeTag}>{column.type}</span>
            {value === null || value === undefined ? (
              <span className={styles.nullTag}>null (unset)</span>
            ) : null}
          </div>
          <pre className={styles.viewerPre}>{formatCellPrettyValue(value)}</pre>
        </Dialog>
      ) : null}

      {editOpen ? (
        <Dialog
          open
          portal
          preventClose={saving}
          onOpenChange={(next) => {
            if (!saving) {
              setEditOpen(next);
            }
          }}
          title={`Edit ${column.name}`}
          maxWidth="440px"
          actions={
            <>
              <Button
                kind="info"
                outlined
                small
                disabled={saving}
                onClick={() => setEditOpen(false)}
              >
                Cancel
              </Button>
              <Button
                kind="primary"
                small
                disabled={saving}
                onClick={() => void handleSaveEdit()}
              >
                {saving ? 'Saving…' : 'Save'}
              </Button>
            </>
          }
        >
          <div className={styles.editBody}>
            <div className={styles.dialogMeta}>
              <span className={styles.typeTag}>{column.type}</span>
              {column.nullable ? (
                <Checkbox
                  checked={draftNull}
                  label="Set to null (unset)"
                  onChange={setDraftNull}
                  disabled={saving}
                />
              ) : null}
            </div>

            {!draftNull ? (
              column.jsonType === 'boolean' ? (
                <InputBoolean
                  checked={draftBool}
                  label={draftBool ? 'true' : 'false'}
                  disabled={saving}
                  onChange={setDraftBool}
                />
              ) : column.isEnum && column.enumValues && column.enumValues.length > 0 ? (
                <Select
                  value={draftText}
                  options={column.enumValues.map((val) => ({ label: val, value: val }))}
                  onChange={setDraftText}
                  ariaLabel={column.name}
                />
              ) : isJsonColumn(column) ? (
                <Textarea
                  rows={6}
                  value={draftText}
                  aria-label={column.name}
                  disabled={saving}
                  onChange={(e) => setDraftText(e.target.value)}
                />
              ) : (
                <Input
                  value={draftText}
                  disabled={saving}
                  aria-label={column.name}
                  onChange={(e) => setDraftText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSaveEdit();
                    }
                  }}
                />
              )
            ) : (
              <p className={styles.nullNotice}>
                Saving will set <code>{column.name}</code> to <code>null</code>.
              </p>
            )}

            {editError ? <p className={styles.errorText}>{editError}</p> : null}
          </div>
        </Dialog>
      ) : null}

      {deleteConfirmOpen ? (
        <ConfirmDialog
          open={deleteConfirmOpen}
          onOpenChange={setDeleteConfirmOpen}
          title="Delete row?"
          description="This record will be permanently deleted from the database."
          confirmLabel="Delete row"
          variant="destructive"
          onConfirm={onDeleteRow}
        />
      ) : null}
    </>
  );
}
