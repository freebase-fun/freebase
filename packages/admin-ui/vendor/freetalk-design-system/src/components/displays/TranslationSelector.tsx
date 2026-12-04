import { useState, useRef, useEffect, useCallback, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../primitives/Icon";
import styles from "./TranslationSelector.module.css";

export interface LanguageOption {
  value: string;
  label: string;
  flag: string;
}

export interface TranslationSelectorProps {
  options: LanguageOption[];
  value?: string;
  onChange?: (value: string) => void;
  placement?: "bottom" | "top" | "right";
  trigger?: "pill" | "icon";
  ariaLabel?: string;
  selectLabel?: string;
  /** Start with the menu open (canvas / preview). */
  defaultOpen?: boolean;
}

export function TranslationSelector({
  options,
  value: valueProp,
  onChange,
  placement = "bottom",
  trigger = "pill",
  ariaLabel = "Select language",
  selectLabel = "Select",
  defaultOpen = false,
}: TranslationSelectorProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [internal, setInternal] = useState(valueProp ?? options[0]?.value ?? "");
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPos, setMenuPos] = useState<CSSProperties>({});

  const current = valueProp !== undefined ? valueProp : internal;
  const selected = options.find((o) => o.value === current) ?? options[0];

  const handleSelect = useCallback(
    (val: string) => {
      if (valueProp === undefined) setInternal(val);
      onChange?.(val);
      setOpen(false);
    },
    [valueProp, onChange],
  );

  useEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const gap = 6;

    if (placement === "right") {
      setMenuPos({
        position: "fixed",
        left: rect.right + gap,
        bottom: window.innerHeight - rect.bottom,
      });
    } else if (placement === "top") {
      setMenuPos({
        position: "fixed",
        left: rect.left,
        bottom: window.innerHeight - rect.top + gap,
      });
    } else {
      setMenuPos({
        position: "fixed",
        right: window.innerWidth - rect.right,
        top: rect.bottom + gap,
      });
    }
  }, [open, placement]);

  useEffect(() => {
    if (!open) return;
    const handleClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        rootRef.current && !rootRef.current.contains(target) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  const rootCls = [
    styles.root,
    placement === "right" && styles.rootRight,
    defaultOpen && styles.rootAnchored,
  ]
    .filter(Boolean)
    .join(" ");

  const triggerCls = [
    trigger === "icon" ? styles.triggerIcon : styles.trigger,
    open && styles.triggerOpen,
  ]
    .filter(Boolean)
    .join(" ");

  const panel = (
    <div ref={menuRef} className={styles.panel} style={defaultOpen ? undefined : menuPos} role="listbox">
      {options.map((opt) => {
        const isSelected = opt.value === current;
        return (
          <button
            key={opt.value}
            type="button"
            role="option"
            aria-selected={isSelected}
            className={styles.option}
            onClick={() => handleSelect(opt.value)}
          >
            <span className={styles.optionFlag}>{opt.flag}</span>
            <span className={styles.optionLabel}>{opt.label}</span>
            {isSelected && (
              <span className={styles.check}>
                <Icon name="check" size={16} color="var(--semantic-primary)" />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  return (
    <div ref={rootRef} className={rootCls}>
      <button
        ref={triggerRef}
        type="button"
        className={triggerCls}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
      >
        {trigger === "icon" ? (
          selected ? (
            <span className={styles.triggerIconFlag}>{selected.flag}</span>
          ) : (
            <Icon name="languages" size={20} />
          )
        ) : (
          <>
            {selected && <span className={styles.flag}>{selected.flag}</span>}
            <span>{selected?.label ?? selectLabel}</span>
            <Icon name="chevron-down" size={14} />
          </>
        )}
      </button>

      {open &&
        (defaultOpen ? panel : createPortal(panel, document.body))}
    </div>
  );
}
