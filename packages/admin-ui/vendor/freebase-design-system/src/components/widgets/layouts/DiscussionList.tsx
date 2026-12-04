import { type ReactNode, useState, useMemo } from "react";
import { ConversationRow } from "../../displays/ConversationRow";
import { AIConversationRow } from "../../displays/AIConversationRow";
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
  sortCollection,
} from "../../inputs/collectionQuery";
import { IconButton } from "../../primitives/IconButton";
import { Icon } from "../../primitives/Icon";
import styles from "./DiscussionList.module.css";

/* ── Data shapes ───────────────────────────────────────────── */

export interface DMConversationItem {
  name: string;
  preview: string;
  timestamp: string;
  unread: boolean;
  avatarLabel: string;
  avatarColor?: string;
  pending?: boolean;
}

export interface AIConversationItem {
  title: string;
  active?: boolean;
}

export interface SearchResultItem {
  name: string;
  handle: string;
  avatarLabel: string;
  avatarColor?: string;
}

export interface DiscussionListProps {
  dmRequests?: DMConversationItem[];
  directMessages?: DMConversationItem[];
  aiConversations?: AIConversationItem[];
  searchResults?: SearchResultItem[];
  onSelectDM?: (index: number) => void;
  onSelectAI?: (index: number) => void;
  onNewMessage?: () => void;
  onNewAIChat?: () => void;
  onDeleteAI?: (index: number) => void;
  onStartConversation?: (index: number) => void;
}

/* ── Search, filter, sort ─────────────────────────────────── */

type ConversationSection = "requests" | "direct" | "ai";

const FILTER_FIELDS: FilterFieldDefinition[] = [
  {
    id: "section",
    label: "Section",
    type: "enum",
    operators: ["_eq", "_neq", "_in"],
    choices: [
      { label: "Requests", value: "requests" },
      { label: "Direct messages", value: "direct" },
      { label: "Study Buddy", value: "ai" },
    ],
  },
  {
    id: "unread",
    label: "Unread",
    type: "enum",
    operators: ["_eq"],
    choices: [
      { label: "Unread", value: "true" },
      { label: "Read", value: "false" },
    ],
  },
];

const SORT_FIELDS = [{ id: "name", label: "Name", kind: "alpha" as const }];

function conversationValue(
  item: {
    section: ConversationSection;
    name?: string;
    title?: string;
    unread?: boolean;
  },
  fieldId: string,
): unknown {
  if (fieldId === "section") return item.section;
  if (fieldId === "name") return item.name ?? item.title;
  if (fieldId === "unread") return String(item.unread ?? false);
  return undefined;
}

function applyControls<T extends DMConversationItem | AIConversationItem>(
  items: T[],
  section: ConversationSection,
  query: string,
  filters: FilterGroupValue | null,
  sort: CollectionSortRule | null,
): Array<T & { section: ConversationSection; originalIndex: number }> {
  const tagged = items
    .map((item, originalIndex) => ({ ...item, section, originalIndex }))
    .filter(
      (item) =>
        (!query ||
          ("name" in item ? item.name : item.title)
            .toLowerCase()
            .includes(query)) &&
        matchesCollectionFilter(item, filters, conversationValue),
    );
  return sortCollection<
    T & { section: ConversationSection; originalIndex: number }
  >(
    tagged,
    sort,
    conversationValue,
  );
}

/* ── Section toggle ────────────────────────────────────────── */

function SectionToggle({
  label,
  count,
  open,
  onToggle,
  trailing,
}: {
  label: string;
  count?: number;
  open: boolean;
  onToggle: () => void;
  trailing?: ReactNode;
}) {
  return (
    <div className={styles.sectionHeader}>
      <button
        type="button"
        className={styles.sectionToggle}
        onClick={onToggle}
        aria-expanded={open}
      >
        <span className={open ? styles.chevronOpen : styles.chevronClosed}>
          <Icon name="chevron-down" size={12} />
        </span>
        <span className={styles.sectionLabel}>
          {label}
          {count != null ? ` · ${count}` : ""}
        </span>
      </button>
      {trailing}
    </div>
  );
}

/* ── Main component ────────────────────────────────────────── */

