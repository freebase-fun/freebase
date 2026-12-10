import {
  type ReactNode,
  useState,
  useCallback,
  useEffect,
  useRef,
  useMemo,
  createContext,
  useContext,
} from "react";
import { Icon } from "../primitives/Icon";
import {
  CollectionControls,
  type CollectionFilterControl,
  type CollectionSortControl,
} from "../inputs/CollectionControls";
import styles from "./ModuleSidebar.module.css";

/* ── Contexts ─────────────────────────────────────────────── */

type DropZone = "before" | "nest" | "after";
type DropIndicator = { id: string; zone: DropZone } | null;

interface TreeCtx {
  expanded: Set<string>;
  toggle: (id: string) => void;
  draggable: boolean;
  activeDragId: string | null;
  dropIndicator: DropIndicator;
  onRowPointerDown?: (id: string, e: React.PointerEvent) => void;
  canRename: boolean;
  editingId: string | null;
  startEditing: (id: string) => void;
  commitEditing: (id: string, nextLabel: string) => void;
  cancelEditing: () => void;
}

const TreeContext = createContext<TreeCtx>({
  expanded: new Set(),
  toggle: () => {},
  draggable: false,
  activeDragId: null,
  dropIndicator: null,
  canRename: false,
  editingId: null,
  startEditing: () => {},
  commitEditing: () => {},
  cancelEditing: () => {},
});

/* ── Data shapes ─────────────────────────────────────────── */

export interface SidebarRow {
  id: string;
  label: string;
  icon?: ReactNode;
  badge?: number | string;
  active?: boolean;
  meta?: ReactNode;
  action?: ReactNode;
  children?: SidebarRow[];
  onClick?: () => void;
  onDoubleClick?: () => void;
  sortable?: boolean;
  canAcceptChildren?: boolean;
}

export interface ModuleSidebarProps {
  title: string;
  titleAccessory?: ReactNode;
  headerAction?: ReactNode;
  tabs?: { id: string; label: string }[];
  activeTab?: string;
  onTabChange?: (id: string) => void;
  searchPlaceholder?: string;
  searchValue?: string;
  onSearchChange?: (q: string) => void;
  onSearchSubmit?: () => boolean | Promise<boolean>;
  collectionFilter?: CollectionFilterControl;
  collectionSort?: CollectionSortControl;
  controls?: ReactNode;
  rows: SidebarRow[];
  footer?: ReactNode;
  emptyMessage?: string;
  persistKey?: string;
  /** Row ids expanded on first render when no persisted state exists. */
  defaultExpandedIds?: string[];
  onMoveNode?: (nodeId: string, newParentId: string | null, newIndex: number) => void;
  onRenameNode?: (nodeId: string, newLabel: string) => void;
}

/* ── Helpers ──────────────────────────────────────────────── */

const STORAGE_PREFIX = "sidebar-expanded:";

function loadExpanded(key: string | undefined): Set<string> {
  if (!key) return new Set();
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + key);
    if (raw) return new Set(JSON.parse(raw));
  } catch {
    /* ignore */
  }
  return new Set();
}

function saveExpanded(key: string | undefined, expanded: Set<string>) {
  if (!key) return;
  try {
    localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify([...expanded]));
  } catch {
    /* ignore */
  }
}

function findRow(rows: SidebarRow[], id: string): SidebarRow | undefined {
  for (const row of rows) {
    if (row.id === id) return row;
    if (row.children) {
      const found = findRow(row.children, id);
      if (found) return found;
    }
  }
  return undefined;
}

/* ── PageRow — single recursive component for every row ──── */

