import { AudioPlayButton } from "../primitives/AudioPlayButton";
import { SafeImage } from "../primitives/SafeImage";
import { Reveal } from "../primitives/Reveal";
import { AnnotatedText } from "./AnnotatedText";
import { ExampleCarousel, type SentenceExample } from "./ExampleCarousel";
import { Text } from "../primitives/Text";
import styles from "./MeaningBlock.module.css";

export interface LPMeaning {
  senseId?: string;
  explanation: string;
  explanationTranslation?: string;
  explanationAudioUrl?: string;
  connotation?: string;
  connotationTranslation?: string;
  connotationAudioUrl?: string;
  ipa?: string;
  pos?: string[];
  displayLabel?: string;
  imageUrl?: string;
  imageDescription?: string;
  examples?: SentenceExample[];
}

export interface MeaningBlockProps extends Partial<LPMeaning> {
  parentLabel?: string;
  showTranslation?: boolean;
  imageLoading?: boolean;
  loading?: boolean;
  generatingImageLabel?: string;
  onWordClick?: (word: string, parentLabel?: string) => void;
}

export function MeaningBlock({
  explanation,
  explanationTranslation,
  explanationAudioUrl,
  connotation,
  connotationTranslation,
  connotationAudioUrl,
  imageUrl,
  imageLoading,
  examples,
  parentLabel,
  showTranslation = false,
  loading,
  generatingImageLabel = "Generating image…",
  onWordClick,
}: MeaningBlockProps) {
  const carouselExamples: SentenceExample[] = (examples ?? []).map((e) => ({
    sentence: e.sentence,
    audioUrl: e.audioUrl,
    l1: e.l1,
    emphasisWord: e.emphasisWord,
  }));

  return (
    <div className={styles.root}>
      {loading ? (
        <div className={styles.imageWrap}>
          <SafeImage loading className={styles.image} />
        </div>
      ) : imageUrl ? (
        <div className={styles.imageWrap}>
          <SafeImage src={imageUrl} alt="" className={styles.image} />
        </div>
      ) : imageLoading ? (
        <div className={styles.imageWrap}>
          <div className={styles.imageSkeleton}>
            <span className={styles.imageSkeletonText}>
              {generatingImageLabel}
            </span>
          </div>
        </div>
      ) : null}

      <div className={styles.contentRow}>
        <AudioPlayButton loading={loading} src={explanationAudioUrl} text={explanation} size="sm" />
        <div className={styles.textCol}>
          <AnnotatedText
            loading={loading}
            skeletonLines={2}
            text={explanation || ""}
            parentLabel={parentLabel}
            onWordClick={onWordClick}
          />
          <Reveal open={showTranslation}>
            {explanationTranslation ? (
              <p className={styles.l1Line}>{explanationTranslation}</p>
            ) : (
              <Text loading />
            )}
          </Reveal>
        </div>
      </div>

      {(loading || connotation) && (
        <div className={styles.contentRow}>
          <AudioPlayButton loading={loading} src={connotationAudioUrl} text={connotation} size="sm" />
          <div className={styles.textColAccent}>
            <AnnotatedText
              loading={loading}
              skeletonLines={2}
              text={connotation || ""}
              parentLabel={parentLabel}
              onWordClick={onWordClick}
            />
            <Reveal open={showTranslation}>
              {connotationTranslation ? (
                <p className={styles.l1Line}>{connotationTranslation}</p>
              ) : (
                <Text loading />
              )}
            </Reveal>
          </div>
        </div>
      )}

      {(loading || carouselExamples.length > 0) && (
        <ExampleCarousel
          loading={loading}
          examples={carouselExamples}
          parentLabel={parentLabel}
          showTranslation={showTranslation}
          onWordClick={onWordClick}
        />
      )}
    </div>
  );
}
