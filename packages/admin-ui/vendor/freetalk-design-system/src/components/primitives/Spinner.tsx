import styles from "./Spinner.module.css";

export interface SpinnerProps {
  /** Ring diameter in px. */
  size?: number;
  /** Center the ring in a region this many px tall. */
  blockHeight?: number;
  label?: string;
}

export function Spinner({ size = 24, blockHeight, label = "Loading" }: SpinnerProps) {
  const ring = (
    <div
      role="status"
      aria-label={label}
      className={styles.ring}
      style={{ width: size, height: size }}
    />
  );
  if (!blockHeight) return ring;
  return (
    <div className={styles.block} style={{ height: blockHeight }}>
      {ring}
    </div>
  );
}
