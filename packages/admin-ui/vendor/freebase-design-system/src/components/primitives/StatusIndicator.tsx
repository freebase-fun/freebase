import styles from "./StatusIndicator.module.css";

export interface StatusIndicatorProps {
  variant?: "recording" | "live" | "active";
  size?: "sm" | "md";
  label?: string;
}

export function StatusIndicator({
  variant = "recording",
  size = "sm",
  label,
}: StatusIndicatorProps) {
  return (
    <span
      className={`${styles.root} ${styles[variant]} ${styles[size]}`}
      role="status"
      aria-label={label ?? variant}
    >
      <span className={styles.ping} />
      <span className={styles.dot} />
    </span>
  );
}
