import { useCallback, useEffect, useRef, useState } from "react";
import { IconButton } from "../primitives/IconButton";
import { StatusIndicator } from "../primitives/StatusIndicator";
import { WaveformCanvas } from "../primitives/WaveformCanvas";
import { useMicRecorder } from "../../hooks/useMicRecorder";
import styles from "./RecordingBar.module.css";

export type RecPhase = "idle" | "recording" | "recorded";

export interface RecordingBarProps {
  onRecordingComplete?: (durationSec: number) => void;
  onStart?: () => void;
  onStop?: () => void;
  onDelete?: () => void;
  onPhaseChange?: (phase: RecPhase) => void;
  resetKey?: string;
  tapToRecordLabel?: string;
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function toRecPhase(phase: "idle" | "requesting" | "recording" | "recorded"): RecPhase {
  if (phase === "recorded") return "recorded";
  if (phase === "recording" || phase === "requesting") return "recording";
  return "idle";
}

export function RecordingBar({
  onRecordingComplete,
  onStart,
  onStop,
  onDelete,
  onPhaseChange,
  resetKey,
  tapToRecordLabel = "Tap to record",
}: RecordingBarProps) {
  const [mic, micActions] = useMicRecorder();

  const [playbackPlaying, setPlaybackPlaying] = useState(false);
  const [playbackProgress, setPlaybackProgress] = useState(0);
  const playbackAudioRef = useRef<HTMLAudioElement | null>(null);
  const playbackRafRef = useRef(0);

  const phase = toRecPhase(mic.phase);

  const lastPhaseRef = useRef<RecPhase>("idle");
  useEffect(() => {
    if (lastPhaseRef.current !== phase) {
      lastPhaseRef.current = phase;
      onPhaseChange?.(phase);
      if (phase === "recorded") onRecordingComplete?.(mic.seconds);
    }
  }, [phase, onPhaseChange, onRecordingComplete, mic.seconds]);

  const stopPlayback = useCallback(() => {
    cancelAnimationFrame(playbackRafRef.current);
    playbackAudioRef.current?.pause();
    playbackAudioRef.current = null;
    setPlaybackPlaying(false);
    setPlaybackProgress(0);
  }, []);

  useEffect(() => {
    stopPlayback();
    micActions.discard();
  }, [resetKey]);

  const tickPlayback = useCallback(() => {
    const audio = playbackAudioRef.current;
    if (!audio || audio.paused) return;
    const p = audio.duration > 0 ? audio.currentTime / audio.duration : 0;
    setPlaybackProgress(p);
    playbackRafRef.current = requestAnimationFrame(tickPlayback);
  }, []);

  const handleMic = useCallback(() => {
    micActions.start();
    onStart?.();
  }, [micActions, onStart]);

  const handleStop = useCallback(() => {
    micActions.stop();
    onStop?.();
  }, [micActions, onStop]);

  const handleDelete = useCallback(() => {
    stopPlayback();
    micActions.discard();
    onDelete?.();
  }, [stopPlayback, micActions, onDelete]);

  const togglePlay = useCallback(() => {
    if (!mic.audioUrl) return;
    if (playbackPlaying) {
      cancelAnimationFrame(playbackRafRef.current);
      playbackAudioRef.current?.pause();
      setPlaybackPlaying(false);
      return;
    }
    let audio = playbackAudioRef.current;
    if (!audio || audio.src !== mic.audioUrl) {
      audio = new Audio(mic.audioUrl);
      playbackAudioRef.current = audio;
    }
    audio.onended = () => {
      cancelAnimationFrame(playbackRafRef.current);
      setPlaybackPlaying(false);
      setPlaybackProgress(0);
      if (playbackAudioRef.current) playbackAudioRef.current.currentTime = 0;
    };
    audio.play().catch(() => setPlaybackPlaying(false));
    setPlaybackPlaying(true);
    playbackRafRef.current = requestAnimationFrame(tickPlayback);
  }, [mic.audioUrl, playbackPlaying, tickPlayback]);

  const handleScrub = useCallback((p: number) => {
    const audio = playbackAudioRef.current;
    if (!audio || !isFinite(audio.duration)) return;
    audio.currentTime = p * audio.duration;
    setPlaybackProgress(p);
  }, []);

  useEffect(() => () => { cancelAnimationFrame(playbackRafRef.current); }, []);

  const borderCls = phase === "recording" ? styles.recording : "";

  return (
    <div className={`${styles.root} ${borderCls}`}>
      {phase === "idle" && (
        <div className={styles.idleRow}>
          <IconButton icon="mic" size="md" onClick={handleMic} label="Start recording" />
          <span className={styles.hint}>{mic.error ?? tapToRecordLabel}</span>
        </div>
      )}

      {phase === "recording" && (
        <>
          <IconButton icon="circle-stop" size="md" variant="danger" onClick={handleStop} label="Stop recording" />
          <div className={styles.waveArea}>
            <WaveformCanvas mode="recording" amplitudes={mic.waveformHistory} height={32} activeColor="var(--semantic-danger)" />
          </div>
          <div className={styles.timerArea}>
            <StatusIndicator variant="recording" size="sm" />
            <span className={styles.timer}>{formatTime(mic.seconds)}</span>
          </div>
        </>
      )}

      {phase === "recorded" && (
        <>
          <IconButton
            icon={playbackPlaying ? "pause" : "play"}
            size="sm"
            onClick={togglePlay}
            label={playbackPlaying ? "Pause" : "Play"}
          />
          <IconButton icon="x" size="sm" variant="ghost" onClick={handleDelete} label="Delete recording" />
          <div className={styles.waveArea}>
            <WaveformCanvas mode="playback" amplitudes={mic.waveformHistory} progress={playbackProgress} height={32} onScrub={handleScrub} />
          </div>
          <span className={styles.timer}>{formatTime(mic.seconds)}</span>
        </>
      )}
    </div>
  );
}
