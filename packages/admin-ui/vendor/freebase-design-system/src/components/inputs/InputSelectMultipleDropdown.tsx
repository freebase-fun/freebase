import { useEffect, useRef, useState } from "react";
import { Chip } from "../primitives/Chip";
import { Checkbox } from "../primitives/Checkbox";
import styles from "./InputSelectMultipleDropdown.module.css";

export interface DropdownOption {
  label: string;
  value: string;
}

export interface InputSelectMultipleDropdownProps {
  value?: string[];
  options?: DropdownOption[];
  placeholder?: string;
  open?: boolean;
  small?: boolean;
  onToggleOpen?: () => void;
  onSelect?: (value: string) => void;
  onRemove?: (value: string) => void;
}

export function InputSelectMultipleDropdown({
  value = [],
  options = [],
  placeholder = "Select items…",
  open: controlledOpen,
  small = false,
  onToggleOpen,
  onSelect,
  onRemove,
}: InputSelectMultipleDropdownProps) {
  const [internalOpen, setInternalOpen] = useState(controlledOpen ?? false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (controlledOpen !== undefined) setInternalOpen(controlledOpen);
  }, [controlledOpen]);

  const isOpen = onToggleOpen ? Boolean(controlledOpen) : internalOpen;

  useEffect(() => {
    if (!isOpen || onToggleOpen) return;
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setInternalOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isOpen, onToggleOpen]);

  const selectedSet = new Set(value);

  const triggerCls = [
    styles.trigger,
    small && styles.triggerSmall,
    isOpen && styles.triggerOpen,
  ]
    .filter(Boolean)
    .join(" ");

  const handleToggle = () => {
    if (onToggleOpen) {
      onToggleOpen();
    } else {
      setInternalOpen((v) => !v);
    }
  };

  return (
    <div ref={containerRef} className={styles.wrapper}>
      <div className={triggerCls} onClick={handleToggle}>
        <div className={styles.chips}>
          {value.length === 0 && (
            <span className={`${styles.placeholder} ${small ? styles.placeholderSmall : ""}`}>
              {placeholder}
            </span>
          )}
          {value.map((v) => {
            const opt = options.find((o) => o.value === v);
            return (
              <Chip
                key={v}
                label={opt?.label ?? v}
                small
                onClose={() => onRemove?.(v)}
              />
            );
          })}
        </div>
        <span className={styles.chevron} aria-hidden>▾</span>
      </div>

      {isOpen && options.length > 0 && (
        <div className={`${styles.panel} ${small ? styles.panelSmall : ""}`}>
          {options.map((opt) => (
            <div key={opt.value} className={styles.optionRow}>
              <Checkbox
                checked={selectedSet.has(opt.value)}
                label={opt.label}
                onChange={() => {
                  if (selectedSet.has(opt.value)) {
                    onRemove?.(opt.value);
                  } else {
                    onSelect?.(opt.value);
                  }
                }}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
