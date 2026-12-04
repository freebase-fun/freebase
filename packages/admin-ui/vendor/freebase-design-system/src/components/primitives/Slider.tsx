import { type ChangeEvent, useMemo, useState, useEffect } from "react";
import styles from "./Slider.module.css";

export interface SliderProps {
  value?: number;
  min?: number;
  max?: number;
  disabled?: boolean;
  showLabels?: boolean;
  onChange?: (value: number) => void;
}

export function Slider({
  value: controlledValue = 50,
  min = 0,
  max = 100,
  disabled = false,
  showLabels = false,
  onChange,
}: SliderProps) {
  const [internalValue, setInternalValue] = useState(controlledValue);

  useEffect(() => {
    setInternalValue(controlledValue);
  }, [controlledValue]);

  const percent = max > min ? ((internalValue - min) / (max - min)) * 100 : 0;

  const trackBackground = useMemo(
    () =>
      `linear-gradient(to right, var(--semantic-primary) ${percent}%, var(--bg-normal) ${percent}%)`,
    [percent],
  );

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const next = Number(e.target.value);
    setInternalValue(next);
    onChange?.(next);
  };

  const wrapperCls = [styles.wrapper, disabled && styles.disabled].filter(Boolean).join(" ");

  return (
    <div className={wrapperCls}>
      {showLabels && (
        <div className={styles.labels}>
          <span>{min}</span>
          <span>{max}</span>
        </div>
      )}
      <input
        type="range"
        className={styles.range}
        min={min}
        max={max}
        value={internalValue}
        disabled={disabled}
        onChange={handleChange}
        style={{ background: trackBackground }}
      />
    </div>
  );
}
