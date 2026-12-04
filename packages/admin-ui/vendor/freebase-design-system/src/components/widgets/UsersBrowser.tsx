import { useMemo, useState } from "react";
import { Button } from "../primitives/Button";
import { Dialog } from "../primitives/Dialog";
import { Icon } from "../primitives/Icon";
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
import { UsersTable, type UsersTableRow } from "../inputs/UsersTable";
import { UserCard } from "../displays/UserCard";
import { CreateUserWizard } from "./CreateUserWizard";
import styles from "./UsersBrowser.module.css";

type KindFilter = "all" | "human" | "ai" | "service_account";
type View = "list" | "grid";

const KIND_CHOICES = [
  { label: "Human", value: "human" },
  { label: "AI agent", value: "ai" },
  { label: "Service account", value: "service_account" },
];

const FILTER_FIELDS: FilterFieldDefinition[] = [
  {
    id: "kind",
    label: "Kind",
    type: "enum",
    operators: ["_eq", "_neq", "_in", "_nin"],
    choices: KIND_CHOICES,
  },
  {
    id: "ownerUsername",
    label: "Owner",
    type: "text",
    operators: ["_icontains", "_empty", "_nempty"],
  },
];

const SORT_FIELDS = [
  { id: "name", label: "Name", kind: "alpha" as const },
  { id: "username", label: "Username", kind: "alpha" as const },
];

function kindFilter(kind: KindFilter): FilterGroupValue | null {
  if (kind === "all") return null;
  return {
    kind: "group",
    id: "root",
    logic: "and",
    children: [
      { kind: "condition", id: "kind", fieldId: "kind", operator: "_eq", value: kind },
    ],
  };
}

export interface UsersBrowserProps {
  rows?: UsersTableRow[];
  loading?: boolean;
  loadingMore?: boolean;
  canLoadMore?: boolean;
  onLoadMore?: () => void;
  onSelectUser?: (row: UsersTableRow) => void;
  initialKind?: KindFilter;
  initialView?: View;
  models?: string[];
  onInviteEmails?: (emails: string[]) => Promise<void> | void;
  onCreateAgent?: (args: {
    name: string;
    username?: string;
    bio?: string;
    systemPrompt?: string;
    defaultModel?: string;
  }) => Promise<void> | void;
}

export function UsersBrowser({
  rows = [],
  loading = false,
  loadingMore = false,
  canLoadMore = false,
  onLoadMore,
  onSelectUser,
  initialKind = "all",
  initialView = "grid",
  models = [],
  onInviteEmails,
  onCreateAgent,
}: UsersBrowserProps) {
  const [filters, setFilters] = useState<FilterGroupValue | null>(() =>
    kindFilter(initialKind),
  );
  const [sort, setSort] = useState<CollectionSortRule | null>(null);
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [view, setView] = useState<View>(initialView);
  const canCreatePeople = !!onInviteEmails || !!onCreateAgent;

  const filtered = useMemo(
    () =>
      sortCollection(
        rows.filter(
          (row) =>
            matchesCollectionSearch(search, row.name, row.username) &&
            matchesCollectionFilter(row, filters),
        ),
        sort,
      ),
    [rows, filters, search, sort],
  );

  function handleSelect(id: string) {
    const row = filtered.find((r) => r._id === id);
    if (row) onSelectUser?.(row);
  }

  return (
    <div className={styles.root}>
      <div className={styles.header}>
        <h1 className={styles.title}>Users</h1>
        <div className={styles.headerActions}>
          <Button
            kind="primary"
            disabled={!canCreatePeople}
            onClick={() => setCreateOpen(true)}
          >
            <Icon name="plus" size={16} />
            User
          </Button>
        </div>
      </div>

      <div className={styles.toolbar}>
        <div className={styles.controls}>
          <CollectionControls
            search={{
              value: search,
              onChange: setSearch,
              placeholder: "Search by name or username",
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
              label: "Sort people",
            }}
          />
        </div>
        <div className={styles.viewToggle}>
          <button
            type="button"
            onClick={() => setView("grid")}
            className={view === "grid" ? styles.viewBtnActive : styles.viewBtn}
          >
            <Icon name="layout-dashboard" size={16} />
          </button>
          <button
            type="button"
            onClick={() => setView("list")}
            className={view === "list" ? styles.viewBtnActive : styles.viewBtn}
          >
            <Icon name="list" size={16} />
          </button>
        </div>
      </div>

      {loading ? (
        <div className={styles.empty}>Loading users…</div>
      ) : filtered.length === 0 ? (
        <div className={styles.empty}>No users found</div>
      ) : view === "list" ? (
        <UsersTable
          rows={filtered}
          selectedId={null}
          onSelect={handleSelect}
        />
      ) : (
        <div className={styles.cardGrid}>
          {filtered.map((row) => (
            <UserCard
              key={row._id}
              avatarUrl={row.avatarUrl ?? undefined}
              name={row.name}
              username={row.username}
              kind={row.kind}
              ownerUsername={row.ownerUsername}
              onClick={() => handleSelect(row._id)}
            />
          ))}
        </div>
      )}

      {loadingMore ? (
        <div className={styles.empty}>Loading users…</div>
      ) : canLoadMore && onLoadMore ? (
        <footer className={styles.pager}>
          <Button kind="info" outlined onClick={onLoadMore}>
            Load more
          </Button>
        </footer>
      ) : null}

      <Dialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        maxWidth="720px"
      >
        <CreateUserWizard
          onClose={() => setCreateOpen(false)}
          models={models}
          onInviteEmails={onInviteEmails}
          onCreateAgent={onCreateAgent}
        />
      </Dialog>
    </div>
  );
}
