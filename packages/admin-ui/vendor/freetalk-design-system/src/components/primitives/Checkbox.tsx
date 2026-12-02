import { type MouseEvent, useState, useEffect } from "react";
import styles from "./Checkbox.module.css";

export interface CheckboxProps {
  checked?: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  label?: string;
  onChange?: (checked: boolean) => void;
}

function CheckIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden>
      <path
        d="M10 3L4.5 8.5L2 6"
        stroke="var(--fg-inverted)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DashIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden>
      <path d="M2 6h8" stroke="var(--fg-inverted)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function Checkbox({
  checked: controlledChecked = false,
  indeterminate = false,
  disabled = false,
  label,
  onChange,
}: CheckboxProps) {
  const [internalChecked, setInternalChecked] = useState(controlledChecked);

  useEffect(() => {
    setInternalChecked(controlledChecked);
  }, [controlledChecked]);

  const isChecked = internalChecked;

  const handleClick = (e: MouseEvent) => {
    e.preventDefault();
    if (disabled) return;
    const next = !isChecked;
    setInternalChecked(next);
    onChange?.(next);
  };

  const wrapperCls = [styles.wrapper, disabled && styles.disabled].filter(Boolean).join(" ");
  const boxCls = [
    styles.box,
    isChecked && !indeterminate && styles.checked,
    indeterminate && styles.indeterminate,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <label className={wrapperCls} onClick={handleClick}>
      <span className={boxCls}>
        {indeterminate ? <DashIcon /> : isChecked ? <CheckIcon /> : null}
      </span>
      {label && <span className={styles.label}>{label}</span>}
    </label>
  );
}
