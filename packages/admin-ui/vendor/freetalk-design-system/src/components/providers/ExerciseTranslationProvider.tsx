import { createContext, useContext, useState, useCallback, type ReactNode } from "react";

export interface ExerciseTranslationState {
  showTranslation: boolean;
  showL1: boolean;
  toggleTranslation: () => void;
  toggleL1: () => void;
  translationAvailable: boolean;
}

const ExerciseTranslationContext = createContext<ExerciseTranslationState | null>(null);

export function useExerciseTranslation(): ExerciseTranslationState | null {
  return useContext(ExerciseTranslationContext);
}

export function useExerciseL1(): ExerciseTranslationState | null {
  return useContext(ExerciseTranslationContext);
}

export interface ExerciseTranslationProviderProps {
  children: ReactNode;
  locale?: string;
  initialShowTranslation?: boolean;
}

export function ExerciseTranslationProvider({
  children,
  locale,
  initialShowTranslation,
}: ExerciseTranslationProviderProps) {
  const base = locale?.toLowerCase().split("-")[0];
  const translationAvailable = base == null ? true : base !== "en";
  const [showTranslation, setShowTranslation] = useState(
    initialShowTranslation ?? translationAvailable,
  );

  const toggleTranslation = useCallback(() => {
    setShowTranslation((prev) => !prev);
  }, []);

  return (
    <ExerciseTranslationContext.Provider
      value={{
        showTranslation,
        showL1: showTranslation,
        toggleTranslation,
        toggleL1: toggleTranslation,
        translationAvailable,
      }}
    >
      {children}
    </ExerciseTranslationContext.Provider>
  );
}
