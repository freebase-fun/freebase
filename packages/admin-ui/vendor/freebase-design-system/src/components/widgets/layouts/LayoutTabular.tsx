import { type ReactNode, useMemo, useState } from "react";
import { DataTable, type DataColumn } from "../../displays/DataTable";
import {
  CollectionControls,
  type CollectionFilterControl,
  type CollectionSearchControl,
  type CollectionSortControl,
  type CollectionSortRule,
} from "../../inputs/CollectionControls";
import styles from "./LayoutTabular.module.css";

export interface LayoutTabularProps<T = Record<string, unknown>> {
  columns: DataColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  selectable?: boolean;
  searchable?: boolean;
  sortable?: boolean;
  searchPlaceholder?: string;
  search?: CollectionSearchControl;
  filter?: CollectionFilterControl;
  sort?: CollectionSortControl;
  onRowClick?: (row: T) => void;
  toolbar?: ReactNode;
  footer?: ReactNode;
}

export function LayoutTabular<T extends Record<string, unknown>>({
  columns,
  rows,
  rowKey,
  selectable = false,
  searchable = true,
  sortable = true,
  searchPlaceholder = "Search...",
  search,
  filter,
  sort,
  onRowClick,
  toolbar,
  footer,
}: LayoutTabularProps<T>) {
  const [query, setQuery] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [internalSort, setInternalSort] =
    useState<CollectionSortRule | null>(null);
  const sortFields = useMemo(
    () =>
      columns
        .filter((column) => column.sortable)
        .map((column) => ({
          id: column.key,
          label: column.label,
          kind: "alpha" as const,
        })),
    [columns],
  );
  const searchControl =
    search ??
    (searchable
      ? {
          value: query,
          onChange: setQuery,
          placeholder: searchPlaceholder,
        }
      : undefined);
  const sortControl =
    sort ??
    (sortable && sortFields.length > 0
      ? {
          value: internalSort,
          fields: sortFields,
          onChange: setInternalSort,
          label: "Sort table",
        }
      : undefined);

  const filtered = !search && query
    ? rows.filter((row) =>
        Object.values(row).some((v) =>
          String(v).toLowerCase().includes(query.toLowerCase()),
        ),
      )
    : rows;

  const sorted = !sort && internalSort
    ? [...filtered].sort((a, b) => {
        const av = String(a[internalSort.fieldId] ?? "");
        const bv = String(b[internalSort.fieldId] ?? "");
        const cmp = av.localeCompare(bv);
        return internalSort.direction === "asc" ? cmp : -cmp;
      })
    : filtered;
  const displayColumns = columns.map((column) => ({
    ...column,
    sortable: false,
  }));

  return (
    <div className={styles.root}>
      {(searchControl || filter || sortControl || toolbar) && (
        <div className={styles.toolbar}>
          {searchControl || filter || sortControl ? (
            <CollectionControls
              search={searchControl}
              filter={filter}
              sort={sortControl}
            />
          ) : null}
          {toolbar}
        </div>
      )}

      <DataTable
        columns={displayColumns}
        rows={sorted}
        rowKey={rowKey}
        selectable={selectable}
        selectedKeys={selectedKeys}
        onSelectChange={setSelectedKeys}
        onRowClick={onRowClick}
      />

      {footer && <div className={styles.footer}>{footer}</div>}
    </div>
  );
}
