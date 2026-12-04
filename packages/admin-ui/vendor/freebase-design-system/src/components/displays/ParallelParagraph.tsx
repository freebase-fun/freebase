import { AnnotatedText } from "./AnnotatedText";
import { Reveal } from "../primitives/Reveal";
import styles from "./ParallelParagraph.module.css";

export interface ParallelParagraphProps {
  l2Text?: string;
  l1Text?: string;
  showL2?: boolean;
  showTranslation?: boolean;
  loading?: boolean;
  parentLabel?: string;
  onWordClick?: (word: string, parentLabel?: string) => void;
}

export function ParallelParagraph({
  l2Text = "",
  l1Text,
  showL2 = true,
  showTranslation = false,
  loading = false,
  parentLabel = "article",
  onWordClick,
}: ParallelParagraphProps) {
  if (!showL2 && !showTranslation) return null;

  return (
    <div className={`${styles.root} ${showTranslation ? styles.withL1 : ""}`}>
      {showL2 && (
        <div className={styles.l2}>
          <AnnotatedText text={l2Text} parentLabel={parentLabel} onWordClick={onWordClick} />
        </div>
      )}
      <Reveal open={showTranslation}>
        {loading ? (
          <div className={styles.shimmer} aria-busy="true" />
        ) : l1Text ? (
          <p className={styles.l1}>{l1Text}</p>
        ) : null}
      </Reveal>
    </div>
  );
}
