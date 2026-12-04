import { Avatar } from "../primitives/Avatar";
import { SafeImage } from "../primitives/SafeImage";
import { Chip } from "../primitives/Chip";
import styles from "./UsersTable.module.css";

export interface UsersTableRow {
  _id: string;
  name: string;
  username?: string;
  avatarUrl?: string | null;
  kind: "human" | "ai" | "service_account";
  ownerUsername?: string;
}

export interface UsersTableProps {
  rows?: ReadonlyArray<UsersTableRow>;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
}

function getKindLabel(kind: UsersTableRow["kind"]): string {
  switch (kind) {
    case "ai":
      return "AI Agent";
    case "service_account":
      return "Service Account";
    default:
      return "Human";
  }
}

function getKindTone(kind: UsersTableRow["kind"]): "primary" | "info" | "neutral" {
  switch (kind) {
    case "ai":
      return "primary";
    case "service_account":
      return "info";
    default:
      return "neutral";
  }
}

const DEFAULT_USERS_ROWS: UsersTableRow[] = [
  {
    _id: "u1",
    name: "Elena Rostova",
    username: "elena",
    kind: "human",
  },
  {
    _id: "u2",
    name: "Study Buddy",
    username: "study-buddy",
    kind: "ai",
    ownerUsername: "elena",
  },
];

export function UsersTable({
  rows = DEFAULT_USERS_ROWS,
  selectedId = null,
  onSelect,
}: UsersTableProps) {
  return (
    <div className={styles.scroll} role="grid">
      <table className={styles.table}>
        <thead>
          <tr>
            <th className={styles.colAvatar} aria-label="Name" />
            <th className={styles.colName}>Name</th>
            <th className={styles.colKind}>Kind</th>
            <th className={styles.colOwner}>Owner</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const isSelected = row._id === selectedId;
            return (
              <tr
                key={row._id}
                className={[styles.row, isSelected ? styles.rowSelected : ""]
                  .filter(Boolean)
                  .join(" ")}
                onClick={() => onSelect?.(row._id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect?.(row._id);
                  }
                }}
                role="button"
                tabIndex={0}
              >
                <td className={styles.cellAvatar}>
                  <Avatar size="sm" shape="round">
                    <SafeImage
                      src={row.avatarUrl}
                      alt=""
                      className={styles.avatarImg}
                      fallback={
                        <span className={styles.initials}>
                          {row.name.slice(0, 1).toUpperCase()}
                        </span>
                      }
                    />
                  </Avatar>
                </td>
                <td className={styles.cellName}>
                  <div className={styles.name}>{row.name}</div>
                  {row.username ? (
                    <div className={styles.username}>@{row.username}</div>
                  ) : null}
                </td>
                <td>
                  <Chip
                    label={getKindLabel(row.kind)}
                    tone={getKindTone(row.kind)}
                    small
                  />
                </td>
                <td className={styles.cellOwner}>
                  {row.ownerUsername ? (
                    <span>@{row.ownerUsername}</span>
                  ) : (
                    <span className={styles.muted}>—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
