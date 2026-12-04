import { createContext, useContext, type ReactNode } from "react";

const AboveCardContext = createContext<HTMLDivElement | null>(null);

export function useAboveCardSlot(): HTMLDivElement | null {
  return useContext(AboveCardContext);
}

export interface AboveCardProviderProps {
  value: HTMLDivElement | null;
  children: ReactNode;
}

export function AboveCardProvider({ value, children }: AboveCardProviderProps) {
  return <AboveCardContext.Provider value={value}>{children}</AboveCardContext.Provider>;
}
