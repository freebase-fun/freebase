import { type ReactNode } from "react";
import styles from "./Breadcrumb.module.css";

export interface BreadcrumbItem {
  label: string;
  href?: string;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface BreadcrumbProps {
  items: BreadcrumbItem[];
  ariaLabel?: string;
}

export function Breadcrumb({ items, ariaLabel = "Breadcrumb" }: BreadcrumbProps) {
  return (
    <nav className={styles.wrapper} aria-label={ariaLabel}>
      {items.map((item, i) => {
        const isLast = i === items.length - 1;
        const cls = [
          styles.link,
          item.disabled && styles.disabled,
          isLast && styles.disabled,
        ]
          .filter(Boolean)
          .join(" ");

        return (
          <span key={i} className={styles.item}>
            {i > 0 && (
              <span className={styles.separator} aria-hidden>
                ›
              </span>
            )}
            {item.icon && <span aria-hidden>{item.icon}</span>}
            {item.href && !isLast && !item.disabled ? (
              <a href={item.href} className={cls}>
                {item.label}
              </a>
            ) : (
              <span className={cls} aria-current={isLast ? "page" : undefined}>
                {item.label}
              </span>
            )}
          </span>
        );
      })}
    </nav>
  );
}
