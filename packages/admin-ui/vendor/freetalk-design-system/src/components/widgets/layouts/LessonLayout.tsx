import type { ReactNode } from "react";
import styles from "./LessonLayout.module.css";

export interface LessonLayoutProps {
  /** LessonToolbar. */
  toolbar: ReactNode;
  /** LessonPlayer. */
  children: ReactNode;
}

/** Lesson route frame: toolbar above a full-height player. */
export function LessonLayout({ toolbar, children }: LessonLayoutProps) {
  return (
    <div className={styles.root}>
      {toolbar}
      <div className={styles.content}>
        <div className={styles.main}>{children}</div>
      </div>
    </div>
  );
}
