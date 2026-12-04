import { type ReactNode } from "react";
import styles from "./Divider.module.css";

export interface DividerProps {
  label?: string;
  dashed?: boolean;
  icon?: ReactNode;
}

export function Divider({ label, dashed, icon }: DividerProps) {
  const cls = [styles.divider, dashed && styles.dashed].filter(Boolean).join(" ");
  const hasCenter = label || icon;

  return (
    <div className={cls}>
      <div className={styles.line} />
      {hasCenter && (
        <>
          {icon && <span className={styles.icon}>{icon}</span>}
          {label && <span className={styles.label}>{label}</span>}
          <div className={styles.line} />
        </>
      )}
    </div>
  );
}
