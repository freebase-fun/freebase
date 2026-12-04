import { useState, type ReactNode, type MouseEvent } from "react";
import { Popover } from "./Popover";
import styles from "./DropdownMenu.module.css";

export interface DropdownMenuProps {
  trigger: ReactNode;
  children: ReactNode;
}

export function DropdownMenu({ trigger, children }: DropdownMenuProps) {
  const [open, setOpen] = useState(false);

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      minWidth={140}
      maxHeight={320}
      panelClassName={styles.panel}
      role="menu"
      trigger={
        <button
          type="button"
          className={styles.trigger}
          aria-expanded={open}
          onClick={(e: MouseEvent) => {
            e.stopPropagation();
            setOpen((value) => !value);
          }}
        >
          {trigger}
        </button>
      }
    >
      <div className={styles.items} onClick={() => setOpen(false)}>
        {children}
      </div>
    </Popover>
  );
}

export interface DropdownItemProps {
  children: ReactNode;
  onClick?: () => void;
  href?: string;
  danger?: boolean;
}

export function DropdownItem({ children, onClick, href, danger }: DropdownItemProps) {
  const cls = danger ? styles.itemDanger : styles.item;

  if (href) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={cls} onClick={onClick}>
        {children}
      </a>
    );
  }

  return (
    <button type="button" className={cls} onClick={onClick}>
      {children}
    </button>
  );
}
