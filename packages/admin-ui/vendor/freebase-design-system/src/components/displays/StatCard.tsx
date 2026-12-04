import { type ReactNode } from "react";
import { Card } from "../primitives/Card";
import { Chip } from "../primitives/Chip";
import styles from "./StatCard.module.css";

export interface StatCardTrend {
  value: string;
  direction: "up" | "down" | "flat";
}

export interface StatCardProps {
  value: string | number;
  label: string;
  icon?: ReactNode;
  trend?: StatCardTrend;
}

export type PanelMetricProps = StatCardProps;

export function StatCard({ value, label, icon, trend }: StatCardProps) {
  const trendTone =
    trend?.direction === "up"
      ? "success"
      : trend?.direction === "down"
        ? "danger"
        : "info";

  return (
    <Card>
      <div className={styles.inner}>
        {icon ? <div className={styles.icon}>{icon}</div> : null}
        <div className={styles.value}>{value}</div>
        <div className={styles.label}>{label}</div>
        {trend && (
          <Chip
            label={trend.value}
            tone={trendTone}
            small
            outlined
          />
        )}
      </div>
    </Card>
  );
}

export const PanelMetric = StatCard;
