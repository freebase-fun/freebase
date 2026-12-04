import { type ReactNode } from "react";
import styles from "./TopBar.module.css";

/**
 * L2 Container — system-level notification bar.
 *
 * **Only banners and system notifications belong here.**
 * Navigation, breadcrumbs, titles, action buttons, etc. go in SideBar or FocusPoint.
 *
 * - `banner`   — an AlertBanner or system notification strip
 * - `trailing` — system-level chrome only (e.g. Brain Zone collapse toggle)
 */
export interface TopBarProps {
  banner?: ReactNode;
  trailing?: ReactNode;
}

export function TopBar({ banner, trailing }: TopBarProps) {
  return (
    <header className={styles.root} role="banner">
      {banner != null ? <div className={styles.slot}>{banner}</div> : null}
      {trailing != null ? <div className={styles.trailing}>{trailing}</div> : null}
    </header>
  );
}
