import { type ReactNode } from "react";
import styles from "./TextOverflow.module.css";

export interface TextOverflowProps {
  mode?: "truncate" | "clamp";
  lines?: number;
  children: ReactNode;
}

export function TextOverflow({
  mode = "truncate",
  lines = 2,
  children,
}: TextOverflowProps) {
  if (mode === "truncate") {
    return <span className={styles.truncate}>{children}</span>;
  }

  return (
    <span
      className={styles.clamp}
      style={{ WebkitLineClamp: lines }}
    >
      {children}
    </span>
  );
}
