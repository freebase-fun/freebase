import { type ChangeEvent, useCallback, useState } from "react";
import { Icon } from "../primitives/Icon";
import styles from "./SearchBar.module.css";

export interface SearchBarProps {
  placeholder?: string;
  value?: string;
  onChange?: (value: string) => void;
  ariaLabel?: string;
  clearLabel?: string;
}

export function SearchBar({
  placeholder,
  value: valueProp,
  onChange,
  ariaLabel = "Search",
  clearLabel = "Clear search",
}: SearchBarProps) {
  const [internal, setInternal] = useState("");
  const isControlled = valueProp !== undefined;
  const value = isControlled ? valueProp : internal;

  const setVal = useCallback(
    (next: string) => {
      if (!isControlled) setInternal(next);
      onChange?.(next);
    },
    [isControlled, onChange],
  );

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    setVal(e.target.value);
  };

  const clear = () => {
    setVal("");
  };

  const showClear = value.length > 0;

  return (
    <div className={styles.wrap}>
      <span className={styles.icon} aria-hidden>
        <Icon name="search" size={16} color="var(--fg-subdued)" />
      </span>
      <input
        type="search"
        className={styles.input}
        placeholder={placeholder ?? undefined}
        value={value}
        onChange={handleChange}
        aria-label={ariaLabel}
      />
      {showClear && (
        <button
          type="button"
          className={styles.clear}
          onClick={clear}
          aria-label={clearLabel}
        >
          <Icon name="x" size={14} />
        </button>
      )}
    </div>
  );
}
