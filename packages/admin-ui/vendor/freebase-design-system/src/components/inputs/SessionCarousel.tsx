import { useRef, useEffect } from "react";
import { Icon } from "../primitives/Icon";
import styles from "./SessionCarousel.module.css";

export type DotStatus = "unanswered" | "current" | "completed";

export interface SessionCarouselProps {
  total?: number;
  currentIndex?: number;
  statuses?: DotStatus[];
  onGoTo?: (index: number) => void;
  onAdvance?: () => void;
  currentCompleted?: boolean;
}

const MAX_VISIBLE = 9;

export function SessionCarousel({
  total = 5,
  currentIndex = 1,
  statuses = ["completed", "current", "unanswered", "unanswered", "unanswered"],
  onGoTo,
  onAdvance,
  currentCompleted,
}: SessionCarouselProps) {
  const dotsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!dotsRef.current) return;
    const activeEl = dotsRef.current.children[currentIndex] as HTMLElement | undefined;
    activeEl?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }, [currentIndex]);

  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex < total - 1;
  const canAdvance = !!(currentCompleted && onAdvance);
  const nextEnabled = hasNext || canAdvance;

  const handlePrev = () => {
    if (hasPrev) onGoTo?.(currentIndex - 1);
  };

  const handleNext = () => {
    if (canAdvance) {
      onAdvance!();
      return;
    }
    if (hasNext) onGoTo?.(currentIndex + 1);
  };

  const useWindow = total > MAX_VISIBLE;
  let windowStart = 0;
  let windowEnd = total;
  if (useWindow) {
    const half = Math.floor(MAX_VISIBLE / 2);
    windowStart = Math.max(0, currentIndex - half);
    windowEnd = windowStart + MAX_VISIBLE;
    if (windowEnd > total) {
      windowEnd = total;
      windowStart = Math.max(0, total - MAX_VISIBLE);
    }
  }

  return (
    <div className={styles.root}>
      <button
        type="button"
        className={styles.navBtn}
        disabled={!hasPrev}
        onClick={handlePrev}
        aria-label="Previous"
      >
        <Icon name="chevron-left" size={16} />
        <span className={styles.navLabel}>Previous</span>
      </button>

      <div className={styles.track} ref={dotsRef} role="tablist" aria-label="Practice">
        {useWindow && windowStart > 0 && (
          <span className={styles.ellipsis} aria-hidden>
            ...
          </span>
        )}
        {statuses.slice(windowStart, windowEnd).map((status, i) => {
          const idx = windowStart + i;
          const isCurrent = idx === currentIndex;
          const cls = [
            styles.dot,
            status === "completed" ? styles.dotCompleted : "",
            isCurrent ? styles.dotCurrent : "",
            isCurrent && currentCompleted ? styles.dotCurrentCompleted : "",
            status === "unanswered" && !isCurrent ? styles.dotUnanswered : "",
          ]
            .filter(Boolean)
            .join(" ");

          return (
            <button
              key={idx}
              type="button"
              role="tab"
              aria-selected={isCurrent}
              aria-label={`${idx + 1}`}
              className={cls}
              onClick={() => onGoTo?.(idx)}
            />
          );
        })}
        {useWindow && windowEnd < total && (
          <span className={styles.ellipsis} aria-hidden>
            ...
          </span>
        )}
      </div>

      <button
        type="button"
        className={[styles.navBtn, currentCompleted ? styles.navBtnActive : ""]
          .filter(Boolean)
          .join(" ")}
        disabled={!nextEnabled}
        onClick={handleNext}
        aria-label="Next"
      >
        <span className={styles.navLabel}>Next</span>
        <Icon name="chevron-right" size={16} />
      </button>
    </div>
  );
}
