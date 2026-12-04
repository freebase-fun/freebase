import { type ReactNode, type CSSProperties } from "react";
import styles from "./Reveal.module.css";

export type RevealSpacing = "xs" | "sm" | "md" | "lg";

export interface RevealProps {
  open: boolean;
  children: ReactNode;
  className?: string;
  /** Duration in ms (default 500) */
  duration?: number;
  /**
   * Animates top spacing when open and collapses to `0px` when closed,
   * avoiding phantom flex-gap space when `open={false}`.
   */
  spaced?: boolean | RevealSpacing;
}

const SPACED_CLASS_MAP: Record<RevealSpacing, string> = {
  xs: styles.spacedXs,
  sm: styles.spacedSm,
  md: styles.spacedMd,
  lg: styles.spacedLg,
};

/**
 * Smoothly reveals/collapses children using CSS grid height animation + fade.
 * Content stays in the DOM so transitions work in both directions.
 */
export function Reveal({
  open,
  children,
  className,
  duration = 500,
  spaced,
}: RevealProps) {
  const spacedKey: RevealSpacing | null =
    spaced === true ? "md" : spaced ? spaced : null;
  const spacedClass = spacedKey ? SPACED_CLASS_MAP[spacedKey] : "";

  return (
    <div
      className={[styles.root, open ? styles.open : "", spacedClass, className ?? ""]
        .filter(Boolean)
        .join(" ")}
      style={{ "--reveal-duration": `${duration}ms` } as CSSProperties}
      aria-hidden={!open}
      inert={!open}
    >
      <div className={styles.inner}>{children}</div>
    </div>
  );
}
