import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

const MAX_STACK = 8;

export type DrilldownFrame = {
  term: string;
  parentLabel: string;
};

type Ctx = {
  pushDrilldown: (term: string, parentLabel: string) => void;
  popDrilldown: () => void;
  clearStack: () => void;
  stackDepth: number;
  currentFrame: DrilldownFrame | null;
};

const WordDrilldownContext = createContext<Ctx | null>(null);

export function useWordDrilldown(): Ctx | null {
  return useContext(WordDrilldownContext);
}

export function WordDrilldownProvider({ children }: { children: ReactNode }) {
  const [stack, setStack] = useState<DrilldownFrame[]>([]);

  const pushDrilldown = useCallback((term: string, parentLabel: string) => {
    const t = term.toLowerCase().trim();
    if (!t) return;
    setStack((s) => {
      if (s[s.length - 1]?.term === t) return s;
      if (s.length >= MAX_STACK) return s;
      return [...s, { term: t, parentLabel: parentLabel.trim() || "word" }];
    });
  }, []);

  const popDrilldown = useCallback(() => {
    setStack((s) => s.slice(0, -1));
  }, []);

  const clearStack = useCallback(() => {
    setStack([]);
  }, []);

  const open = stack.length > 0;
  const currentFrame = open ? stack[stack.length - 1]! : null;

  const ctx = useMemo<Ctx>(
    () => ({
      pushDrilldown,
      popDrilldown,
      clearStack,
      stackDepth: stack.length,
      currentFrame,
    }),
    [pushDrilldown, popDrilldown, clearStack, stack.length, currentFrame],
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        popDrilldown();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, popDrilldown]);

  return (
    <WordDrilldownContext.Provider value={ctx}>
      {children}
    </WordDrilldownContext.Provider>
  );
}
