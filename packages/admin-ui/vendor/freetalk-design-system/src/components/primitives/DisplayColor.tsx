import styles from "./DisplayColor.module.css";

export interface DisplayColorProps {
  value: string;
}

export function DisplayColor({ value }: DisplayColorProps) {
  return (
    <span className={styles.wrapper}>
      <span className={styles.swatch} style={{ backgroundColor: value }} />
      <span className={styles.hex}>{value.toUpperCase()}</span>
    </span>
  );
}
