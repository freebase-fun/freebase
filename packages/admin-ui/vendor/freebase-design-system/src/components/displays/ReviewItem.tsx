import { type ReactNode } from "react";
import styles from "./ReviewItem.module.css";

export interface ReviewItemProps {
  term: string;
  definition: string;
  badge?: ReactNode;
}

export function ReviewItem({ term, definition, badge }: ReviewItemProps) {
  return (
    <div className={styles.row}>
      <div className={styles.text}>
        <span className={styles.term}>{term}</span>
        <span className={styles.definition}>{definition}</span>
      </div>
      {badge ? <div className={styles.badgeSlot}>{badge}</div> : null}
    </div>
  );
}
