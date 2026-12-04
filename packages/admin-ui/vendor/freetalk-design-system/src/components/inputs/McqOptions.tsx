import { AudioPlayButton } from "../primitives/AudioPlayButton";
import { Icon } from "../primitives/Icon";
import styles from "./McqOptions.module.css";

export interface McqOption {
  label: string;
  audioUrl?: string;
  audioText?: string;
}

export interface McqOptionsProps {
  options: (string | McqOption)[];
  selected?: string;
  correctAnswer?: string;
  submitted?: boolean;
  hideLabels?: boolean;
  onSelect?: (option: string) => void;
}

function resolveOption(opt: string | McqOption): { label: string; audioUrl?: string; audioText?: string } {
  return typeof opt === "string" ? { label: opt } : opt;
}

export function McqOptions({
  options,
  selected,
  correctAnswer,
  submitted = false,
  hideLabels = false,
  onSelect,
}: McqOptionsProps) {
  const cells = options.slice(0, 4);

  return (
    <div className={styles.grid} role="group" aria-label="Answer choices">
      {cells.map((raw, i) => {
        const opt = resolveOption(raw);
        const isSelected = selected === opt.label;
        const isCorrect = submitted && correctAnswer !== undefined && opt.label === correctAnswer;
        const isWrongPick = submitted && isSelected && correctAnswer !== undefined && opt.label !== correctAnswer;

        let stateClass = "";
        if (submitted) {
          if (isCorrect) stateClass = styles.submittedCorrect;
          else if (isWrongPick) stateClass = styles.submittedWrong;
          else stateClass = styles.submittedNeutral;
        } else if (isSelected) {
          stateClass = styles.optionSelected;
        }

        return (
          <div key={`${i}-${opt.label}`} className={styles.cell}>
            {(opt.audioUrl || opt.audioText) && (
              <span className={styles.audioSide}>
                <AudioPlayButton src={opt.audioUrl} text={opt.audioText} size="sm" />
              </span>
            )}
            <button
              type="button"
              className={`${styles.option} ${stateClass}`}
              disabled={submitted || !onSelect}
              onClick={() => onSelect?.(opt.label)}
              aria-pressed={isSelected}
              aria-label={hideLabels ? `Choice ${i + 1}` : undefined}
            >
              <span className={styles.optionRow}>
                {!hideLabels && <span>{opt.label}</span>}
                {submitted && isCorrect ? (
                  <span className={styles.iconWrap}>
                    <Icon name="check" size={20} color="currentColor" />
                  </span>
                ) : null}
                {submitted && isWrongPick ? (
                  <span className={styles.iconWrap}>
                    <Icon name="x" size={20} color="currentColor" />
                  </span>
                ) : null}
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
