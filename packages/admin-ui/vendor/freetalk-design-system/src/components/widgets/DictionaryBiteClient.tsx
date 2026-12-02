import { LearningPointCard, type LearningPointData } from "../displays/LearningPointCard";
import { AddMenu } from "../displays/AddMenu";
import { ExerciseShell } from "./ExerciseShell";

export interface DictionaryBiteClientProps {
  term: string;
  locale: string;
  data?: LearningPointData;
  saved?: boolean;
  onSave?: (term: string) => void | Promise<boolean | void>;
  onAfterMastered?: () => void;
  onWordClick?: (word: string, parentLabel?: string) => void;
}

export function DictionaryBiteClient({
  term,
  locale,
  data,
  saved,
  onSave,
  onAfterMastered,
  onWordClick,
}: DictionaryBiteClientProps) {
  return (
    <ExerciseShell
      exerciseKey={`dict-${term}`}
      actions={
        <AddMenu
          term={term}
          saved={saved}
          onSave={onSave}
          onAfterMastered={onAfterMastered}
        />
      }
      locale={locale}
    >
      <LearningPointCard
        term={term}
        data={data}
        locale={locale}
        inlinePos
        onWordClick={onWordClick}
      />
    </ExerciseShell>
  );
}
