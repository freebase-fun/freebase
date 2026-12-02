import { useState, useEffect, useId, useRef } from "react";
import { Popover } from "./Popover";
import styles from "./Select.module.css";

export interface SelectOption {
  label: string;
  value: string;
  selected?: boolean;
}

export interface SelectProps {
  value?: string;
  placeholder?: string;
  open?: boolean;
  options?: SelectOption[];
  onChange?: (value: string) => void;
  small?: boolean;
  ariaLabel?: string;
}

export function Select({
  value,
  placeholder = "Choose an option...",
  open: controlledOpen,
  options = [],
  onChange,
  small = false,
  ariaLabel,
}: SelectProps) {
  const [internalOpen, setInternalOpen] = useState(controlledOpen ?? false);
  const [internalValue, setInternalValue] = useState(value);
  const [activeIndex, setActiveIndex] = useState(0);
  const triggerRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const isOpen = internalOpen;
  const currentValue = internalValue ?? value;

  useEffect(() => {
    if (controlledOpen !== undefined) setInternalOpen(controlledOpen);
  }, [controlledOpen]);

  useEffect(() => {
    if (value !== undefined) setInternalValue(value);
  }, [value]);

  const selectedOption = options.find((o) => o.selected || o.value === currentValue);
  const displayText = selectedOption?.label ?? currentValue;

  const triggerCls = [styles.trigger, isOpen && styles.triggerOpen, small && styles.triggerSmall]
    .filter(Boolean)
    .join(" ");

  function handleTriggerClick() {
    setInternalOpen((prev) => !prev);
  }

  function selectOption(opt: SelectOption) {
    setInternalValue(opt.value);
    setInternalOpen(false);
    onChange?.(opt.value);
    window.requestAnimationFrame(() => triggerRef.current?.focus());
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      setInternalOpen(false);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!isOpen) {
        setInternalOpen(true);
        const selectedIndex = options.findIndex(
          (option) => option.value === currentValue,
        );
        setActiveIndex(Math.max(0, selectedIndex));
        return;
      }
      const direction = e.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((current) =>
        Math.max(0, Math.min(options.length - 1, current + direction)),
      );
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!isOpen) {
        setInternalOpen(true);
      } else if (options[activeIndex]) {
        selectOption(options[activeIndex]);
      }
    }
  }

  return (
    <Popover
      open={isOpen && options.length > 0}
      onOpenChange={setInternalOpen}
      id={listboxId}
      role="listbox"
      matchTriggerWidth={!small}
      minWidth={small ? 140 : 200}
      maxHeight={220}
      panelClassName={styles.panel}
      trigger={
        <div
          ref={triggerRef}
          className={triggerCls}
          onClick={handleTriggerClick}
          onKeyDown={handleKeyDown}
          role="combobox"
          tabIndex={0}
          aria-label={ariaLabel}
          aria-expanded={isOpen}
          aria-controls={isOpen ? listboxId : undefined}
          aria-activedescendant={
            isOpen ? `${listboxId}-option-${activeIndex}` : undefined
          }
        >
          {displayText ? (
            <span className={styles.triggerText}>{displayText}</span>
          ) : (
            <span className={styles.placeholder}>{placeholder}</span>
          )}
          <span className={styles.chevron} aria-hidden>
            ▾
          </span>
        </div>
      }
    >
      {options.map((opt, index) => {
        const isSelected = opt.selected || opt.value === currentValue;
        const optCls = [
          styles.option,
          isSelected && styles.selected,
          small && styles.optionSmall,
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <div
            id={`${listboxId}-option-${index}`}
            key={opt.value}
            className={optCls}
            role="option"
            aria-selected={isSelected}
            onMouseEnter={() => setActiveIndex(index)}
            onClick={() => selectOption(opt)}
          >
            <span>{opt.label}</span>
            {isSelected && <span aria-hidden>✓</span>}
          </div>
        );
      })}
    </Popover>
  );
}
