import type { KeyboardEvent, ReactNode } from "react";
import styles from "./FieldShell.module.css";

export type FieldShellState = "editable" | "readOnly" | "inert";

export interface FieldShellProps {
  /** Center content (native input, value preview, chip, toggle, etc.). */
  children: ReactNode;
  /** Optional leading slot (icon, thumbnail, prefix). */
  leading?: ReactNode;
  /** Optional trailing actions slot (inline IconButtons, copy/clear/browse). */
  actions?: ReactNode;
  /** Optional trailing static suffix with a subtle left divider (e.g. unit label). */
  suffix?: ReactNode;
  /** Visual and interaction state shared across all form fields. */
  state?: FieldShellState;
  /** Compact single-line height (32px) vs default (44px). */
  small?: boolean;
  /** Allow content to grow vertically instead of fixed single-line height. */
  multiline?: boolean;
  /** Make the center area behave like a clickable picker trigger. */
  interactive?: boolean;
  /** Click handler for interactive picker fields (attached to content area, not actions). */
  onTriggerClick?: () => void;
  /** Accessible label for the clickable content trigger. */
  triggerLabel?: string;
  /** Show error border highlight. */
  invalid?: boolean;
  /** Disabled styling for non-interactive states. */
  disabled?: boolean;
  /** Accessible read-only attribute for non-input value displays. */
  ariaReadOnly?: boolean;
  className?: string;
}

/**
 * Shared visual shell for form controls, providing consistent height, border,
 * focus ring, state styling (editable, readOnly, inert), and leading/action/suffix slots.
 */
export function FieldShell({
  children,
  leading,
  actions,
  suffix,
  state = "editable",
  small = false,
  multiline = false,
  interactive = false,
  onTriggerClick,
  triggerLabel,
  invalid = false,
  disabled = false,
  ariaReadOnly,
  className,
}: FieldShellProps) {
  const isClickable = interactive && state === "editable" && !disabled && Boolean(onTriggerClick);

  const rootCls = [
    styles.shell,
    small && styles.small,
    multiline && styles.multiline,
    state === "editable" && styles.editable,
    state === "readOnly" && styles.readOnly,
    state === "inert" && styles.inert,
    isClickable && styles.interactive,
    invalid && styles.invalid,
    disabled && state === "editable" && styles.disabled,
    className,
  ]
    .filter(Boolean)
    .join(" ");

  const contentCls = [
    styles.content,
    isClickable && styles.contentInteractive,
  ]
    .filter(Boolean)
    .join(" ");

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (isClickable && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      onTriggerClick?.();
    }
  };

  return (
    <div
      className={rootCls}
      aria-readonly={ariaReadOnly || (state !== "editable" ? true : undefined)}
    >
      <div
        className={contentCls}
        role={isClickable ? "button" : undefined}
        tabIndex={isClickable ? 0 : undefined}
        aria-label={isClickable ? triggerLabel : undefined}
        onClick={isClickable ? onTriggerClick : undefined}
        onKeyDown={isClickable ? handleKeyDown : undefined}
      >
        {leading ? <span className={styles.leading}>{leading}</span> : null}
        {children}
      </div>

      {actions ? <div className={styles.actions}>{actions}</div> : null}
      {suffix ? <span className={styles.suffix}>{suffix}</span> : null}
    </div>
  );
}
