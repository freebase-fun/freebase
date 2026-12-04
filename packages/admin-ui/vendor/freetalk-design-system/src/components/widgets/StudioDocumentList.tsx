import { useMemo, useState } from "react";
import {
  CollectionControls,
  type CollectionSortRule,
} from "../inputs/CollectionControls";
import type {
  FilterFieldDefinition,
  FilterGroupValue,
} from "../inputs/FilterBuilder";
import {
  matchesCollectionFilter,
  matchesCollectionSearch,
  sortCollection,
} from "../inputs/collectionQuery";
import { Icon } from "../primitives/Icon";
import { Button } from "../primitives/Button";
import styles from "./StudioDocumentList.module.css";

/* ── Data types ── */

export type DocType = "personal_note" | "blog_post" | "lesson_content" | "social_post" | string;
export type DocStatus = "draft" | "review" | "scheduled" | "published" | "archived";

export interface StudioDocument {
  id: string;
  title: string;
  documentType?: DocType;
  type?: DocType;
  status?: DocStatus;
  visibility?: "public" | "private";
  tags?: string[];
  date: string;
  /** ISO date or timestamp used for stable sorting. `date` remains display text. */
  updatedAt?: string | number;
}

export interface StudioDocumentListProps {
  documents: StudioDocument[];
  onCreateType?: (type: DocType) => void;
  onSelectDocument?: (id: string) => void;
  onDocumentMenu?: (id: string, event: React.MouseEvent) => void;
  showChrome?: boolean;
  /** Set false when a surrounding sidebar already owns search, filter, and sort. */
  showControls?: boolean;
  /** @deprecated Use `showControls`. */
  showFilterBar?: boolean;
  /** @deprecated Use `showControls`. */
  showSortControl?: boolean;
}

/* ── Constants ── */

const DOC_TYPE_META: Record<string, { label: string; icon: string }> = {
  personal_note: { label: "Note", icon: "file-text" },
  blog_post: { label: "Blog Post", icon: "newspaper" },
  lesson_content: { label: "Lesson", icon: "graduation-cap" },
  social_post: { label: "Social", icon: "share-2" },
  article: { label: "Article", icon: "newspaper" },
  video: { label: "Video", icon: "film" },
  audio: { label: "Audio", icon: "headphones" },
  course: { label: "Course", icon: "book-open" },
  lesson: { label: "Lesson", icon: "graduation-cap" },
  journey: { label: "Journey", icon: "route" },
};

const STATUS_CLASS: Record<DocStatus, string> = {
  draft: "statusDraft",
  review: "statusReview",
  scheduled: "statusScheduled",
  published: "statusPublished",
  archived: "statusArchived",
};

const ALL_TYPES = ["personal_note", "blog_post", "lesson_content", "social_post"] as const;
const FILTER_TYPES = [
  "article",
  "video",
  "course",
  "audio",
  "lesson",
  "personal_note",
  "blog_post",
  "lesson_content",
  "social_post",
] as const;

const FILTER_FIELDS: FilterFieldDefinition[] = [
  {
    id: "type",
    label: "Type",
    type: "enum",
    operators: ["_eq", "_neq", "_in", "_nin"],
    choices: FILTER_TYPES.map((value) => ({
      label: DOC_TYPE_META[value].label,
      value,
    })),
  },
  {
    id: "status",
    label: "Status",
    type: "enum",
    operators: ["_eq", "_neq", "_in", "_nin"],
    choices: [
      { label: "Draft", value: "draft" },
      { label: "In review", value: "review" },
      { label: "Scheduled", value: "scheduled" },
      { label: "Published", value: "published" },
      { label: "Archived", value: "archived" },
    ],
  },
  {
    id: "visibility",
    label: "Visibility",
    type: "enum",
    operators: ["_eq", "_neq"],
    choices: [
      { label: "Public", value: "public" },
      { label: "Private", value: "private" },
    ],
  },
  {
    id: "tags",
    label: "Tag",
    type: "text",
    operators: ["_icontains", "_empty", "_nempty"],
  },
];

const SORT_FIELDS = [
  { id: "date", label: "Date", kind: "date" as const },
  { id: "title", label: "Title", kind: "alpha" as const },
];

function documentValue(document: StudioDocument, fieldId: string): unknown {
  if (fieldId === "type") return document.documentType ?? document.type;
  if (fieldId === "date") {
    if (typeof document.updatedAt === "number") return document.updatedAt;
    return Date.parse(document.updatedAt ?? document.date) || 0;
  }
  return document[fieldId as keyof StudioDocument];
}

