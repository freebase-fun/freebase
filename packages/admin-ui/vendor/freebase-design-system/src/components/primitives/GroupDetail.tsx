import { type ReactNode } from "react";
import { Icon } from "../primitives/Icon";
import styles from "./GroupDetail.module.css";

export interface GroupDetailProps {
  title?: string;
  icon?: string;
  open?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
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

export function GroupDetail({
  title = "Details",
  icon = "info",
  open = false,
  onToggle,
  children,
}: GroupDetailProps) {
  const wrapperCls = [styles.wrapper, open && styles.open]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={wrapperCls}>
      <button type="button" className={styles.header} onClick={onToggle}>
        <Icon name={icon} size={20} />
        <span className={styles.title}>{title}</span>
        <ChevronIcon open={open} />
      </button>
      {open && (
        <div className={styles.body}>
          {children ?? <span className={styles.placeholder}>No content</span>}
        </div>
      )}
    </div>
  );
}
