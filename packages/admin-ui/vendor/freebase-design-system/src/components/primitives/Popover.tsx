import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import styles from "./Popover.module.css";

const POPOVER_PANEL_SELECTOR = '[data-ds-popover-panel="true"]';

function isNestedPanelOf(
  panel: Element,
  ancestorPanelId: string,
): boolean {
  let parentId = panel.getAttribute("data-ds-popover-parent");
  while (parentId) {
    if (parentId === ancestorPanelId) return true;
    parentId =
      document
        .getElementById(parentId)
        ?.getAttribute("data-ds-popover-parent") ?? null;
  }
  return false;
}

function hasNestedOpenPanel(panelId: string): boolean {
  return Array.from(document.querySelectorAll(POPOVER_PANEL_SELECTOR)).some(
    (panel) => panel.id !== panelId && isNestedPanelOf(panel, panelId),
  );
}

export interface PopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactNode;
  children: ReactNode;
  align?: "start" | "end";
  matchTriggerWidth?: boolean;
  minWidth?: number;
  maxHeight?: number;
  portal?: boolean;
  panelClassName?: string;
  id?: string;
  role?: string;
  ariaLabel?: string;
  returnFocusRef?: RefObject<HTMLElement | null>;
}

export function Popover({
  open,
  onOpenChange,
  trigger,
  children,
  align = "start",
  matchTriggerWidth = false,
  minWidth = 0,
  maxHeight = 320,
  portal = true,
  panelClassName,
  id,
  role,
  ariaLabel,
  returnFocusRef,
}: PopoverProps) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const generatedPanelId = useId();
  const panelId = id ?? generatedPanelId;
  const [parentPanelId, setParentPanelId] = useState<string | null>(null);
  const [position, setPosition] = useState({
    top: 0,
    left: 0,
    width: undefined as number | undefined,
    minWidth,
  });

  useEffect(() => {
    if (!open) return;

    const updatePosition = () => {
      if (!portal) return;
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const width = matchTriggerWidth ? rect.width : undefined;
      const resolvedMinWidth = matchTriggerWidth
        ? rect.width
        : Math.max(rect.width, minWidth);
      const panelWidth =
        panelRef.current?.offsetWidth ?? width ?? resolvedMinWidth;
      const panelHeight = panelRef.current?.offsetHeight ?? maxHeight;
      const top =
        rect.bottom + 4 + panelHeight <= window.innerHeight
          ? rect.bottom + 4
          : Math.max(8, rect.top - panelHeight - 4);
      const preferredLeft =
        align === "end" ? rect.right - panelWidth : rect.left;
      const left = Math.max(
        8,
        Math.min(preferredLeft, window.innerWidth - panelWidth - 8),
      );
      setPosition({ top, left, width, minWidth: resolvedMinWidth });
    };

    const handleOutside = (event: MouseEvent) => {
      const target =
        event.target instanceof Element ? event.target : null;
      const targetPanel = target?.closest(POPOVER_PANEL_SELECTOR);
      if (
        anchorRef.current?.contains(event.target as Node) ||
        panelRef.current?.contains(event.target as Node) ||
        (targetPanel && isNestedPanelOf(targetPanel, panelId))
      ) {
        return;
      }
      onOpenChange(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || hasNestedOpenPanel(panelId)) return;
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      window.requestAnimationFrame(() => {
        const fallback = anchorRef.current?.querySelector<HTMLElement>(
          'button, input, [role="combobox"], [tabindex]:not([tabindex="-1"])',
        );
        (returnFocusRef?.current ?? fallback)?.focus();
      });
    };

    setParentPanelId(
      anchorRef.current?.closest<HTMLElement>(POPOVER_PANEL_SELECTOR)?.id ??
        null,
    );
    updatePosition();
    const frame = window.requestAnimationFrame(updatePosition);
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [
    align,
    matchTriggerWidth,
    maxHeight,
    minWidth,
    onOpenChange,
    open,
    portal,
    returnFocusRef,
  ]);

  const panelClasses = [
    styles.panel,
    !portal && styles.panelInline,
    panelClassName,
  ]
    .filter(Boolean)
    .join(" ");
  const panel = open ? (
    <div
      ref={panelRef}
      id={panelId}
      className={panelClasses}
      role={role}
      aria-label={ariaLabel}
      data-ds-popover-panel="true"
      data-ds-popover-parent={parentPanelId ?? undefined}
      style={
        portal
          ? {
              top: position.top,
              left: position.left,
              width: position.width,
              minWidth: position.minWidth,
              maxHeight,
            }
          : {
              minWidth: matchTriggerWidth ? "100%" : minWidth,
              maxHeight,
            }
      }
    >
      {children}
    </div>
  ) : null;

  return (
    <div ref={anchorRef} className={styles.anchor}>
      {trigger}
      {portal && panel && typeof document !== "undefined"
        ? createPortal(panel, document.body)
        : panel}
    </div>
  );
}
