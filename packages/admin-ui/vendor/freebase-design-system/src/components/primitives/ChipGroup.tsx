import { type ReactNode } from "react";
import styles from "./ChipGroup.module.css";

export interface ChipGroupProps {
  children: ReactNode;
  gap?: "sm" | "md";
  wrap?: boolean;
  align?: "start" | "center";
}

export function ChipGroup({
  children,
  gap = "sm",
  wrap = true,
  align = "start",
}: ChipGroupProps) {
  return (
    <div
      className={`${styles.root} ${styles[gap]} ${wrap ? styles.wrap : ""}`}
      style={{ justifyContent: align === "center" ? "center" : "flex-start" }}
    >
      {children}
    </div>
  );
}
