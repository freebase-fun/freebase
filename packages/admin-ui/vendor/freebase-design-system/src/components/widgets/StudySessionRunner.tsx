import type { ReactNode } from "react";
import { Icon } from "../primitives/Icon";
import { Button } from "../primitives/Button";
import { StatusMessage } from "../primitives/StatusMessage";
import { SessionResults, type ScoreEntry } from "../displays/SessionResults";
import { AddMenu } from "../displays/AddMenu";
import { ExerciseShell, type ExerciseModality } from "./ExerciseShell";
import type { DotStatus } from "../inputs/SessionCarousel";
import styles from "./StudySessionRunner.module.css";

export type StudySessionState = "loading" | "empty" | "active" | "complete";

export interface StudySessionExercise {
  key: string;
  type: string;
  bloomLevel?: number;
  modality?: ExerciseModality | string;
  term: string;
  content: ReactNode;
  saved?: boolean;
}

export interface StudySessionRunnerProps {
  lpIds?: string[];
  state?: StudySessionState;
  error?: string | null;
  exercise?: StudySessionExercise | null;
  total?: number;
  currentIndex?: number;
  dotStatuses?: DotStatus[];
  currentCompleted?: boolean;
  scores?: ScoreEntry[];
  skippedCount?: number;
  locale?: string;
  onBackToStudy?: () => void;
  onStudyAgain?: () => void;
  onGoTo?: (index: number) => void;
  onAdvance?: () => void;
  onStudyLater?: () => void;
  onSaveTerm?: (term: string) => void | Promise<boolean | void>;
  onAfterMastered?: () => void;
}

export function StudySessionRunner({
  state = "loading",
  error,
  exercise,
  total = 0,
  currentIndex = 0,
  dotStatuses = [],
  currentCompleted = false,
  scores,
  skippedCount = 0,
  locale = "en",
  onBackToStudy,
  onStudyAgain,
  onGoTo,
  onAdvance,
  onStudyLater,
  onSaveTerm,
  onAfterMastered,
}: StudySessionRunnerProps) {
  if (error) {
    return (
      <StatusMessage
        variant="error"
        title="Something went wrong"
        message={error}
        action={
          <Button outlined small onClick={onBackToStudy}>
            Back to Study
          </Button>
        }
      />
    );
  }

  if (state === "loading") {
    return (
      <div className={styles.loadingWrap}>
        <span className={styles.spinner}>
          <Icon name="sparkles" size={32} color="var(--fg-subdued)" />
        </span>
        <p className={styles.loadingText}>Preparing exercises...</p>
      </div>
    );
  }

  if (state === "empty") {
    return (
      <StatusMessage
        variant="info"
        title="All caught up"
        message="No items due for review right now."
        action={
          <Button outlined small onClick={onBackToStudy}>
            Back to Study
          </Button>
        }
      />
    );
  }

  if (state === "complete") {
    return (
      <SessionResults
        scores={scores}
        skippedCount={skippedCount}
        onBackToStudy={onBackToStudy}
        onStudyAgain={onStudyAgain}
      />
    );
  }

  if (!exercise) return null;

  return (
    <ExerciseShell
      exerciseKey={`${currentIndex}-${exercise.type}-${exercise.key}`}
      type={exercise.type}
      bloomLevel={exercise.bloomLevel}
      modality={exercise.modality}
      locale={locale}
      total={total}
      currentIndex={currentIndex}
      dotStatuses={dotStatuses}
      currentCompleted={currentCompleted}
      onGoTo={onGoTo}
      onAdvance={onAdvance}
      onStudyLater={total > 1 ? onStudyLater : undefined}
      onExit={onBackToStudy}
      exitLabel="Back to Study"
      actions={
        <span className={styles.actions}>
          <AddMenu
            term={exercise.term}
            saved={exercise.saved}
            onSave={onSaveTerm}
            onAfterMastered={onAfterMastered}
          />
        </span>
      }
    >
      {exercise.content}
    </ExerciseShell>
  );
}
