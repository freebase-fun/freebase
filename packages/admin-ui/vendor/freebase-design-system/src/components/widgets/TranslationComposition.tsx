import { useState, useEffect, useCallback, useMemo } from "react";
import { TranslationContentDisplay } from "../displays/TranslationContentDisplay";
import { McqOptions } from "../inputs/McqOptions";
import styles from "./TranslationComposition.module.css";

export interface TranslationCompositionProps {
  exerciseKey?: string;
  word?: string;
  sentence?: string;
  sentenceAudioUrl?: string;
  correctTranslation?: string;
  distractors?: string[];
  hint?: string;
  imageUrl?: string;
  onScore?: (score: number, payload?: Record<string, unknown>) => void;
}

function stableShuffle<T>(arr: T[], key: string): T[] {
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  }
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    hash = ((hash << 5) - hash + i) | 0;
    const j = (hash >>> 0) % (i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function TranslationComposition({
  exerciseKey = "trans-1",
  word = "serendipity",
  sentence = "Meeting my best friend on that delayed flight was pure serendipity.",
  sentenceAudioUrl,
  correctTranslation = "Conocer a mi mejor amigo en ese vuelo retrasado fue pura serendipia.",
  distractors = [
    "Perder el vuelo fue una gran desafortunada coincidencia.",
    "Mi mejor amigo llegó tarde al aeropuerto ayer.",
  ],
  hint,
  imageUrl,
  onScore,
}: TranslationCompositionProps) {
  const hasMCQ = distractors && distractors.length > 0;

  const [selected, setSelected] = useState<string | undefined>(undefined);
  const [submitted, setSubmitted] = useState(false);

  const mcqOptions = useMemo(
    () => (hasMCQ ? stableShuffle([correctTranslation, ...distractors!], exerciseKey) : []),
    [exerciseKey, hasMCQ, correctTranslation, distractors],
  );

  useEffect(() => {
    setSelected(undefined);
    setSubmitted(false);
  }, [exerciseKey]);

  const handleSelect = useCallback(
    (option: string) => {
      if (submitted) return;
      const correct = option === correctTranslation;
      setSelected(option);
      setSubmitted(true);
      onScore?.(correct ? 3 : 1, { userAnswer: option, correctAnswer: correctTranslation });
    },
    [submitted, correctTranslation, onScore],
  );

  return (
    <div className={styles.root}>
      <TranslationContentDisplay
        title="Translate this sentence"
        imageUrl={imageUrl}
        audioUrl={sentenceAudioUrl}
        sentence={sentence}
        emphasisWord={word ?? ""}
        hint={hint}
      />

      {!submitted && hasMCQ && (
        <McqOptions
          options={mcqOptions}
          selected={selected}
          correctAnswer={correctTranslation}
          submitted={submitted}
          onSelect={handleSelect}
        />
      )}

      {submitted && hasMCQ && (
        <McqOptions
          options={mcqOptions}
          selected={selected}
          correctAnswer={correctTranslation}
          submitted
        />
      )}
    </div>
  );
}
