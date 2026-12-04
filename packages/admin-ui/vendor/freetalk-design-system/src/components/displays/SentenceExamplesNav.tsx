import { useState } from "react";
import { AudioPlayButton } from "../primitives/AudioPlayButton";
import { DotIndicator } from "../primitives/DotIndicator";
import { IconButton } from "../primitives/IconButton";
import { InteractiveSentence } from "./InteractiveSentence";
import styles from "./SentenceExamplesNav.module.css";

export interface SentenceExample {
  sentence: string;
  audioUrl?: string;
  l1?: string;
  emphasisWord?: string;
}

export interface SentenceExamplesNavProps {
  examples: SentenceExample[];
  emphasisWord?: string;
  showL1?: boolean;
  onWordClick?: (word: string) => void;
}

export function SentenceExamplesNav({
  examples,
  emphasisWord,
  showL1 = true,
  onWordClick,
}: SentenceExamplesNavProps) {
  const [idx, setIdx] = useState(0);
  const total = examples.length;
  if (total === 0) return null;

  const current = examples[idx];

  const prev = () => setIdx((i) => (i - 1 + total) % total);
  const next = () => setIdx((i) => (i + 1) % total);

  return (
    <div className={styles.root}>
      <div className={styles.slideRow}>
        <AudioPlayButton src={current.audioUrl} size="sm" />
        <div className={styles.textArea}>
          <InteractiveSentence
            sentence={current.sentence}
            emphasisWord={current.emphasisWord ?? emphasisWord}
            onWordClick={onWordClick}
          />
          {showL1 && current.l1 && <p className={styles.l1}>{current.l1}</p>}
        </div>
      </div>

      {total > 1 && (
        <div className={styles.nav}>
          <IconButton icon="chevron-left" size="sm" variant="ghost" onClick={prev} label="Previous example" />
          <DotIndicator total={total} active={idx} onSelect={setIdx} />
          <IconButton icon="chevron-right" size="sm" variant="ghost" onClick={next} label="Next example" />
        </div>
      )}
    </div>
  );
}
