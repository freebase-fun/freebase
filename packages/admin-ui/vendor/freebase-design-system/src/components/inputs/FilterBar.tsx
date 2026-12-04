import { type ReactNode, useEffect, useRef, useState } from "react";
import { Icon } from "../primitives/Icon";
import styles from "./FilterBar.module.css";

export interface FilterBarProps {
  searchValue: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder?: string;
  onSearchSubmit?: () => boolean | Promise<boolean>;
  filterCount?: number;
  filterContent?: ReactNode;
  filterOpen?: boolean;
  onFilterOpenChange?: (open: boolean) => void;
}

export function FilterBar({
  searchValue,
  onSearchChange,
  searchPlaceholder = "Search…",
  onSearchSubmit,
  filterCount = 0,
  filterContent,
  filterOpen: controlledOpen,
  onFilterOpenChange,
}: FilterBarProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const filterOpen = controlledOpen ?? internalOpen;

  const setFilterOpen = (open: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(open);
    onFilterOpenChange?.(open);
  };

  useEffect(() => {
    if (!filterOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setFilterOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [filterOpen]);

  return (
    <div ref={rootRef} className={styles.root}>
      <div className={styles.control}>
        <span className={styles.searchIcon} aria-hidden>
          <Icon name="search" size={14} />
        </span>
        <input
          type="search"
          className={styles.input}
          value={searchValue}
          placeholder={searchPlaceholder}
          aria-label={searchPlaceholder}
          onChange={(event) => onSearchChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !onSearchSubmit) return;
            event.preventDefault();
            void onSearchSubmit();
          }}
        />
        {searchValue ? (
          <button
            type="button"
            className={styles.clear}
            aria-label="Clear search"
            onClick={() => onSearchChange("")}
          >
            <Icon name="x" size={13} />
          </button>
        ) : null}
        {filterContent != null ? (
          <button
            type="button"
            className={`${styles.filter} ${filterOpen ? styles.filterActive : ""}`}
            aria-label={filterCount > 0 ? `${filterCount} active filters` : "Open filters"}
            aria-expanded={filterOpen}
            onClick={() => setFilterOpen(!filterOpen)}
          >
            <Icon name="filter" size={14} />
            {filterCount > 0 && !filterOpen ? (
              <span className={styles.count}>{filterCount}</span>
            ) : null}
          </button>
        ) : null}
      </div>
      {filterOpen && filterContent ? (
        <div className={styles.panel}>{filterContent}</div>
      ) : null}
    </div>
  );
}
