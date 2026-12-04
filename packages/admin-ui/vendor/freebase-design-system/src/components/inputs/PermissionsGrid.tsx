import { useMemo } from "react";
import styles from "./PermissionsGrid.module.css";

export type GridAction = "read" | "create" | "update" | "delete";

export interface GridPermission {
  _id: string;
  policyId?: string;
  collection: string;
  action: GridAction | "share" | "*";
  permissionRule: unknown;
}

export interface PermissionsGridProps {
  collections?: ReadonlyArray<string>;
  permissions?: ReadonlyArray<GridPermission>;
  onCellClick?: (args: {
    collection: string;
    action: GridAction;
    existing: GridPermission | null;
  }) => void;
}

const ACTIONS: ReadonlyArray<GridAction> = [
  "read",
  "create",
  "update",
  "delete",
];

function isWildcard(rule: unknown): boolean {
  return (
    rule !== null &&
    typeof rule === "object" &&
    Object.keys(rule as Record<string, unknown>).length === 0
  );
}

const DEFAULT_COLLECTIONS = ["nodes", "profiles", "connections", "entries"];
const DEFAULT_PERMISSIONS: GridPermission[] = [
  { _id: "p1", collection: "nodes", action: "read", permissionRule: {} },
  { _id: "p2", collection: "nodes", action: "create", permissionRule: { authorId: "$SELF" } },
  { _id: "p3", collection: "profiles", action: "read", permissionRule: {} },
];

export function PermissionsGrid({
  collections = DEFAULT_COLLECTIONS,
  permissions = DEFAULT_PERMISSIONS,
  onCellClick,
}: PermissionsGridProps) {
  const byCell = useMemo(() => {
    const map = new Map<string, GridPermission>();
    for (const p of permissions) {
      if (p.action === "*") {
        for (const a of ACTIONS) {
          map.set(`${p.collection}:${a}`, p);
        }
        continue;
      }
      if (
        p.action === "read" ||
        p.action === "create" ||
        p.action === "update" ||
        p.action === "delete"
      ) {
        map.set(`${p.collection}:${p.action}`, p);
      }
    }
    return map;
  }, [permissions]);

  return (
    <div className={styles.scroll}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th className={styles.headCollection}>Collection</th>
            {ACTIONS.map((a) => (
              <th key={a} className={styles.headAction}>
                {a.charAt(0).toUpperCase() + a.slice(1)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {collections.map((collection) => (
            <tr key={collection}>
              <td className={styles.cellCollection}>{collection}</td>
              {ACTIONS.map((action) => {
                const existing = byCell.get(`${collection}:${action}`) ?? null;
                const wildcard = existing && isWildcard(existing.permissionRule);
                let toneClass = styles.cellEmpty;
                let glyph = "–";
                let label = "No access";
                if (wildcard) {
                  toneClass = styles.cellWildcard;
                  glyph = "✓";
                  label = "Unconditional access";
                } else if (existing) {
                  toneClass = styles.cellCustom;
                  glyph = "●";
                  label = "Custom rule";
                }
                return (
                  <td key={action} className={styles.cellAction}>
                    <button
                      type="button"
                      className={[styles.cellBtn, toneClass].join(" ")}
                      onClick={() =>
                        onCellClick?.({ collection, action, existing })
                      }
                      aria-label={`${collection} → ${action}: ${label}`}
                      title={label}
                    >
                      <span aria-hidden>{glyph}</span>
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
