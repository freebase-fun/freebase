import { type ReactNode } from "react";
import styles from "./ContentDrafter.module.css";

export interface ContentDrafterProps {
  children?: ReactNode;
  preview?: ReactNode;
}

export function ContentDrafter({ children, preview }: ContentDrafterProps) {
  return (
    <div className={styles.root}>
      <div className={styles.toolbar} aria-label="Editor toolbar" />
      <div className={styles.panes}>
        <div className={styles.pane}>
          <div className={styles.paneHead}>Editor</div>
          <div className={styles.paneBody}>{children}</div>
        </div>
        <div className={styles.pane}>
          <div className={styles.paneHead}>Preview</div>
          <div className={styles.paneBody}>{preview}</div>
        </div>
      </div>
    </div>
  );
}
