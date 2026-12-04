import { type ReactNode } from "react";
import { Card } from "../primitives/Card";
import { Chip } from "../primitives/Chip";
import styles from "./CourseCard.module.css";

export interface CourseCardProps {
  title: string;
  subtitle: string;
  badgeLabel?: string;
  coverLabel: string;
  progress: ReactNode;
}

export function CourseCard({ title, subtitle, badgeLabel, coverLabel, progress }: CourseCardProps) {
  return (
    <Card>
      <Card.Media>
        <div className={styles.cover}>
          {badgeLabel ? (
            <div className={styles.badgeSlot}>
              <Chip label={badgeLabel} small />
            </div>
          ) : null}
          <span className={styles.coverLabel}>{coverLabel}</span>
        </div>
      </Card.Media>
      <div className={styles.body}>
        <Card.Title>{title}</Card.Title>
        <Card.Text>{subtitle}</Card.Text>
        <div className={styles.progress}>{progress}</div>
      </div>
    </Card>
  );
}
