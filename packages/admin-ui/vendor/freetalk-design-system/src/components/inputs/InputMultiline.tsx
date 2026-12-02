import { useState, useEffect } from "react";
import styles from "./InputMultiline.module.css";

export interface InputMultilineProps {
  value?: string;
  maxLength?: number;
  disabled?: boolean;
  onChange?: (value: string) => void;
}

export function InputMultiline({
  value = "",
  maxLength,
  disabled = false,
  onChange,
}: InputMultilineProps) {
  const [text, setText] = useState(value);

  useEffect(() => {
    setText(value);
  }, [value]);

  const cls = [styles.wrapper, disabled && styles.disabled]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={cls}>
      <textarea
        className={styles.textarea}
        value={text}
        onChange={(e) => { setText(e.target.value); onChange?.(e.target.value); }}
        maxLength={maxLength}
        disabled={disabled}
        placeholder="Enter text…"
      />
      {maxLength != null && (
        <span className={styles.counter}>
          {text.length} / {maxLength}
        </span>
      )}
    </div>
  );
}
