import { useCallback, useEffect, useRef, type ReactNode } from "react";
import type { WordDetailProps } from "./WordDetail";
import { useWordDrilldown } from "./WordDrilldownProvider";
import { DrilldownBitePanel } from "./DrilldownBitePanel";
import styles from "./DrilldownOverlay.module.css";

export interface DrilldownOverlayProps {
  children: ReactNode;
  resetKey?: string | number;
  resolveTerm: (term: string) => WordDetailProps | undefined;
}

export function DrilldownOverlay({
  children,
  resetKey,
  resolveTerm,
}: DrilldownOverlayProps) {
  const drill = useWordDrilldown();
  const frame = drill?.currentFrame ?? null;
  const prevKey = useRef(resetKey);

  useEffect(() => {
    if (resetKey !== undefined && prevKey.current !== resetKey) {
      prevKey.current = resetKey;
      drill?.clearStack();
    }
  }, [resetKey, drill]);

  const handleWordClick = useCallback(
    (word: string) => {
      if (!drill || !frame) return;
      const parentLabel =
        frame.term.charAt(0).toUpperCase() + frame.term.slice(1);
      drill.pushDrilldown(word, parentLabel);
    },
    [drill, frame],
  );

  if (!frame) {
    return (
      <div className={styles.root}>
        <div className={styles.children}>{children}</div>
      </div>
    );
  }

  const resolved = resolveTerm(frame.term);

  return (
    <div className={styles.root}>
      <div className={styles.childrenHidden}>{children}</div>
      <div className={styles.panel}>
        <DrilldownBitePanel
          term={frame.term}
          parentLabel={frame.parentLabel}
          onBack={drill!.popDrilldown}
          onClose={drill!.clearStack}
          wordDetailProps={resolved}
          onWordClick={handleWordClick}
        />
      </div>
    </div>
  );
}