/* ── Component ── */

export function StudioDocumentList({
  documents,
  onCreateType,
  onSelectDocument,
  onDocumentMenu,
  showChrome = false,
  showControls,
  showFilterBar,
  showSortControl,
}: StudioDocumentListProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [filters, setFilters] = useState<FilterGroupValue | null>(null);
  const [sort, setSort] = useState<CollectionSortRule | null>(null);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const controlsEnabled = showControls ?? true;
  const showSearchAndFilter = showFilterBar ?? controlsEnabled;
  const showSort = showSortControl ?? controlsEnabled;

  const filtered = useMemo(
    () =>
      sortCollection(
        documents.filter(
          (document) =>
            matchesCollectionSearch(searchQuery, document.title, document.tags) &&
            matchesCollectionFilter(document, filters, documentValue),
        ),
        sort,
        documentValue,
      ),
    [documents, filters, searchQuery, sort],
  );

  return (
    <div className={styles.root}>
      {showChrome && (
        <>
          <div className={styles.header}>
            <div>
              <h1 className={styles.heading}>Documents</h1>
              <p className={styles.subtitle}>Create, edit, and publish content</p>
            </div>

            <div className={styles.newBtnWrap}>
              <Button
                kind="primary"
                onClick={() => setNewMenuOpen((v) => !v)}
              >
                <span className={styles.newBtnInner}>
                  <Icon name="plus" size={14} />
                  New
                </span>
              </Button>
              {newMenuOpen && (
                <div className={styles.newMenu}>
                  {ALL_TYPES.map((type) => {
                    const meta = DOC_TYPE_META[type];
                    return (
                      <button
                        key={type}
                        type="button"
                        className={styles.newMenuItem}
                        onClick={() => {
                          onCreateType?.(type);
                          setNewMenuOpen(false);
                        }}
                      >
                        <Icon name={meta.icon} size={14} />
                        {meta.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {showSearchAndFilter || showSort ? (
            <div className={styles.toolbar}>
              <CollectionControls
                search={
                  showSearchAndFilter
                    ? {
                        value: searchQuery,
                        onChange: setSearchQuery,
                        placeholder: "Search documents…",
                      }
                    : undefined
                }
                filter={
                  showSearchAndFilter
                    ? {
                        value: filters,
                        fields: FILTER_FIELDS,
                        onChange: setFilters,
                      }
                    : undefined
                }
                sort={
                  showSort
                    ? {
                        value: sort,
                        fields: SORT_FIELDS,
                        onChange: setSort,
                        label: "Sort documents",
                      }
                    : undefined
                }
              />
            </div>
          ) : null}
        </>
      )}

      <div className={styles.list}>
        {filtered.map((doc) => {
          const docType = doc.documentType ?? doc.type ?? "personal_note";
          const meta = DOC_TYPE_META[docType] ?? { label: docType, icon: "file-text" };
          return (
            <div
              key={doc.id}
              className={styles.row}
              onClick={() => onSelectDocument?.(doc.id)}
              role="button"
              tabIndex={0}
            >
              <div className={styles.rowIcon}>
                <Icon name={meta.icon} size={18} />
              </div>

              <div className={styles.rowContent}>
                <p className={styles.rowTitle}>{doc.title || "Untitled"}</p>
                <div className={styles.rowMeta}>
                  {doc.status && (
                    <span className={`${styles.statusBadge} ${styles[STATUS_CLASS[doc.status]]}`}>
                      {doc.status}
                    </span>
                  )}
                  <span className={styles.rowType}>{meta.label}</span>
                  {doc.visibility && (
                    <Icon name={doc.visibility === "public" ? "globe" : "lock"} size={12} />
                  )}
                  {doc.tags?.map((tag) => (
                    <span key={tag} className={styles.rowTag}>#{tag}</span>
                  ))}
                </div>
              </div>

              <span className={styles.rowDate}>{doc.date}</span>

              {onDocumentMenu && (
                <button
                  type="button"
                  className={styles.rowMenu}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDocumentMenu(doc.id, e);
                  }}
                >
                  <Icon name="more-horizontal" size={16} />
                </button>
              )}
            </div>
          );
        })}

        {filtered.length === 0 && (
          <div className={styles.empty}>
            <Icon name="file-text" size={40} />
            <p className={styles.emptyTitle}>
              {documents.length === 0 ? "No documents yet" : "No matching documents"}
            </p>
            <p className={styles.emptyHint}>
              {documents.length === 0
                ? "Create your first piece of content to get started"
                : "Try a different search or filter"}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
