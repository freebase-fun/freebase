import { Icon } from "../primitives/Icon";
import styles from "./InputListO2m.module.css";

export interface InputListO2mItem {
  id: string;
  title: string;
  subtitle?: string;
  status?: "published" | "draft" | "archived";
}

export interface InputListO2mProps {
  items?: InputListO2mItem[];
  onAdd?: () => void;
  onRowClick?: (id: string) => void;
}

const statusConfig: Record<string, { color: string; label: string }> = {
  published: { color: "var(--semantic-success)", label: "Published" },
  draft: { color: "var(--semantic-warning)", label: "Draft" },
  archived: { color: "var(--fg-muted)", label: "Archived" },
};

export function InputListO2m({ items = [], onAdd, onRowClick }: InputListO2mProps) {
  return (
    <div className={styles.wrapper}>
      <div className={styles.header}>
        <span className={styles.count}>{items.length} items</span>
        <button type="button" className={styles.addBtn} onClick={onAdd}>
          <Icon name="add" size={16} />
          Add New
        </button>
      </div>
      <div className={styles.list}>
        {items.map((item) => {
          const sc = statusConfig[item.status ?? "draft"];
          return (
            <div key={item.id} className={styles.row} onClick={() => onRowClick?.(item.id)}>
              <span
                className={styles.statusDot}
                style={{ background: sc.color }}
                title={sc.label}
              />
              <div className={styles.itemInfo}>
                <span className={styles.itemTitle}>{item.title}</span>
                {item.subtitle && (
                  <span className={styles.itemSubtitle}>{item.subtitle}</span>
                )}
              </div>
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="currentColor"
                className={styles.chevron}
                aria-hidden
              >
                <path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" />
              </svg>
            </div>
          );
        })}
      </div>
    </div>
  );
}
