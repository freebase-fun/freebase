import { type ReactNode } from "react";
import styles from "./GroupAccordion.module.css";

export interface AccordionSection {
  title: string;
  content?: ReactNode;
  open?: boolean;
}

export interface GroupAccordionProps {
  sections?: AccordionSection[];
  onToggle?: (index: number) => void;
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden
      className={open ? styles.chevronOpen : styles.chevron}
    >
      <path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" />
    </svg>
  );
}

export function GroupAccordion({
  sections = [],
  onToggle,
}: GroupAccordionProps) {
  return (
    <div className={styles.accordion}>
      {sections.map((section, i) => (
        <div key={i} className={styles.section}>
          <button
            type="button"
            className={styles.header}
            onClick={() => onToggle?.(i)}
          >
            <ChevronIcon open={!!section.open} />
            <span className={styles.title}>{section.title}</span>
          </button>
          {section.open && (
            <div className={styles.body}>
              {section.content ?? (
                <span className={styles.placeholder}>No content</span>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
