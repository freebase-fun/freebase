import { type ReactNode } from "react";
import styles from "./SideBar.module.css";

export interface SideBarProps {
  title?: string;
  header?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
}

export function SideBar({ title, header, children, footer }: SideBarProps) {
  const label = title ?? "Sidebar";
  return (
    <aside className={styles.root} aria-label={label}>
      {header != null ? (
        <div className={styles.header}>{header}</div>
      ) : title != null ? (
        <header className={styles.header}>
          <h2 className={styles.title}>{title}</h2>
        </header>
      ) : null}
      <div className={styles.body}>{children}</div>
      {footer != null && <div className={styles.footer}>{footer}</div>}
    </aside>
  );
}
