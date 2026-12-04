import styles from "./TranscriptSegment.module.css";

export interface TranscriptSegmentProps {
  timestamp: string;
  text: string;
  translation?: string;
  active?: boolean;
}

export function TranscriptSegment({
  timestamp,
  text,
  translation,
  active,
}: TranscriptSegmentProps) {
  const cls = [styles.segment, active && styles.active].filter(Boolean).join(" ");

  return (
    <div className={cls}>
      <span className={styles.timestamp}>{timestamp}</span>
      <div className={styles.copy}>
        <p className={styles.text}>{text}</p>
        {translation ? <p className={styles.translation}>{translation}</p> : null}
      </div>
    </div>
  );
}
