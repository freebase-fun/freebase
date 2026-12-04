import styles from "./DotIndicator.module.css";

export interface DotIndicatorProps {
  total: number;
  active: number;
  onSelect?: (index: number) => void;
  size?: "sm" | "md";
  ariaLabel?: string;
}

export function DotIndicator({
  total,
  active,
  onSelect,
  size = "sm",
  ariaLabel = "Pagination",
}: DotIndicatorProps) {
  return (
    <div className={styles.root} role="tablist" aria-label={ariaLabel}>
      {Array.from({ length: total }, (_, i) => (
        <button
          key={i}
          type="button"
          role="tab"
          aria-selected={i === active}
          aria-label={`Page ${i + 1}`}
          className={`${styles.dot} ${i === active ? styles.active : ""} ${styles[size]}`}
          onClick={() => onSelect?.(i)}
          disabled={!onSelect}
        />
      ))}
    </div>
  );
}