export function DiscussionList({
  dmRequests = [],
  directMessages = [],
  aiConversations = [],
  searchResults = [],
  onSelectDM,
  onSelectAI,
  onNewMessage,
  onNewAIChat,
  onDeleteAI,
  onStartConversation,
}: DiscussionListProps) {
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<FilterGroupValue | null>(null);
  const [sort, setSort] = useState<CollectionSortRule | null>(null);
  const [selectedDM, setSelectedDM] = useState<number | null>(null);
  const [selectedAI, setSelectedAI] = useState<number | null>(null);
  const [requestsOpen, setRequestsOpen] = useState(true);
  const [dmsOpen, setDmsOpen] = useState(true);
  const [aiOpen, setAiOpen] = useState(true);

  const q = search.toLowerCase().trim();

  const filteredRequests = useMemo(
    () => applyControls(dmRequests, "requests", q, filters, sort),
    [q, dmRequests, filters, sort],
  );
  const filteredDMs = useMemo(
    () => applyControls(directMessages, "direct", q, filters, sort),
    [q, directMessages, filters, sort],
  );
  const filteredAI = useMemo(
    () => applyControls(aiConversations, "ai", q, filters, sort),
    [q, aiConversations, filters, sort],
  );

  const narrowing = q.length > 0 || filters !== null;
  const hasDMs = directMessages.length > 0 || dmRequests.length > 0;

  return (
    <div className={styles.root} aria-label="Conversations">
      {/* Header */}
      <div className={styles.header}>
        <span className={styles.title}>Messages</span>
        <IconButton
          icon="edit"
          size="sm"
          variant="ghost"
          label="New message"
          onClick={onNewMessage}
        />
      </div>

      {/* Search */}
      <div className={styles.searchWrap}>
        <CollectionControls
          search={{
            value: search,
            onChange: setSearch,
            placeholder: "Find or start a conversation…",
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
            label: "Sort conversations",
          }}
          panelPlacement="inline"
        />
        {q.length > 0 && searchResults.length > 0 && (
          <div className={styles.searchDropdown}>
            {searchResults
              .filter((u) => u.name.toLowerCase().includes(q) || u.handle.toLowerCase().includes(q))
              .map((user, i) => (
                <button
                  key={user.handle}
                  type="button"
                  className={styles.searchResultRow}
                  onClick={() => {
                    onStartConversation?.(i);
                    setSearch("");
                  }}
                >
                  <span
                    className={styles.searchResultAvatar}
                    style={user.avatarColor ? { backgroundColor: user.avatarColor } : undefined}
                  >
                    {user.avatarLabel}
                  </span>
                  <span className={styles.searchResultInfo}>
                    <span className={styles.searchResultName}>{user.name}</span>
                    <span className={styles.searchResultHandle}>@{user.handle}</span>
                  </span>
                </button>
              ))}
          </div>
        )}
      </div>

      {/* Scrollable sections */}
      <div className={styles.scroll}>
        {/* DM Requests */}
        {filteredRequests.length > 0 && (
          <section className={styles.section}>
            <SectionToggle
              label="Requests"
              count={filteredRequests.length}
              open={requestsOpen}
              onToggle={() => setRequestsOpen((v) => !v)}
            />
            {requestsOpen && (
              <div className={styles.sectionBody}>
                {filteredRequests.map((c) => (
                  <button
                    key={`req-${c.name}-${c.originalIndex}`}
                    type="button"
                    className={styles.rowButton}
                    onClick={() => {
                      setSelectedDM(c.originalIndex);
                      onSelectDM?.(c.originalIndex);
                    }}
                  >
                    <ConversationRow
                      name={c.name}
                      preview={c.preview}
                      timestamp={c.timestamp}
                      unread={c.unread}
                      avatarLabel={c.avatarLabel}
                      avatarColor={c.avatarColor}
                    />
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Direct Messages */}
        {hasDMs && (
          <section className={styles.section}>
            <SectionToggle
              label="Direct Messages"
              open={dmsOpen}
              onToggle={() => setDmsOpen((v) => !v)}
            />
            {dmsOpen && (
              <div className={styles.sectionBody}>
                {filteredDMs.length === 0 ? (
                  <p className={styles.empty}>
                    {narrowing ? "No matches" : "No conversations yet"}
                  </p>
                ) : (
                  filteredDMs.map((c) => {
                    const selected = selectedDM === c.originalIndex;
                    return (
                      <button
                        key={`dm-${c.name}-${c.originalIndex}`}
                        type="button"
                        className={[styles.rowButton, selected && styles.rowSelected]
                          .filter(Boolean)
                          .join(" ")}
                        onClick={() => {
                          setSelectedDM(c.originalIndex);
                          onSelectDM?.(c.originalIndex);
                        }}
                      >
                        <ConversationRow
                          name={c.name}
                          preview={c.preview}
                          timestamp={c.timestamp}
                          unread={c.unread}
                          avatarLabel={c.avatarLabel}
                          avatarColor={c.avatarColor}
                        />
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </section>
        )}

        {/* Divider between DMs and AI */}
        {hasDMs && <div className={styles.divider} />}

        {/* Study Buddy (AI) */}
        <section className={styles.section}>
          <SectionToggle
            label="Study Buddy"
            open={aiOpen}
            onToggle={() => setAiOpen((v) => !v)}
            trailing={
              <IconButton
                icon="plus"
                size="sm"
                variant="ghost"
                label="New AI chat"
                onClick={onNewAIChat}
              />
            }
          />
          {aiOpen && (
            <div className={styles.sectionBody}>
              {filteredAI.length === 0 ? (
                <p className={styles.empty}>
                  {narrowing ? "No matches" : "Start your first chat"}
                </p>
              ) : (
                filteredAI.map((c) => {
                  const selected = selectedAI === c.originalIndex;
                  return (
                    <button
                      key={`ai-${c.title}-${c.originalIndex}`}
                      type="button"
                      className={[styles.rowButton, selected && styles.rowSelected]
                        .filter(Boolean)
                        .join(" ")}
                      onClick={() => {
                        setSelectedAI(c.originalIndex);
                        onSelectAI?.(c.originalIndex);
                      }}
                    >
                      <AIConversationRow
                        title={c.title}
                        active={selected}
                        actionSlot={
                          onDeleteAI ? (
                            <IconButton
                              icon="trash-2"
                              size="sm"
                              variant="ghost"
                              label="Delete conversation"
                              onClick={() => onDeleteAI(c.originalIndex)}
                            />
                          ) : undefined
                        }
                      />
                    </button>
                  );
                })
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
