import styles from "./BarChart.module.css";

export interface BarChartItem {
  label: string;
  value: number;
  color?: string;
}

export interface BarChartProps {
  title?: string;
  items: BarChartItem[];
  height?: number;
  color?: string;
}

export function BarChart({ title, items, height = 160, color = "var(--semantic-primary)" }: BarChartProps) {
  const max = Math.max(...items.map((d) => d.value), 1);

  return (
    <div className={styles.root}>
      {title && <h3 className={styles.title}>{title}</h3>}
      <div className={styles.chart} style={{ height }}>
        {items.map((item, i) => (
          <div key={i} className={styles.barGroup}>
            <div className={styles.barTrack} style={{ height: "100%" }}>
              <div
                className={styles.bar}
                style={{
                  height: `${(item.value / max) * 100}%`,
                  background: item.color ?? color,
                }}
              >
                <span className={styles.barValue}>{item.value}</span>
              </div>
            </div>
            <div className={styles.axisLine} />
            <span className={styles.barLabel}>{item.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
