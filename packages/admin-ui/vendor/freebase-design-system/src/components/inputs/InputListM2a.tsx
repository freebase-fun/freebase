import { Icon } from "../primitives/Icon";
import styles from "./InputListM2a.module.css";

export interface InputListM2aItem {
  id: string;
  collection: string;
  title: string;
  icon?: string;
}

export interface InputListM2aProps {
  items?: InputListM2aItem[];
  onAdd?: () => void;
  onOpen?: (id: string) => void;
}

const collectionColors: Record<string, { bg: string; fg: string }> = {
  Article: { bg: "var(--tint-primary)", fg: "var(--semantic-primary)" },
  Video: { bg: "var(--tint-danger)", fg: "var(--semantic-danger)" },
  Page: { bg: "var(--tint-success)", fg: "var(--tint-success-fg)" },
  Image: { bg: "var(--tint-warning)", fg: "var(--tint-warning-fg)" },
};

function getCollectionStyle(collection: string) {
  return collectionColors[collection] ?? {
    bg: "var(--bg-normal)",
    fg: "var(--fg-subdued)",
  };
}

export function InputListM2a({ items = [], onAdd, onOpen }: InputListM2aProps) {
  return (
    <div className={styles.wrapper}>
      <div className={styles.list}>
        {items.map((item) => {
          const colStyle = getCollectionStyle(item.collection);
          return (
            <div key={item.id} className={styles.row}>
              <span
                className={styles.badge}
                style={{ background: colStyle.bg, color: colStyle.fg }}
              >
                <Icon name={item.icon ?? "folder"} size={14} />
                {item.collection}
              </span>
              <span className={styles.title}>{item.title}</span>
              <button type="button" className={styles.actionBtn} aria-label="Open" onClick={() => onOpen?.(item.id)}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                  <path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" />
                </svg>
              </button>
            </div>
          );
        })}
      </div>
      <button type="button" className={styles.addBtn} onClick={onAdd}>
        <Icon name="add" size={18} />
        Add Item
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style={{ marginLeft: "auto" }} aria-hidden>
          <path d="M7 10l5 5 5-5z" />
        </svg>
      </button>
    </div>
  );
}
