import { InteractiveSentence } from "./InteractiveSentence";
import styles from "./SubtitleDisplay.module.css";

export interface SubtitleDisplayProps {
  sentence: string;
  emphasisWord?: string;
  translation?: string;
  showL2?: boolean;
  showL1?: boolean;
  onWordClick?: (word: string) => void;
}

export function SubtitleDisplay({
  sentence,
  emphasisWord,
  translation,
  showL2 = true,
  showL1 = true,
  onWordClick,
}: SubtitleDisplayProps) {
  if (!showL2 && !showL1) return null;

  return (
    <div className={styles.root}>
      {showL2 && (
        <InteractiveSentence
          sentence={sentence}
          emphasisWord={emphasisWord}
          onWordClick={onWordClick}
        />
      )}
      {showL1 && translation && (
        <p className={styles.translation}>{translation}</p>
      )}
    </div>
  );
}
