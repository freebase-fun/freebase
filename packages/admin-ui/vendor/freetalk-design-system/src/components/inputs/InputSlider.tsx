import { Slider } from "../primitives/Slider";
import styles from "./InputSlider.module.css";

export interface InputSliderProps {
  value?: number;
  min?: number;
  max?: number;
  step?: number;
  showValue?: boolean;
  label?: string;
  disabled?: boolean;
  onChange?: (value: number) => void;
}

export function InputSlider({
  value = 50,
  min = 0,
  max = 100,
  step = 1,
  showValue = true,
  label,
  disabled,
  onChange,
}: InputSliderProps) {
  return (
    <div className={styles.wrapper}>
      {(label || showValue) && (
        <div className={styles.header}>
          {label && <span className={styles.label}>{label}</span>}
          {showValue && <span className={styles.value}>{value}</span>}
        </div>
      )}
      <Slider
        value={value}
        min={min}
        max={max}
        disabled={disabled}
        showLabels
        onChange={onChange}
      />
    </div>
  );
}
