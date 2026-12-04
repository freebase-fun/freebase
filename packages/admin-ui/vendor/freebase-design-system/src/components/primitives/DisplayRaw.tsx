import styles from "./DisplayRaw.module.css";

export interface DisplayRawProps {
  value: string;
}

export function DisplayRaw({ value }: DisplayRawProps) {
  return <span className={styles.raw}>{value}</span>;
}
