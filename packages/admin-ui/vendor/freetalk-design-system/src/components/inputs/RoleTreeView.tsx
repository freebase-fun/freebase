import { useMemo } from "react";
import { Chip } from "../primitives/Chip";
import styles from "./RoleTreeView.module.css";

export interface RoleTreeNode {
  _id: string;
  slug: string;
  name: string;
  isSystem: boolean;
  parentId?: string;
}

export interface RoleTreeViewProps {
  roles?: ReadonlyArray<RoleTreeNode>;
  selectedRoleId?: string | null;
  onSelect?: (roleId: string) => void;
}

interface InternalNode extends RoleTreeNode {
  children: InternalNode[];
  depth: number;
}

function buildTree(roles: ReadonlyArray<RoleTreeNode>): InternalNode[] {
  const byId = new Map<string, InternalNode>();
  for (const r of roles) byId.set(r._id, { ...r, children: [], depth: 0 });

  const roots: InternalNode[] = [];
  for (const node of byId.values()) {
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  function setDepth(node: InternalNode, depth: number, visited: Set<string>) {
    if (visited.has(node._id)) return;
    visited.add(node._id);
    node.depth = depth;
    for (const c of node.children) setDepth(c, depth + 1, visited);
  }
  const visited = new Set<string>();
  for (const r of roots) setDepth(r, 0, visited);

  function sortRecursive(node: InternalNode) {
    node.children.sort((a, b) => a.slug.localeCompare(b.slug));
    for (const c of node.children) sortRecursive(c);
  }
  roots.sort((a, b) => a.slug.localeCompare(b.slug));
  for (const r of roots) sortRecursive(r);

  return roots;
}

const DEFAULT_ROLES: RoleTreeNode[] = [
  { _id: "r1", slug: "admin", name: "Administrator", isSystem: true },
  { _id: "r2", slug: "member", name: "Member", isSystem: true },
  { _id: "r3", slug: "creator", name: "Creator", isSystem: false, parentId: "r2" },
];

export function RoleTreeView({
  roles = DEFAULT_ROLES,
  selectedRoleId = "r1",
  onSelect,
}: RoleTreeViewProps) {
  const tree = useMemo(() => buildTree(roles), [roles]);

  function renderNode(node: InternalNode): React.ReactNode {
    const isSelected = node._id === selectedRoleId;
    return (
      <div key={node._id}>
        <button
          type="button"
          className={[styles.row, isSelected ? styles.rowSelected : ""]
            .filter(Boolean)
            .join(" ")}
          style={{ paddingLeft: `${12 + node.depth * 16}px` }}
          onClick={() => onSelect?.(node._id)}
          aria-pressed={isSelected}
        >
          <span className={styles.bullet} aria-hidden>
            •
          </span>
          <span className={styles.name}>{node.name}</span>
          <span className={styles.slug}>{node.slug}</span>
          {node.isSystem ? (
            <Chip label="System" tone="neutral" small outlined />
          ) : null}
        </button>
        {node.children.map((c) => renderNode(c))}
      </div>
    );
  }

  if (tree.length === 0) {
    return <div className={styles.empty}>Loading roles...</div>;
  }
  return <div className={styles.root}>{tree.map((n) => renderNode(n))}</div>;
}
