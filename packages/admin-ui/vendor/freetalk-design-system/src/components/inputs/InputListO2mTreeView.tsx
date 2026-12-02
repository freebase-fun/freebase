import { useState, useCallback } from "react";
import { Icon } from "../primitives/Icon";
import styles from "./InputListO2mTreeView.module.css";

export interface TreeNode {
  id: string;
  label: string;
  children?: TreeNode[];
  expanded?: boolean;
}

export interface InputListO2mTreeViewProps {
  nodes?: TreeNode[];
}

function TreeItem({
  node,
  depth,
  expandedMap,
  onToggle,
}: {
  node: TreeNode;
  depth: number;
  expandedMap: Record<string, boolean>;
  onToggle: (id: string) => void;
}) {
  const hasChildren = node.children && node.children.length > 0;
  const isExpanded = expandedMap[node.id] ?? node.expanded ?? false;

  return (
    <>
      <div
        className={styles.node}
        style={{ paddingLeft: depth * 20 + 8 }}
        onClick={hasChildren ? () => onToggle(node.id) : undefined}
      >
        {hasChildren ? (
          <span className={`${styles.arrow} ${isExpanded ? styles.arrowExpanded : ""}`}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <path d="M8.59 16.59L13.17 12 8.59 7.41 10 6l6 6-6 6-1.41-1.41z" />
            </svg>
          </span>
        ) : (
          <span className={styles.spacer} />
        )}
        <span className={styles.icon}>
          <Icon name={hasChildren ? "folder" : "mail"} size={18} />
        </span>
        <span className={styles.label}>{node.label}</span>
      </div>
      {hasChildren && isExpanded && (
        <div className={styles.children}>
          {node.children!.map((child) => (
            <TreeItem
              key={child.id}
              node={child}
              depth={depth + 1}
              expandedMap={expandedMap}
              onToggle={onToggle}
            />
          ))}
        </div>
      )}
    </>
  );
}

export function InputListO2mTreeView({
  nodes = [],
}: InputListO2mTreeViewProps) {
  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    function walk(list: TreeNode[]) {
      for (const n of list) {
        if (n.expanded) initial[n.id] = true;
        if (n.children) walk(n.children);
      }
    }
    walk(nodes);
    return initial;
  });

  const onToggle = useCallback((id: string) => {
    setExpandedMap((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  return (
    <div className={styles.wrapper}>
      {nodes.map((node) => (
        <TreeItem
          key={node.id}
          node={node}
          depth={0}
          expandedMap={expandedMap}
          onToggle={onToggle}
        />
      ))}
    </div>
  );
}
