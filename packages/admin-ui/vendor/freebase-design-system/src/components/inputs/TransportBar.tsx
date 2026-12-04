import { type ReactNode } from "react";
import { Icon } from "../primitives/Icon";
import styles from "./TransportBar.module.css";

export interface TransportBarProps {
  onPrevious?: () => void;
  onStudyLater?: () => void;
  onAlreadyKnow?: () => void;
  onContinue?: () => void;
  onNext?: () => void;
  showL1?: boolean;
  l1Available?: boolean;
  onToggleL1?: () => void;
  centerSlot?: ReactNode;
}

export function TransportBar({
  onPrevious,
  onStudyLater,
  onAlreadyKnow,
  onContinue,
  onNext,
  showL1,
  l1Available = true,
  onToggleL1,
  centerSlot,
}: TransportBarProps) {
  const l1Cls = [
    styles.l1Toggle,
    l1Available
      ? showL1
        ? styles.l1ToggleActive
        : styles.l1ToggleInactive
      : styles.l1ToggleDisabled,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={styles.root}>
      {onPrevious !== undefined && (
        <button
          type="button"
          className={styles.btn}
          disabled={!onPrevious}
          onClick={onPrevious}
          aria-label="Previous"
        >
          <Icon name="chevron-left" size={16} color="currentColor" />
          <span className={styles.label}>Previous</span>
        </button>
      )}

      <div className={styles.center}>
        <button
          type="button"
          className={l1Cls}
          disabled={!l1Available}
          onClick={onToggleL1}
          aria-label="Toggle translations"
          aria-pressed={l1Available ? showL1 : undefined}
        >
          <Icon name="languages" size={16} />
        </button>

        <button
          type="button"
          className={styles.btn}
          disabled={!onStudyLater}
          onClick={onStudyLater}
        >
          <Icon name="clock" size={16} color="currentColor" />
          <span className={styles.label}>Study later</span>
        </button>

        {centerSlot}

        {onAlreadyKnow && (
          <button
            type="button"
            className={styles.btn}
            onClick={onAlreadyKnow}
          >
            <Icon name="check" size={16} color="currentColor" />
            <span className={styles.label}>Already know</span>
          </button>
        )}

        {onContinue && (
          <button
            type="button"
            className={`${styles.btn} ${styles.primary}`}
            onClick={onContinue}
          >
            <span className={styles.label}>Continue</span>
            <Icon name="arrow-right" size={16} color="currentColor" />
          </button>
        )}
      </div>

      {onNext !== undefined && (
        <button
          type="button"
          className={styles.btn}
          disabled={!onNext}
          onClick={onNext}
          aria-label="Next"
        >
          <span className={styles.label}>Next</span>
          <Icon name="chevron-right" size={16} color="currentColor" />
        </button>
      )}
    </div>
  );
}
