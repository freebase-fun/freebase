import { type ReactNode, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import styles from "./Overlay.module.css";

export interface OverlayProps {
  open?: boolean;
  onClose?: () => void;
  /** When false, renders inline inside its parent instead of portaling to document.body */
  portal?: boolean;
  children?: ReactNode;
}

export function Overlay({ open = true, onClose, portal = false, children }: OverlayProps) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (open) {
      const id = requestAnimationFrame(() => setVisible(true));
      return () => cancelAnimationFrame(id);
    }
    setVisible(false);
  }, [open]);

  if (!open) return null;

  const cls = [portal ? styles.backdrop : styles.overlay, visible && styles.open]
    .filter(Boolean)
    .join(" ");

  const node = (
    <div className={cls} onClick={onClose} role="presentation">
      {children}
    </div>
  );

  if (portal && mounted && typeof document !== "undefined") {
    return createPortal(node, document.body);
  }

  return node;
}
