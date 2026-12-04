import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../primitives/Icon";
import styles from "./VoiceMessageBubble.module.css";

export interface VoiceMessageBubbleProps {
  audioUrl?: string;
  transcription?: string;
}

function formatMmSs(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function VoiceMessageBubble({
  audioUrl,
  transcription = "",
}: VoiceMessageBubbleProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    return () => {
      cancelAnimationFrame(rafRef.current);
      audioRef.current?.pause();
    };
  }, []);

  const ensureAudio = useCallback(() => {
    if (audioRef.current?.src === audioUrl) return audioRef.current;
    if (!audioUrl) return null;
    const audio = new Audio(audioUrl);
    audio.preload = "metadata";
    audio.onloadedmetadata = () => setDuration(audio.duration);
    audio.onended = () => {
      cancelAnimationFrame(rafRef.current);
      setPlaying(false);
      setProgress(0);
      audio.currentTime = 0;
    };
    audioRef.current = audio;
    return audio;
  }, [audioUrl]);

  const tick = useCallback(() => {
    const a = audioRef.current;
    if (!a || a.paused) return;
    setProgress(a.duration > 0 ? a.currentTime / a.duration : 0);
    rafRef.current = requestAnimationFrame(tick);
  }, []);

  const toggle = useCallback(() => {
    const a = ensureAudio();
    if (!a) return;
    if (playing) {
      cancelAnimationFrame(rafRef.current);
      a.pause();
      setPlaying(false);
    } else {
      a.play().catch(() => setPlaying(false));
      setPlaying(true);
      rafRef.current = requestAnimationFrame(tick);
    }
  }, [ensureAudio, playing, tick]);

  const scrub = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const a = audioRef.current;
    if (!a || !isFinite(a.duration)) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const p = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    a.currentTime = p * a.duration;
    setProgress(p);
  }, []);

  const isTranscribing = !transcription || transcription === "...";
  const currentTime = duration > 0 ? progress * duration : 0;

  return (
    <div className={styles.root}>
      {audioUrl && (
        <div className={styles.player}>
          <button type="button" className={styles.playBtn} onClick={toggle}>
            <Icon name={playing ? "pause" : "play"} size={14} />
          </button>
          <div className={styles.trackWrap}>
            <div className={styles.track} onClick={scrub}>
              <div className={styles.trackFill} style={{ width: `${progress * 100}%` }} />
            </div>
            <span className={styles.timer}>
              {formatMmSs(currentTime)}
              {duration > 0 ? ` / ${formatMmSs(duration)}` : ""}
            </span>
          </div>
        </div>
      )}
      {isTranscribing ? (
        <span className={styles.transcribing}>Transcribing...</span>
      ) : (
        <span className={styles.transcript}>{transcription}</span>
      )}
    </div>
  );
}
