import { Chip } from "../primitives/Chip";
import { Checkbox } from "../primitives/Checkbox";
import { Icon } from "../primitives/Icon";
import styles from "./InputCollectionItemMultipleDropdown.module.css";

export interface CollectionItem {
  name: string;
  icon?: string;
}

export interface InputCollectionItemMultipleDropdownProps {
  value?: string[];
  collections?: CollectionItem[];
  placeholder?: string;
  open?: boolean;
  onToggleOpen?: () => void;
  onSelect?: (name: string) => void;
  onRemove?: (name: string) => void;
}

export function InputCollectionItemMultipleDropdown({
  value = [],
  collections = [],
  placeholder = "Select collections…",
  open = false,
  onToggleOpen,
  onSelect,
  onRemove,
}: InputCollectionItemMultipleDropdownProps) {
  const selectedSet = new Set(value);

  const triggerCls = [styles.trigger, open && styles.triggerOpen]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={styles.wrapper}>
      <div className={triggerCls} onClick={onToggleOpen}>
        <div className={styles.chips}>
          {value.length === 0 && (
            <span className={styles.placeholder}>{placeholder}</span>
          )}
          {value.map((v) => (
            <Chip key={v} label={v} small onClose={() => onRemove?.(v)} />
          ))}
        </div>
        <span className={styles.chevron} aria-hidden>▾</span>
      </div>

      {open && collections.length > 0 && (
        <div className={styles.panel}>
          {collections.map((col) => (
            <div key={col.name} className={styles.optionRow}>
              <Checkbox
                checked={selectedSet.has(col.name)}
                onChange={() => {
                  if (selectedSet.has(col.name)) {
                    onRemove?.(col.name);
                  } else {
                    onSelect?.(col.name);
                  }
                }}
              />
              <Icon name={col.icon ?? "folder"} size={18} />
              <span className={styles.optionLabel}>{col.name}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
