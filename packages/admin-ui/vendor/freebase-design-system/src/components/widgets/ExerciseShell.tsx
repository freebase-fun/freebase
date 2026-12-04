import { type ReactNode, useState } from "react";
import { Card } from "../primitives/Card";
import { Chip } from "../primitives/Chip";
import { Icon } from "../primitives/Icon";
import { SlideTransition } from "../primitives/SlideTransition";
import { SessionCarousel, type DotStatus } from "../inputs/SessionCarousel";
import { TransportBar } from "../inputs/TransportBar";
import { AboveCardProvider } from "../providers/AboveCardProvider";
import {
  ExerciseTranslationProvider,
  useExerciseTranslation,
  useExerciseL1,
} from "../providers/ExerciseTranslationProvider";
import styles from "./ExerciseShell.module.css";

export { useExerciseL1, useExerciseTranslation };

export type ExerciseModality =
  | "reading"
  | "writing"
  | "listening"
  | "speaking"
  | "translation"
  | "explore";

const MODALITY_LABEL: Record<string, string> = {
  reading: "Practice · Reading",
  writing: "Practice · Writing",
  listening: "Practice · Listening",
  speaking: "Practice · Speaking",
  translation: "Practice · Translation",
  explore: "Explore",
};

export interface ExerciseShellProps {
  exerciseKey: string;
  type?: string;
  bloomLevel?: number;
  modality?: ExerciseModality | string;
  /** @deprecated Use currentIndex with dotStatuses and onGoTo. */
  current?: number;
  total?: number;
  currentIndex?: number;
  dotStatuses?: DotStatus[];
  currentCompleted?: boolean;
  onGoTo?: (index: number) => void;
  onAdvance?: () => void;
  onStudyLater?: () => void;
  /** @deprecated Session navigation is handled by SessionCarousel. */
  onPrevious?: () => void;
  /** @deprecated Use onAdvance. */
  onNext?: () => void;
  /** @deprecated Supply this action through actions. */
  onAlreadyKnow?: () => void;
  /** @deprecated Use onAdvance. */
  onContinue?: () => void;
  onExit?: () => void;
  exitLabel?: string;
  actions?: ReactNode;
  locale?: string;
  children: ReactNode;
}

function ShellInner({
  exerciseKey,
  type,
  modality,
  total,
  currentIndex,
  dotStatuses,
  currentCompleted,
  onGoTo,
  onAdvance,
  onStudyLater,
  onPrevious,
  onNext,
  onAlreadyKnow,
  onContinue,
  onExit,
  exitLabel,
  actions,
  children,
}: Omit<ExerciseShellProps, "locale" | "bloomLevel">) {
  const l1 = useExerciseTranslation();
  const [aboveCardEl, setAboveCardEl] = useState<HTMLDivElement | null>(null);
  const isSession = total != null && currentIndex != null && dotStatuses != null && onGoTo != null;
  const isExplore = type === "multimodal_card";
  const chipLabel = isExplore ? "Explore" : modality ? MODALITY_LABEL[modality] ?? "Practice" : "Practice";

  return (
    <AboveCardProvider value={aboveCardEl}>
      <div className={styles.root}>
        {onExit && (
          <button type="button" onClick={onExit} className={styles.backButton}>
            <Icon name="chevron-left" size={16} />
            {exitLabel ?? "Back"}
          </button>
        )}

        {isSession && (
          <div className={styles.header}>
            <Chip label={chipLabel} small outlined />
          </div>
        )}

        <div ref={setAboveCardEl} />

        <Card>
          <SlideTransition activeKey={exerciseKey} direction="left">
            <div className={styles.content}>{children}</div>
          </SlideTransition>
        </Card>

        {isSession && (
          <SessionCarousel
            total={total!}
            currentIndex={currentIndex!}
            statuses={dotStatuses!}
            onGoTo={onGoTo!}
            onAdvance={onAdvance}
            currentCompleted={currentCompleted}
          />
        )}

        <TransportBar
          onPrevious={onPrevious}
          onStudyLater={onStudyLater}
          onAlreadyKnow={onAlreadyKnow}
          onContinue={onContinue}
          onNext={onNext ?? (!isSession ? onAdvance : undefined)}
          showL1={l1?.showTranslation}
          l1Available={l1?.translationAvailable ?? false}
          onToggleL1={l1?.toggleTranslation}
          centerSlot={actions}
        />
      </div>
    </AboveCardProvider>
  );
}

export function ExerciseShell({ locale, ...props }: ExerciseShellProps) {
  return (
    <ExerciseTranslationProvider locale={locale}>
      <ShellInner {...props} />
    </ExerciseTranslationProvider>
  );
}
