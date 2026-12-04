import { type ReactNode } from "react";
import { Icon } from "./Icon";
import styles from "./AlertBanner.module.css";

export type AlertBannerVariant = "promo" | "warning" | "info";

export interface AlertBannerProps {
  variant?: AlertBannerVariant;
  hideIcon?: boolean;
  children: ReactNode;
  action?: { label: string; onClick?: () => void };
  onDismiss?: () => void;
  dismissLabel?: string;
}

const variantIcon: Record<AlertBannerVariant, string> = {
  promo: "sparkles",
  warning: "warning",
  info: "info",
};

export function AlertBanner({
  variant = "info",
  hideIcon = false,
  children,
  action,
  onDismiss,
  dismissLabel = "Dismiss",
}: AlertBannerProps) {
  const iconName = variantIcon[variant];

  return (
    <div className={styles.root} role="status">
      {!hideIcon && (
        <span className={styles.leadIcon} aria-hidden>
          <Icon name={iconName} size={16} />
        </span>
      )}
      <span className={styles.message}>{children}</span>
      {action != null ? (
        <button
          type="button"
          className={styles.action}
          onClick={action.onClick}
        >
          {action.label}
        </button>
      ) : null}
      {onDismiss != null ? (
        <button
          type="button"
          className={styles.dismiss}
          onClick={onDismiss}
          aria-label={dismissLabel}
        >
          <Icon name="close" size={14} />
        </button>
      ) : null}
    </div>
  );
}
