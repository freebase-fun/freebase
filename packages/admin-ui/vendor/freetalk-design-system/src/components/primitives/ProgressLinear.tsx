import styles from "./ProgressLinear.module.css";

export interface ProgressLinearProps {
  percent: number;
  color?: "primary" | "info" | "success" | "muted";
  indeterminate?: boolean;
}

export function ProgressLinear({
  percent,
  color = "primary",
  indeterminate,
}: ProgressLinearProps) {
  const fillCls = [
    styles.fill,
    styles[color],
    indeterminate && styles.indeterminate,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={styles.track}>
      <div
        className={fillCls}
        style={indeterminate ? undefined : { width: `${percent}%` }}
      />
    </div>
  );
}
