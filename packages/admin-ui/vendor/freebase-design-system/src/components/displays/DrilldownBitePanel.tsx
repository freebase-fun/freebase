import { useEffect, useRef } from "react";
import { Icon } from "../primitives/Icon";
import { IconButton } from "../primitives/IconButton";
import { WordDetail, type WordDetailProps } from "./WordDetail";
import styles from "./DrilldownBitePanel.module.css";

export interface DrilldownBitePanelProps {
  term: string;
  parentLabel: string;
  onBack: () => void;
  onClose: () => void;
  wordDetailProps?: WordDetailProps;
  onWordClick?: (word: string) => void;
}

function titleCase(s: string) {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

export function DrilldownBitePanel({
  term,
  parentLabel,
  onBack,
  onClose,
  wordDetailProps,
  onWordClick,
}: DrilldownBitePanelProps) {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    rootRef.current?.focus();
  }, [term]);

  const nav = (
    <nav className={styles.navBar}>
      <div className={styles.navLeft}>
        <IconButton icon="x" size="sm" variant="ghost" onClick={onClose} label="Close" />
        <button type="button" className={styles.backBtn} onClick={onBack}>
          <Icon name="chevron-left" size={16} color="currentColor" />
          <span>Back to {parentLabel}</span>
        </button>
      </div>
    </nav>
  );

  if (!wordDetailProps) {
    return (
      <div className={styles.root} ref={rootRef} tabIndex={-1}>
        {nav}
        <div className={styles.noData}>
          <span className={styles.noDataWord}>{titleCase(term)}</span>
          <span className={styles.noDataHint}>No data available for this word yet.</span>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.root} ref={rootRef} tabIndex={-1}>
      {nav}
      <WordDetail {...wordDetailProps} onWordClick={onWordClick} />
    </div>
  );
}
