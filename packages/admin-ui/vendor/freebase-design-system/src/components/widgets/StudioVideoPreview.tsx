import { useState } from "react";
import { EditorToolbar, type PublishMode } from "../inputs/EditorToolbar";
import type { AudienceVisibility } from "../inputs/AudienceSelector";
import { Icon } from "../primitives/Icon";
import { IconButton } from "../primitives/IconButton";
import { YouTubeEmbed } from "../displays/YouTubeEmbed";
import type { VideoTranscriptSegment } from "./VideoPlayer";
import styles from "./StudioVideoPreview.module.css";

export interface StudioVideoPreviewProps {
  nodeId?: string;
  title?: string;
  youtubeVideoId?: string;
  visibility?: AudienceVisibility;
  publishMode?: PublishMode;
  canPublish?: boolean;
  isPublishing?: boolean;
  disabledAudienceOptions?: AudienceVisibility[];
  showPublishModeSelector?: boolean;
  segments?: VideoTranscriptSegment[];
  currentTimeMs?: number;
  onBack?: () => void;
  onPublish?: () => void;
  onTogglePlay?: () => void;
  onVisibilityChange?: (v: AudienceVisibility) => void;
  onPublishModeChange?: (mode: PublishMode) => void;
  /** Document lookup state. */
  status?: "ready" | "loading" | "not-found";
  loadingLabel?: string;
  notFoundLabel?: string;
}

export function StudioVideoPreview({
  title = "A Morning Walk Through Madrid",
  youtubeVideoId = "dQw4w9WgXcQ",
  visibility = "public",
  publishMode = "social",
  canPublish = true,
  isPublishing = false,
  disabledAudienceOptions,
  showPublishModeSelector = true,
  segments = [{ startMs: 0, durationMs: 4000, text: "Welcome to our morning walk through the historic center." }],
  currentTimeMs = 0,
  onBack,
  onPublish,
  onTogglePlay,
  onVisibilityChange,
  onPublishModeChange,
  status = "ready",
  loadingLabel = "Loading video…",
  notFoundLabel = "Video not found",
}: StudioVideoPreviewProps) {
  const [showCaptions, setShowCaptions] = useState(true);
  const activeIndex = segments.reduce(
    (found, segment, index) => currentTimeMs >= segment.startMs ? index : found,
    0,
  );
  const activeSegmentText = segments[activeIndex]?.text ?? "";

  if (status === "loading") return <div className={styles.loading}>{loadingLabel}</div>;
  if (status === "not-found") return <div className={styles.loading}>{notFoundLabel}</div>;

  return (
    <div className={styles.root}>
      <EditorToolbar
        onBack={onBack}
        saveStatus="saved"
        viewMode="preview"
        visibility={visibility}
        onVisibilityChange={onVisibilityChange}
        disabledAudienceOptions={disabledAudienceOptions}
        canPublish={canPublish}
        onPublish={onPublish}
        isPublishing={isPublishing}
        showPublishModeSelector={showPublishModeSelector}
        publishMode={publishMode}
        onPublishModeChange={onPublishModeChange}
      />

      <div className={styles.content}>
        {youtubeVideoId ? (
          <div className={styles.playerSection}>
            <div className={styles.playerWrap}>
              <YouTubeEmbed videoId={youtubeVideoId} onClick={onTogglePlay} />
            </div>

            {showCaptions && segments.length > 0 && (
              <div className={styles.captionBar}>
                <p className={styles.captionText}>{activeSegmentText}</p>
              </div>
            )}

            <div className={styles.ccToggleRow}>
              <IconButton
                icon="subtitles"
                size="sm"
                variant="ghost"
                active={showCaptions}
                onClick={() => setShowCaptions((v) => !v)}
                label={showCaptions ? "Hide captions" : "Show captions"}
              />
            </div>
          </div>
        ) : (
          <div className={styles.emptyPlayer}>
            <Icon name="film" size={48} />
            <h2 className={styles.emptyTitle}>{title || "New Video"}</h2>
            <p className={styles.emptyHint}>Paste a YouTube URL in the details panel to preview the video here</p>
          </div>
        )}
      </div>
    </div>
  );
}
