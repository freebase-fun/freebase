import { type MouseEvent, useState, useEffect } from "react";
import styles from "./InputBoolean.module.css";

export interface InputBooleanProps {
  checked?: boolean;
  disabled?: boolean;
  label?: string;
  onChange?: (checked: boolean) => void;
}

export function InputBoolean({
  checked: controlledChecked = false,
  disabled = false,
  label,
  onChange,
}: InputBooleanProps) {
  const [internalChecked, setInternalChecked] = useState(controlledChecked);

  useEffect(() => {
    setInternalChecked(controlledChecked);
  }, [controlledChecked]);

  const handleClick = (e: MouseEvent) => {
    e.preventDefault();
    if (disabled) return;
    const next = !internalChecked;
    setInternalChecked(next);
    onChange?.(next);
  };

  const wrapperCls = [styles.wrapper, disabled && styles.disabled]
    .filter(Boolean)
    .join(" ");

  const trackCls = [styles.track, internalChecked && styles.on]
    .filter(Boolean)
    .join(" ");

  return (
    <label className={wrapperCls} onClick={handleClick}>
      <span className={trackCls}>
        <span className={styles.thumb} />
      </span>
      {label && <span className={styles.label}>{label}</span>}
    </label>
  );
}
