import { type ReactNode } from "react";
import { Checkbox } from "../primitives/Checkbox";
import { DropdownItem, DropdownMenu } from "../primitives/DropdownMenu";
import { Icon } from "../primitives/Icon";
import styles from "./DataTable.module.css";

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
  render?: (row: T, index: number) => ReactNode;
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
  stickyHeader?: boolean;
  bleed?: boolean;
  /** Show vertical borders between columns and cell focus highlights. */
  gridLines?: boolean;
  /** Row and cell padding density. */
  density?: "comfortable" | "compact";
  /** Column header text transform. */
  headerCase?: "uppercase" | "normal";
  /** Optional trailing Actions column with click propagation stopped. */
  rowActions?: (row: T, index: number) => ReactNode;
  rowActionsLabel?: string;
  rowActionsWidth?: string;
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
  stickyHeader = false,
  bleed = false,
  gridLines = false,
  density = "comfortable",
  headerCase = "uppercase",
  rowActions,
  rowActionsLabel = "Actions",
  rowActionsWidth = "112px",
  activeRowKey,
  onRowDoubleClick,
  rowClassName,
  emptyState,
}: DataTableProps<T>) {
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

  const hasRowActions = rowActions != null;
  const totalColSpan =
    columns.length + (selectable ? 1 : 0) + (hasRowActions ? 1 : 0);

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
            {hasRowActions ? (
              <th
                className={`${styles.th} ${styles.alignRight}`}
                style={{ width: rowActionsWidth }}
              >
                <div className={`${styles.thInner} ${styles.thInnerRight}`}>
                  <span className={styles.thLabel}>{rowActionsLabel}</span>
                </div>
              </th>
            ) : null}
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
                    const tdCls = [
                      styles.td,
                      getAlignClass(col.align),
                      col.cellClassName,
                    ]
                      .filter(Boolean)
                      .join(" ");
                    const colStyle =
                      col.minWidth || col.maxWidth
                        ? { minWidth: col.minWidth, maxWidth: col.maxWidth }
                        : undefined;
                    const rendered = col.render
                      ? col.render(row, i)
                      : String(row[col.key] ?? "");
                    const cellMenuNode = col.cellMenu?.(row, i);

                    return (
                      <td key={col.key} className={tdCls} style={colStyle}>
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
                  {hasRowActions ? (
                    <td
                      className={`${styles.td} ${styles.alignRight}`}
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                    >
                      <div className={styles.rowActionsWrap}>
                        {rowActions(row, i)}
                      </div>
                    </td>
                  ) : null}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
