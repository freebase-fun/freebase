import { useState, useMemo } from "react";
import { Button } from "../primitives/Button";
import { Icon } from "../primitives/Icon";
import { StatusMessage } from "../primitives/StatusMessage";
import { LayoutTabular } from "./layouts/LayoutTabular";
import type { DataColumn } from "../displays/DataTable";
import type { FilterItem } from "../inputs/FilterPanel";
import type { CollectionSortRule } from "../inputs/CollectionControls";
import type {
  FilterFieldDefinition,
  FilterGroupValue,
  FilterRuleValue,
} from "../inputs/FilterBuilder";
import { ExploreContentCard, type ExploreContentType } from "../displays/ExploreContentCard";
import { BloomBars, type ModalityRecord } from "../displays/BloomBars";
import styles from "./MyLearningView.module.css";

export interface ContentSourceItem {
  _id: string;
  nodeId?: string;
  title: string;
  type?: ExploreContentType;
  coverImageUrl?: string;
  lpCount: number;
}

export interface LPTableRow extends Record<string, unknown> {
  _id: string;
  term: string;
  pos?: string;
  srsState?: "due" | "mastered" | "learning" | "new";
  sourceTitle?: string;
  addedAgo?: string;
  records?: ModalityRecord[];
}

export interface MyLearningViewProps {
  displayName?: string;
  dueCount?: number;
  contentSources?: ContentSourceItem[];
  tableRows?: LPTableRow[];
  filters?: FilterItem[];
  canLoadMore?: boolean;
  loading?: boolean;
  onStartSession?: () => void;
  onSelectContent?: (nodeId?: string) => void;
  onSelectRow?: (row: LPTableRow) => void;
  onExplore?: () => void;
  onGoToDictionary?: () => void;
  onLoadMore?: () => void;
}

const DEFAULT_SOURCES: ContentSourceItem[] = [
  {
    _id: "cs1",
    nodeId: "n1",
    title: "The Science of Spaced Repetition",
    type: "article",
    lpCount: 8,
  },
  {
    _id: "cs2",
    nodeId: "n2",
    title: "A Morning Walk Through Madrid",
    type: "video",
    lpCount: 14,
  },
];

const DEFAULT_LP_ROWS: LPTableRow[] = [
  {
    _id: "lp1",
    term: "serendipity",
    pos: "noun",
    srsState: "due",
    sourceTitle: "The Science of Spaced Repetition",
    addedAgo: "2d ago",
    records: [
      { modality: "reading", bloomLevel: 1, score: 4 },
      { modality: "listening", bloomLevel: 1, score: 3 },
    ],
  },
  {
    _id: "lp2",
    term: "ephemeral",
    pos: "adjective",
    srsState: "mastered",
    sourceTitle: "A Morning Walk Through Madrid",
    addedAgo: "5d ago",
    records: [
      { modality: "reading", bloomLevel: 1, score: 4, state: "mastered" },
      { modality: "speaking", bloomLevel: 1, score: 4, state: "mastered" },
    ],
  },
];

const LEARNING_FIELDS: FilterFieldDefinition[] = [
  {
    id: "srsState",
    label: "Study status",
    type: "enum",
    operators: ["_eq", "_neq", "_in", "_nin"],
    choices: [
      { label: "Due", value: "due" },
      { label: "Learning", value: "learning" },
      { label: "Mastered", value: "mastered" },
      { label: "New", value: "new" },
    ],
  },
  {
    id: "pos",
    label: "Learning point type",
    type: "enum",
    operators: ["_eq", "_neq", "_in", "_nin"],
    choices: [
      { label: "Noun", value: "noun" },
      { label: "Verb", value: "verb" },
      { label: "Adjective", value: "adjective" },
      { label: "Phrase", value: "phrase" },
      { label: "Grammar", value: "grammar" },
    ],
  },
  {
    id: "sourceTitle",
    label: "Source",
    type: "text",
    operators: ["_icontains", "_empty", "_nempty"],
  },
];

const MODALITY_ROWS = [
  { id: "reading", label: "Reading" },
  { id: "writing", label: "Writing" },
  { id: "listening", label: "Listening" },
  { id: "speaking", label: "Speaking" },
] as const;

interface SavedRow extends LPTableRow {
  rowKind: "point" | "modality";
  modalityId?: (typeof MODALITY_ROWS)[number]["id"];
}

