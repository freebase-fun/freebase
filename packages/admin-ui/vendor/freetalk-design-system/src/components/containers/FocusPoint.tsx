import { type ReactNode } from "react";
import styles from "./FocusPoint.module.css";

export interface FocusPointProps {
  children: ReactNode;
  overlay?: ReactNode;
}

export function FocusPoint({ children, overlay }: FocusPointProps) {
  return (
    <main className={styles.root} role="main">
      <div className={styles.scroll}>{children}</div>
      {overlay}
    </main>
  );
}
