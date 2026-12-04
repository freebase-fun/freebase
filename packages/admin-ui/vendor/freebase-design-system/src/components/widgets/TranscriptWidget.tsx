import { useEffect, useRef } from "react";
import { TranscriptSegment } from "../displays/TranscriptSegment";
import styles from "./TranscriptWidget.module.css";

export interface TranscriptSegmentItem {
  startMs?: number;
  durationMs?: number;
  /** @deprecated Use startMs. */
  timestamp?: string;
  text: string;
  /** @deprecated Use the translations prop. */
  translation?: string;
  active?: boolean;
}

export interface TranscriptWidgetProps {
  segments?: TranscriptSegmentItem[];
  translations?: string[];
  activeIndex?: number;
  onSeekToSegment?: (index: number) => void;
  title?: string;
  emptyTitle?: string;
  emptyHint?: string;
}

function formatMs(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function TranscriptWidget({
  segments = [],
  translations,
  activeIndex,
  onSeekToSegment,
  title = "Transcript",
  emptyTitle = "No captions available",
  emptyHint = "Captions will appear here when available.",
}: TranscriptWidgetProps) {
  const activeRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeIndex]);

  if (segments.length === 0) {
    return (
      <section className={styles.root} aria-label={title}>
        <header className={styles.header}>
          <h2 className={styles.heading}>{title}</h2>
        </header>
        <div className={styles.emptyState}>
          <p className={styles.empty}>{emptyTitle}</p>
          <p className={styles.emptyHint}>{emptyHint}</p>
        </div>
      </section>
    );
  }

  return (
    <section className={styles.root} aria-label={title}>
      <header className={styles.header}>
        <h2 className={styles.heading}>{title}</h2>
      </header>
      <div className={styles.scroll} role="log" aria-live="polite">
        <ul className={styles.list}>
          {segments.map((seg, i) => {
            const isActive = seg.active ?? i === activeIndex;
            return (
              <li
                key={`${seg.startMs ?? seg.timestamp ?? "segment"}-${i}`}
                ref={isActive ? activeRef : undefined}
                className={styles.listItem}
                onClick={onSeekToSegment ? () => onSeekToSegment(i) : undefined}
              >
                <TranscriptSegment
                  timestamp={seg.timestamp ?? formatMs(seg.startMs ?? 0)}
                  text={seg.text}
                  translation={translations?.[i] ?? seg.translation}
                  active={isActive}
                />
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
