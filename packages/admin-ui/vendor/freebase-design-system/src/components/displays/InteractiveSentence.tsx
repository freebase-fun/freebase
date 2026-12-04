import { WordTooltip, type WordTooltipData } from "./WordTooltip";
import styles from "./InteractiveSentence.module.css";

export interface InteractiveSentenceProps {
  sentence: string;
  emphasisWord?: string;
  parentLabel?: string;
  onWordClick?: (word: string) => void;
  tooltipData?: Record<string, WordTooltipData>;
}

export function InteractiveSentence({
  sentence,
  emphasisWord,
  onWordClick,
  tooltipData,
}: InteractiveSentenceProps) {
  const tokens = sentence.split(/(\s+)/);

  return (
    <p className={styles.sentence}>
      {tokens.map((token, i) => {
        if (/^\s+$/.test(token)) return token;
        const stripped = token.replace(/[.,!?;:'"()[\]{}]/g, "");
        const isEmphasis =
          emphasisWord != null &&
          stripped.toLowerCase() === emphasisWord.toLowerCase();

        const cls = [
          onWordClick ? styles.word : undefined,
          isEmphasis ? styles.emphasis : undefined,
        ]
          .filter(Boolean)
          .join(" ") || undefined;

        const wordSpan = (
          <span
            key={i}
            className={cls}
            role={onWordClick ? "button" : undefined}
            tabIndex={onWordClick ? 0 : undefined}
            onClick={() => onWordClick?.(stripped)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onWordClick?.(stripped);
            }}
          >
            {token}
          </span>
        );

        const tip = tooltipData?.[stripped.toLowerCase()];
        if (tip) {
          return (
            <WordTooltip key={i} word={stripped} {...tip}>
              {wordSpan}
            </WordTooltip>
          );
        }

        return wordSpan;
      })}
    </p>
  );
}
