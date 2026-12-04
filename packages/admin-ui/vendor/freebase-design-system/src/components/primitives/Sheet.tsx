import { type ReactNode } from "react";
import styles from "./Sheet.module.css";

export interface SheetProps {
  elevation?: "flat" | "raised" | "elevated";
  children: ReactNode;
}

export function Sheet({ elevation = "flat", children }: SheetProps) {
  const cls = [styles.sheet, styles[elevation]].join(" ");
  return <div className={cls}>{children}</div>;
}
