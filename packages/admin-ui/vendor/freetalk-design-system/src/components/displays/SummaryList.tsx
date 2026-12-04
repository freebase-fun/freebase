import styles from "./SummaryList.module.css";

export interface ListItem {
  label: string;
  value?: string;
  iconColor?: string;
  iconLabel?: string;
}

export interface SummaryListProps {
  title?: string;
  items: ListItem[];
}

export function SummaryList({ title, items }: SummaryListProps) {
  return (
    <div className={styles.root}>
      {title && <h3 className={styles.title}>{title}</h3>}
      <ul className={styles.list}>
        {items.map((item, i) => (
          <li key={i} className={styles.item}>
            <div className={styles.itemLeft}>
              {item.iconColor && (
                <span className={styles.icon} style={{ background: item.iconColor }}>
                  {item.iconLabel ?? item.label.charAt(0)}
                </span>
              )}
              <span className={styles.itemLabel}>{item.label}</span>
            </div>
            {item.value !== undefined && (
              <span className={styles.itemValue}>{item.value}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
