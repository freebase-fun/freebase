import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Icon } from "../primitives/Icon";
import { IconButton } from "../primitives/IconButton";
import { Popover } from "../primitives/Popover";
import {
  FilterBuilder,
  countFilterRules,
  isFilterTreeValid,
  type FilterFieldDefinition,
  type FilterGroupValue,
} from "./FilterBuilder";
import styles from "./CollectionControls.module.css";

export interface CollectionSearchControl {
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  placeholder?: string;
  label?: string;
  loading?: boolean;
}

export interface CollectionFilterControl {
  value: FilterGroupValue | null;
  fields: readonly FilterFieldDefinition[];
  onChange: (value: FilterGroupValue | null) => void;
  loading?: boolean;
  error?: string;
  maxDepth?: number;
}

export interface CollectionSortRule {
  fieldId: string;
  direction: "asc" | "desc";
}

export interface CollectionSortField {
  id: string;
  label: string;
  kind?: "alpha" | "numeric" | "date";
}

export interface CollectionSortControl {
  value: CollectionSortRule | null;
  fields: readonly CollectionSortField[];
  onChange: (value: CollectionSortRule | null) => void;
  label?: string;
}

export interface CollectionControlsProps {
  search?: CollectionSearchControl;
  filter?: CollectionFilterControl;
  sort?: CollectionSortControl;
  filterOpen?: boolean;
  onFilterOpenChange?: (open: boolean) => void;
  /** `inline` pushes content below down instead of floating over it. */
  panelPlacement?: "overlay" | "inline";
  /** Tighter corners for sidebar and panel toolbars. */
  compact?: boolean;
}

function emptyFilterRoot(): FilterGroupValue {
  return {
    kind: "group",
    id: "root",
    logic: "and",
    children: [],
  };
}

function cloneFilter(
  value: FilterGroupValue | null,
): FilterGroupValue {
  if (!value) return emptyFilterRoot();
  return {
    ...value,
    children: value.children.map((child) =>
      child.kind === "group"
        ? cloneFilter(child)
        : {
            ...child,
            value: Array.isArray(child.value)
              ? [...child.value]
              : typeof child.value === "object" && child.value !== null
                ? { ...child.value }
                : child.value,
          },
    ),
  };
}

function sortDirectionIcon(
  field: CollectionSortField | undefined,
  direction: "asc" | "desc",
): string {
  if (field?.kind === "alpha") {
    return direction === "asc" ? "sort-alpha-asc" : "sort-alpha-desc";
  }
  if (field?.kind === "numeric") {
    return direction === "asc" ? "sort-number-asc" : "sort-number-desc";
  }
  return direction === "asc" ? "sort-asc" : "sort-desc";
}

