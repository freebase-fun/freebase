import { type ReactNode } from "react";
import styles from "./Badge.module.css";

export interface BadgeProps {
  value?: string | number;
  dot?: boolean;
  children: ReactNode;
}

export function Badge({ value, dot, children }: BadgeProps) {
  const cls = [styles.badge, dot && styles.dot].filter(Boolean).join(" ");

  return (
    <span className={styles.wrapper}>
      <span className={cls}>{dot ? null : value}</span>
      {children}
    </span>
  );
}
