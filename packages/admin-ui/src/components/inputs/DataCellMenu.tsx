import { Button } from '@ds/components/primitives/Button';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Dialog } from '@ds/components/primitives/Dialog';
import { Divider } from '@ds/components/primitives/Divider';
import { DropdownItem, DropdownMenu } from '@ds/components/primitives/DropdownMenu';
import { Icon } from '@ds/components/primitives/Icon';
import { useState } from 'react';
import type { ManagedColumnMetadata, ManagedForeignKeyMetadata } from '../../api/types';
import {
  formatCellClipboardText,
  formatCellPrettyValue,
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
  onStartInlineEdit: () => void;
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

export function DataCellMenu({
  column,
  value,
  row,
  foreignKey,
  canEditCell,
  canEditRow,
  canDeleteRow,
  onStartInlineEdit,
  onFilterByCell,
  onNavigateForeignKey,
  onEditRow,
  onDeleteRow,
}: DataCellMenuProps) {
  const [viewOpen, setViewOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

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
            <DropdownItem onClick={onStartInlineEdit}>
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
