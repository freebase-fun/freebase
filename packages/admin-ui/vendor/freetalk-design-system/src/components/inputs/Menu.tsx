import { type ReactNode, useRef, useState, useEffect } from "react";
import styles from "./Menu.module.css";

export interface MenuItem {
  label: string;
  icon?: string;
  danger?: boolean;
  divider?: boolean;
  onClick?: () => void;
}

export interface MenuProps {
  items: MenuItem[];
  trigger?: ReactNode;
}

export function Menu({ items, trigger }: MenuProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function close(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  return (
    <div className={styles.root} ref={ref}>
      <button
        type="button"
        className={styles.trigger}
        onClick={() => setOpen((v) => !v)}
      >
        {trigger ?? "Menu ▾"}
      </button>
      {open && (
        <div className={styles.panel} role="menu">
          {items.map((item, i) =>
            item.divider ? (
              <div key={i} className={styles.divider} role="separator" />
            ) : (
              <button
                key={i}
                type="button"
                role="menuitem"
                className={[styles.item, item.danger && styles.danger]
                  .filter(Boolean)
                  .join(" ")}
                onClick={() => {
                  item.onClick?.();
                  setOpen(false);
                }}
              >
                {item.icon && <span aria-hidden>{item.icon}</span>}
                <span>{item.label}</span>
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
