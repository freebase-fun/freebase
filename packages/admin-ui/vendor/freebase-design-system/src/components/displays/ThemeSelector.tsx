import { useState, useRef, useEffect, useCallback, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../primitives/Icon";
import { applyTheme, type ThemeId } from "../../styles/themes";
import styles from "./ThemeSelector.module.css";

export interface ThemeOption {
  value: ThemeId;
  label: string;
  /** [bg, accent] colors shown as a split-circle swatch */
  swatch: [string, string];
}

const DEFAULT_THEME_OPTIONS: ThemeOption[] = [
  { value: "light", label: "Light", swatch: ["#ffffff", "#6644FF"] },
  { value: "neutral", label: "Neutral", swatch: ["#FAFAFA", "#5A6577"] },
  { value: "dark", label: "Dark", swatch: ["#131419", "#8B7CF6"] },
];

export interface ThemeSelectorProps {
  /** "bottom" opens panel below trigger (default); "right" opens to the right */
  placement?: "bottom" | "right";
  /** "pill" shows swatch + label (default); "icon" shows just the theme icon */
  trigger?: "pill" | "icon";
  value?: ThemeId;
  onChange?: (theme: ThemeId) => void;
  options?: ThemeOption[];
  ariaLabel?: string;
  /** Start with the menu open (canvas / preview). */
  defaultOpen?: boolean;
}

export function ThemeSelector({
  placement = "bottom",
  trigger = "pill",
  value: valueProp,
  onChange,
  options = DEFAULT_THEME_OPTIONS,
  ariaLabel = "Select theme",
  defaultOpen = false,
}: ThemeSelectorProps) {
  const [internalTheme, setInternalTheme] = useState<ThemeId>(valueProp ?? "light");
  const theme = valueProp ?? internalTheme;
  const [open, setOpen] = useState(defaultOpen);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === theme);

  useEffect(() => {
    if (!open) return;
    function onClickOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (
        rootRef.current && !rootRef.current.contains(target) &&
        (!panelRef.current || !panelRef.current.contains(target))
      ) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [open]);

  function pick(opt: ThemeOption) {
    if (valueProp === undefined) setInternalTheme(opt.value);
    if (onChange) {
      onChange(opt.value);
    } else {
      applyTheme(opt.value);
    }
    setOpen(false);
  }

  const getPanelPosition = useCallback((): CSSProperties => {
    if (!triggerRef.current) return {};
    const rect = triggerRef.current.getBoundingClientRect();
    if (placement === "right") {
      return {
        position: "fixed",
        left: rect.right + 10,
        bottom: window.innerHeight - rect.bottom,
        top: "auto",
        right: "auto",
      };
    }
    return {
      position: "fixed",
      top: rect.bottom + 6,
      right: window.innerWidth - rect.right,
      bottom: "auto",
      left: "auto",
    };
  }, [placement]);

  const rootCls = [
    styles.root,
    placement === "right" && styles.rootRight,
    // Keep preview-open menus inside the rail (canvas transforms break body portals).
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
    <div
        ref={panelRef}
        className={styles.panel}
        role="listbox"
        style={defaultOpen ? undefined : getPanelPosition()}
      >
        {options.map((opt) => {
          const isSelected = opt.value === theme;
          return (
            <button
              key={opt.value}
              type="button"
              className={styles.option}
              role="option"
              aria-selected={isSelected}
              onClick={() => pick(opt)}
            >
              <span
                className={styles.optionSwatch}
                style={{
                  background: `linear-gradient(135deg, ${opt.swatch[0]} 50%, ${opt.swatch[1]} 50%)`,
                }}
              />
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
          <Icon name="sun-moon" size={20} />
        ) : (
          <>
            {selected && (
              <span
                className={styles.swatch}
                style={{
                  background: `linear-gradient(135deg, ${selected.swatch[0]} 50%, ${selected.swatch[1]} 50%)`,
                }}
              />
            )}
            <span>{selected?.label ?? "Theme"}</span>
            <Icon name="chevron-down" size={14} />
          </>
        )}
      </button>

      {open &&
        (defaultOpen ? panel : createPortal(panel, document.body))}
    </div>
  );
}
