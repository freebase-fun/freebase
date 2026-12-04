import { type ReactNode } from "react";
import styles from "./ListRow.module.css";

export interface ListRowProps {
  /** Avatar, icon, or thumbnail slot */
  leading?: ReactNode;
  title: string;
  /** When provided, the row renders in two-line "rich" mode */
  subtitle?: string;
  /** Chip, timestamp, action buttons, etc. */
  trailing?: ReactNode;
  active?: boolean;
  /** Bolder subtitle for unread-style emphasis */
  emphasis?: boolean;
}

export function ListRow({
  leading,
  title,
  subtitle,
  trailing,
  active = false,
  emphasis = false,
}: ListRowProps) {
  const rich = subtitle != null;
  const rowCls = [
    styles.row,
    rich ? styles.rich : styles.compact,
    active && styles.active,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={rowCls} data-active={active || undefined}>
      {leading != null ? (
        <span className={styles.leading} aria-hidden>
          {leading}
        </span>
      ) : null}
      <div className={styles.body}>
        <div className={styles.titleRow}>
          <span className={styles.title}>{title}</span>
          {trailing != null ? (
            <span className={styles.trailing}>{trailing}</span>
          ) : null}
        </div>
        {subtitle != null ? (
          <p
            className={[styles.subtitle, emphasis && styles.subtitleEmphasis]
              .filter(Boolean)
              .join(" ")}
          >
            {subtitle}
          </p>
        ) : null}
      </div>
    </div>
  );
}
