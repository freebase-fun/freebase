import { type MouseEvent, useState, useEffect } from "react";
import styles from "./Radio.module.css";

export interface RadioProps {
  checked?: boolean;
  disabled?: boolean;
  label?: string;
  onChange?: () => void;
}

export function Radio({ checked: controlledChecked = false, disabled = false, label, onChange }: RadioProps) {
  const [internalChecked, setInternalChecked] = useState(controlledChecked);

  useEffect(() => {
    setInternalChecked(controlledChecked);
  }, [controlledChecked]);

  const handleClick = (e: MouseEvent) => {
    e.preventDefault();
    if (disabled) return;
    setInternalChecked(true);
    onChange?.();
  };

  const wrapperCls = [styles.wrapper, disabled && styles.disabled].filter(Boolean).join(" ");
  const outerCls = [styles.outer, internalChecked && styles.checked].filter(Boolean).join(" ");

  return (
    <label className={wrapperCls} onClick={handleClick}>
      <span className={outerCls} />
      {label && <span className={styles.label}>{label}</span>}
    </label>
  );
}
