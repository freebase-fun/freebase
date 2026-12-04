import { useState } from "react";
import { AudioPlayButton } from "../primitives/AudioPlayButton";
import { Chip } from "../primitives/Chip";
import { ChipGroup } from "../primitives/ChipGroup";
import { Divider } from "../primitives/Divider";
import { DotIndicator } from "../primitives/DotIndicator";
import { IconButton } from "../primitives/IconButton";
import { MeaningContent, type MeaningContentProps } from "./MeaningContent";
import styles from "./WordDetail.module.css";

export interface WordDetailProps {
  word: string;
  wordL1?: string;
  ipa?: string;
  pos?: string[];
  audioUrl?: string;
  imageUrl?: string;
  meanings: MeaningContentProps[];
  showL1?: boolean;
  onToggleL1?: (show: boolean) => void;
  onWordClick?: (word: string) => void;
}

export function WordDetail({
  word,
  wordL1,
  ipa,
  pos,
  audioUrl,
  imageUrl,
  meanings,
  showL1 = false,
  onToggleL1,
  onWordClick,
}: WordDetailProps) {
  const [meaningIdx, setMeaningIdx] = useState(0);
  const [layout, setLayout] = useState<"paginated" | "expanded">("paginated");
  const current = meanings[meaningIdx];

  return (
    <div className={styles.root}>
      <div className={styles.header}>
        <div className={styles.wordRow}>
          <AudioPlayButton src={audioUrl} size="md" />
          <div className={styles.wordInfo}>
            <span className={styles.headword}>{word}</span>
            {showL1 && wordL1 && <span className={styles.wordL1}>{wordL1}</span>}
            {ipa && <span className={styles.ipa}>{ipa}</span>}
          </div>
          {onToggleL1 && (
            <IconButton
              icon="globe"
              size="sm"
              variant="ghost"
              active={showL1}
              onClick={() => onToggleL1(!showL1)}
              label="Toggle translations"
            />
          )}
        </div>

        {pos && pos.length > 0 && (
          <ChipGroup gap="sm">
            {pos.map((p) => (
              <Chip key={p} label={p} small outlined />
            ))}
          </ChipGroup>
        )}
      </div>

      {meanings.length > 1 && (
        <div className={styles.meaningBar}>
          <div className={styles.meaningBarLeft}>
            {layout === "paginated" ? (
              <DotIndicator
                total={meanings.length}
                active={meaningIdx}
                onSelect={setMeaningIdx}
                size="sm"
              />
            ) : (
              <span className={styles.allMeaningsLabel}>All meanings</span>
            )}
          </div>
          <Chip
            label={layout === "paginated" ? "Show all" : "One at a time"}
            small
            onClick={() => setLayout((l) => (l === "paginated" ? "expanded" : "paginated"))}
          />
        </div>
      )}

      {layout === "paginated" ? (
        current && (
          <MeaningContent
            explanation={current.explanation}
            explanationAudioUrl={current.explanationAudioUrl}
            connotation={current.connotation}
            connotationAudioUrl={current.connotationAudioUrl}
            imageUrl={imageUrl ?? current.imageUrl}
            imageDescription={current.imageDescription}
            examples={current.examples}
            onWordClick={onWordClick}
          />
        )
      ) : (
        <div className={styles.expandedMeanings}>
          {meanings.map((m, i) => (
            <div key={i}>
              {i > 0 && <Divider />}
              <MeaningContent
                explanation={m.explanation}
                explanationAudioUrl={m.explanationAudioUrl}
                connotation={m.connotation}
                connotationAudioUrl={m.connotationAudioUrl}
                imageUrl={i === 0 ? (imageUrl ?? m.imageUrl) : m.imageUrl}
                imageDescription={m.imageDescription}
                examples={m.examples}
                onWordClick={onWordClick}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
