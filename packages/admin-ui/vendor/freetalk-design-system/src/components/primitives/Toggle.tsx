import { useState, useEffect } from "react";
import styles from "./Toggle.module.css";

export interface ToggleProps {
  checked?: boolean;
  label?: string;
  disabled?: boolean;
  onChange?: (checked: boolean) => void;
}

export function Toggle({ checked: controlledChecked, label, disabled, onChange }: ToggleProps) {
  const [internalChecked, setInternalChecked] = useState(controlledChecked ?? false);

  useEffect(() => {
    if (controlledChecked !== undefined) setInternalChecked(controlledChecked);
  }, [controlledChecked]);

  const isOn = internalChecked;

  function handleClick() {
    if (disabled) return;
    const next = !isOn;
    setInternalChecked(next);
    onChange?.(next);
  }

  const track = (
    <button
      type="button"
      role="switch"
      aria-checked={isOn}
      aria-label={label}
      className={`${styles.track} ${isOn ? styles.on : ""} ${disabled ? styles.disabled : ""}`}
      onClick={handleClick}
      disabled={disabled}
    >
      <span className={styles.thumb} />
    </button>
  );

  if (!label) return track;

  return (
    <div className={`${styles.row} ${disabled ? styles.disabled : ""}`}>
      {track}
      <span>{label}</span>
    </div>
  );
}
