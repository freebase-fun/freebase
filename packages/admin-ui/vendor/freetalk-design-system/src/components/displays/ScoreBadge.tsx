import styles from "./ScoreBadge.module.css";

export interface ScoreBadgeProps {
  score: number;
  labels?: Partial<Record<number, string>>;
}

const DEFAULT_SCORE_LABELS: Record<number, { label: string; cls: string }> = {
  1: { label: "Again", cls: styles.score1 },
  2: { label: "Hard", cls: styles.score2 },
  3: { label: "Good", cls: styles.score3 },
  4: { label: "Easy", cls: styles.score4 },
};

export function ScoreBadge({ score, labels }: ScoreBadgeProps) {
  const entry = DEFAULT_SCORE_LABELS[score];
  const label = labels?.[score] ?? (entry ? entry.label : `${score}`);
  const cls = entry ? entry.cls : styles.scoreDefault;

  return (
    <span className={`${styles.scoreBadge} ${cls}`}>
      {label}
    </span>
  );
}
