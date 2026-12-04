import type { ReactNode } from "react";
import styles from "./ContentSection.module.css";

export interface ContentSectionProps {
  label?: string;
  loading?: boolean;
  loadingLabel?: string;
  empty?: boolean;
  emptyMessage?: string;
  children?: ReactNode;
}

export function ContentSection({
  label = "Section",
  loading,
  loadingLabel = "Loading...",
  empty,
  emptyMessage = "No items found",
  children,
}: ContentSectionProps) {
  return (
    <section className={styles.section}>
      <div className={styles.header}>
        <span className={styles.label}>{label}</span>
      </div>
      {loading ? (
        <p className={styles.loading}>{loadingLabel}</p>
      ) : empty ? (
        <p className={styles.empty}>{emptyMessage}</p>
      ) : (
        <div className={styles.scrollRow}>{children}</div>
      )}
    </section>
  );
}
