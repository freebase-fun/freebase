import { type ReactNode, type CSSProperties } from "react";
import styles from "./Reveal.module.css";

export interface RevealProps {
  open: boolean;
  children: ReactNode;
  className?: string;
  /** Duration in ms (default 220) */
  duration?: number;
}

/**
 * Smoothly reveals/collapses children using CSS grid height animation + fade.
 * Content stays in the DOM so transitions work in both directions.
 */
export function Reveal({ open, children, className, duration = 220 }: RevealProps) {
  return (
    <div
      className={`${styles.root} ${open ? styles.open : ""} ${className ?? ""}`}
      style={{ "--reveal-duration": `${duration}ms` } as CSSProperties}
    >
      <div className={styles.inner}>
        {children}
      </div>
    </div>
  );
}
