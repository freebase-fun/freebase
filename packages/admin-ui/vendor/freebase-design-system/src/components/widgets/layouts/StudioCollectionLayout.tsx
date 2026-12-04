import type { ReactNode } from "react";
import styles from "./StudioCollectionLayout.module.css";

export interface StudioCollectionLayoutProps {
  /** StudioDocumentList. */
  children: ReactNode;
  /** Pagination row (e.g. a "Load more" Button). */
  footer?: ReactNode;
}

/** Studio content list page frame. */
export function StudioCollectionLayout({ children, footer }: StudioCollectionLayoutProps) {
  return (
    <div className={styles.page}>
      {children}
      {footer ? <div className={styles.loadMore}>{footer}</div> : null}
    </div>
  );
}
