import { type ReactNode, useState, useEffect, useCallback, useMemo, useRef } from "react";
import type { GapSentenceProps } from "../displays/GapSentence";
import gapSentenceStyles from "../displays/GapSentence.module.css";
import { GapContentDisplay, type ContextExample } from "../displays/GapContentDisplay";
import { McqOptions, type McqOption } from "../inputs/McqOptions";
import { WordBank } from "../inputs/WordBank";
import styles from "./GapComposition.module.css";

export type ExerciseModality = "reading" | "writing" | "listening" | "speaking";
export type ScaffoldingLevel = "scaffolded" | "unscaffolded";

export interface GapCompositionProps {
  exerciseKey?: string;
  modality?: ExerciseModality;
  scaffoldingLevel?: ScaffoldingLevel;
  word?: string;
  sentence?: string;
  blankedSentence?: string;
  answer?: string;
  options?: string[];
  optionAudioUrls?: (string | null)[];
  sentenceAudioUrl?: string;
  wordAudioUrl?: string;
  translatedSentence?: string;
  hint?: string;
  imageUrl?: string;
  contextExamples?: Array<{ sentence: string; blankedSentence?: string; audioUrl?: string }>;
  onScore?: (score: number, payload?: Record<string, unknown>) => void;
}

function parseBlanked(blankedSentence: string): { parts: string[]; blankIndex: number } {
  const idx = blankedSentence.indexOf("___");
  if (idx === -1) return { parts: [blankedSentence], blankIndex: 0 };
  return {
    parts: [blankedSentence.slice(0, idx), blankedSentence.slice(idx + 3)],
    blankIndex: 1,
  };
}

const TOKEN_CHAR = /[\p{L}\p{N}\p{M}]/u;

function isTokenChar(ch: string | undefined): boolean {
  return ch !== undefined && TOKEN_CHAR.test(ch);
}

function findBlankSpan(
  sentence: string,
  word: string,
): { start: number; end: number } | null {
  const lowerSentence = sentence.toLowerCase();
  const lowerWord = word.toLowerCase();
  if (!lowerWord) return null;

  let from = lowerSentence.indexOf(lowerWord);
  while (from !== -1) {
    const before = sentence[from - 1];
    const after = sentence[from + lowerWord.length];
    if (!isTokenChar(before) && !isTokenChar(after)) {
      return { start: from, end: from + lowerWord.length };
    }
    from = lowerSentence.indexOf(lowerWord, from + 1);
  }

  return null;
}

function blankWordInSentence(sentence: string, word: string): string | undefined {
  const span = findBlankSpan(sentence, word.trim());
  if (!span) return undefined;
  return sentence.slice(0, span.start) + "___" + sentence.slice(span.end);
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] =
        a[i - 1] === b[j - 1]
          ? dp[i - 1][j - 1]
          : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

function scoreTypedAnswer(input: string, correctAnswer: string): number {
  const normalized = input.trim().toLowerCase();
  const target = correctAnswer.toLowerCase();
  if (normalized === target) return 4;
  const dist = levenshtein(normalized, target);
  const ratio = 1 - dist / Math.max(normalized.length, target.length, 1);
  if (ratio >= 0.85) return 3;
  if (ratio >= 0.6) return 2;
  return 1;
}

