import styles from './SelfScoreGrid.module.css'

export interface SelfScoreGridProps {
  onScore?: (score: number) => void
  disabled?: boolean
  prompt?: string
  labels?: { 1: string; 2: string; 3: string; 4: string }
  /** Currently selected score (1–4). When set, that button is highlighted and
   *  the rest are dimmed; all buttons stay clickable so the learner can
   *  re-assign before moving on. */
  selected?: number
}

const DEFAULT_LABELS = { 1: 'Again', 2: 'Hard', 3: 'Good', 4: 'Easy' } as const

const SCORE_CLASS = {
  1: styles.again,
  2: styles.hard,
  3: styles.good,
  4: styles.easy,
} as const

export function SelfScoreGrid({
  onScore,
  disabled = false,
  prompt,
  labels,
  selected,
}: SelfScoreGridProps) {
  const resolvedLabels = labels ?? DEFAULT_LABELS
  const hasSelection = selected != null

  return (
    <div className={styles.root}>
      {prompt && <p className={styles.prompt}>{prompt}</p>}
      <div className={styles.row} role="group" aria-label="Self score">
        {([1, 2, 3, 4] as const).map((score) => {
          const isSelected = selected === score
          const cls = [
            styles.btn,
            SCORE_CLASS[score],
            isSelected ? styles.selected : '',
            hasSelection && !isSelected ? styles.dimmed : '',
          ].filter(Boolean).join(' ')

          return (
            <button
              key={score}
              type="button"
              className={cls}
              aria-pressed={isSelected}
              disabled={disabled || !onScore}
              onClick={() => onScore?.(score)}
            >
              <span className={styles.num}>{score}</span>
              <span className={styles.label}>{resolvedLabels[score]}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
