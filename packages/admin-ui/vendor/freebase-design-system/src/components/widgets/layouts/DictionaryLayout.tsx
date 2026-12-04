import type { ReactNode } from "react";
import styles from "./DictionaryLayout.module.css";

export interface DictionaryLayoutProps {
  /** The dictionary entry (DictionaryBiteClient). */
  children: ReactNode;
  practiceHref?: string;
  practiceLabel?: string;
}

/** Centers a dictionary entry in the FocusPoint, with an optional practice CTA. */
export function DictionaryLayout({
  children,
  practiceHref,
  practiceLabel = "Practice this word",
}: DictionaryLayoutProps) {
  return (
    <section className={styles.root}>
      <div className={styles.container}>
        {children}
        {practiceHref && (
          <div className={styles.ctaBlock}>
            <a href={practiceHref} className={styles.ctaBtn}>
              {practiceLabel}
            </a>
          </div>
        )}
      </div>
    </section>
  );
}
