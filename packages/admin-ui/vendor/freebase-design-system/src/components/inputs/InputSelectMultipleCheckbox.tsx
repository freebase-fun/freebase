import { useState, useEffect, useCallback } from "react";
import { Checkbox } from "../primitives/Checkbox";
import styles from "./InputSelectMultipleCheckbox.module.css";

export interface CheckboxOption {
  label: string;
  value: string;
  checked?: boolean;
}

export interface InputSelectMultipleCheckboxProps {
  options?: CheckboxOption[];
  onChange?: (value: string, checked: boolean) => void;
}

export function InputSelectMultipleCheckbox({
  options = [],
  onChange,
}: InputSelectMultipleCheckboxProps) {
  const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>(() => {
    const m: Record<string, boolean> = {};
    for (const opt of options) m[opt.value] = opt.checked ?? false;
    return m;
  });

  useEffect(() => {
    const m: Record<string, boolean> = {};
    for (const opt of options) m[opt.value] = opt.checked ?? false;
    setCheckedMap(m);
  }, [options]);

  const handleChange = useCallback((value: string, checked: boolean) => {
    setCheckedMap((prev) => ({ ...prev, [value]: checked }));
    onChange?.(value, checked);
  }, [onChange]);

  return (
    <div className={styles.list}>
      {options.map((opt) => (
        <Checkbox
          key={opt.value}
          checked={checkedMap[opt.value] ?? false}
          label={opt.label}
          onChange={(checked) => handleChange(opt.value, checked)}
        />
      ))}
    </div>
  );
}
