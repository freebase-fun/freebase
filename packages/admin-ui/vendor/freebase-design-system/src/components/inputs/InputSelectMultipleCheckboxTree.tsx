import { Checkbox } from "../primitives/Checkbox";
import styles from "./InputSelectMultipleCheckboxTree.module.css";

export interface TreeNode {
  label: string;
  value: string;
  checked?: boolean;
  children?: TreeNode[];
}

export interface InputSelectMultipleCheckboxTreeProps {
  nodes?: TreeNode[];
  onCheck?: (value: string, checked: boolean) => void;
  onToggle?: (value: string) => void;
  expandedKeys?: Set<string>;
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden
      className={open ? styles.chevronOpen : styles.chevron}
    >
      <path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" />
    </svg>
  );
}

function getParentState(children: TreeNode[]): { checked: boolean; indeterminate: boolean } {
  const total = children.length;
  const checkedCount = children.filter((c) => c.checked).length;
  if (checkedCount === 0) return { checked: false, indeterminate: false };
  if (checkedCount === total) return { checked: true, indeterminate: false };
  return { checked: false, indeterminate: true };
}

function TreeItem({
  node,
  onCheck,
  onToggle,
  expandedKeys,
  depth = 0,
}: {
  node: TreeNode;
  onCheck?: (value: string, checked: boolean) => void;
  onToggle?: (value: string) => void;
  expandedKeys: Set<string>;
  depth?: number;
}) {
  const hasChildren = node.children && node.children.length > 0;
  const parentState = hasChildren ? getParentState(node.children!) : null;
  const expanded = expandedKeys.has(node.value);

  return (
    <div className={styles.node} style={{ paddingLeft: depth * 20 }}>
      <div className={styles.row}>
        {hasChildren ? (
          <button
            type="button"
            className={styles.toggleBtn}
            onClick={() => onToggle?.(node.value)}
          >
            <ChevronIcon open={expanded} />
          </button>
        ) : (
          <span className={styles.spacer} />
        )}
        <Checkbox
          checked={parentState ? parentState.checked : node.checked}
          indeterminate={parentState?.indeterminate}
          label={node.label}
          onChange={(checked) => onCheck?.(node.value, checked)}
        />
      </div>
      {hasChildren && expanded && (
        <div className={styles.children}>
          {node.children!.map((child) => (
            <TreeItem
              key={child.value}
              node={child}
              onCheck={onCheck}
              onToggle={onToggle}
              expandedKeys={expandedKeys}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function InputSelectMultipleCheckboxTree({
  nodes = [],
  onCheck,
  onToggle,
  expandedKeys = new Set<string>(),
}: InputSelectMultipleCheckboxTreeProps) {
  return (
    <div className={styles.tree}>
      {nodes.map((node) => (
        <TreeItem
          key={node.value}
          node={node}
          onCheck={onCheck}
          onToggle={onToggle}
          expandedKeys={expandedKeys}
        />
      ))}
    </div>
  );
}
