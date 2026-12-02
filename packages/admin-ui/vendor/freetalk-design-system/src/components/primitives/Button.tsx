import { type ReactNode, type ButtonHTMLAttributes } from "react";
import styles from "./Button.module.css";

export interface ButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className"> {
  kind?: "primary" | "info" | "success" | "warning" | "danger";
  outlined?: boolean;
  secondary?: boolean;
  small?: boolean;
  children: ReactNode;
}

export function Button({
  kind = "primary",
  outlined,
  secondary,
  small,
  disabled,
  children,
  ...rest
}: ButtonProps) {
  const cls = [
    styles.button,
    styles[kind],
    outlined && styles.outlined,
    secondary && styles.secondary,
    small && styles.small,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button className={cls} disabled={disabled} {...rest}>
      {children}
    </button>
  );
}
