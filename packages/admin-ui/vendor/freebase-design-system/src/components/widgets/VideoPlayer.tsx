import { useState } from "react";
import { InteractiveSubtitleLine } from "../displays/InteractiveSubtitleLine";
import { YouTubeEmbed } from "../displays/YouTubeEmbed";
import { StatusMessage } from "../primitives/StatusMessage";
import { MediaPlaybackControls } from "../inputs/MediaPlaybackControls";
import styles from "./VideoPlayer.module.css";

export interface VideoTranscriptSegment {
  startMs: number;
  durationMs: number;
  text: string;
  originalText?: string;
}

export interface VideoPlayerProps {
  videoId?: string;
  language?: string;
  glossLanguage?: string;
  compact?: boolean;
  nodeId?: string;
  segments?: VideoTranscriptSegment[];
  translations?: string[];
  loading?: boolean;
  onWordClick?: (word: string) => void;
}

const DEFAULT_SEGMENTS: VideoTranscriptSegment[] = [
  { startMs: 0, durationMs: 4000, text: "Welcome to our morning walk through the historic center." },
  { startMs: 4000, durationMs: 4500, text: "Notice how locals greet each other at the corner cafe." },
];

const DEFAULT_TRANSLATIONS = [
  "Bienvenidos a nuestro paseo matutino por el centro histórico.",
  "Observa cómo se saludan los vecinos en la cafetería de la esquina.",
];

export function VideoPlayer({
  videoId = "dQw4w9WgXcQ",
  compact = false,
  segments = DEFAULT_SEGMENTS,
  translations = DEFAULT_TRANSLATIONS,
  loading = false,
  onWordClick,
}: VideoPlayerProps) {
  const [playing, setPlaying] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [showL2, setShowL2] = useState(true);
  const [showTranslation, setShowTranslation] = useState(true);

  if (loading) {
    return <StatusMessage title="Loading transcript…" inline />;
  }

  const activeSegment = segments[activeIndex] ?? segments[0] ?? null;

  const subtitleBlock = (
    <InteractiveSubtitleLine
      text={activeSegment?.text ?? ""}
      annotations={[]}
      translation={translations?.[activeIndex]}
      showL2={showL2}
      showTranslation={showTranslation}
      onWordClick={onWordClick}
    />
  );

  const transportProps = {
    playing,
    onTogglePlay: () => setPlaying((v) => !v),
    currentTime: "00:04",
    duration: "03:20",
    progressPercent: 15,
    onPrevSegment: () => setActiveIndex((i) => Math.max(0, i - 1)),
    onNextSegment: () => setActiveIndex((i) => Math.min(segments.length - 1, i + 1)),
    captions: {
      showL2,
      l2Label: "English",
      onToggleL2: () => setShowL2((v) => !v),
      showTranslation,
      l1Label: "Translation",
      onToggleL1: () => setShowTranslation((v) => !v),
    },
  };

  if (compact) {
    return (
      <div className={styles.rootCompact}>
        <div className={styles.videoAreaCompact}>
          <YouTubeEmbed videoId={videoId} onClick={() => setPlaying((v) => !v)} />
        </div>
        <div className={styles.subtitleAreaCompact}>{subtitleBlock}</div>
        <div className={styles.transportAreaCompact}>
          <MediaPlaybackControls {...transportProps} compact muted />
        </div>
      </div>
    );
  }

  return (
    <div className={styles.root}>
      <div className={styles.videoArea}>
        <YouTubeEmbed videoId={videoId} onClick={() => setPlaying((v) => !v)} />
      </div>

      <div className={styles.subtitleArea}>{subtitleBlock}</div>

      <div className={styles.transportArea}>
        <MediaPlaybackControls {...transportProps} />
      </div>
    </div>
  );
}
