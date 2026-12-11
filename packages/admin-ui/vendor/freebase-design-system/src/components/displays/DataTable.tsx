import { useState, type ReactNode } from "react";
import { Checkbox } from "../primitives/Checkbox";
import { DropdownItem, DropdownMenu } from "../primitives/DropdownMenu";
import { Icon } from "../primitives/Icon";
import styles from "./DataTable.module.css";

export type DataTableDisplayMode = "styled" | "raw";

export interface DataCellEditContext<T = Record<string, unknown>> {
  row: T;
  index: number;
  value: unknown;
  commit: (nextValue: string) => Promise<void>;
  cancel: () => void;
}

export interface DataColumn<T = Record<string, unknown>> {
  key: string;
  label: string;
  width?: string;
  minWidth?: string;
  maxWidth?: string;
  sortable?: boolean;
  /** Optional pill badge in the column header (e.g. "PK", "FK"). */
  badge?: string;
  /** Optional muted monospace tag in the column header (e.g. "uuid", "text"). */
  meta?: string;
  /** Show a lock icon next to the column label. */
  locked?: boolean;
  /** Hover-revealed column dropdown items (rendered inside a DropdownMenu). */
  headerMenu?: () => ReactNode;
  /** Styled cell renderer (alias for renderStyled). */
  render?: (row: T, index: number) => ReactNode;
  /** Rich styled cell renderer (used when displayMode === "styled"). */
  renderStyled?: (row: T, index: number) => ReactNode;
  /** Raw literal cell renderer (used when displayMode === "raw"; defaults to monospace raw value). */
  renderRaw?: (row: T, index: number) => ReactNode;
  /** Allow double-clicking cells in this column to enter inline edit mode. */
  editable?: boolean | ((row: T) => boolean);
  /** Custom inline cell editor (defaults to built-in raw text input when editable). */
  renderEdit?: (ctx: DataCellEditContext<T>) => ReactNode;
  /** Called when the built-in raw inline editor commits a new value. */
  onCommitEdit?: (row: T, nextRawValue: string) => Promise<void> | void;
  /** Hover/focus-revealed action slot pinned to the right edge of each cell. */
  cellMenu?: (row: T, index: number) => ReactNode;
  headerRender?: () => ReactNode;
  headerClassName?: string;
  cellClassName?: string;
  align?: "left" | "center" | "right";
}

export interface DataTableProps<T = Record<string, unknown>> {
  columns: DataColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  selectable?: boolean;
  selectedKeys?: Set<string>;
  onSelectChange?: (keys: Set<string>) => void;
  sortColumn?: string;
  sortDirection?: "asc" | "desc";
  onSort?: (column: string) => void;
  onSortChange?: (column: string, direction: "asc" | "desc") => void;
  onRowClick?: (row: T) => void;
  /** Toggle cells between rich styled rendering and raw literal monospace values. */
  displayMode?: DataTableDisplayMode;
  stickyHeader?: boolean;
  bleed?: boolean;
  /** Show vertical borders between columns and cell focus highlights. */
  gridLines?: boolean;
  /** Row and cell padding density. */
  density?: "comfortable" | "compact";
  /** Column header text transform. */
  headerCase?: "uppercase" | "normal";
  activeRowKey?: string;
  onRowDoubleClick?: (row: T) => void;
  rowClassName?: (row: T) => string | undefined;
  emptyState?: ReactNode;
}

function getAlignClass(align?: "left" | "center" | "right"): string | undefined {
  if (align === "center") return styles.alignCenter;
  if (align === "right") return styles.alignRight;
  return undefined;
}