export function GapComposition({
  exerciseKey = "gap-1",
  modality = "reading",
  scaffoldingLevel = "scaffolded",
  word = "serendipity",
  sentence = "Meeting my best friend on that delayed flight was pure serendipity.",
  blankedSentence = "Meeting my best friend on that delayed flight was pure ___.",
  answer = "serendipity",
  options = ["serendipity", "ephemeral", "resilient", "ubiquitous"],
  optionAudioUrls,
  sentenceAudioUrl,
  translatedSentence = "Conocer a mi mejor amigo en ese vuelo retrasado fue pura serendipia.",
  imageUrl,
  contextExamples,
  onScore,
}: GapCompositionProps) {
  const isScaffolded = scaffoldingLevel === "scaffolded";
  const isListening = modality === "listening";
  const isReading = modality === "reading";
  const isWriting = modality === "writing";
  const hasOptions = !!(options && options.length > 0);
  const isMcq = !isWriting && hasOptions;
  const isTypeIn = !isMcq;

  const [selected, setSelected] = useState<string | undefined>(undefined);
  const [submitted, setSubmitted] = useState(false);
  const [isCorrect, setIsCorrect] = useState(false);
  const [typingValue, setTypingValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setSelected(undefined);
    setSubmitted(false);
    setIsCorrect(false);
    setTypingValue("");
  }, [exerciseKey]);

  const mcqOptions: (string | McqOption)[] = useMemo(() => {
    if (!isMcq || !options?.length) return [];
    if (isListening) {
      return options.map((label, i) => ({
        label,
        audioUrl: optionAudioUrls?.[i] ?? undefined,
        audioText: label,
      }));
    }
    return options;
  }, [isMcq, options, isListening, optionAudioUrls]);

  const handleMcqSelect = useCallback(
    (option: string) => {
      if (submitted) return;
      const correct = option.toLowerCase() === answer.toLowerCase();
      setSelected(option);
      setIsCorrect(correct);
      setSubmitted(true);
      onScore?.(correct ? 3 : 1, { userAnswer: option, correctAnswer: answer });
    },
    [submitted, answer, onScore],
  );

  const handleTypedSubmit = useCallback(() => {
    const trimmed = typingValue.trim();
    if (submitted || !trimmed) return;
    const score = scoreTypedAnswer(trimmed, answer);
    setIsCorrect(score >= 3);
    setSubmitted(true);
    onScore?.(score, { userInput: trimmed, answer });
  }, [submitted, typingValue, answer, onScore]);

  const { parts, blankIndex } = parseBlanked(blankedSentence);
  const gap: GapSentenceProps = submitted
    ? { parts, blankIndex, revealed: true, answer, answerCorrect: isCorrect }
    : { parts, blankIndex };

  const title =
    modality === "listening"
      ? "Listen and pick the correct word"
      : modality === "writing"
        ? "Type the missing word"
        : "Pick the correct word";

  const ctxExamples: ContextExample[] | undefined = contextExamples?.map((ex) => ({
    sentence: ex.sentence,
    blankedSentence: ex.blankedSentence ?? blankWordInSentence(ex.sentence, word),
    audioUrl: ex.audioUrl,
  }));

  const gatedL1 = isWriting ? translatedSentence : isScaffolded ? translatedSentence : undefined;
  const hideLabels = isListening && !isScaffolded;

  let blankSlot: ReactNode = undefined;
  if (isTypeIn && !submitted) {
    blankSlot = (
      <input
        ref={inputRef}
        type="text"
        className={gapSentenceStyles.inlineInput}
        style={{ width: `${Math.max(typingValue.length + 1, 6)}ch` }}
        value={typingValue}
        onChange={(e) => setTypingValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") handleTypedSubmit();
        }}
        placeholder="..."
        autoComplete="off"
        spellCheck={false}
        autoFocus
      />
    );
  }

  return (
    <div className={styles.root}>
      <GapContentDisplay
        title={title}
        imageUrl={imageUrl}
        audioUrl={sentenceAudioUrl}
        audioText={sentence}
        gap={gap}
        blankSlot={blankSlot}
        l1={gatedL1}
        word={word}
        contextExamples={ctxExamples}
        showAudio={!isReading}
      />

      {isMcq && (
        <McqOptions
          options={mcqOptions}
          selected={selected}
          correctAnswer={answer}
          submitted={submitted}
          hideLabels={hideLabels}
          onSelect={submitted ? undefined : handleMcqSelect}
        />
      )}

      {isTypeIn && !submitted && (
        <div className={styles.inputPanel}>
          {isScaffolded && options && options.length > 0 && (
            <WordBank words={options} />
          )}
          <button
            type="button"
            className={`${styles.submitBtn} ${!typingValue.trim() ? styles.submitDisabled : ""}`}
            disabled={!typingValue.trim()}
            onClick={handleTypedSubmit}
          >
            Check Answer
          </button>
        </div>
      )}
    </div>
  );
}
