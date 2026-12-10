import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import styles from "./AppShell.module.css";

const DEFAULT_SIDEBAR_WIDTH = 260;
const DEFAULT_SIDEBAR_MIN_WIDTH = 180;
const DEFAULT_SIDEBAR_MAX_WIDTH = 520;

const DEFAULT_BRAIN_ZONE_WIDTH = 320;
const DEFAULT_BRAIN_ZONE_MIN_WIDTH = 240;
const DEFAULT_BRAIN_ZONE_MAX_WIDTH = 720;

export interface AppShellProps {
  topBar?: ReactNode;
  navigator: ReactNode;
  sideBar?: ReactNode;
  sideBarAlign?: "start" | "end";
  sideBarWidth?: number;
  sideBarResizable?: boolean;
  sideBarMinWidth?: number;
  sideBarMaxWidth?: number;
  onSideBarWidthChange?: (width: number) => void;
  children: ReactNode;
  /** Right-hand companion slot. */
  brainZone?: ReactNode;
  brainZoneWidth?: number;
  brainZoneResizable?: boolean;
  brainZoneMinWidth?: number;
  brainZoneMaxWidth?: number;
  onBrainZoneWidthChange?: (width: number) => void;
  /** @deprecated Use brainZone. */
  studyBuddy?: ReactNode;
  width?: number;
  height?: number;
}

function clampWidth(value: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, value)));
}