function formatRawValue(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Composable data grid with Styled/Raw cell modes and inline editing.
 * Never add a per-row Actions column — put selection-scoped IconButtons once in the ModuleWorkspace header (inert until rows are selected).
 */
export function DataTable<T extends Record<string, unknown>>({
  columns,
  rows,
  rowKey,
  selectable = false,
  selectedKeys,
  onSelectChange,
  sortColumn,
  sortDirection,
  onSort,
  onSortChange,
  onRowClick,
  displayMode = "styled",
  stickyHeader = true,
  bleed = true,
  gridLines = true,
  density = "compact",
  headerCase = "normal",
  activeRowKey,
  onRowDoubleClick,
  rowClassName,
  emptyState,
}: DataTableProps<T>) {
  const [editingCell, setEditingCell] = useState<{ rowId: string; colKey: string } | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editSaving, setEditSaving] = useState(false);

  const selectedCount = selectedKeys
    ? rows.reduce((count, row) => count + (selectedKeys.has(rowKey(row)) ? 1 : 0), 0)
    : 0;
  const allSelected = rows.length > 0 && selectedCount === rows.length;
  const someSelected = selectedCount > 0;
  const indeterminate = someSelected && !allSelected;

  const toggleAll = () => {
    if (!onSelectChange) return;
    if (allSelected) {
      onSelectChange(new Set());
    } else {
      onSelectChange(new Set(rows.map(rowKey)));
    }
  };

  const toggleRow = (key: string) => {
    if (!onSelectChange || !selectedKeys) return;
    const next = new Set(selectedKeys);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    onSelectChange(next);
  };

  const startCellEdit = (rowId: string, col: DataColumn<T>, row: T) => {
    const canEdit =
      typeof col.editable === "function" ? col.editable(row) : Boolean(col.editable);
    if (!canEdit || col.locked) return;
    const raw = row[col.key];
    setEditDraft(raw === null || raw === undefined ? "" : formatRawValue(raw));
    setEditingCell({ rowId, colKey: col.key });
  };

  const cancelCellEdit = () => {
    setEditingCell(null);
    setEditDraft("");
  };

  const commitCellEdit = async (col: DataColumn<T>, row: T, nextValue: string) => {
    if (editSaving) return;
    const prevRaw = row[col.key];
    const prevStr = prevRaw === null || prevRaw === undefined ? "" : formatRawValue(prevRaw);
    if (nextValue === prevStr) {
      cancelCellEdit();
      return;
    }
    if (!col.onCommitEdit) {
      cancelCellEdit();
      return;
    }
    setEditSaving(true);
    try {
      await col.onCommitEdit(row, nextValue);
      cancelCellEdit();
    } finally {
      setEditSaving(false);
    }
  };

  const wrapCls = [
    styles.wrap,
    bleed && styles.bleed,
    stickyHeader && styles.stickyHeader,
    gridLines && styles.gridLines,
    density === "compact" && styles.compact,
    headerCase === "normal" && styles.headerNormal,
  ]
    .filter(Boolean)
    .join(" ");

  const totalColSpan = columns.length + (selectable ? 1 : 0);

  return (
    <div className={wrapCls}>
      <table className={styles.table}>
        <thead>
          <tr className={styles.headerRow}>
            {selectable && (
              <th className={`${styles.th} ${styles.checkCol}`}>
                <Checkbox
                  checked={allSelected}
                  indeterminate={indeterminate}
                  onChange={toggleAll}
                />
              </th>
            )}
            {columns.map((col) => {
              const isSorted = sortColumn === col.key;
              const menuContent = col.headerMenu?.();
              const thCls = [
                styles.th,
                col.sortable && styles.sortable,
                getAlignClass(col.align),
                col.headerClassName,
              ]
                .filter(Boolean)
                .join(" ");

              const colStyle =
                col.width || col.minWidth || col.maxWidth
                  ? {
                      width: col.width,
                      minWidth: col.minWidth,
                      maxWidth: col.maxWidth,
                    }
                  : undefined;

              const labelInner = col.headerRender ? (
                col.headerRender()
              ) : (
                <>
                  <span className={styles.colLabel}>{col.label}</span>
                  {col.locked ? (
                    <span
                      className={styles.colLockIcon}
                      title="Locked"
                      aria-label="Locked"
                    >
                      <Icon name="lock" size={11} />
                    </span>
                  ) : null}
                  {col.badge ? (
                    <span className={styles.colBadge}>{col.badge}</span>
                  ) : null}
                  {col.meta ? (
                    <span className={styles.colMeta}>{col.meta}</span>
                  ) : null}
                </>
              );

              return (
                <th key={col.key} className={thCls} style={colStyle}>
                  <div className={styles.thInner}>
                    {col.sortable && onSortChange ? (
                      <DropdownMenu
                        trigger={
                          <span className={styles.thLabel}>
                            {labelInner}
                            {isSorted ? (
                              <span className={styles.sortIndicator}>
                                {sortDirection === "asc" ? "↑" : "↓"}
                              </span>
                            ) : null}
                          </span>
                        }
                      >
                        <DropdownItem onClick={() => onSortChange(col.key, "asc")}>
                          <span className={styles.thLabel}>
                            Sort ascending
                            {isSorted && sortDirection === "asc" ? (
                              <Icon name="check" size={14} />
                            ) : null}
                          </span>
                        </DropdownItem>
                        <DropdownItem onClick={() => onSortChange(col.key, "desc")}>
                          <span className={styles.thLabel}>
                            Sort descending
                            {isSorted && sortDirection === "desc" ? (
                              <Icon name="check" size={14} />
                            ) : null}
                          </span>
                        </DropdownItem>
                      </DropdownMenu>
                    ) : col.sortable && onSort ? (
                      <button
                        type="button"
                        className={styles.thSortBtn}
                        onClick={() => onSort(col.key)}
                        title={`Sort by ${col.label}`}
                      >
                        {labelInner}
                        {isSorted ? (
                          <span className={styles.sortIndicator}>
                            {sortDirection === "asc" ? "↑" : "↓"}
                          </span>
                        ) : null}
                      </button>
                    ) : (
                      <span className={styles.thLabel}>{labelInner}</span>
                    )}

                    {menuContent ? (
                      <div
                        className={styles.colMenuWrap}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <DropdownMenu
                          trigger={
                            <span
                              className={styles.colMenuTrigger}
                              title={`Manage column ${col.label}`}
                            >
                              <Icon name="more-horizontal" size={13} />
                            </span>
                          }
                        >
                          {menuContent}
                        </DropdownMenu>
                      </div>
                    ) : null}
                  </div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && emptyState ? (
            <tr>
              <td colSpan={totalColSpan} className={styles.emptyCell}>
                {emptyState}
              </td>
            </tr>
          ) : (
            rows.map((row, i) => {
              const key = rowKey(row);
              const selected = selectedKeys?.has(key) ?? false;
              const active = activeRowKey !== undefined && key === activeRowKey;
              const trCls = [
                styles.row,
                onRowClick && styles.rowClickable,
                selected && styles.rowSelected,
                active && styles.rowActive,
                rowClassName?.(row),
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <tr
                  key={key}
                  className={trCls}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  onDoubleClick={onRowDoubleClick ? () => onRowDoubleClick(row) : undefined}
                >
                  {selectable && (
                    <td
                      className={`${styles.td} ${styles.checkCol}`}
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                    >
                      <Checkbox
                        checked={selected}
                        onChange={() => toggleRow(key)}
                      />
                    </td>
                  )}
                  {columns.map((col) => {
                    const isEditing =
                      editingCell?.rowId === key && editingCell.colKey === col.key;
                    const canEdit =
                      !col.locked &&
                      (typeof col.editable === "function"
                        ? col.editable(row)
                        : Boolean(col.editable));
                    const tdCls = [
                      styles.td,
                      getAlignClass(col.align),
                      col.cellClassName,
                      canEdit && styles.tdEditable,
                      isEditing && styles.tdEditing,
                    ]
                      .filter(Boolean)
                      .join(" ");
                    const colStyle =
                      col.minWidth || col.maxWidth
                        ? { minWidth: col.minWidth, maxWidth: col.maxWidth }
                        : undefined;

                    let rendered: ReactNode;
                    if (isEditing) {
                      if (col.renderEdit) {
                        rendered = col.renderEdit({
                          row,
                          index: i,
                          value: row[col.key],
                          commit: (nextVal) => commitCellEdit(col, row, nextVal),
                          cancel: cancelCellEdit,
                        });
                      } else {
                        rendered = (
                          <input
                            type="text"
                            autoFocus
                            className={styles.inlineEditInput}
                            value={editDraft}
                            disabled={editSaving}
                            onChange={(e) => setEditDraft(e.target.value)}
                            onBlur={() => {
                              void commitCellEdit(col, row, editDraft);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void commitCellEdit(col, row, editDraft);
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                cancelCellEdit();
                              }
                            }}
                          />
                        );
                      }
                    } else if (displayMode === "raw") {
                      rendered = col.renderRaw ? (
                        col.renderRaw(row, i)
                      ) : (
                        <span
                          className={
                            row[col.key] === null || row[col.key] === undefined
                              ? styles.rawNull
                              : styles.rawValue
                          }
                        >
                          {formatRawValue(row[col.key])}
                        </span>
                      );
                    } else {
                      const styledRenderer = col.renderStyled ?? col.render;
                      rendered = styledRenderer ? (
                        styledRenderer(row, i)
                      ) : (
                        <span className={styles.rawValue}>
                          {formatRawValue(row[col.key])}
                        </span>
                      );
                    }

                    const cellMenuNode = !isEditing ? col.cellMenu?.(row, i) : null;

                    return (
                      <td
                        key={col.key}
                        className={tdCls}
                        style={colStyle}
                        onClick={isEditing ? (e) => e.stopPropagation() : undefined}
                        onDoubleClick={
                          canEdit
                            ? (e) => {
                                e.stopPropagation();
                                startCellEdit(key, col, row);
                              }
                            : undefined
                        }
                      >
                        {cellMenuNode ? (
                          <div className={styles.cellContent}>
                            <div className={styles.cellValueArea}>{rendered}</div>
                            <div
                              className={styles.cellMenuSlot}
                              onClick={(e) => e.stopPropagation()}
                              onDoubleClick={(e) => e.stopPropagation()}
                            >
                              {cellMenuNode}
                            </div>
                          </div>
                        ) : (
                          rendered
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
