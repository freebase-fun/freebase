import { useEffect, useRef, useState } from "react";
import { Icon } from "../primitives/Icon";
import styles from "./CreateMenu.module.css";

export interface CreateMenuItem {
  id: string;
  label: string;
  icon: string;
}

export interface CreateMenuProps {
  items: CreateMenuItem[];
  onSelect?: (id: string) => void;
  /** Start with the menu open (canvas / preview). */
  defaultOpen?: boolean;
  ariaLabel?: string;
}

export function CreateMenu({
  items,
  onSelect,
  defaultOpen = false,
  ariaLabel = "Create",
}: CreateMenuProps) {
  const [open, setOpen] = useState(defaultOpen);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  return (
    <div className={styles.menuWrap} ref={ref}>
      <button
        type="button"
        className={styles.menuBtn}
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="plus" size={14} />
      </button>
      {open && (
        <div className={styles.menu} role="menu">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              className={styles.menuItem}
              onClick={() => {
                setOpen(false);
                onSelect?.(item.id);
              }}
            >
              <Icon name={item.icon} size={16} />
              <span className={styles.menuLabel}>{item.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
