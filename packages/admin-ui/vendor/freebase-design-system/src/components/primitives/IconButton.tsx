import { type ReactNode } from "react";
import { Icon } from "./Icon";
import styles from "./IconButton.module.css";

export interface IconButtonProps {
  icon?: string;
  size?: "xs" | "sm" | "md" | "lg";
  variant?: "default" | "ghost" | "overlay" | "danger";
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  label: string;
  children?: ReactNode;
}

export function IconButton({
  icon,
  size = "md",
  variant = "default",
  active = false,
  disabled = false,
  onClick,
  label,
  children,
}: IconButtonProps) {
  const iconSize = size === "xs" ? 14 : size === "sm" ? 16 : size === "lg" ? 22 : 18;

  const cls = [
    styles.root,
    styles[size],
    styles[variant],
    active && styles.active,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      type="button"
      className={cls}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active || undefined}
    >
      {children ?? (icon ? <Icon name={icon} size={iconSize} color="currentColor" /> : null)}
    </button>
  );
}
