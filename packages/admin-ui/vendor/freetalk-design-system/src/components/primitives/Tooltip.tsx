import { type ReactNode } from "react";
import styles from "./Tooltip.module.css";

export interface TooltipProps {
  content: string;
  side?: "top" | "bottom" | "left" | "right";
  children: ReactNode;
}

export function Tooltip({ content, side = "top", children }: TooltipProps) {
  return (
    <span className={styles.wrapper}>
      {children}
      <span className={`${styles.tip} ${styles[side]}`}>{content}</span>
    </span>
  );
}