import { useCallback, useEffect, useRef, useState } from "react";
import { IconButton } from "./IconButton";
import { SkeletonLoader } from "./SkeletonLoader";
import styles from "./AudioPlayButton.module.css";

export interface AudioPlayButtonProps {
  src?: string | null;
  /** Text to generate TTS for on first click when src is not available. */
  text?: string;
  /** Optional callback to generate audio URL on demand for `text`. */
  onGenerateAudio?: (text: string) => Promise<string | null>;
  size?: "sm" | "md";
  disabled?: boolean;
  label?: string;
  loading?: boolean;
}

type Phase = "idle" | "generating" | "loading" | "playing";

// Module-level singleton so only one AudioPlayButton plays at a time.
// Starting playback stops whichever instance is currently active.
let stopActivePlayback: (() => void) | null = null;

export function AudioPlayButton({
  src,
  text,
  onGenerateAudio,
  size = "sm",
  disabled = false,
  label = "Play audio",
  loading,
}: AudioPlayButtonProps) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  const resolvedSrc = src || generatedUrl;
  const canPlay = !!(resolvedSrc || (text && onGenerateAudio));

  const playUrl = useCallback((url: string) => {
    stopActivePlayback?.();

    setPhase("loading");
    const audio = new Audio(url);
    audioRef.current = audio;

    const stop = () => {
      audio.pause();
      audioRef.current = null;
      setPhase("idle");
      if (stopActivePlayback === stop) stopActivePlayback = null;
    };
    stopRef.current = stop;
    stopActivePlayback = stop;

    audio.addEventListener("canplaythrough", () => {
      setPhase("playing");
      audio.play().catch(stop);
    }, { once: true });

    audio.addEventListener("ended", stop, { once: true });
    audio.addEventListener("error", stop, { once: true });

    audio.load();
  }, []);

  useEffect(() => () => stopRef.current?.(), []);

  const toggle = useCallback(async () => {
    if (disabled || !canPlay) return;

    if (phase === "playing") {
      stopActivePlayback?.();
      audioRef.current?.pause();
      audioRef.current = null;
      setPhase("idle");
      return;
    }

    if (resolvedSrc) {
      playUrl(resolvedSrc);
      return;
    }

    if (text && onGenerateAudio) {
      setPhase("generating");
      try {
        const url = await onGenerateAudio(text);
        if (url) {
          setGeneratedUrl(url);
          playUrl(url);
        } else {
          setPhase("idle");
        }
      } catch {
        setPhase("idle");
      }
    }
  }, [disabled, canPlay, phase, resolvedSrc, text, onGenerateAudio, playUrl]);

  const iconName = phase === "playing" ? "pause" : "volume-2";

  if (loading) {
    const dim = size === "md" ? 36 : 28;
    return <SkeletonLoader variant="circular" animation="shimmer" width={dim} height={dim} />;
  }

  return (
    <span className={phase === "generating" || phase === "loading" ? styles.loading : undefined}>
      <IconButton
        icon={iconName}
        size={size}
        onClick={toggle}
        disabled={disabled || !canPlay}
        label={label}
      />
    </span>
  );
}
