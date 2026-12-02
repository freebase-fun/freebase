import { type ReactNode, useState } from "react";
import styles from "./Detail.module.css";

export interface DetailProps {
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
}

export function Detail({ title, defaultOpen = false, children }: DetailProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className={styles.wrapper}>
      <button
        type="button"
        className={styles.header}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={[styles.chevron, open && styles.open].filter(Boolean).join(" ")}>
          ▸
        </span>
        {title}
      </button>
      {open && <div className={styles.body}>{children}</div>}
    </div>
  );
}
