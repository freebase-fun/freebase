import { useRef, useState } from "react";
import { Icon } from "../primitives/Icon";
import styles from "./WritingInput.module.css";

export interface WritingInputProps {
  placeholder?: string;
  onSubmit?: (value: string) => void;
  disabled?: boolean;
}

export function WritingInput({
  placeholder = "Type your answer…",
  onSubmit,
  disabled = false,
}: WritingInputProps) {
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const trimmed = value.trim();

  const handleSubmit = () => {
    if (!trimmed || disabled) return;
    onSubmit?.(trimmed);
  };

  return (
    <div className={styles.root}>
      <input
        ref={inputRef}
        type="text"
        className={styles.input}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") handleSubmit();
        }}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
      />
      <button
        type="button"
        className={`${styles.submitBtn} ${!trimmed ? styles.submitDisabled : ""}`}
        disabled={disabled || !trimmed}
        onClick={handleSubmit}
      >
        <Icon name="check" size={18} color="currentColor" />
        <span>Check answer</span>
      </button>
    </div>
  );
}
