import { type ReactNode } from "react";
import styles from "./Item.module.css";

export interface ItemProps {
  selected?: boolean;
  onClick?: () => void;
  children: ReactNode;
}

export function Item({ selected, onClick, children }: ItemProps) {
  const cls = [styles.item, selected && styles.selected].filter(Boolean).join(" ");
  return (
    <button type="button" className={cls} onClick={onClick}>
      {children}
    </button>
  );
}
