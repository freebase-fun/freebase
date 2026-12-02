import { type ReactNode, useCallback, useState } from "react";
import { Card } from "../primitives/Card";
import { WaveformCanvas } from "../primitives/WaveformCanvas";
import { SubtitleDisplay } from "../displays/SubtitleDisplay";
import { MediaPlaybackControls } from "../inputs/MediaPlaybackControls";
import styles from "./AudioContent.module.css";

export interface AudioContentProps {
  title: string;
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

export function AudioContent({
  title,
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
}: AudioContentProps) {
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
    <Card>
      <div className={styles.inner}>
        <Card.Title>{title}</Card.Title>

        <div className={styles.wave}>
          <WaveformCanvas mode="playback" bars={72} progress={progress / 100} height={56} />
        </div>

        {caption && (
          <SubtitleDisplay
            sentence={caption}
            emphasisWord={captionEmphasis}
            translation={translation}
            showL2={showL2}
            showL1={showL1}
            onWordClick={onWordClick}
          />
        )}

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
        />

        {children}
      </div>
    </Card>
  );
}
