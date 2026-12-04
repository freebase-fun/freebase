import { useMemo, useState } from "react";
import {
  ExploreContentCard,
  type ExploreContentType,
} from "../../displays/ExploreContentCard";
import {
  CollectionControls,
  type CollectionSortRule,
} from "../../inputs/CollectionControls";
import type {
  FilterFieldDefinition,
  FilterGroupValue,
} from "../../inputs/FilterBuilder";
import {
  matchesCollectionFilter,
  matchesCollectionSearch,
  sortCollection,
} from "../../inputs/collectionQuery";
import { Icon } from "../../primitives/Icon";
import styles from "./ContentBrowser.module.css";

export interface ContentBrowserItem {
  title: string;
  description?: string;
  type: ExploreContentType;
  coverImageUrl?: string;
  meta?: string;
  tags?: string[];
  isEnrolled?: boolean;
  progressPercent?: number;
  isComplete?: boolean;
}

export interface ContentBrowserProps {
  items: ContentBrowserItem[];
  searchPlaceholder?: string;
  heroTitle?: string;
  heroSubtitle?: string;
  /** Items the learner is currently enrolled in — shown as a "Continue Learning" row. */
  enrolledItems?: ContentBrowserItem[];
  /** Label of the active sidebar category, e.g. "JLPT path". Shown as a subtitle context hint. */
  categoryLabel?: string;
}

function groupByType(items: ContentBrowserItem[]) {
  const groups: Record<string, ContentBrowserItem[]> = {};
  for (const item of items) {
    const key = item.type;
    if (!groups[key]) groups[key] = [];
    groups[key].push(item);
  }
  return groups;
}

const ROW_LABELS: Record<string, string> = {
  journey: "Learning Journeys",
  course: "Courses",
  video: "Videos",
  article: "Articles",
  audio: "Audio",
  vocab: "Vocab",
};

const ROW_ORDER: ExploreContentType[] = ["journey", "course", "article", "video", "audio", "vocab"];

const FILTER_FIELDS: FilterFieldDefinition[] = [
  {
    id: "type",
    label: "Type",
    type: "enum",
    operators: ["_eq", "_neq", "_in", "_nin"],
    choices: ROW_ORDER.map((type) => ({
      label: ROW_LABELS[type] ?? type,
      value: type,
    })),
  },
  {
    id: "progress",
    label: "Progress",
    type: "enum",
    operators: ["_eq", "_neq", "_in"],
    choices: [
      { label: "Not started", value: "not_started" },
      { label: "In progress", value: "in_progress" },
      { label: "Completed", value: "completed" },
    ],
  },
  {
    id: "tags",
    label: "Tag",
    type: "text",
    operators: ["_icontains"],
  },
];

const SORT_FIELDS = [
  { id: "title", label: "Title", kind: "alpha" as const },
  { id: "progressPercent", label: "Progress", kind: "numeric" as const },
];

function itemValue(item: ContentBrowserItem, fieldId: string): unknown {
  if (fieldId === "progress") {
    if (item.isComplete) return "completed";
    return item.isEnrolled ? "in_progress" : "not_started";
  }
  if (fieldId === "progressPercent") return item.progressPercent ?? 0;
  return item[fieldId as keyof ContentBrowserItem];
}

export function ContentBrowser({
  items,
  searchPlaceholder,
  heroTitle = "Explore",
  heroSubtitle = "Courses, articles, videos, and learning journeys",
  enrolledItems,
  categoryLabel,
}: ContentBrowserProps) {
  const [searchText, setSearchText] = useState("");
  const [filters, setFilters] = useState<FilterGroupValue | null>(null);
  const [sort, setSort] = useState<CollectionSortRule | null>(null);

  const filtered = useMemo(
    () =>
      sortCollection(
        items.filter(
          (item) =>
            matchesCollectionSearch(
              searchText,
              item.title,
              item.description,
              item.tags,
            ) && matchesCollectionFilter(item, filters, itemValue),
        ),
        sort,
        itemValue,
      ),
    [filters, items, searchText, sort],
  );

  const grouped = useMemo(() => groupByType(filtered), [filtered]);
  const sortedEnrolled = useMemo(
    () => sortCollection(enrolledItems ?? [], sort, itemValue),
    [enrolledItems, sort],
  );
  const query = searchText.trim();
  const isSearching = query.length > 0 || filters !== null;
  const resultsLabel = query ? `Results for \u201c${query}\u201d` : "Results";

  return (
    <div className={styles.root}>
      {/* Hero */}
      <div className={styles.hero}>
        <h1 className={styles.heroTitle}>{heroTitle}</h1>
        <p className={styles.heroSubtitle}>
          {categoryLabel ? categoryLabel : heroSubtitle}
        </p>
      </div>

      {/* Search */}
      <div className={styles.searchRow}>
        <CollectionControls
          search={{
            value: searchText,
            onChange: setSearchText,
            placeholder:
              searchPlaceholder ?? "Search courses, articles, drills\u2026",
          }}
          filter={{
            value: filters,
            fields: FILTER_FIELDS,
            onChange: setFilters,
          }}
          sort={{
            value: sort,
            fields: SORT_FIELDS,
            onChange: setSort,
            label: "Sort content",
          }}
        />
      </div>

      {/* Divider below search */}
      <div className={styles.divider} />

      {/* Continue Learning (enrolled) */}
      {sortedEnrolled.length > 0 && !isSearching && (
        <div className={styles.rowList}>
          <ContentRow label="Continue Learning" items={sortedEnrolled} />
        </div>
      )}

      {/* Content rows */}
      {!isSearching ? (
        <div className={styles.rowList}>
          {ROW_ORDER.map((type) => {
            const group = grouped[type];
            if (!group || group.length === 0) return null;
            return (
              <ContentRow
                key={type}
                label={ROW_LABELS[type] ?? type}
                items={group}
              />
            );
          })}
        </div>
      ) : (
        <div className={styles.rowList}>
          {filtered.length === 0 ? (
            <div className={styles.empty}>
              <Icon name="lucide-search" size={24} />
              <p className={styles.emptyText}>
                {query
                  ? <>No results for &ldquo;{query}&rdquo;</>
                  : "No content matches these filters"}
              </p>
            </div>
          ) : (
            <ContentRow label={resultsLabel} items={filtered} />
          )}
        </div>
      )}
    </div>
  );
}

function ContentRow({ label, items }: { label: string; items: ContentBrowserItem[] }) {
  return (
    <section className={styles.section}>
      {label && (
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionLabel}>{label}</h2>
        </div>
      )}
      <div className={styles.scrollStrip}>
        {items.map((item, i) => (
          <ExploreContentCard
            key={`${item.title}-${i}`}
            title={item.title}
            description={item.description}
            type={item.type}
            coverImageUrl={item.coverImageUrl}
            meta={item.meta}
            tags={item.tags}
            isEnrolled={item.isEnrolled}
            progressPercent={item.progressPercent}
            isComplete={item.isComplete}
          />
        ))}
      </div>
    </section>
  );
}
