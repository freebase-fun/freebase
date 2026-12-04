import { type ReactNode } from "react";
import styles from "./AppShell.module.css";

export interface AppShellProps {
  topBar?: ReactNode;
  navigator: ReactNode;
  sideBar?: ReactNode;
  children: ReactNode;
  /** Right-hand companion slot. */
  brainZone?: ReactNode;
  /** @deprecated Use brainZone. */
  studyBuddy?: ReactNode;
  width?: number;
  height?: number;
}

export function AppShell({
  topBar,
  navigator: navigatorNode,
  sideBar,
  children,
  brainZone,
  studyBuddy,
  width,
  height,
}: AppShellProps) {
  const rightSlot = brainZone ?? studyBuddy;

  const contentCls = [
    styles.content,
    sideBar != null ? styles.withSide : styles.withoutSide,
    rightSlot != null ? styles.withBrainZone : styles.withoutBrainZone,
  ].join(" ");

  return (
    <div className={styles.shell} style={{ width, height }}>
      <div className={styles.nav}>{navigatorNode}</div>
      <div className={styles.right}>
        {topBar != null ? <div className={styles.topBar}>{topBar}</div> : null}
        <div className={contentCls}>
          {sideBar != null ? <div className={styles.side}>{sideBar}</div> : null}
          <div className={styles.main}>{children}</div>
          {rightSlot != null ? <div className={styles.brainZone}>{rightSlot}</div> : null}
        </div>
      </div>
    </div>
  );
}
