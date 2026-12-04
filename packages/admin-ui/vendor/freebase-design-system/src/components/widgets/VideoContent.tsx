import { type ReactNode, useCallback, useState } from "react";
import { IconButton } from "../primitives/IconButton";
import { SubtitleDisplay } from "../displays/SubtitleDisplay";
import { MediaPlaybackControls } from "../inputs/MediaPlaybackControls";
import styles from "./VideoContent.module.css";

export interface VideoContentProps {
  title?: string;
  duration?: string;
  currentTime?: string;
  progress?: number;
  caption?: string;
  captionEmphasis?: string;
  translation?: string;
  l2Label?: string;
  l1Label?: string;
  onWordClick?: (word: string) => void;
  onSpeedChange?: (speed: number) => void;
  children?: ReactNode;
}

export function VideoContent({
  duration = "0:00",
  currentTime = "0:00",
  progress = 0,
  caption,
  captionEmphasis,
  translation,
  l2Label = "English",
  l1Label = "日本語",
  onWordClick,
  onSpeedChange,
  children,
}: VideoContentProps) {
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [showL2, setShowL2] = useState(true);
  const [showL1, setShowL1] = useState(true);

  const toggle = useCallback(() => setPlaying((p) => !p), []);
  const handleSpeed = useCallback(
    (s: number) => {
      setSpeed(s);
      onSpeedChange?.(s);
    },
    [onSpeedChange],
  );

  return (
    <div className={styles.root}>
      <div className={styles.embed} aria-label="YouTube video" onClick={toggle}>
        {!playing && (
          <IconButton
            icon="play"
            size="lg"
            variant="overlay"
            onClick={toggle}
            label="Play video"
          />
        )}
      </div>

      {caption && (
        <div className={styles.subtitles}>
          <SubtitleDisplay
            sentence={caption}
            emphasisWord={captionEmphasis}
            translation={translation}
            showL2={showL2}
            showL1={showL1}
            onWordClick={onWordClick}
          />
        </div>
      )}

      <div className={styles.transport}>
        <MediaPlaybackControls
          playing={playing}
          onTogglePlay={toggle}
          currentTime={currentTime}
          duration={duration}
          progressPercent={progress}
          onPrevSegment={() => {}}
          onNextSegment={() => {}}
          speed={speed}
          onSpeedChange={handleSpeed}
          captions={{
            showL2,
            showL1,
            l2Label,
            l1Label,
            onToggleL2: () => setShowL2((v) => !v),
            onToggleL1: () => setShowL1((v) => !v),
          }}
          compact
          muted
        />
      </div>

      {children}
    </div>
  );
}
