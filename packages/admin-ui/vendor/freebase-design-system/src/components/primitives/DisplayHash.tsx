import styles from "./DisplayHash.module.css";

export interface DisplayHashProps {
  value: string;
}

export function DisplayHash({ value }: DisplayHashProps) {
  const truncated = value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-6)}` : value;

  return (
    <span className={styles.hash} title={value}>
      {truncated}
    </span>
  );
}
