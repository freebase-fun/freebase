import { Icon } from "../primitives/Icon";
import styles from "./InputCollectionItemDropdown.module.css";

export interface CollectionItem {
  name: string;
  icon?: string;
}

export interface InputCollectionItemDropdownProps {
  value?: string;
  collections?: CollectionItem[];
  placeholder?: string;
  open?: boolean;
  onToggleOpen?: () => void;
  onSelect?: (name: string) => void;
}

export function InputCollectionItemDropdown({
  value,
  collections = [],
  placeholder = "Choose a collection…",
  open = false,
  onToggleOpen,
  onSelect,
}: InputCollectionItemDropdownProps) {
  const selected = collections.find((c) => c.name === value);

  const triggerCls = [styles.trigger, open && styles.triggerOpen]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={styles.wrapper}>
      <div className={triggerCls} onClick={onToggleOpen}>
        <div className={styles.triggerContent}>
          {selected ? (
            <>
              <Icon name={selected.icon ?? "folder"} size={20} />
              <span className={styles.triggerText}>{selected.name}</span>
            </>
          ) : (
            <span className={styles.placeholder}>{placeholder}</span>
          )}
        </div>
        <span className={styles.chevron} aria-hidden>▾</span>
      </div>

      {open && collections.length > 0 && (
        <div className={styles.panel}>
          {collections.map((col) => {
            const optCls = [styles.option, col.name === value && styles.selected]
              .filter(Boolean)
              .join(" ");
            return (
              <div
                key={col.name}
                className={optCls}
                onClick={() => onSelect?.(col.name)}
              >
                <Icon name={col.icon ?? "folder"} size={18} />
                <span>{col.name}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
