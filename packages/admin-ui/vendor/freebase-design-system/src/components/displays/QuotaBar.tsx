import { ProgressLinear } from "../primitives/ProgressLinear";
import styles from "./QuotaBar.module.css";

export interface QuotaBarProps {
  used: string;
  total: string;
  percent: number;
}

export function QuotaBar({ used, total, percent }: QuotaBarProps) {
  return (
    <div className={styles.root}>
      <ProgressLinear percent={percent} />
      <span className={styles.label}>
        {used} of {total} used
      </span>
    </div>
  );
}
