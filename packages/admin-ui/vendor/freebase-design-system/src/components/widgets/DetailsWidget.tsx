import { type ReactNode } from "react";
import { Chip } from "../primitives/Chip";
import styles from "./DetailsWidget.module.css";

export interface DetailsWidgetProps {
  title: string;
  tags?: string[];
  children: ReactNode;
}

export function DetailsWidget({ title, tags, children }: DetailsWidgetProps) {
  return (
    <section className={styles.root}>
      <header className={styles.header}>
        <h2 className={styles.title}>{title}</h2>
      </header>
      <div className={styles.slot}>
        {children}
        {tags != null && tags.length > 0 ? (
          <ul className={styles.tags} aria-label="Tags">
            {tags.map((tag, i) => (
              <li key={`${tag}-${i}`} className={styles.tagItem}>
                <Chip label={tag} small outlined tone="neutral" />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