export function CollectionControls({
  search,
  filter,
  sort,
  filterOpen: controlledFilterOpen,
  onFilterOpenChange,
  panelPlacement = "overlay",
  compact = false,
}: CollectionControlsProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const sortButtonRef = useRef<HTMLButtonElement>(null);
  const [internalFilterOpen, setInternalFilterOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const [filterDraft, setFilterDraft] = useState<FilterGroupValue>(() =>
    cloneFilter(filter?.value ?? null),
  );
  const filterOpen = controlledFilterOpen ?? internalFilterOpen;
  const activeFilterCount = useMemo(
    () => countFilterRules(filter?.value ?? null, filter?.fields),
    [filter?.fields, filter?.value],
  );
  const selectedSortField = sort?.fields.find(
    (field) => field.id === sort.value?.fieldId,
  );

  const setFilterOpen = (open: boolean) => {
    if (open) {
      setSortOpen(false);
    }
    if (controlledFilterOpen === undefined) setInternalFilterOpen(open);
    onFilterOpenChange?.(open);
    if (open) setFilterDraft(cloneFilter(filter?.value ?? null));
  };

  useEffect(() => {
    setFilterDraft(cloneFilter(filter?.value ?? null));
  }, [filter?.value]);

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    search?.onSubmit?.();
  };

  return (
    <div className={`${styles.root} ${compact ? styles.compact : ""}`}>
      <Popover
        open={sortOpen || filterOpen}
        onOpenChange={(open) => {
          if (open) return;
          setSortOpen(false);
          if (filterOpen) setFilterOpen(false);
        }}
        matchTriggerWidth
        maxHeight={panelPlacement === "inline" ? 4000 : 520}
        portal={false}
        panelClassName={
          panelPlacement === "inline"
            ? `${styles.dropdownPanel} ${styles.dropdownPanelInline}`
            : styles.dropdownPanel
        }
        role={sortOpen ? "menu" : undefined}
        ariaLabel={sortOpen ? "Sort options" : "Filters"}
        returnFocusRef={sortOpen ? sortButtonRef : filterButtonRef}
        trigger={
          <div
            className={`${styles.toolbar} ${
              !search ? styles.toolbarActionsOnly : ""
            }`}
            role="toolbar"
            aria-label="Collection controls"
          >
        {search ? (
          <form className={styles.search} onSubmit={submitSearch}>
            <Icon name="search" size={15} />
            <input
              ref={searchRef}
              type="search"
              value={search.value}
              placeholder={search.placeholder ?? "Search this view…"}
              aria-label={search.label ?? "Search"}
              onChange={(event) => search.onChange(event.target.value)}
            />
            {search.loading ? (
              <span className={styles.searchStatus} role="status" aria-label="Searching">
                <Icon name="loader" size={14} />
              </span>
            ) : null}
            {search.value ? (
              <IconButton
                icon="x"
                size="sm"
                variant="ghost"
                label="Clear search"
                onClick={() => {
                  search.onChange("");
                  searchRef.current?.focus();
                }}
              />
            ) : null}
          </form>
        ) : null}

        {filter ? (
          <button
            ref={filterButtonRef}
            type="button"
            className={`${styles.unitButton} ${filterOpen ? styles.active : ""}`}
            aria-label={
              activeFilterCount > 0
                ? `${activeFilterCount} active filters`
                : "Open filters"
            }
            aria-expanded={filterOpen}
            onClick={() => setFilterOpen(!filterOpen)}
          >
            <Icon name="filter" size={15} />
            {activeFilterCount > 0 && !filterOpen ? (
              <span className={styles.count}>{activeFilterCount}</span>
            ) : null}
          </button>
        ) : null}

        {sort && sort.fields.length > 0 ? (
          <button
            ref={sortButtonRef}
            type="button"
            className={`${styles.unitButton} ${sortOpen ? styles.active : ""}`}
            aria-label={
              sort.value
                ? `${sort.label ?? "Sort"}: ${selectedSortField?.label}, ${
                    sort.value.direction === "asc" ? "ascending" : "descending"
                  }`
                : `${sort.label ?? "Sort"}: none`
            }
            aria-expanded={sortOpen}
            onClick={() => {
              const nextOpen = !sortOpen;
              if (nextOpen) {
                setFilterOpen(false);
              }
              setSortOpen(nextOpen);
            }}
          >
            <Icon name="sort-none" size={15} />
            {sort.value && !sortOpen ? (
              <span className={styles.count}>1</span>
            ) : null}
          </button>
        ) : null}
          </div>
        }
      >

          {sort && sortOpen ? (
            <div className={styles.sortContent}>
              <span className={styles.menuLabel}>Sort by</span>
              {sort.fields.map((field) => {
                const isAscending =
                  sort.value?.fieldId === field.id &&
                  sort.value.direction === "asc";
                const isDescending =
                  sort.value?.fieldId === field.id &&
                  sort.value.direction === "desc";
                return (
                  <button
                    key={field.id}
                    type="button"
                    className={styles.sortRow}
                    aria-label={`${field.label}: ${
                      isAscending
                        ? "ascending"
                        : isDescending
                          ? "descending"
                          : "not sorted"
                    }`}
                    onClick={() =>
                      sort.onChange(
                        isAscending
                          ? { fieldId: field.id, direction: "desc" }
                          : isDescending
                            ? null
                            : { fieldId: field.id, direction: "asc" },
                      )
                    }
                  >
                    <span className={styles.sortLabel}>
                      <span>{field.label}</span>
                      {isAscending || isDescending ? (
                        <Icon
                          name={sortDirectionIcon(
                            field,
                            isAscending ? "asc" : "desc",
                          )}
                          size={16}
                        />
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}

          {filter && filterOpen ? (
            <>
              <FilterBuilder
                value={filterDraft}
                fields={filter.fields}
                onChange={(value) => {
                  setFilterDraft(value);
                  if (isFilterTreeValid(value, filter.fields)) {
                    filter.onChange(
                      value.children.length > 0 ? value : null,
                    );
                  }
                }}
                loading={filter.loading}
                error={filter.error}
                maxDepth={filter.maxDepth}
                onClearAll={() => {
                  setFilterDraft(emptyFilterRoot());
                  filter.onChange(null);
                }}
              />
            </>
          ) : null}
      </Popover>
    </div>
  );
}
