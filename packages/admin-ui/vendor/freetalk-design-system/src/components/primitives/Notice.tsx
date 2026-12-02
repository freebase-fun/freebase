import { type ReactNode } from "react";
import styles from "./Notice.module.css";

export interface NoticeProps {
  type: "info" | "success" | "warning" | "danger";
  title: string;
  children: ReactNode;
}

const typeIcons: Record<NoticeProps["type"], string> = {
  info: "\u2139",
  success: "\u2713",
  warning: "\u26A0",
  danger: "\u2715",
};

export function Notice({ type, title, children }: NoticeProps) {
  const cls = [styles.notice, styles[type]].filter(Boolean).join(" ");

  return (
    <div className={cls}>
      <div className={styles.icon} aria-hidden>
        {typeIcons[type]}
      </div>
      <div className={styles.body}>
        <p className={styles.title}>{title}</p>
        {children}
      </div>
    </div>
  );
}
