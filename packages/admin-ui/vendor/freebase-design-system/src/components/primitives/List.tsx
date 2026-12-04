import { type ReactNode, useState } from "react";
import styles from "./List.module.css";

export interface ListProps {
  children: ReactNode;
}

export function List({ children }: ListProps) {
  return <div className={styles.list}>{children}</div>;
}

export interface ListItemProps {
  icon?: ReactNode;
  label: string;
  hint?: string;
  active?: boolean;
  onClick?: () => void;
}

export function ListItem({ icon, label, hint, active, onClick }: ListItemProps) {
  const cls = [
    styles.item,
    active && styles.active,
    onClick && styles.clickable,
  ]
    .filter(Boolean)
    .join(" ");

  const inner = (
    <>
      {icon && <span className={styles.itemIcon}>{icon}</span>}
      <span className={styles.itemLabel}>{label}</span>
      {hint && <span className={styles.itemHint}>{hint}</span>}
    </>
  );

  if (onClick) {
    return (
      <button type="button" className={cls} onClick={onClick}>
        {inner}
      </button>
    );
  }

  return <div className={cls}>{inner}</div>;
}

export interface ListGroupProps {
  label: string;
  defaultOpen?: boolean;
  children: ReactNode;
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M9 6l6 6-6 6"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ListGroup({ label, defaultOpen = false, children }: ListGroupProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className={styles.group}>
      <button
        type="button"
        className={styles.groupHeader}
        onClick={() => setOpen((o) => !o)}
      >
        <span className={`${styles.groupHeaderChevron} ${open ? styles.open : ""}`}>
          <ChevronIcon open={open} />
        </span>
        <span className={styles.groupHeaderLabel}>{label}</span>
      </button>
      {open && <div className={styles.groupChildren}>{children}</div>}
    </div>
  );
}