function PageRow({ row, depth = 0 }: { row: SidebarRow; depth?: number }) {
  const {
    expanded,
    toggle,
    draggable,
    activeDragId,
    dropIndicator,
    onRowPointerDown,
    canRename,
    editingId,
    startEditing,
    commitEditing,
    cancelEditing,
  } = useContext(TreeContext);

  const hasChildren = !!row.children?.length;
  const isExpanded = expanded.has(row.id);
  const isDragging = activeDragId === row.id;
  const isEditing = editingId === row.id;
  const [draftLabel, setDraftLabel] = useState(row.label);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isEditing) {
      setDraftLabel(row.label);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [isEditing, row.label]);

  const isTarget = dropIndicator?.id === row.id;
  let rowClass = styles.row;
  if (row.active) rowClass += ` ${styles.rowActive}`;
  if (isTarget && dropIndicator.zone === "nest") rowClass += ` ${styles.rowNestTarget}`;
  if (isTarget && dropIndicator.zone === "before") rowClass += ` ${styles.rowInsertBefore}`;
  if (isTarget && dropIndicator.zone === "after") rowClass += ` ${styles.rowInsertAfter}`;

  const canDrag = draggable && row.sortable !== false && !isEditing;
  const allowRename = canRename && row.sortable !== false;

  return (
    <div style={{ opacity: isDragging ? 0.35 : 1 }}>
      <div
        className={rowClass}
        data-row-id={row.sortable !== false ? row.id : undefined}
        onClick={hasChildren && !isEditing ? () => toggle(row.id) : undefined}
      >
        <div
          className={styles.rowBody}
          style={depth ? { paddingLeft: `${depth * 16}px` } : undefined}
        >
        {hasChildren ? (
          <button
            type="button"
            className={`${styles.chevron}${isExpanded ? ` ${styles.chevronOpen}` : ""}`}
            onClick={(event) => {
              event.stopPropagation();
              toggle(row.id);
            }}
            aria-expanded={isExpanded}
            aria-label={isExpanded ? "Collapse" : "Expand"}
          >
            <Icon name="chevron-right" size={14} />
          </button>
        ) : (
          <span className={styles.chevronSpacer} />
        )}

        <button
          type="button"
          className={styles.rowLabel}
          onClick={isEditing ? undefined : row.onClick}
          onDoubleClick={(e) => {
            row.onDoubleClick?.();
            if (allowRename) {
              e.stopPropagation();
              startEditing(row.id);
            }
          }}
          onPointerDown={
            canDrag && onRowPointerDown ? (e) => onRowPointerDown(row.id, e) : undefined
          }
        >
          {row.icon && <span className={styles.rowIcon}>{row.icon}</span>}
          {isEditing ? (
            <input
              ref={inputRef}
              type="text"
              className={styles.renameInput}
              value={draftLabel}
              aria-label={`Rename ${row.label}`}
              onChange={(e) => setDraftLabel(e.target.value)}
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  commitEditing(row.id, draftLabel);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelEditing();
                }
              }}
              onBlur={() => commitEditing(row.id, draftLabel)}
            />
          ) : (
            <span className={styles.rowName}>{row.label}</span>
          )}
          {row.badge != null && <span className={styles.badge}>{row.badge}</span>}
        </button>
        </div>
        {row.meta ? <span className={styles.rowMeta}>{row.meta}</span> : null}

        {(allowRename || row.action) && !isEditing && (
          <span className={styles.rowAction} onClick={(event) => event.stopPropagation()}>
            {allowRename && (
              <button
                type="button"
                aria-label={`Rename ${row.label}`}
                title={`Rename ${row.label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  startEditing(row.id);
                }}
              >
                <Icon name="edit-2" size={12} />
              </button>
            )}
            {row.action}
          </span>
        )}
      </div>

      {isExpanded && row.children && (
        <div>
          {row.children.map((child) => (
            <PageRow key={child.id} row={child} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
}

/* ── Main component ──────────────────────────────────────── */

export function ModuleSidebar({
  title,
  titleAccessory,
  headerAction,
  tabs,
  activeTab,
  onTabChange,
  searchPlaceholder,
  searchValue,
  onSearchChange,
  onSearchSubmit,
  collectionFilter,
  collectionSort,
  controls,
  rows,
  footer,
  emptyMessage,
  persistKey,
  defaultExpandedIds,
  onMoveNode,
  onRenameNode,
}: ModuleSidebarProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const stored = loadExpanded(persistKey);
    if (stored.size > 0) return stored;
    return new Set(defaultExpandedIds ?? []);
  });
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  const [activeId, setActiveId] = useState<string | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicator>(null);
  const dropRef = useRef<DropIndicator>(null);
  const activeIdRef = useRef<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const startEditing = useCallback((id: string) => {
    setEditingId(id);
  }, []);

  const commitEditing = useCallback(
    (id: string, nextLabel: string) => {
      const trimmed = nextLabel.trim();
      setEditingId((prev) => (prev === id ? null : prev));
      if (trimmed && onRenameNode) {
        onRenameNode(id, trimmed);
      }
    },
    [onRenameNode],
  );

  const cancelEditing = useCallback(() => {
    setEditingId(null);
  }, []);

  useEffect(() => {
    saveExpanded(persistKey, expandedRef.current);
  }, [expanded, persistKey]);

  const toggleExpanded = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const rowMap = useMemo(() => {
    const map = new Map<string, { parentId: string | null; siblings: string[] }>();
    function walk(items: SidebarRow[], parentId: string | null) {
      const siblingIds = items.filter((r) => r.sortable !== false).map((r) => r.id);
      for (const row of items) {
        if (row.sortable !== false) {
          map.set(row.id, { parentId, siblings: siblingIds });
        }
        if (row.children) walk(row.children, row.id);
      }
    }
    walk(rows, null);
    return map;
  }, [rows]);

  const detectZone = useCallback((clientX: number, clientY: number) => {
    const el = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>("[data-row-id]");
    if (!el) {
      dropRef.current = null;
      setDropIndicator(null);
      return;
    }
    const id = el.dataset.rowId!;
    if (id === activeIdRef.current) {
      dropRef.current = null;
      setDropIndicator(null);
      return;
    }
    const rect = el.getBoundingClientRect();
    const relY = (clientY - rect.top) / rect.height;
    let zone: DropZone =
      relY < 0.25 ? "before" : relY > 0.75 ? "after" : "nest";
    const targetRow = findRow(rows, id);
    if (zone === "nest" && targetRow?.canAcceptChildren === false) {
      zone = relY < 0.5 ? "before" : "after";
    }
    const next: DropIndicator = { id, zone };
    dropRef.current = next;
    setDropIndicator(next);
  }, [rows]);

  const handleRowPointerDown = useCallback(
    (id: string, e: React.PointerEvent) => {
      if (e.button !== 0 || !onMoveNode) return;
      const startX = e.clientX;
      const startY = e.clientY;
      const pointerId = e.pointerId;
      let started = false;

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!started && Math.hypot(dx, dy) >= 8) {
          started = true;
          activeIdRef.current = id;
          setActiveId(id);
        }
        if (started) {
          setDragPos({ x: ev.clientX + 12, y: ev.clientY + 12 });
          detectZone(ev.clientX, ev.clientY);
        }
      };

      const cleanup = () => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onCancel);
      };

      const onCancel = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        cleanup();
        activeIdRef.current = null;
        setActiveId(null);
        setDragPos(null);
        setDropIndicator(null);
        dropRef.current = null;
      };

      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        cleanup();
        if (!started) return;

        const indicator = dropRef.current;
        const draggedId = activeIdRef.current;
        activeIdRef.current = null;
        setActiveId(null);
        setDragPos(null);
        setDropIndicator(null);
        dropRef.current = null;

        if (!indicator || !draggedId || !onMoveNode) return;
        const { id: targetId, zone } = indicator;
        if (zone === "nest") {
          onMoveNode(draggedId, targetId, 0);
        } else {
          const entry = rowMap.get(targetId);
          if (!entry) return;
          const idx = entry.siblings.indexOf(targetId);
          const newIndex = zone === "before" ? idx : idx + 1;
          onMoveNode(draggedId, entry.parentId, newIndex >= 0 ? newIndex : 0);
        }
      };

      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onCancel);
    },
    [onMoveNode, detectZone, rowMap],
  );

  const isDraggable = !!onMoveNode;
  const treeCtx: TreeCtx = {
    expanded,
    toggle: toggleExpanded,
    draggable: isDraggable,
    activeDragId: activeId,
    dropIndicator,
    onRowPointerDown: handleRowPointerDown,
    canRename: !!onRenameNode,
    editingId,
    startEditing,
    commitEditing,
    cancelEditing,
  };
  const activeRow = activeId ? findRow(rows, activeId) : null;

  return (
    <TreeContext.Provider value={treeCtx}>
      <div className={styles.root}>
        {title || titleAccessory || headerAction ? (
          <div className={styles.header}>
            <div className={styles.headerLeft}>
              {title ? <h2 className={styles.headerTitle}>{title}</h2> : null}
              {titleAccessory}
            </div>
            {headerAction}
          </div>
        ) : null}

        {tabs && tabs.length > 0 && (
          <div className={styles.tabs}>
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={tab.id === activeTab ? styles.tabActive : styles.tab}
                onClick={() => onTabChange?.(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}

        {onSearchChange || collectionFilter || collectionSort ? (
          <div className={styles.filterBar}>
            <CollectionControls
              search={
                onSearchChange
                  ? {
                      value: searchValue ?? "",
                      onChange: onSearchChange,
                      onSubmit: onSearchSubmit
                        ? () => {
                            void onSearchSubmit();
                          }
                        : undefined,
                      placeholder: searchPlaceholder,
                    }
                  : undefined
              }
              filter={collectionFilter}
              sort={collectionSort}
              panelPlacement="inline"
            />
          </div>
        ) : null}

        {controls}

        <div className={styles.list}>
          {rows.map((row) => (
            <PageRow key={row.id} row={row} />
          ))}
          {rows.length === 0 && emptyMessage && (
            <div className={styles.empty}>{emptyMessage}</div>
          )}
        </div>

        {activeRow && dragPos && (
          <div
            className={styles.dragOverlay}
            style={{ left: dragPos.x, top: dragPos.y }}
          >
            {activeRow.icon}
            <span className={styles.dragOverlayLabel}>{activeRow.label}</span>
          </div>
        )}

        {footer}
      </div>
    </TreeContext.Provider>
  );
}
