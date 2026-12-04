import styles from "./Chip.module.css";
import { SkeletonLoader } from "./SkeletonLoader";

export interface ChipProps {
  label: string;
  tone?: "primary" | "info" | "success" | "warning" | "danger" | "neutral";
  outlined?: boolean;
  small?: boolean;
  active?: boolean;
  loading?: boolean;
  onClick?: () => void;
  onClose?: () => void;
}

export function Chip({
  label,
  tone = "primary",
  outlined,
  small,
  active,
  loading,
  onClick,
  onClose,
}: ChipProps) {
  if (loading) {
    return <SkeletonLoader variant="pill" animation="shimmer" width={60} height={22} />;
  }

  const cls = [
    styles.chip,
    styles[tone],
    outlined && styles.outlined,
    small && styles.small,
    active && styles.active,
  ]
    .filter(Boolean)
    .join(" ");

  if (onClick) {
    return (
      <button type="button" className={cls} onClick={onClick}>
        {label}
        {onClose ? (
          <span
            role="button"
            tabIndex={-1}
            className={styles.closeBtn}
            aria-label={`Remove ${label}`}
            onClick={(e) => { e.stopPropagation(); onClose(); }}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden>
              <path
                d="M4 4l6 6M10 4l-6 6"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </span>
        ) : null}
      </button>
    );
  }

  return (
    <span className={cls}>
      {label}
      {onClose ? (
        <button
          type="button"
          className={styles.closeBtn}
          aria-label={`Remove ${label}`}
          onClick={onClose}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden>
            <path
              d="M4 4l6 6M10 4l-6 6"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
      ) : null}
    </span>
  );
}
