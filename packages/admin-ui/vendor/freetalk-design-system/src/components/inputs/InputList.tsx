import { Icon } from "../primitives/Icon";
import styles from "./InputList.module.css";

export interface InputListItem {
  id: string;
  value: string;
}

export interface InputListProps {
  items?: InputListItem[];
  addLabel?: string;
  onAdd?: () => void;
  onRemove?: (id: string) => void;
}

function DragHandle() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" className={styles.dragHandle} aria-hidden>
      <path d="M11 18c0 1.1-.9 2-2 2s-2-.9-2-2 .9-2 2-2 2 .9 2 2zm-2-8c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0-6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm6 4c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z" />
    </svg>
  );
}

export function InputList({
  items = [],
  addLabel = "Add Item",
  onAdd,
  onRemove,
}: InputListProps) {
  return (
    <div className={styles.wrapper}>
      <div className={styles.list}>
        {items.map((item) => (
          <div key={item.id} className={styles.row}>
            <DragHandle />
            <span className={styles.value}>{item.value}</span>
            <button type="button" className={styles.deleteBtn} aria-label="Remove" onClick={() => onRemove?.(item.id)}>
              <Icon name="close" size={16} />
            </button>
          </div>
        ))}
      </div>
      <button type="button" className={styles.addBtn} onClick={onAdd}>
        <Icon name="add" size={18} />
        {addLabel}
      </button>
    </div>
  );
}
