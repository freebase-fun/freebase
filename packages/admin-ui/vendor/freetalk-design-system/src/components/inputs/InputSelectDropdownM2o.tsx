import { Icon } from "../primitives/Icon";
import { Input } from "../primitives/Input";
import styles from "./InputSelectDropdownM2o.module.css";

export interface M2oItem {
  id: string;
  label: string;
  icon?: string;
  selected?: boolean;
}

export interface InputSelectDropdownM2oProps {
  value?: string;
  displayTemplate?: string;
  items?: M2oItem[];
  open?: boolean;
}

export function InputSelectDropdownM2o({
  value,
  items = [],
  open,
}: InputSelectDropdownM2oProps) {
  const selectedItem = items.find((i) => i.selected || i.id === value);

  return (
    <div className={styles.wrapper}>
      <div className={`${styles.trigger} ${open ? styles.triggerOpen : ""}`}>
        {selectedItem ? (
          <span className={styles.selectedRow}>
            <Icon name={selectedItem.icon ?? "folder"} size={18} />
            <span>{selectedItem.label}</span>
          </span>
        ) : (
          <span className={styles.placeholder}>Select an item…</span>
        )}
        <span className={styles.chevron} aria-hidden>▾</span>
      </div>

      {open && (
        <div className={styles.dropdown}>
          <div className={styles.searchWrap}>
            <Input placeholder="Search items…" prefix={<Icon name="search" size={18} />} />
          </div>
          <div className={styles.list}>
            {items.map((item) => (
              <div
                key={item.id}
                className={`${styles.item} ${item.selected ? styles.itemSelected : ""}`}
              >
                <Icon name={item.icon ?? "folder"} size={18} />
                <span>{item.label}</span>
                {item.selected && (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" className={styles.check} aria-hidden>
                    <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
                  </svg>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