export function AppShell({
  topBar,
  navigator: navigatorNode,
  sideBar,
  sideBarAlign = "start",
  sideBarWidth,
  sideBarResizable = false,
  sideBarMinWidth = DEFAULT_SIDEBAR_MIN_WIDTH,
  sideBarMaxWidth = DEFAULT_SIDEBAR_MAX_WIDTH,
  onSideBarWidthChange,
  children,
  brainZone,
  brainZoneWidth,
  brainZoneResizable = false,
  brainZoneMinWidth = DEFAULT_BRAIN_ZONE_MIN_WIDTH,
  brainZoneMaxWidth = DEFAULT_BRAIN_ZONE_MAX_WIDTH,
  onBrainZoneWidthChange,
  studyBuddy,
  width,
  height,
}: AppShellProps) {
  const rightSlot = brainZone ?? studyBuddy;
  const [uncontrolledSideWidth, setUncontrolledSideWidth] = useState(
    sideBarWidth ?? DEFAULT_SIDEBAR_WIDTH,
  );
  const [uncontrolledBrainZoneWidth, setUncontrolledBrainZoneWidth] = useState(
    brainZoneWidth ?? DEFAULT_BRAIN_ZONE_WIDTH,
  );
  const [resizingSlot, setResizingSlot] = useState<"side" | "brainZone" | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const resolvedSideWidth = clampWidth(
    sideBarWidth ?? uncontrolledSideWidth,
    sideBarMinWidth,
    sideBarMaxWidth,
  );
  const resolvedBrainZoneWidth = clampWidth(
    brainZoneWidth ?? uncontrolledBrainZoneWidth,
    brainZoneMinWidth,
    brainZoneMaxWidth,
  );

  const commitSideWidth = useCallback(
    (nextWidth: number) => {
      const clamped = clampWidth(nextWidth, sideBarMinWidth, sideBarMaxWidth);
      if (sideBarWidth === undefined) {
        setUncontrolledSideWidth(clamped);
      }
      onSideBarWidthChange?.(clamped);
    },
    [onSideBarWidthChange, sideBarMaxWidth, sideBarMinWidth, sideBarWidth],
  );

  const commitBrainZoneWidth = useCallback(
    (nextWidth: number) => {
      const clamped = clampWidth(nextWidth, brainZoneMinWidth, brainZoneMaxWidth);
      if (brainZoneWidth === undefined) {
        setUncontrolledBrainZoneWidth(clamped);
      }
      onBrainZoneWidthChange?.(clamped);
    },
    [brainZoneMaxWidth, brainZoneMinWidth, brainZoneWidth, onBrainZoneWidthChange],
  );

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const startResizeDrag = useCallback(
    (
      slot: "side" | "brainZone",
      event: PointerEvent<HTMLDivElement>,
      startWidth: number,
      minWidth: number,
      maxWidth: number,
      maxViewportRatio: number,
      direction: 1 | -1,
      commit: (nextWidth: number) => void,
    ) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      const startX = event.clientX;
      const containerWidth = contentRef.current?.getBoundingClientRect().width;
      const dynamicMax =
        containerWidth != null
          ? Math.min(maxWidth, Math.max(minWidth, Math.floor(containerWidth * maxViewportRatio)))
          : maxWidth;

      setResizingSlot(slot);
      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const handlePointerMove = (moveEvent: globalThis.PointerEvent) => {
        const delta = (moveEvent.clientX - startX) * direction;
        commit(clampWidth(startWidth + delta, minWidth, dynamicMax));
      };

      const cleanup = () => {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        setResizingSlot(null);
        dragCleanupRef.current = null;
      };

      dragCleanupRef.current?.();
      dragCleanupRef.current = cleanup;
      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    },
    [],
  );

  const handleSideResizePointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!sideBarResizable) return;
      startResizeDrag(
        "side",
        event,
        resolvedSideWidth,
        sideBarMinWidth,
        sideBarMaxWidth,
        0.6,
        1,
        commitSideWidth,
      );
    },
    [
      commitSideWidth,
      resolvedSideWidth,
      sideBarMaxWidth,
      sideBarMinWidth,
      sideBarResizable,
      startResizeDrag,
    ],
  );

  const handleBrainZoneResizePointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!brainZoneResizable) return;
      startResizeDrag(
        "brainZone",
        event,
        resolvedBrainZoneWidth,
        brainZoneMinWidth,
        brainZoneMaxWidth,
        0.65,
        -1,
        commitBrainZoneWidth,
      );
    },
    [
      brainZoneMaxWidth,
      brainZoneMinWidth,
      brainZoneResizable,
      commitBrainZoneWidth,
      resolvedBrainZoneWidth,
      startResizeDrag,
    ],
  );

  const handleSideResizeKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (!sideBarResizable) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        commitSideWidth(resolvedSideWidth - 16);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        commitSideWidth(resolvedSideWidth + 16);
      } else if (event.key === "Home") {
        event.preventDefault();
        commitSideWidth(sideBarMinWidth);
      } else if (event.key === "End") {
        event.preventDefault();
        commitSideWidth(sideBarMaxWidth);
      }
    },
    [commitSideWidth, resolvedSideWidth, sideBarMaxWidth, sideBarMinWidth, sideBarResizable],
  );

  const handleBrainZoneResizeKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (!brainZoneResizable) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        commitBrainZoneWidth(resolvedBrainZoneWidth + 16);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        commitBrainZoneWidth(resolvedBrainZoneWidth - 16);
      } else if (event.key === "Home") {
        event.preventDefault();
        commitBrainZoneWidth(brainZoneMinWidth);
      } else if (event.key === "End") {
        event.preventDefault();
        commitBrainZoneWidth(brainZoneMaxWidth);
      }
    },
    [
      brainZoneMaxWidth,
      brainZoneMinWidth,
      brainZoneResizable,
      commitBrainZoneWidth,
      resolvedBrainZoneWidth,
    ],
  );

  const contentCls = [
    styles.content,
    sideBar != null ? styles.withSide : styles.withoutSide,
    rightSlot != null ? styles.withBrainZone : styles.withoutBrainZone,
  ].join(" ");

  const contentStyle = {
    "--app-shell-side-width": `${resolvedSideWidth}px`,
    "--app-shell-brain-zone-width": `${resolvedBrainZoneWidth}px`,
  } as CSSProperties;

  return (
    <div className={styles.shell} style={{ width, height }}>
      <div className={styles.nav}>{navigatorNode}</div>
      <div className={styles.right}>
        {topBar != null ? <div className={styles.topBar}>{topBar}</div> : null}
        <div ref={contentRef} className={contentCls} style={contentStyle}>
          {sideBar != null ? (
            <div
              className={[
                styles.sideSlot,
                sideBarAlign === "end" ? styles.sideSlotEnd : null,
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <div className={styles.side}>{sideBar}</div>
              {sideBarResizable ? (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize sidebar"
                  aria-valuemin={sideBarMinWidth}
                  aria-valuemax={sideBarMaxWidth}
                  aria-valuenow={resolvedSideWidth}
                  tabIndex={0}
                  data-resizing={resizingSlot === "side" ? "true" : undefined}
                  className={`${styles.resizeHandle} ${styles.sideResizeHandle}`}
                  onPointerDown={handleSideResizePointerDown}
                  onDoubleClick={() => commitSideWidth(DEFAULT_SIDEBAR_WIDTH)}
                  onKeyDown={handleSideResizeKeyDown}
                />
              ) : null}
            </div>
          ) : null}
          <div className={styles.main}>{children}</div>
          {rightSlot != null ? (
            <div className={styles.brainZoneSlot}>
              {brainZoneResizable ? (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize side panel"
                  aria-valuemin={brainZoneMinWidth}
                  aria-valuemax={brainZoneMaxWidth}
                  aria-valuenow={resolvedBrainZoneWidth}
                  tabIndex={0}
                  data-resizing={resizingSlot === "brainZone" ? "true" : undefined}
                  className={`${styles.resizeHandle} ${styles.brainZoneResizeHandle}`}
                  onPointerDown={handleBrainZoneResizePointerDown}
                  onDoubleClick={() => commitBrainZoneWidth(DEFAULT_BRAIN_ZONE_WIDTH)}
                  onKeyDown={handleBrainZoneResizeKeyDown}
                />
              ) : null}
              <div className={styles.brainZone}>{rightSlot}</div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
