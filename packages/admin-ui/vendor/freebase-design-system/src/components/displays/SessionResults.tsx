import { Icon } from "../primitives/Icon";
import { ScoreBadge } from "./ScoreBadge";
import styles from "./SessionResults.module.css";

export interface ScoreEntry {
  word: string;
  type: string;
  score: number;
}

export interface SessionResultsProps {
  scores?: ScoreEntry[];
  skippedCount?: number;
  onBackToStudy?: () => void;
  onStudyAgain?: () => void;
  completeTitle?: string;
  backToStudyLabel?: string;
  studyAgainLabel?: string;
}

const DEFAULT_SCORES: ScoreEntry[] = [
  { word: "serendipity", type: "gap_fill", score: 4 },
  { word: "ephemeral", type: "speaking", score: 3 },
  { word: "resilient", type: "translation", score: 4 },
];

export function SessionResults({
  scores = DEFAULT_SCORES,
  skippedCount = 0,
  onBackToStudy,
  onStudyAgain,
  completeTitle = "Session Complete",
  backToStudyLabel = "Back to Study",
  studyAgainLabel = "Study Again",
}: SessionResultsProps) {
  const avgScore =
    scores.length > 0
      ? (scores.reduce((s, r) => s + r.score, 0) / scores.length).toFixed(1)
      : "—";

  return (
    <div className={styles.wrap}>
      <div className={styles.header}>
        <div className={styles.icon}>
          <Icon name="check" size={48} />
        </div>
        <h1 className={styles.title}>{completeTitle}</h1>
        <p className={styles.summary}>
          {`${scores.length} exercises completed • Avg score ${avgScore}`}
          {skippedCount > 0 && (
            <span className={styles.skipped}>
              {` (${skippedCount} skipped)`}
            </span>
          )}
        </p>
      </div>

      <div className={styles.scoreList}>
        {scores.map((s, i) => (
          <div key={i} className={styles.scoreRow}>
            <div>
              <span className={styles.scoreWord}>{s.word}</span>
              <span className={styles.scoreType}>
                {s.type.replace("_", " ")}
              </span>
            </div>
            <ScoreBadge score={s.score} />
          </div>
        ))}
      </div>

      <div className={styles.actions}>
        <button type="button" className={styles.outlineBtn} onClick={onBackToStudy}>
          {backToStudyLabel}
        </button>
        <button type="button" className={styles.primaryBtn} onClick={onStudyAgain}>
          <Icon name="rotate-ccw" size={16} />
          {studyAgainLabel}
        </button>
      </div>
    </div>
  );
}
