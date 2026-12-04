import { DataTable, type DataColumn } from "../displays/DataTable";
import {
  CollectionControls,
  type CollectionFilterControl,
  type CollectionSortControl,
} from "../inputs/CollectionControls";
import { Pagination } from "../inputs/Pagination";
import { Button } from "../primitives/Button";
import { Icon } from "../primitives/Icon";
import styles from "./CollectionTableWidget.module.css";

export type CollectionTableState = "ready" | "loading" | "empty" | "error";

export interface CollectionTableWidgetProps<T extends Record<string, unknown>> {
  title: string;
  subtitle?: string;
  columns: DataColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  state?: CollectionTableState;
  searchValue: string;
  onSearchChange: (value: string) => void;
  onSearchSubmit?: () => void;
  searchPlaceholder?: string;
  filter?: CollectionFilterControl;
  sort?: CollectionSortControl;
  currentPage?: number;
  totalPages?: number;
  onPageChange?: (page: number) => void;
  emptyTitle?: string;
  emptyBody?: string;
  onRetry?: () => void;
}

export function CollectionTableWidget<T extends Record<string, unknown>>({
  title,
  subtitle,
  columns,
  rows,
  rowKey,
  state = "ready",
  searchValue,
  onSearchChange,
  onSearchSubmit,
  searchPlaceholder = "Search this table…",
  filter,
  sort,
  currentPage,
  totalPages,
  onPageChange,
  emptyTitle = "No results",
  emptyBody = "Try changing your search or filters.",
  onRetry,
}: CollectionTableWidgetProps<T>) {
  const showPagination =
    state === "ready" &&
    currentPage != null &&
    totalPages != null &&
    totalPages > 1;

  return (
    <section className={styles.root}>
      <div className={styles.header}>
        <div className={styles.heading}>
          <h2 className={styles.title}>{title}</h2>
          {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
        </div>
        <div className={styles.filter}>
          <CollectionControls
            search={{
              value: searchValue,
              onChange: onSearchChange,
              onSubmit: onSearchSubmit,
              placeholder: searchPlaceholder,
            }}
            filter={filter}
            sort={sort}
          />
        </div>
      </div>

      <div className={styles.body}>
        {state === "ready" ? (
          <DataTable
            columns={columns.map((column) => ({
              ...column,
              sortable: false,
            }))}
            rows={rows}
            rowKey={rowKey}
          />
        ) : state === "loading" ? (
          <div className={styles.state} aria-live="polite">
            <Icon name="loader" size={22} color="var(--fg-subdued)" />
            <span className={styles.stateTitle}>Loading results…</span>
          </div>
        ) : state === "error" ? (
          <div className={styles.state} role="alert">
            <Icon name="warning" size={22} color="var(--semantic-danger)" />
            <span className={styles.stateTitle}>Could not load results</span>
            <span className={styles.stateBody}>Your search and filters are still saved.</span>
            {onRetry ? <Button small secondary onClick={onRetry}>Retry</Button> : null}
          </div>
        ) : (
          <div className={styles.state}>
            <Icon name="filter" size={22} color="var(--fg-subdued)" />
            <span className={styles.stateTitle}>{emptyTitle}</span>
            <span className={styles.stateBody}>{emptyBody}</span>
          </div>
        )}
      </div>

      {showPagination ? (
        <div className={styles.footer}>
          <Pagination
            currentPage={currentPage}
            totalPages={totalPages}
            onChange={onPageChange}
          />
        </div>
      ) : null}
    </section>
  );
}
