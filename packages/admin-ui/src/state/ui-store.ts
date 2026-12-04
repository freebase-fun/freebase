import { applyTheme, type ThemeId } from '@ds/styles/themes';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface NodePosition {
  x: number;
  y: number;
}

export interface UiState {
  theme: ThemeId;
  erdPositions: Record<string, NodePosition>;
  setTheme: (theme: ThemeId) => void;
  setErdPosition: (tableName: string, pos: NodePosition) => void;
  setErdPositions: (positions: Record<string, NodePosition>) => void;
  renameErdPosition: (oldName: string, newName: string) => void;
  removeErdPosition: (tableName: string) => void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      theme: 'grayscale',
      erdPositions: {},
      setTheme: () => {
        applyTheme('grayscale');
        set({ theme: 'grayscale' });
      },
      setErdPosition: (tableName, pos) =>
        set((state) => ({
          erdPositions: {
            ...state.erdPositions,
            [tableName]: pos,
          },
        })),
      setErdPositions: (positions) => set({ erdPositions: positions }),
      renameErdPosition: (oldName, newName) =>
        set((state) => {
          if (
            oldName === newName ||
            !Object.prototype.hasOwnProperty.call(state.erdPositions, oldName)
          ) {
            return state;
          }
          const existing = state.erdPositions[oldName];
          const filtered = Object.fromEntries(
            Object.entries(state.erdPositions).filter(([key]) => key !== oldName),
          );
          return { erdPositions: { ...filtered, [newName]: existing } };
        }),
      removeErdPosition: (tableName) =>
        set((state) => {
          if (!Object.prototype.hasOwnProperty.call(state.erdPositions, tableName)) {
            return state;
          }
          const filtered = Object.fromEntries(
            Object.entries(state.erdPositions).filter(([key]) => key !== tableName),
          );
          return { erdPositions: filtered };
        }),
    }),
    {
      name: 'freebase-admin-ui',
      merge: (persistedState, currentState) => ({
        ...currentState,
        ...(typeof persistedState === 'object' && persistedState !== null
          ? (persistedState as Partial<UiState>)
          : {}),
        theme: 'grayscale',
      }),
      onRehydrateStorage: () => () => {
        applyTheme('grayscale');
      },
    },
  ),
);
