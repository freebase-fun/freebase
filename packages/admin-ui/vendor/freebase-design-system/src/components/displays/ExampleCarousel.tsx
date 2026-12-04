import { useState, useEffect } from "react";
import { AudioPlayButton } from "../primitives/AudioPlayButton";
import { DotIndicator } from "../primitives/DotIndicator";
import { IconButton } from "../primitives/IconButton";
import { Reveal } from "../primitives/Reveal";
import { Text } from "../primitives/Text";
import { AnnotatedText } from "./AnnotatedText";
import styles from "./ExampleCarousel.module.css";

export interface SentenceExample {
  sentence: string;
  audioUrl?: string;
  l1?: string;
  emphasisWord?: string;
  explanationTranslation?: string;
  connotationTranslation?: string;
}

export interface ExampleCarouselProps {
  examples?: SentenceExample[];
  showTranslation?: boolean;
  parentLabel?: string;
  loading?: boolean;
  onWordClick?: (word: string, parentLabel?: string) => void;
}

export function ExampleCarousel({
  examples = [],
  showTranslation = true,
  parentLabel,
  loading,
  onWordClick,
}: ExampleCarouselProps) {
  const [idx, setIdx] = useState(0);
  const total = examples.length;

  useEffect(() => {
    if (total > 0 && idx >= total) setIdx(0);
  }, [total, idx]);

  if (loading && total === 0) {
    return (
      <div className={styles.root}>
        <div className={styles.slideRow}>
          <AudioPlayButton loading size="sm" />
          <div className={styles.textArea}>
            <AnnotatedText loading skeletonLines={1} text="" parentLabel={parentLabel} />
          </div>
        </div>
      </div>
    );
  }

  if (total === 0) return null;

  const safeIdx = Math.min(idx, total - 1);
  const current = examples[safeIdx];

  const prev = () => setIdx((i) => (i - 1 + total) % total);
  const next = () => setIdx((i) => (i + 1) % total);

  return (
    <div className={styles.root}>
      <div className={styles.slideRow}>
        <AudioPlayButton src={current.audioUrl} text={current.sentence} size="sm" />
        <div className={styles.textArea}>
          <AnnotatedText
            text={current.sentence}
            emphasisWord={current.emphasisWord}
            parentLabel={parentLabel}
            onWordClick={onWordClick}
          />
          <Reveal open={showTranslation}>
            {current.l1 ? (
              <p className={styles.l1}>{current.l1}</p>
            ) : (
              <Text loading />
            )}
          </Reveal>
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
