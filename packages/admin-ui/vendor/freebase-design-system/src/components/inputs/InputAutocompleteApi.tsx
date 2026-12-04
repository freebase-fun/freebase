import { useState, useRef, useCallback, useEffect } from "react";
import { Input } from "../primitives/Input";
import styles from "./InputAutocompleteApi.module.css";

export interface InputAutocompleteApiProps {
  value?: string;
  suggestions?: string[];
  onSelect?: (value: string) => void;
}

function SearchIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
    </svg>
  );
}

export function InputAutocompleteApi({
  value = "",
  suggestions = [],
  onSelect,
}: InputAutocompleteApiProps) {
  const [inputValue, setInputValue] = useState(value);
  const [isOpen, setIsOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setInputValue(value);
  }, [value]);

  const filtered = suggestions.filter((s) =>
    s.toLowerCase().includes(inputValue.toLowerCase()),
  );

  const select = useCallback(
    (val: string) => {
      setInputValue(val);
      setIsOpen(false);
      setHighlighted(-1);
      onSelect?.(val);
    },
    [onSelect],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) return;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setHighlighted((h) => (h + 1) % filtered.length);
        break;
      case "ArrowUp":
        e.preventDefault();
        setHighlighted((h) => (h <= 0 ? filtered.length - 1 : h - 1));
        break;
      case "Enter":
        e.preventDefault();
        if (highlighted >= 0 && highlighted < filtered.length) {
          select(filtered[highlighted]);
        }
        break;
      case "Escape":
        setIsOpen(false);
        setHighlighted(-1);
        break;
    }
  };

  return (
    <div className={styles.wrapper} ref={wrapperRef} onKeyDown={handleKeyDown}>
      <Input
        value={inputValue}
        placeholder="Search..."
        prefix={<SearchIcon />}
        onChange={(e) => {
          setInputValue((e.target as HTMLInputElement).value);
          setIsOpen(true);
          setHighlighted(-1);
        }}
        onFocus={() => setIsOpen(true)}
        onBlur={() => setTimeout(() => setIsOpen(false), 150)}
      />
      {isOpen && filtered.length > 0 && (
        <ul className={styles.dropdown}>
          {filtered.map((item, i) => (
            <li
              key={item}
              className={`${styles.option} ${i === highlighted ? styles.highlighted : ""}`}
              onMouseDown={() => select(item)}
            >
              {item}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
