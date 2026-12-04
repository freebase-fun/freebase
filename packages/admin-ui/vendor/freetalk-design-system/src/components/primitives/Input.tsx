import { type InputHTMLAttributes, type ReactNode, forwardRef } from "react";
import styles from "./Input.module.css";

export interface InputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "prefix"> {
  prefix?: ReactNode;
  suffix?: ReactNode;
  disabled?: boolean;
  small?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  function Input({ prefix, suffix, disabled, small, className, ...rest }, ref) {
    const wrapperCls = [
      styles.wrapper,
      small && styles.small,
      disabled && styles.disabled,
      className,
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <div className={wrapperCls}>
        {prefix && <span className={styles.prefix}>{prefix}</span>}
        <input
          ref={ref}
          className={styles.input}
          disabled={disabled}
          {...rest}
        />
        {suffix && <span className={styles.suffix}>{suffix}</span>}
      </div>
    );
  },
);
