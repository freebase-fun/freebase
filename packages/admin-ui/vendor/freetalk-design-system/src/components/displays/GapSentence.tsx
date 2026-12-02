import { Fragment, type ReactNode } from "react";
import styles from "./GapSentence.module.css";

type GapSentenceHidden = {
  parts: string[];
  blankIndex: number;
  revealed?: false;
  answer?: undefined;
  answerCorrect?: undefined;
};

type GapSentenceRevealed = {
  parts: string[];
  blankIndex: number;
  revealed: true;
  answer: string;
  answerCorrect: boolean;
};

export type GapSentenceProps = (GapSentenceHidden | GapSentenceRevealed) & {
  blankSlot?: ReactNode;
  onWordClick?: (word: string) => void;
};

export function GapSentence(props: GapSentenceProps) {
  const { parts, blankIndex, blankSlot, onWordClick } = props;
  const revealed = props.revealed === true;
  const maxSlot = parts.length;
  const safeIndex = Math.min(Math.max(0, blankIndex), maxSlot);

  const blankClass = revealed
    ? props.answerCorrect
      ? styles.blankRevealedCorrect
      : styles.blankRevealedWrong
    : "";

  const blankEl =
    blankSlot != null ? (
      <Fragment key="blank">{blankSlot}</Fragment>
    ) : (
      <span key="blank" className={`${styles.blank} ${blankClass}`}>
        {revealed ? props.answer : "\u00a0"}
      </span>
    );

  const renderPart = (part: string, keyPrefix: string): ReactNode => {
    if (!onWordClick) return <span key={keyPrefix}>{part}</span>;
    const tokens = part.split(/(\s+)/);
    return (
      <span key={keyPrefix}>
        {tokens.map((token, j) => {
          if (/^\s+$/.test(token)) return token;
          const stripped = token.replace(/[.,!?;:'"()[\]{}]/g, "");
          if (!stripped) return token;
          return (
            <span
              key={`${keyPrefix}-w${j}`}
              className={styles.word}
              role="button"
              tabIndex={0}
              onClick={() => onWordClick(stripped)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onWordClick(stripped);
              }}
            >
              {token}
            </span>
          );
        })}
      </span>
    );
  };

  const chunks: ReactNode[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i === safeIndex) {
      chunks.push(blankEl);
    }
    chunks.push(renderPart(parts[i], `p-${i}`));
  }
  if (safeIndex === parts.length) {
    chunks.push(blankEl);
  }

  return <p className={styles.sentence}>{chunks}</p>;
}
