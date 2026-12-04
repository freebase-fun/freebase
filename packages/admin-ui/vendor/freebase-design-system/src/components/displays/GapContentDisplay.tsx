import { type ReactNode, useState } from "react";
import { AudioPlayButton } from "../primitives/AudioPlayButton";
import { DotIndicator } from "../primitives/DotIndicator";
import { Icon } from "../primitives/Icon";
import { SafeImage } from "../primitives/SafeImage";
import { IconButton } from "../primitives/IconButton";
import { GapSentence, type GapSentenceProps } from "./GapSentence";
import { InteractiveSentence } from "./InteractiveSentence";
import { useExerciseTranslation } from "../providers/ExerciseTranslationProvider";
import styles from "./GapContentDisplay.module.css";

export interface ContextExample {
  sentence: string;
  blankedSentence?: string;
  audioUrl?: string;
}

export interface GapContentDisplayProps {
  title: string;
  imageUrl?: string;
  audioUrl?: string;
  audioText?: string;
  gap: GapSentenceProps;
  blankSlot?: ReactNode;
  l1?: string;
  hint?: string;
  options?: string[];
  contextExamples?: ContextExample[];
  word?: string;
  onWordClick?: (word: string) => void;
  /** Reading is a visual-only modality — hide the audio control. */
  showAudio?: boolean;
}

interface CarouselSlide {
  id: string;
  audioUrl?: string;
  audioText?: string;
  content: "main" | { sentence: string; blanked?: string };
}

function buildSlides(
  mainAudioUrl: string | undefined,
  mainAudioText: string | undefined,
  contextExamples: ContextExample[] | undefined,
): CarouselSlide[] {
  const slides: CarouselSlide[] = [
    { id: "main", audioUrl: mainAudioUrl, audioText: mainAudioText, content: "main" },
  ];
  if (contextExamples) {
    for (let i = 0; i < contextExamples.length; i++) {
      const ex = contextExamples[i];
      slides.push({
        id: `ctx-${i}`,
        audioUrl: ex.audioUrl,
        audioText: ex.sentence,
        content: { sentence: ex.sentence, blanked: ex.blankedSentence },
      });
    }
  }
  return slides;
}

export function GapContentDisplay({
  title,
  imageUrl,
  audioUrl,
  audioText,
  gap,
  blankSlot,
  l1,
  hint,
  options,
  contextExamples,
  word,
  onWordClick,
  showAudio = true,
}: GapContentDisplayProps) {
  const slides = buildSlides(audioUrl, audioText, contextExamples);
  const hasCarousel = slides.length > 1;
  const [slideIdx, setSlideIdx] = useState(0);
  const l1Ctx = useExerciseTranslation();
  const [internalShowTranslation, setInternalShowTranslation] = useState(true);
  const showTranslation = l1Ctx ? l1Ctx.showTranslation : internalShowTranslation;
  const activeSlide = slides[slideIdx] ?? slides[0];

  const prev = () => setSlideIdx((i) => (i - 1 + slides.length) % slides.length);
  const next = () => setSlideIdx((i) => (i + 1) % slides.length);

  return (
    <div className={styles.root}>
      <div className={styles.titleRow}>
        <p className={styles.title}>{title}</p>
        {!l1Ctx && (
          <button
            type="button"
            onClick={() => setInternalShowTranslation((v) => !v)}
            className={`${styles.toggleBtn} ${showTranslation ? styles.toggleBtnActive : styles.toggleBtnInactive}`}
            aria-label="Toggle translations"
            aria-pressed={showTranslation}
          >
            <Icon name="languages" size={16} />
          </button>
        )}
      </div>

      {imageUrl && (
        <div className={styles.imageWrap}>
          <SafeImage src={imageUrl} alt="" className={styles.image} />
        </div>
      )}

      <div className={styles.sentencePanel}>
        <div className={styles.sentenceRow}>
          {showAudio && (
            <AudioPlayButton src={activeSlide.audioUrl} text={activeSlide.audioText} size="sm" />
          )}
          <div className={styles.sentenceText}>
            {activeSlide.content === "main" ? (
              <GapSentence {...gap} blankSlot={blankSlot} onWordClick={onWordClick} />
            ) : activeSlide.content.blanked ? (
              <GapSentence
                parts={activeSlide.content.blanked.split("___")}
                blankIndex={1}
                onWordClick={onWordClick}
              />
            ) : (
              <InteractiveSentence
                sentence={activeSlide.content.sentence}
                emphasisWord={word}
                onWordClick={onWordClick}
              />
            )}
          </div>
        </div>

        {showTranslation && slideIdx === 0 && l1 && <p className={styles.l1}>{l1}</p>}

        {hasCarousel && (
          <div className={styles.carouselNav}>
            <IconButton icon="chevron-left" size="sm" variant="ghost" onClick={prev} label="Previous" />
            <DotIndicator total={slides.length} active={slideIdx} onSelect={setSlideIdx} size="sm" />
            <IconButton icon="chevron-right" size="sm" variant="ghost" onClick={next} label="Next" />
          </div>
        )}
      </div>

      {hint && <p className={styles.hint}>{hint}</p>}

      {options && options.length > 0 && (
        <div className={styles.optionsGrid}>
          {options.map((opt, i) => (
            <button key={i} type="button" className={styles.optionBtn}>
              <span className={styles.optionIndex}>{i + 1}</span>
              <span>{opt}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
