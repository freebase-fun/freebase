import { useState, useEffect } from "react";
import { Radio } from "../primitives/Radio";
import styles from "./InputSelectRadio.module.css";

export interface RadioOption {
  label: string;
  value: string;
}

export interface InputSelectRadioProps {
  options?: RadioOption[];
  value?: string;
  onChange?: (value: string) => void;
}

export function InputSelectRadio({
  options = [],
  value: controlledValue,
  onChange,
}: InputSelectRadioProps) {
  const [internalValue, setInternalValue] = useState(controlledValue);

  useEffect(() => {
    setInternalValue(controlledValue);
  }, [controlledValue]);

  return (
    <div className={styles.list}>
      {options.map((opt) => (
        <Radio
          key={opt.value}
          checked={opt.value === internalValue}
          label={opt.label}
          onChange={() => {
            setInternalValue(opt.value);
            onChange?.(opt.value);
          }}
        />
      ))}
    </div>
  );
}
