import styles from "./WordBank.module.css";

export interface WordBankProps {
  words?: string[];
}

export function WordBank({
  words = ["serendipity", "ephemeral", "resilient", "ubiquitous"],
}: WordBankProps) {
  if (!words.length) return null;

  return (
    <div className={styles.root} role="list" aria-label="Word bank">
      {words.map((word, i) => (
        <span key={`${i}-${word}`} className={styles.chip} role="listitem">
          {word}
        </span>
      ))}
    </div>
  );
}
