import styles from "./DisplayLabels.module.css";

export interface DisplayLabelsProps {
  labels: string[];
  kind?: "info" | "success" | "warning" | "danger";
}

export function DisplayLabels({ labels, kind = "info" }: DisplayLabelsProps) {
  return (
    <span className={styles.wrapper}>
      {labels.map((label) => (
        <span key={label} className={`${styles.label} ${styles[kind]}`}>
          {label}
        </span>
      ))}
    </span>
  );
}
