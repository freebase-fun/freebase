import { useState } from "react";
import { Icon } from "../primitives/Icon";
import styles from "./InputListM2m.module.css";

export interface InputListM2mItem {
  id: string;
  title: string;
  subtitle?: string;
}

export interface InputListM2mProps {
  items?: InputListM2mItem[];
  onAddExisting?: () => void;
  onCreateNew?: () => void;
}

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden>
      <path
        d="M11.5 3.5L5.25 9.75L2.5 7"
        stroke="var(--fg-inverted)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function InputListM2m({ items = [], onAddExisting, onCreateNew }: InputListM2mProps) {
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(items.map((i) => i.id)),
  );
  const [searchQuery, setSearchQuery] = useState("");

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className={styles.wrapper}>
      <div className={styles.searchBar}>
        <Icon name="search" size={18} />
        <input
          type="text"
          className={styles.searchInput}
          placeholder="Search items…"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
      </div>
      <div className={styles.table}>
        <div className={styles.tableHeader}>
          <span className={styles.thCheck} />
          <span className={styles.th}>Item</span>
        </div>
        {items.filter((item) =>
          !searchQuery || item.title.toLowerCase().includes(searchQuery.toLowerCase())
        ).map((item) => {
          const checked = selected.has(item.id);
          return (
            <div
              key={item.id}
              className={styles.tableRow}
              onClick={() => toggle(item.id)}
            >
              <span className={`${styles.checkbox} ${checked ? styles.checked : ""}`}>
                {checked && <CheckIcon />}
              </span>
              <div className={styles.itemInfo}>
                <span className={styles.itemTitle}>{item.title}</span>
                {item.subtitle && (
                  <span className={styles.itemSubtitle}>{item.subtitle}</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <div className={styles.actions}>
        <button type="button" className={styles.secondaryBtn} onClick={onAddExisting}>
          <Icon name="add" size={16} />
          Add Existing
        </button>
        <button type="button" className={styles.primaryBtn} onClick={onCreateNew}>
          <Icon name="add" size={16} />
          Create New
        </button>
      </div>
    </div>
  );
}
