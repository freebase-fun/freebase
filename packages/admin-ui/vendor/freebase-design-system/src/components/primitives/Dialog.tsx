import {
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useCallback,
} from "react";
import { Overlay } from "./Overlay";
import { Icon } from "./Icon";
import styles from "./Dialog.module.css";

export interface DialogProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title?: string;
  actions?: ReactNode;
  children: ReactNode;
  maxWidth?: string;
  /** ID of the heading element inside the dialog — sets aria-labelledby */
  labelledBy?: string;
  /** When true, Escape key and backdrop click are disabled */
  preventClose?: boolean;
  /** When true, portals the dialog to document.body instead of rendering inline */
  portal?: boolean;
  closeLabel?: string;
}

export function Dialog({
  open = true,
  onOpenChange,
  title,
  actions,
  children,
  maxWidth,
  labelledBy,
  preventClose,
  portal = false,
  closeLabel = "Close",
}: DialogProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (open) {
      previousFocus.current = document.activeElement as HTMLElement;
      const id = requestAnimationFrame(() => {
        setVisible(true);
        if (portal) cardRef.current?.focus();
      });
      return () => cancelAnimationFrame(id);
    }
    setVisible(false);
    if (portal) previousFocus.current?.focus();
  }, [open, portal]);

  const close = useCallback(() => {
    if (preventClose) return;
    onOpenChange?.(false);
  }, [onOpenChange, preventClose]);

  useEffect(() => {
    if (!open || !onOpenChange) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.querySelector('[data-ds-popover-panel="true"]')) return;
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open, onOpenChange, close]);

  const handleTrapFocus = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab" || !cardRef.current) return;

    const focusable = cardRef.current.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    if (focusable.length === 0) return;

    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const cardCls = [styles.card, visible && styles.cardVisible]
    .filter(Boolean)
    .join(" ");

  return (
    <Overlay open={open} onClose={close} portal={portal}>
      <div
        ref={cardRef}
        className={cardCls}
        style={maxWidth ? { maxWidth } : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleTrapFocus}
      >
        {onOpenChange && !preventClose && (
          <button
            type="button"
            className={styles.close}
            onClick={close}
            aria-label={closeLabel}
          >
            <Icon name="x" size={18} />
          </button>
        )}
        {title != null ? (
          <>
            <h3 className={styles.header}>{title}</h3>
            <div className={styles.body}>{children}</div>
            {actions && <div className={styles.actions}>{actions}</div>}
          </>
        ) : (
          children
        )}
      </div>
    </Overlay>
  );
}
