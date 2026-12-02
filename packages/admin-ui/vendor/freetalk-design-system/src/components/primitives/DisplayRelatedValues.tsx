import styles from "./DisplayRelatedValues.module.css";

export interface DisplayRelatedValuesProps {
  items: string[];
  total: number;
}

export function DisplayRelatedValues({ items, total }: DisplayRelatedValuesProps) {
  const remaining = total - items.length;

  return (
    <span className={styles.wrapper}>
      {items.map((item) => (
        <span key={item} className={styles.item}>{item}</span>
      ))}
      {remaining > 0 && (
        <span className={styles.more}>+{remaining} more</span>
      )}
    </span>
  );
}