const LEARNING_SORT_FIELDS = [
  { id: "term", label: "Term", kind: "alpha" as const },
  { id: "srsState", label: "Study status", kind: "alpha" as const },
  { id: "sourceTitle", label: "Source", kind: "alpha" as const },
];

export function MyLearningView({
  displayName = "Elena",
  dueCount = 12,
  contentSources = DEFAULT_SOURCES,
  tableRows = DEFAULT_LP_ROWS,
  canLoadMore = false,
  loading = false,
  onStartSession,
  onSelectContent,
  onSelectRow,
  onExplore,
  onGoToDictionary,
  onLoadMore,
}: MyLearningViewProps) {
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<FilterGroupValue | null>(null);
  const [sort, setSort] = useState<CollectionSortRule | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(tableRows.map((row) => row._id)),
  );

  const toggleExpanded = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const columns = useMemo<DataColumn<SavedRow>[]>(
    () => [
      {
        key: "term",
        label: "Term",
        render: (r) =>
          r.rowKind === "modality" ? (
            <span className={styles.modalityTerm}>
              {MODALITY_ROWS.find((item) => item.id === r.modalityId)?.label}
            </span>
          ) : (
            <span className={styles.termCell}>
              <button
                type="button"
                className={styles.expandButton}
                aria-expanded={expanded.has(r._id)}
                aria-label={
                  expanded.has(r._id)
                    ? `Hide progress for ${r.term}`
                    : `Show progress for ${r.term}`
                }
                onClick={(event) => {
                  event.stopPropagation();
                  toggleExpanded(r._id);
                }}
              >
                <Icon
                  name={expanded.has(r._id) ? "chevron-down" : "chevron-right"}
                  size={14}
                />
              </button>
              <span className={styles.termText}>{r.term}</span>
            </span>
          ),
      },
      {
        key: "progress",
        label: "Progress",
        render: (r) =>
          r.rowKind === "modality" && r.modalityId ? (
            <BloomBars modality={r.modalityId} records={r.records} labels={false} />
          ) : (
            <BloomBars bars={false} labels={false} />
          ),
      },
      {
        key: "srsState",
        label: "Status",
        render: (r) =>
          r.rowKind === "modality" ? null : r.srsState === "due" || r.srsState === "mastered" ? (
            <span className={styles.srsBadge} data-state={r.srsState}>
              {r.srsState}
            </span>
          ) : (
            <span className={styles.srsInactive}>{r.srsState ?? "new"}</span>
          ),
      },
      {
        key: "sourceTitle",
        label: "Source",
        render: (r) =>
          r.rowKind === "modality" ? null : (
            <span className={styles.sourceText}>{r.sourceTitle ?? "—"}</span>
          ),
      },
      {
        key: "addedAgo",
        label: "Added",
        render: (r) =>
          r.rowKind === "modality" ? null : (
            <span className={styles.timeAgo}>{r.addedAgo ?? "—"}</span>
          ),
      },
    ],
    [expanded],
  );

  const filteredRows = useMemo(() => {
    const normalizedSearch = search.trim().toLocaleLowerCase();
    const matching = tableRows.filter((row) => {
      if (
        normalizedSearch &&
        ![row.term, row.sourceTitle, row.pos].some((value) =>
          value?.toLocaleLowerCase().includes(normalizedSearch),
        )
      ) {
        return false;
      }
      return matchesGroup(row, filters);
    });

    const ordered = !sort
      ? matching
      : [...matching].sort((left, right) => {
          const comparison = String(left[sort.fieldId] ?? "").localeCompare(
            String(right[sort.fieldId] ?? ""),
          );
          return sort.direction === "asc" ? comparison : -comparison;
        });

    return ordered.flatMap((row) => {
      const point: SavedRow = { ...row, rowKind: "point" };
      if (!expanded.has(row._id)) return [point];
      return [
        point,
        ...MODALITY_ROWS.map(
          (modality): SavedRow => ({
            ...row,
            _id: `${row._id}:${modality.id}`,
            rowKind: "modality",
            modalityId: modality.id,
          }),
        ),
      ];
    });
  }, [expanded, filters, search, sort, tableRows]);

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <h1 className={styles.title}>Study</h1>
        <p className={styles.subtitle}>Welcome back, {displayName}.</p>
      </div>

      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>Progress Overview</h2>
        </div>
        <div className={styles.sectionBody}>
          <div
            className={`${styles.section} ${styles.compactCard} ${styles.metricClickable}`}
            role="button"
            tabIndex={0}
            onClick={onStartSession}
          >
            <div className={styles.sectionHeader}>
              <h3 className={styles.sectionTitle}>Items Ready for Review</h3>
            </div>
            <div className={styles.sectionBody}>
              <span className={styles.dueCount}>{dueCount ?? "—"}</span>
            </div>
            <div className={styles.sectionFooter}>
              <span className={styles.metricCta}>Start Session</span>
            </div>
          </div>
        </div>
      </section>

      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>My Content</h2>
        </div>
        <div className={styles.sectionBody}>
          {contentSources.length === 0 ? (
            <StatusMessage
              title="No content added yet"
              message="Add articles, videos, or courses to start building your learning queue."
              action={
                <Button small onClick={onExplore}>
                  Explore Content
                </Button>
              }
            />
          ) : (
            <div className={styles.contentGrid}>
              {contentSources.map((source) => (
                <ExploreContentCard
                  key={source._id}
                  title={source.title}
                  type={source.type ?? "article"}
                  coverImageUrl={source.coverImageUrl}
                  meta={
                    source.lpCount > 0
                      ? `${source.lpCount} learning point${source.lpCount !== 1 ? "s" : ""}`
                      : undefined
                  }
                  onClick={() => onSelectContent?.(source.nodeId)}
                />
              ))}
            </div>
          )}
        </div>
      </section>

      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>Learning Points</h2>
        </div>

        {loading ? (
          <div className={styles.sectionBody}>
            <div className={styles.loadingState}>
              <div className={styles.spinner} />
              <p className={styles.loadingText}>Loading…</p>
            </div>
          </div>
        ) : tableRows.length === 0 ? (
          <div className={styles.sectionBody}>
            <StatusMessage
              title="No learning points yet"
              message="Use the dictionary to look up words and save them as learning points."
              action={
                <Button small onClick={onGoToDictionary}>
                  Go to Dictionary
                </Button>
              }
            />
          </div>
        ) : (
          <div className={styles.sectionBody}>
            <LayoutTabular<SavedRow>
              columns={columns}
              rows={filteredRows}
              rowKey={(r) => r._id}
              search={{
                value: search,
                onChange: setSearch,
                placeholder: "Search learning points...",
                label: "Search learning points",
              }}
              filter={{
                value: filters,
                fields: LEARNING_FIELDS,
                onChange: setFilters,
              }}
              sort={{
                value: sort,
                fields: LEARNING_SORT_FIELDS,
                onChange: setSort,
                label: "Sort learning points",
              }}
              onRowClick={(row) => {
                if (row.rowKind === "point") onSelectRow?.(row);
              }}
              footer={
                filteredRows.length === 0 ? (
                  <div className={styles.emptyFilterState}>
                    <p className={styles.emptyFilterText}>
                      No matching learning points.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setSearch("");
                        setFilters(null);
                      }}
                      className={styles.clearFiltersButton}
                    >
                      Clear filters
                    </button>
                  </div>
                ) : canLoadMore ? (
                  <button
                    type="button"
                    className={styles.ghostButton}
                    onClick={onLoadMore}
                  >
                    <Icon name="chevron-down" size={14} />
                    Load more
                  </button>
                ) : undefined
              }
            />
          </div>
        )}
      </section>
    </div>
  );
}

function matchesGroup(
  row: LPTableRow,
  group: FilterGroupValue | null,
): boolean {
  if (!group || group.children.length === 0) return true;
  const matches = group.children.map((child) =>
    child.kind === "group"
      ? matchesGroup(row, child)
      : matchesCondition(row, child),
  );
  return group.logic === "and"
    ? matches.every(Boolean)
    : matches.some(Boolean);
}

function matchesCondition(
  row: LPTableRow,
  condition: FilterRuleValue,
): boolean {
  const rawValue = row[condition.fieldId];
  const value = rawValue == null ? "" : String(rawValue);
  const expected = condition.value;

  switch (condition.operator) {
    case "_eq":
      return value === String(expected ?? "");
    case "_neq":
      return value !== String(expected ?? "");
    case "_in":
      return Array.isArray(expected) && expected.map(String).includes(value);
    case "_nin":
      return Array.isArray(expected) && !expected.map(String).includes(value);
    case "_icontains":
      return value.toLocaleLowerCase().includes(
        String(expected ?? "").toLocaleLowerCase(),
      );
    case "_empty":
      return value.length === 0;
    case "_nempty":
      return value.length > 0;
    default:
      return true;
  }
}
