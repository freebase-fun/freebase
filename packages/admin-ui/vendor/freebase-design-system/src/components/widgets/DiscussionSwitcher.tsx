import { type ReactNode, useMemo, useState } from "react";
import {
  CollectionControls,
  type CollectionFilterControl,
  type CollectionSortControl,
} from "../inputs/CollectionControls";
import { FilterBar } from "../inputs/FilterBar";
import { Icon } from "../primitives/Icon";
import type { SidebarRow } from "./ModuleSidebar";
import styles from "./DiscussionSwitcher.module.css";

export interface DiscussionNavigationModel {
  title: string;
  tabs: { id: string; label: string }[];
  activeTab: string;
  onTabChange: (id: string) => void;
  searchValue: string;
  searchPlaceholder: string;
  onSearchChange: (val: string) => void;
  onSearchSubmit?: () => boolean | Promise<boolean>;
  filter?: CollectionFilterControl;
  sort?: CollectionSortControl;
  /** @deprecated Use `filter`. */
  filterCount?: number;
  /** @deprecated Use `filter`. */
  filterContent?: ReactNode;
  rows: SidebarRow[];
  footer?: ReactNode;
}

export interface DiscussionSwitcherProps {
  navigation?: DiscussionNavigationModel;
  activeId?: string | null;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  defaultExpandedIds?: string[];
}

function findActiveRow(rows: SidebarRow[]): SidebarRow | undefined {
  for (const row of rows) {
    if (row.active) return row;
    if (row.children) {
      const child = findActiveRow(row.children);
      if (child) return child;
    }
  }
  return undefined;
}

function findRowById(rows: SidebarRow[], id: string): SidebarRow | undefined {
  for (const row of rows) {
    if (row.id === id) return row;
    if (row.children) {
      const child = findRowById(row.children, id);
      if (child) return child;
    }
  }
  return undefined;
}

interface MenuRowProps {
  row: SidebarRow;
  depth?: number;
  expanded: Set<string>;
  onToggle: (id: string) => void;
  onSelect: (row: SidebarRow) => void;
}

function MenuRow({ row, depth = 0, expanded, onToggle, onSelect }: MenuRowProps) {
  const hasChildren = !!row.children?.length;
  const isExpanded = expanded.has(row.id);

  return (
    <div className={styles.rowGroup}>
      <div
        className={styles.rowShell}
        style={depth ? { paddingLeft: `${depth * 18}px` } : undefined}
      >
        {hasChildren ? (
          <button
            type="button"
            className={`${styles.rowChevron}${isExpanded ? ` ${styles.rowChevronOpen}` : ""}`}
            aria-expanded={isExpanded}
            aria-label={isExpanded ? `Collapse ${row.label}` : `Expand ${row.label}`}
            onClick={() => onToggle(row.id)}
          >
            <Icon name="chevron-right" size={13} />
          </button>
        ) : (
          <span className={styles.rowChevronSpacer} />
        )}

        <button
          type="button"
          className={`${styles.row} ${row.active ? styles.rowActive : ""}`}
          onClick={() => onSelect(row)}
        >
          {row.icon}
          <span className={styles.rowName}>{row.label}</span>
          {row.badge != null && <span className={styles.badge}>{row.badge}</span>}
        </button>
      </div>

      {hasChildren && isExpanded && (
        <div className={styles.childRows}>
          {row.children?.map((child) => (
            <MenuRow
              key={child.id}
              row={child}
              depth={depth + 1}
              expanded={expanded}
              onToggle={onToggle}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
}

const DEFAULT_NAVIGATION: DiscussionNavigationModel = {
  title: "Discussions",
  tabs: [],
  activeTab: "",
  onTabChange: () => {},
  searchValue: "",
  searchPlaceholder: "Search discussions…",
  onSearchChange: () => {},
  rows: [],
};

export function DiscussionSwitcher({
  navigation = DEFAULT_NAVIGATION,
  activeId,
  open,
  defaultOpen = false,
  onOpenChange,
  defaultExpandedIds = [],
}: DiscussionSwitcherProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(defaultExpandedIds),
  );
  const isOpen = open ?? internalOpen;
  const activeRow = useMemo(
    () =>
      (activeId ? findRowById(navigation.rows, activeId) : undefined) ??
      findActiveRow(navigation.rows),
    [activeId, navigation.rows],
  );
  const triggerLabel = activeRow?.label ?? navigation.title;

  const setOpen = (next: boolean) => {
    if (open === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };

  const toggleExpanded = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectRow = (row: SidebarRow) => {
    setOpen(false);
    row.onClick?.();
  };

  return (
    <div className={styles.root}>
      <button
        type="button"
        className={styles.trigger}
        onClick={() => setOpen(!isOpen)}
        aria-expanded={isOpen}
      >
        {activeRow?.icon}
        <span className={styles.triggerLabel}>{triggerLabel}</span>
        <span className={styles.chevron}>
          <Icon name="chevron-down" size={14} />
        </span>
      </button>

      {isOpen && (
        <div className={styles.menu}>
          <div className={styles.tabs}>
            {navigation.tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={tab.id === navigation.activeTab ? styles.tabActive : styles.tab}
                onClick={() => navigation.onTabChange(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className={styles.filterBar}>
            {navigation.filterContent !== undefined ||
            navigation.filterCount !== undefined ? (
              <FilterBar
                searchValue={navigation.searchValue}
                searchPlaceholder={navigation.searchPlaceholder}
                onSearchChange={navigation.onSearchChange}
                onSearchSubmit={navigation.onSearchSubmit}
                filterCount={navigation.filterCount}
                filterContent={navigation.filterContent}
              />
            ) : (
              <CollectionControls
                search={{
                  value: navigation.searchValue,
                  placeholder: navigation.searchPlaceholder,
                  onChange: navigation.onSearchChange,
                  onSubmit: navigation.onSearchSubmit
                    ? () => {
                        void Promise.resolve(navigation.onSearchSubmit?.()).then(
                          (handled) => {
                            if (handled) setOpen(false);
                          },
                        );
                      }
                    : undefined,
                }}
                filter={navigation.filter}
                sort={navigation.sort}
                panelPlacement="inline"
              />
            )}
          </div>

          <div className={styles.rows}>
            {navigation.rows.map((row) => (
              <MenuRow
                key={row.id}
                row={row}
                expanded={expanded}
                onToggle={toggleExpanded}
                onSelect={handleSelectRow}
              />
            ))}
          </div>

          {navigation.footer && <div className={styles.footer}>{navigation.footer}</div>}
        </div>
      )}
    </div>
  );
}
