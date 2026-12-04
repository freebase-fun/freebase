import { useCallback, useEffect, useRef, useState } from "react";
import { Chip } from "../primitives/Chip";
import { IconButton } from "../primitives/IconButton";
import { ProgressLinear } from "../primitives/ProgressLinear";
import { Slider } from "../primitives/Slider";
import styles from "./MediaPlaybackControls.module.css";

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

export interface CaptionToggles {
  showL2: boolean;
  showTranslation?: boolean;
  showL1?: boolean;
  l2Label?: string;
  l1Label?: string;
  onToggleL2: () => void;
  onToggleL1: () => void;
}

export interface MediaPlaybackControlsProps {
  playing?: boolean;
  onTogglePlay?: () => void;
  currentTime?: string;
  duration?: string;
  progressPercent?: number;
  onSeek?: (percent: number) => void;
  onPrevSegment?: () => void;
  onNextSegment?: () => void;
  onReplay?: () => void;
  speed?: number;
  onSpeedChange?: (speed: number) => void;
  volume?: number;
  onVolumeChange?: (volume: number) => void;
  captions?: CaptionToggles;
  compact?: boolean;
  muted?: boolean;
}

export function MediaPlaybackControls({
  playing = false,
  onTogglePlay,
  currentTime = "0:00",
  duration = "0:00",
  progressPercent = 0,
  onSeek,
  onPrevSegment,
  onNextSegment,
  onReplay,
  speed = 1,
  onSpeedChange,
  volume,
  onVolumeChange,
  captions,
  compact = false,
  muted: mutedColors = false,
}: MediaPlaybackControlsProps) {
  const [speedOpen, setSpeedOpen] = useState(false);
  const speedRef = useRef<HTMLDivElement>(null);

  const handleSpeedSelect = useCallback(
    (s: number) => {
      onSpeedChange?.(s);
      setSpeedOpen(false);
    },
    [onSpeedChange],
  );

  useEffect(() => {
    if (!speedOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (speedRef.current && !speedRef.current.contains(e.target as Node)) {
        setSpeedOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [speedOpen]);

  const lastVolumeRef = useRef(volume !== undefined && volume > 0 ? volume : 1);
  useEffect(() => {
    if (volume !== undefined && volume > 0) {
      lastVolumeRef.current = volume;
    }
  }, [volume]);

  const isMuted = volume !== undefined && volume === 0;
  const volumeIcon = isMuted ? "volume-x" : (volume ?? 1) <= 0.5 ? "volume-1" : "volume-2";

  const toggleMute = useCallback(() => {
    if (!onVolumeChange) return;
    onVolumeChange(isMuted ? lastVolumeRef.current : 0);
  }, [onVolumeChange, isMuted]);

  const handleVolumeSlider = useCallback(
    (val: number) => onVolumeChange?.(val / 100),
    [onVolumeChange],
  );

  return (
    <div className={`${styles.root} ${compact ? styles.compact : ""} ${mutedColors ? styles.muted : ""}`}>
      <div className={styles.scrubber}>
        <span className={styles.time}>{currentTime}</span>
        <div className={styles.trackWrap} onClick={(e) => {
          if (!onSeek) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const pct = Math.round(((e.clientX - rect.left) / rect.width) * 100);
          onSeek(Math.max(0, Math.min(100, pct)));
        }}>
          <ProgressLinear percent={progressPercent} color={mutedColors ? "muted" : "primary"} />
        </div>
        <span className={styles.time}>{duration}</span>
      </div>

      <div className={styles.buttons}>
        <div className={styles.left}>
          {onSpeedChange && (
            <div className={styles.speedWrap} ref={speedRef}>
              <Chip
                label={`${speed}x`}
                small
                onClick={() => setSpeedOpen((o) => !o)}
                tone={mutedColors ? "neutral" : undefined}
              />
              {speedOpen && (
                <div className={styles.speedMenu}>
                  {SPEED_OPTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      className={`${styles.speedOption} ${s === speed ? styles.speedActive : ""}`}
                      onClick={() => handleSpeedSelect(s)}
                    >
                      {s}x
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {onVolumeChange && (
            <div className={styles.volumeWrap}>
              <IconButton
                icon={volumeIcon}
                size="sm"
                variant="ghost"
                onClick={toggleMute}
                label={isMuted ? "Unmute" : "Mute"}
              />
              <div className={styles.volumeSlider}>
                <Slider
                  value={Math.round((volume ?? 1) * 100)}
                  min={0}
                  max={100}
                  onChange={handleVolumeSlider}
                />
              </div>
            </div>
          )}
        </div>

        <div className={styles.center}>
          {onPrevSegment && (
            <IconButton icon="skip-back" size="sm" variant="ghost" onClick={onPrevSegment} label="Previous segment" />
          )}
          <IconButton
            icon={playing ? "pause" : "play"}
            size={compact ? "md" : "lg"}
            onClick={onTogglePlay}
            label={playing ? "Pause" : "Play"}
          />
          {onNextSegment && (
            <IconButton icon="skip-forward" size="sm" variant="ghost" onClick={onNextSegment} label="Next segment" />
          )}
          {onReplay && (
            <IconButton icon="rotate-ccw" size="sm" variant="ghost" onClick={onReplay} label="Replay segment" />
          )}
        </div>

        <div className={styles.right}>
          {captions && (
            <>
              <Chip label={captions.l2Label ?? "Original"} small active={captions.showL2} onClick={captions.onToggleL2} tone={mutedColors ? "neutral" : undefined} />
              {captions.l1Label && (
                <Chip label={captions.l1Label} small active={captions.showTranslation ?? captions.showL1} onClick={captions.onToggleL1} tone={mutedColors ? "neutral" : undefined} />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
