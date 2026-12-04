import { useMemo } from "react";
import styles from "./BloomBars.module.css";

const MODALITIES = ["reading", "writing", "listening", "speaking"] as const;
const MODALITY_ABBR: Record<string, string> = {
  reading: "R",
  writing: "W",
  listening: "L",
  speaking: "S",
};
const BLOOM_LEVELS = [1, 2, 3, 4, 5, 6] as const;
const BLOOM_LABELS: Record<number, string> = {
  1: "Remember",
  2: "Understand",
  3: "Apply",
  4: "Analyze",
  5: "Evaluate",
  6: "Create",
};
const SCORE_LABELS: Record<number, string> = {
  1: "Again",
  2: "Hard",
  3: "Good",
  4: "Easy",
};
const LOCKED_ABOVE = 2;

export interface ModalityRecord {
  modality: string;
  bloomLevel: number;
  score: number;
  state?: string;
}

export interface BloomBarsProps {
  records?: ModalityRecord[];
  /** One modality row. Omit to show reading, writing, listening, and speaking. */
  modality?: (typeof MODALITIES)[number];
  /** Bloom level labels. On by default for the full chart. */
  header?: boolean;
  /** R W L S letters. On by default. */
  labels?: boolean;
  /** Score segments. Off to show only the B1–B6 header. */
  bars?: boolean;
}

export function BloomBars({ records, modality, header, labels = true, bars = true }: BloomBarsProps) {
  const showHeader = header ?? modality == null;
  const modalities = modality
    ? MODALITIES.filter((item) => item === modality)
    : MODALITIES;
  const byKey = useMemo(() => {
    const map = new Map<string, ModalityRecord>();
    for (const r of records ?? []) {
      map.set(`${r.modality}-${r.bloomLevel}`, r);
    }
    return map;
  }, [records]);

  return (
    <div className={styles.root} data-labels={labels ? "on" : "off"}>
      {showHeader && (
        <div className={styles.headerRow}>
          {labels ? <span className={styles.label} /> : null}
          {BLOOM_LEVELS.map((bl) => (
            <span key={bl} className={styles.bloomLabel}>
              B{bl}
            </span>
          ))}
        </div>
      )}
      {bars && modalities.map((m) => (
        <div key={m} className={styles.row}>
          {labels ? <span className={styles.label}>{MODALITY_ABBR[m]}</span> : null}
          <div className={styles.segments}>
            {BLOOM_LEVELS.map((bl) => {
              const locked = bl > LOCKED_ABOVE;
              const rec = byKey.get(`${m}-${bl}`);
              const isMastered = rec?.state === "mastered";
              const score = locked ? 0 : isMastered ? 5 : (rec?.score ?? 0);
              const tooltip = locked
                ? `${m}: ${BLOOM_LABELS[bl]} — locked`
                : rec
                  ? `${m}: ${BLOOM_LABELS[bl]} — ${SCORE_LABELS[rec.score] ?? (isMastered ? "Mastered" : "—")}`
                  : `${m}: ${BLOOM_LABELS[bl]} — not started`;
              return (
                <div
                  key={bl}
                  title={tooltip}
                  className={styles.segment}
                  data-score={score}
                  {...(locked ? { "data-locked": "" } : {})}
                />
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
