import { AudioPlayButton } from "../primitives/AudioPlayButton";
import { Chip } from "../primitives/Chip";
import styles from "./DictionaryEntry.module.css";

export interface DictionaryEntryProps {
  word: string;
  pronunciation: string;
  partOfSpeech: string;
  definition: string;
  example?: string;
  audioSrc?: string;
}

export function DictionaryEntry({
  word,
  pronunciation,
  partOfSpeech,
  definition,
  example,
  audioSrc,
}: DictionaryEntryProps) {
  return (
    <article className={styles.root}>
      <header className={styles.head}>
        <span className={styles.word}>{word}</span>
        <AudioPlayButton src={audioSrc} size="sm" label={`Play ${word}`} />
        <span className={styles.pronunciation}>{pronunciation}</span>
        <Chip label={partOfSpeech} small outlined />
      </header>
      <p className={styles.definition}>{definition}</p>
      {example ? (
        <p className={styles.example}>
          <span className={styles.exampleLabel}>e.g.</span>
          {example}
        </p>
      ) : null}
    </article>
  );
}
