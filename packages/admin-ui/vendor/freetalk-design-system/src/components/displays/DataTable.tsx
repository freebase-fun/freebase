import { type ReactNode } from "react";
import { Checkbox } from "../primitives/Checkbox";
import { DropdownItem, DropdownMenu } from "../primitives/DropdownMenu";
import { Icon } from "../primitives/Icon";
import { IconButton } from "../primitives/IconButton";
import styles from "./DataTable.module.css";

export interface DataColumn<T = Record<string, unknown>> {
  key: string;
  label: string;
  width?: string;
  sortable?: boolean;
  render?: (row: T, index: number) => ReactNode;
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
}: DataTableProps<T>) {
  const allSelected = rows.length > 0 && selectedKeys?.size === rows.length;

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

  return (
    <div className={styles.wrap}>
      <table className={styles.table}>
        <thead>
          <tr className={styles.headerRow}>
            {selectable && (
              <th className={`${styles.th} ${styles.checkCol}`}>
                <Checkbox checked={allSelected} onChange={toggleAll} />
              </th>
            )}
            {columns.map((col) => (
              <th
                key={col.key}
                className={`${styles.th} ${col.sortable ? styles.sortable : ""}`}
                style={col.width ? { width: col.width } : undefined}
                onClick={col.sortable && onSort && !onSortChange ? () => onSort(col.key) : undefined}
              >
                {col.sortable && onSortChange ? (
                  <DropdownMenu
                    trigger={
                      <span className={styles.thLabel}>
                        {col.label}
                        {sortColumn === col.key ? (
                          <Icon name={sortDirection === "asc" ? "sort-asc" : "sort-desc"} size={14} />
                        ) : null}
                      </span>
                    }
                  >
                    <DropdownItem onClick={() => onSortChange(col.key, "asc")}>
                      <span className={styles.thLabel}>
                        Sort ascending
                        {sortColumn === col.key && sortDirection === "asc" ? <Icon name="check" size={14} /> : null}
                      </span>
                    </DropdownItem>
                    <DropdownItem onClick={() => onSortChange(col.key, "desc")}>
                      <span className={styles.thLabel}>
                        Sort descending
                        {sortColumn === col.key && sortDirection === "desc" ? <Icon name="check" size={14} /> : null}
                      </span>
                    </DropdownItem>
                  </DropdownMenu>
                ) : (
                  <span className={styles.thLabel}>
                    {col.label}
                    {col.sortable && sortColumn === col.key && (
                      <IconButton
                        icon={sortDirection === "asc" ? "sort-asc" : "sort-desc"}
                        size="sm"
                        variant="ghost"
                        label={`Sort ${sortDirection}`}
                      />
                    )}
                  </span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const key = rowKey(row);
            const selected = selectedKeys?.has(key) ?? false;
            return (
              <tr
                key={key}
                className={`${styles.row} ${selected ? styles.rowSelected : ""}`}
                onClick={() => onRowClick?.(row)}
              >
                {selectable && (
                  <td className={`${styles.td} ${styles.checkCol}`}>
                    <Checkbox
                      checked={selected}
                      onChange={() => toggleRow(key)}
                    />
                  </td>
                )}
                {columns.map((col) => (
                  <td key={col.key} className={styles.td}>
                    {col.render
                      ? col.render(row, i)
                      : String(row[col.key] ?? "")}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
