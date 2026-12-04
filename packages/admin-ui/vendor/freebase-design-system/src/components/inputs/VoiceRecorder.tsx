import { useCallback, useState } from "react";
import { Icon } from "../primitives/Icon";
import { StatusIndicator } from "../primitives/StatusIndicator";
import styles from "./VoiceRecorder.module.css";

export interface VoiceRecorderProps {
  recording?: boolean;
  duration?: string;
  onToggle?: () => void;
}

export function VoiceRecorder({
  recording: recordingProp,
  duration,
  onToggle,
}: VoiceRecorderProps) {
  const isControlled = recordingProp !== undefined;
  const [internalRecording, setInternalRecording] = useState(false);
  const recording = isControlled ? recordingProp : internalRecording;

  const startOrToggle = useCallback(() => {
    if (recording) return;
    if (!isControlled) setInternalRecording(true);
    onToggle?.();
  }, [isControlled, recording, onToggle]);

  const stop = useCallback(() => {
    if (!recording) return;
    if (!isControlled) setInternalRecording(false);
    onToggle?.();
  }, [isControlled, recording, onToggle]);

  const displayDuration = duration ?? "0:00";

  return (
    <div className={styles.root}>
      {!recording ? (
        <button
          type="button"
          className={styles.mic}
          onClick={startOrToggle}
          aria-pressed={false}
          aria-label="Start recording"
        >
          <Icon name="mic" size={22} />
        </button>
      ) : (
        <>
          <div className={styles.status}>
            <StatusIndicator variant="recording" size="md" />
            <span className={styles.timer}>{displayDuration}</span>
          </div>
          <button
            type="button"
            className={styles.stopBtn}
            onClick={stop}
            aria-pressed
            aria-label="Stop recording"
          >
            <Icon name="circle-stop" size={16} />
          </button>
        </>
      )}
    </div>
  );
}
