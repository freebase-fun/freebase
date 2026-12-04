import styles from "./MetricList.module.css";

export interface MetricRow {
  label: string;
  value: string;
  change?: string;
  trend?: "up" | "down" | "neutral";
}

export interface MetricListProps {
  title?: string;
  rows: MetricRow[];
}

export function MetricList({ title, rows }: MetricListProps) {
  return (
    <div className={styles.root}>
      {title && <h3 className={styles.title}>{title}</h3>}
      <ul className={styles.list}>
        {rows.map((row, i) => (
          <li key={i} className={styles.row}>
            <span className={styles.rowLabel}>{row.label}</span>
            <div className={styles.rowRight}>
              <span className={styles.rowValue}>{row.value}</span>
              {row.change && (
                <span className={`${styles.change} ${styles[row.trend ?? "neutral"]}`}>
                  {row.trend === "up" ? "↑" : row.trend === "down" ? "↓" : "–"} {row.change}
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
