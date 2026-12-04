import { type ReactNode } from "react";
import styles from "./GroupRaw.module.css";

export interface GroupRawProps {
  children?: ReactNode;
  borderStyle?: "solid" | "dashed" | "none";
}

export function GroupRaw({
  children,
  borderStyle = "solid",
}: GroupRawProps) {
  const cls = [styles.container, styles[borderStyle]].filter(Boolean).join(" ");

  return <div className={cls}>{children}</div>;
}
