import { useState } from "react";
import { AudioPlayButton } from "../primitives/AudioPlayButton";
import { SafeImage } from "../primitives/SafeImage";
import { Icon } from "../primitives/Icon";
import { InteractiveSentence } from "./InteractiveSentence";
import { type SentenceExample, SentenceExamplesNav } from "./SentenceExamplesNav";
import { useExerciseTranslation } from "../providers/ExerciseTranslationProvider";
import styles from "./TranslationContentDisplay.module.css";

export interface TranslationContentDisplayProps {
  title: string;
  imageUrl?: string;
  audioUrl?: string;
  sentence: string;
  emphasisWord: string;
  l1?: string;
  hint?: string;
  examples?: SentenceExample[];
  onWordClick?: (word: string) => void;
}

export function TranslationContentDisplay({
  title,
  imageUrl,
  audioUrl,
  sentence,
  emphasisWord,
  l1,
  hint,
  examples,
  onWordClick,
}: TranslationContentDisplayProps) {
  const l1Ctx = useExerciseTranslation();
  const [internalShowTranslation, setInternalShowTranslation] = useState(true);
  const showTranslation = l1Ctx ? l1Ctx.showTranslation : internalShowTranslation;

  return (
    <div className={styles.root}>
      <div className={styles.titleRow}>
        <p className={styles.title}>{title}</p>
        {!l1Ctx && (
          <button
            type="button"
            onClick={() => setInternalShowTranslation((v) => !v)}
            className={`${styles.toggleBtn} ${showTranslation ? styles.toggleBtnActive : styles.toggleBtnInactive}`}
            aria-label="Toggle translations"
            aria-pressed={showTranslation}
          >
            <Icon name="languages" size={16} />
          </button>
        )}
      </div>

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

      {hint && <p className={styles.hint}>{hint}</p>}

      {examples && examples.length > 0 && (
        <SentenceExamplesNav
          examples={examples}
          emphasisWord={emphasisWord}
          showL1={showTranslation}
          onWordClick={onWordClick}
        />
      )}
    </div>
  );
}
