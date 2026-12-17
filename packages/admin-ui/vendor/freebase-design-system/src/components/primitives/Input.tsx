import { type InputHTMLAttributes, type ReactNode, forwardRef } from "react";
import { FieldShell, type FieldShellState } from "./FieldShell";
import styles from "./Input.module.css";

export interface InputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "prefix"> {
  prefix?: ReactNode;
  suffix?: ReactNode;
  /** Trailing inline action buttons (no divider border). */
  actions?: ReactNode;
  /** Visual state shared across all form fields. */
  state?: FieldShellState;
  /** Highlights the shell border in danger color. */
  invalid?: boolean;
  disabled?: boolean;
  small?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  function Input(
    {
      prefix,
      suffix,
      actions,
      state,
      invalid = false,
      disabled,
      small,
      className,
      readOnly,
      ...rest
    },
    ref,
  ) {
    const resolvedState: FieldShellState =
      state ?? (readOnly ? "readOnly" : "editable");

    const inputCls = [
      styles.input,
      small && styles.inputSmall,
      prefix && styles.hasPrefix,
      resolvedState === "inert" && styles.inputInert,
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <FieldShell
        leading={prefix}
        actions={actions}
        suffix={suffix}
        state={resolvedState}
        small={small}
        invalid={invalid}
        disabled={disabled}
        className={className}
      >
        <input
          ref={ref}
          className={inputCls}
          disabled={disabled}
          readOnly={readOnly}
          {...rest}
        />
      </FieldShell>
    );
  },
);
