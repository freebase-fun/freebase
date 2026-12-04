import { AudioPlayButton } from "../primitives/AudioPlayButton";
import { SafeImage } from "../primitives/SafeImage";
import { InteractiveSentence } from "./InteractiveSentence";
import { useExerciseTranslation } from "../providers/ExerciseTranslationProvider";
import styles from "./SpeakingContentDisplay.module.css";

export interface SpeakingContentDisplayProps {
  title: string;
  imageUrl?: string;
  audioUrl?: string;
  sentence: string;
  emphasisWord: string;
  l1?: string;
  onWordClick?: (word: string) => void;
}

/**
 * Display-only speaking prompt (title / sentence / audio / L1).
 * Recording + self-score live in SpeakingComposition via RecordingBar.
 */
export function SpeakingContentDisplay({
  title,
  imageUrl,
  audioUrl,
  sentence,
  emphasisWord,
  l1,
  onWordClick,
}: SpeakingContentDisplayProps) {
  const l1Ctx = useExerciseTranslation();
  const showTranslation = l1Ctx?.showTranslation ?? true;

  return (
    <div className={styles.root}>
      <p className={styles.title}>{title}</p>

      {imageUrl && (
        <div className={styles.imageWrap}>
          <SafeImage src={imageUrl} alt="" className={styles.image} />
        </div>
      )}

      <div className={styles.sentencePanel}>
        <div className={styles.sentenceRow}>
          <AudioPlayButton src={audioUrl} text={sentence} size="sm" />
          <InteractiveSentence
            sentence={sentence}
            emphasisWord={emphasisWord}
            onWordClick={onWordClick}
          />
        </div>
        {showTranslation && l1 && <p className={styles.l1}>{l1}</p>}
      </div>
    </div>
  );
}
