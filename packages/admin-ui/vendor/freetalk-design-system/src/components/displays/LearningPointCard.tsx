import { useState } from "react";
import { createPortal } from "react-dom";
import { useExerciseTranslation } from "../providers/ExerciseTranslationProvider";
import { useAboveCardSlot } from "../providers/AboveCardProvider";
import { AudioPlayButton } from "../primitives/AudioPlayButton";
import { Reveal } from "../primitives/Reveal";
import { Chip } from "../primitives/Chip";
import { ChipGroup } from "../primitives/ChipGroup";
import { Text } from "../primitives/Text";
import { StatusMessage } from "../primitives/StatusMessage";
import { MeaningBlock, type LPMeaning } from "./MeaningBlock";
import type { SentenceExample } from "./ExampleCarousel";
import styles from "./LearningPointCard.module.css";
import tabStyles from "../inputs/Tabs.module.css";

export interface LearningPointData {
  word: string;
  wordTranslation?: string;
  ipa?: string;
  pos?: string[];
  audioUrl?: string;
  imageUrl?: string;
  meanings: LPMeaning[];
}

export function enrichedToLPData(raw: Record<string, any>): LearningPointData {
  return {
    word: raw.word,
    wordTranslation: raw.wordTranslation,
    ipa: raw.ipa ?? raw.meanings?.[0]?.ipa,
    pos: raw.pos ?? raw.meanings?.[0]?.pos,
    audioUrl: raw.wordAudioUrl,
    imageUrl: raw.imageUrl,
    meanings: (raw.meanings ?? []).map((m: any): LPMeaning => ({
      senseId: m.senseId,
      explanation: m.explanation,
      explanationTranslation: m.explanationTranslation,
      explanationAudioUrl: m.explanationAudioUrl,
      connotation: m.connotation,
      connotationTranslation: m.connotationTranslation,
      connotationAudioUrl: m.connotationAudioUrl,
      ipa: m.ipa,
      pos: m.pos,
      displayLabel: m.displayLabel,
      imageUrl: m.imageUrl,
      imageDescription: m.imageDescription,
      examples: m.examples?.map((e: any): SentenceExample => ({
        sentence: e.sentence,
        audioUrl: e.audioUrl,
        l1: e.sentenceTranslation,
        explanationTranslation: e.explanationTranslation,
        connotationTranslation: e.connotationTranslation,
      })),
    })),
  };
}

export interface LearningPointCardProps {
  data?: LearningPointData;
  term?: string;
  locale?: string;
  inlinePos?: boolean;
  loading?: boolean;
  notInDictionary?: boolean;
  rejectedReason?: string;
  onWordClick?: (word: string, parentLabel?: string) => void;
}

const DEFAULT_LP_DATA: LearningPointData = {
  word: "Serendipity",
  wordTranslation: "Serendipia",
  ipa: "/ˌser.ənˈdɪp.ə.ti/",
  pos: ["noun"],
  meanings: [
    {
      explanation: "Finding something good without looking for it.",
      explanationTranslation: "Encontrar algo bueno sin buscarlo.",
      connotation: "Often used for happy accidents or unexpected discoveries.",
      connotationTranslation: "A menudo se usa para accidentes felices o descubrimientos inesperados.",
      examples: [
        {
          sentence: "Meeting my best friend on that delayed flight was pure serendipity.",
          l1: "Conocer a mi mejor amigo en ese vuelo retrasado fue pura serendipia.",
          emphasisWord: "serendipity",
        },
      ],
    },
  ],
};

function titleCase(s: string): string {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

export function LearningPointCard({
  data: dataProp,
  term,
  inlinePos,
  loading,
  notInDictionary,
  rejectedReason,
  onWordClick,
}: LearningPointCardProps) {
  const l1Ctx = useExerciseTranslation();
  const showTranslation = l1Ctx?.showTranslation ?? true;
  const aboveCardEl = useAboveCardSlot();
  const [meaningIdx, setMeaningIdx] = useState(0);

  if (loading) {
    return (
      <div className={styles.root}>
        <div className={styles.header}>
          <div className={styles.wordRow}>
            <AudioPlayButton loading size="md" />
            <div className={styles.wordInfo}>
              <Text loading preset="heading-2xl" />
              <Text loading preset="body-lg" />
            </div>
            {inlinePos && <Chip loading label="" />}
          </div>
          {!inlinePos && <Chip loading label="" />}
        </div>
        <MeaningBlock loading />
      </div>
    );
  }

  if (notInDictionary) {
    const word = titleCase(term ?? dataProp?.word ?? "");
    return (
      <div className={styles.root}>
        <StatusMessage
          variant="info"
          title={word}
          message="Not in the dictionary yet."
        />
      </div>
    );
  }

  if (rejectedReason) {
    const word = titleCase(term ?? dataProp?.word ?? "");
    return (
      <div className={styles.root}>
        <StatusMessage
          variant="warning"
          title={word}
          message={rejectedReason}
        />
      </div>
    );
  }

  const data: LearningPointData =
    dataProp ??
    (term
      ? {
          ...DEFAULT_LP_DATA,
          word: titleCase(term),
        }
      : DEFAULT_LP_DATA);

  const { word, wordTranslation, pos, audioUrl, meanings } = data;
  const safeIdx = Math.min(meaningIdx, Math.max(0, meanings.length - 1));

  const posChips = pos && pos.length > 0 && (
    <ChipGroup gap="sm" wrap>
      {pos.map((p) => (
        <div key={p} className={styles.posGroup}>
          <Chip label={p} small outlined />
        </div>
      ))}
    </ChipGroup>
  );

  const tabBar =
    meanings.length > 1 ? (
      <div className={`${tabStyles.tabBar} ${tabStyles.pill}`} role="tablist">
        {meanings.map((m, i) => {
          const label = m.displayLabel?.trim() || `Meaning ${i + 1}`;
          return (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={i === safeIdx}
              tabIndex={i === safeIdx ? 0 : -1}
              className={`${tabStyles.tab} ${i === safeIdx ? tabStyles.active : ""}`}
              onClick={() => setMeaningIdx(i)}
            >
              {label}
            </button>
          );
        })}
      </div>
    ) : null;

  const current = meanings[safeIdx];
  const displayWord = current?.displayLabel?.trim() || word;

  return (
    <div className={styles.root}>
      {tabBar && aboveCardEl ? createPortal(tabBar, aboveCardEl) : tabBar}

      <div className={styles.header}>
        <div className={styles.wordRow}>
          <AudioPlayButton src={audioUrl} text={displayWord} size="md" />
          <div className={styles.wordInfo}>
            <span className={styles.headword}>{displayWord}</span>
            <Reveal open={showTranslation}>
              {wordTranslation ? (
                <span className={styles.wordTranslation}>{wordTranslation}</span>
              ) : (
                <Text loading preset="body-lg" />
              )}
            </Reveal>
          </div>
          {inlinePos && posChips}
        </div>

        {!inlinePos && posChips}
      </div>

      {current && (
        <MeaningBlock
          {...current}
          imageUrl={current.imageUrl}
          imageLoading={!current.imageUrl && !!current.imageDescription}
          parentLabel={word}
          showTranslation={showTranslation}
          onWordClick={onWordClick}
        />
      )}
    </div>
  );
}
