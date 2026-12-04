import { type ReactNode } from "react";
import { Card } from "../primitives/Card";
import { Chip } from "../primitives/Chip";
import styles from "./ContentCard.module.css";

export interface ContentCardProps {
  title: string;
  description: string;
  type: string;
  coverLabel?: string;
  meta?: ReactNode;
}

export function ContentCard({ title, description, type, coverLabel, meta }: ContentCardProps) {
  return (
    <Card>
      <Card.Media>
        <div className={styles.cover}>
          {coverLabel ? <span className={styles.coverLabel}>{coverLabel}</span> : null}
          <div className={styles.typeBadge}>
            <Chip label={type} small outlined />
          </div>
        </div>
      </Card.Media>
      <div className={styles.body}>
        <Card.Title>{title}</Card.Title>
        <Card.Text>{description}</Card.Text>
        {meta ? <div className={styles.meta}>{meta}</div> : null}
      </div>
    </Card>
  );
}
