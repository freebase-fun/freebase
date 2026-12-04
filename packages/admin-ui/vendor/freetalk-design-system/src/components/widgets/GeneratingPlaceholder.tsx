import { Icon } from "../primitives/Icon";
import styles from "./GeneratingPlaceholder.module.css";

export interface GeneratingPlaceholderProps {
  onScore?: (score: number, payload?: Record<string, unknown>) => void;
  label?: string;
  skipLabel?: string;
}

export function GeneratingPlaceholder({
  onScore,
  label = "Generating exercise...",
  skipLabel = "Skip",
}: GeneratingPlaceholderProps) {
  return (
    <div className={styles.wrap}>
      <span className={styles.spinner}>
        <Icon name="sparkles" size={28} color="var(--fg-subdued)" />
      </span>
      <p className={styles.label}>{label}</p>
      <button type="button" className={styles.skip} onClick={() => onScore?.(0)}>
        {skipLabel}
      </button>
    </div>
  );
}
