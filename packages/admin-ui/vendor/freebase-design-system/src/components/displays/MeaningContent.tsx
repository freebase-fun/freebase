import { AudioPlayButton } from "../primitives/AudioPlayButton";
import { Card } from "../primitives/Card";
import { type SentenceExample, SentenceExamplesNav } from "./SentenceExamplesNav";
import styles from "./MeaningContent.module.css";

export interface MeaningContentProps {
  explanation: string;
  explanationAudioUrl?: string;
  connotation?: string;
  connotationAudioUrl?: string;
  imageUrl?: string;
  imageDescription?: string;
  examples?: SentenceExample[];
  onWordClick?: (word: string) => void;
}

export function MeaningContent({
  explanation,
  explanationAudioUrl,
  connotation,
  connotationAudioUrl,
  imageUrl,
  imageDescription,
  examples,
  onWordClick,
}: MeaningContentProps) {
  return (
    <div className={styles.root}>
      {imageUrl && (
        <div className={styles.imageWrap}>
          <img src={imageUrl} alt="" className={styles.image} />
          {imageDescription && (
            <span className={styles.imageCaption}>{imageDescription}</span>
          )}
        </div>
      )}

      <div className={styles.explanationRow}>
        <AudioPlayButton src={explanationAudioUrl} size="sm" />
        <p className={styles.explanation}>{explanation}</p>
      </div>

      {connotation && (
        <Card>
          <div className={styles.connotationInner}>
            <AudioPlayButton src={connotationAudioUrl} size="sm" />
            <p className={styles.connotation}>{connotation}</p>
          </div>
        </Card>
      )}

      {examples && examples.length > 0 && (
        <SentenceExamplesNav examples={examples} onWordClick={onWordClick} />
      )}
    </div>
  );
}
