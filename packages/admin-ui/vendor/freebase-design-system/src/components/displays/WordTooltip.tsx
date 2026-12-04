import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { SafeImage } from "../primitives/SafeImage";
import styles from "./WordTooltip.module.css";

export interface WordTooltipData {
  pos?: string;
  shortGloss: string;
  imageUrl?: string;
  loading?: boolean;
  /** Term is pending/missing in the dictionary — render the gloss as a muted note. */
  notInDictionary?: boolean;
}

export interface TooltipCoords {
  x: number;
  y: number;
  below: boolean;
}

export interface WordTooltipProps extends WordTooltipData {
  /** The word currently anchored, or null when nothing is hovered. */
  word: string | null;
  /** Optional inline children — when provided, WordTooltip manages its own hover state around children. */
  children?: ReactNode;
  visible?: boolean;
  coords?: TooltipCoords | null;
  onDrilldown?: (word: string) => void;
  onTooltipEnter?: () => void;
  onTooltipLeave?: () => void;
}

const SHOW_DELAY = 300;
const HIDE_DELAY = 120;

export function WordTooltip({
  word,
  pos,
  shortGloss,
  imageUrl,
  loading,
  notInDictionary,
  children,
  visible: controlledVisible,
  coords,
  onDrilldown,
  onTooltipEnter,
  onTooltipLeave,
}: WordTooltipProps) {
  const tipId = useId();
  const [internalVisible, setInternalVisible] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const showTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hideTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wrapperRef = useRef<HTMLSpanElement>(null);

  const isPortalMode = coords !== undefined || children === undefined;
  const visible = isPortalMode ? !!controlledVisible : internalVisible;
  const below = isPortalMode ? !!coords?.below : flipped;

  const clearTimers = () => {
    clearTimeout(showTimer.current);
    clearTimeout(hideTimer.current);
  };

  const scheduleShow = useCallback(() => {
    clearTimers();
    showTimer.current = setTimeout(() => {
      if (wrapperRef.current) {
        const rect = wrapperRef.current.getBoundingClientRect();
        setFlipped(rect.top < 200);
      }
      setInternalVisible(true);
    }, SHOW_DELAY);
  }, []);

  const scheduleHide = useCallback(() => {
    clearTimers();
    hideTimer.current = setTimeout(() => setInternalVisible(false), HIDE_DELAY);
  }, []);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      setInternalVisible(false);
    }
  }, []);

  useEffect(() => clearTimers, []);

  const handleTipClick = useCallback(() => {
    if (onDrilldown && word) onDrilldown(word);
  }, [onDrilldown, word]);

  const tipCls = [styles.tip, visible && styles.visible, below && styles.below]
    .filter(Boolean)
    .join(" ");

  const body = loading ? (
    <>
      <span className={styles.skelLine} style={{ width: "60%" }} />
      <span className={styles.skelLine} style={{ width: "40%" }} />
    </>
  ) : notInDictionary ? (
    <span className={styles.translation} style={{ fontStyle: "italic", opacity: 0.8 }}>
      {shortGloss}
    </span>
  ) : (
    <>
      {imageUrl ? (
        <span className={styles.imageWrap}>
          <SafeImage src={imageUrl} alt="" className={styles.image} />
        </span>
      ) : !isPortalMode && word ? (
        <span className={styles.imageWrap}>
          <span className={styles.placeholder}>{word.charAt(0)}</span>
        </span>
      ) : null}
      <span className={styles.translation}>{shortGloss}</span>
      {pos && <span className={styles.pos}>{pos}</span>}
    </>
  );

  if (isPortalMode) {
    if (typeof document === "undefined") return null;
    const tipStyle: React.CSSProperties = coords
      ? {
          left: coords.x,
          top: coords.below ? coords.y : undefined,
          bottom: coords.below ? undefined : `calc(100vh - ${coords.y}px)`,
        }
      : { left: -9999 };

    return createPortal(
      <span
        id={tipId}
        role="tooltip"
        data-fb-tooltip=""
        className={tipCls}
        style={tipStyle}
        onMouseEnter={onTooltipEnter}
        onMouseLeave={onTooltipLeave}
        onClick={handleTipClick}
      >
        {body}
      </span>,
      document.body,
    );
  }

  return (
    <span
      ref={wrapperRef}
      className={styles.wrapper}
      onMouseEnter={scheduleShow}
      onMouseLeave={scheduleHide}
      onFocus={scheduleShow}
      onBlur={scheduleHide}
      onKeyDown={handleKeyDown}
      aria-describedby={visible ? tipId : undefined}
    >
      {children}
      <span id={tipId} role="tooltip" className={tipCls} onClick={handleTipClick}>
        {body}
      </span>
    </span>
  );
}
