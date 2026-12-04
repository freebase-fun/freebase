import { type ReactNode } from "react";
import styles from "./StatusMessage.module.css";

export type StatusMessageVariant = "info" | "warning" | "error";

export interface StatusMessageProps {
  variant?: StatusMessageVariant;
  title: string;
  message?: string;
  action?: ReactNode;
  inline?: boolean;
}

const icons: Record<StatusMessageVariant, (size: number) => ReactNode> = {
  info: (size) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="10" stroke="var(--fg-subdued)" strokeWidth="2" fill="none" />
      <path d="M12 16v-1M12 8v5" stroke="var(--fg-subdued)" strokeWidth="2" strokeLinecap="round" />
      <circle cx="12" cy="17" r="1" fill="var(--fg-subdued)" />
    </svg>
  ),
  warning: (size) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M12 3L22 19H2L12 3Z" fill="var(--semantic-warning)" stroke="var(--semantic-warning)" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M12 9v5M12 16h0.01" stroke="var(--color-white, #fff)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  ),
  error: (size) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M12 3L22 19H2L12 3Z" fill="var(--semantic-danger, var(--color-red))" stroke="var(--semantic-danger, var(--color-red))" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M12 9v5M12 16h0.01" stroke="var(--color-white, #fff)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  ),
};

export function StatusMessage({ variant = "info", title, message, action, inline }: StatusMessageProps) {
  const cls = [styles.wrapper, inline && styles.inline].filter(Boolean).join(" ");
  const iconSize = inline ? 18 : 48;

  return (
    <div className={cls}>
      <div className={styles.icon}>{icons[variant](iconSize)}</div>
      {inline ? (
        <p className={styles.message}>{title}</p>
      ) : (
        <>
          <h2 className={styles.title}>{title}</h2>
          {message && <p className={styles.message}>{message}</p>}
          {action}
        </>
      )}
    </div>
  );
}
