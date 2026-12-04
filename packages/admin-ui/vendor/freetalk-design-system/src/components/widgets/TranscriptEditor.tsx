import { useState, useRef } from "react";
import { Icon } from "../primitives/Icon";
import { Button } from "../primitives/Button";
import type { VideoTranscriptSegment } from "./VideoPlayer";
import styles from "./TranscriptEditor.module.css";

function formatMs(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export interface TranscriptEditorProps {
  youtubeVideoId?: string;
  segments?: VideoTranscriptSegment[];
  loading?: boolean;
  onUpdateSegment?: (index: number, text: string) => void | Promise<void>;
  onResetSegment?: (index: number) => void | Promise<void>;
  onSeekToSegment?: (index: number) => void;
  onFetchFromYoutube?: () => void | Promise<void>;
}

const DEFAULT_EDITOR_SEGMENTS: VideoTranscriptSegment[] = [
  { startMs: 0, durationMs: 4000, text: "Welcome to our morning walk through the historic center." },
  { startMs: 4000, durationMs: 4500, text: "Notice how locals greet each other at the corner cafe.", originalText: "Notice how locals greet each other" },
];

export function TranscriptEditor({
  youtubeVideoId = "dQw4w9WgXcQ",
  segments = DEFAULT_EDITOR_SEGMENTS,
  loading = false,
  onUpdateSegment,
  onResetSegment,
  onSeekToSegment,
  onFetchFromYoutube,
}: TranscriptEditorProps) {
  const [mode, setMode] = useState<"read" | "edit">("read");
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [fetching, setFetching] = useState(false);

  const originalTextRef = useRef("");

  const handleStartEdit = (index: number, text: string) => {
    setEditingIndex(index);
    setEditText(text);
    originalTextRef.current = text;
  };

  const handleSave = async () => {
    if (editingIndex === null) return;
    if (editText !== originalTextRef.current) {
      await onUpdateSegment?.(editingIndex, editText);
    }
    setEditingIndex(null);
  };

  const handleCancel = () => {
    setEditingIndex(null);
  };

  const handleFetch = async () => {
    if (!youtubeVideoId || fetching) return;
    setFetching(true);
    try {
      await onFetchFromYoutube?.();
    } finally {
      setFetching(false);
    }
  };

  if (!youtubeVideoId) {
    return (
      <div className={styles.empty}>
        <Icon name="subtitles" size={24} />
        <p className={styles.emptyText}>Add a YouTube URL first to manage captions</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className={styles.empty}>
        <p className={styles.emptyText}>Loading captions…</p>
      </div>
    );
  }

  if (segments.length === 0) {
    return (
      <div className={styles.empty}>
        <Icon name="subtitles" size={24} />
        <p className={styles.emptyText}>No captions found</p>
        <Button kind="primary" small onClick={() => void handleFetch()} disabled={fetching}>
          {fetching ? "Fetching..." : "Fetch from YouTube"}
        </Button>
      </div>
    );
  }

  return (
    <div className={styles.root}>
      <div className={styles.header}>
        <h3 className={styles.heading}>Captions</h3>
        <div className={styles.headerActions}>
          <span className={styles.count}>{segments.length} segments</span>
          <button
            type="button"
            className={styles.modeToggle}
            data-active={mode === "edit"}
            onClick={() => setMode((m) => (m === "read" ? "edit" : "read"))}
            title={mode === "read" ? "Switch to edit mode" : "Switch to read mode"}
          >
            <Icon name={mode === "read" ? "edit-3" : "eye"} size={14} />
          </button>
        </div>
      </div>

      <div className={styles.list}>
        {segments.map((seg, i) => {
          const isEdited = !!seg.originalText;

          if (mode === "read") {
            return (
              <div key={`${seg.startMs}-${i}`} className={styles.segment}>
                <span className={styles.timestamp}>{formatMs(seg.startMs)}</span>
                <button
                  type="button"
                  className={styles.readText}
                  onClick={() => onSeekToSegment?.(i)}
                >
                  {seg.text}
                </button>
              </div>
            );
          }

          return (
            <div key={`${seg.startMs}-${i}`} className={styles.segment}>
              <span className={styles.timestamp}>{formatMs(seg.startMs)}</span>
              <div className={styles.segmentBody}>
                <div className={styles.segmentMeta}>
                  <span className={isEdited ? styles.chipEdited : styles.chipYoutube}>
                    {isEdited ? "Edited" : "YouTube"}
                  </span>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    onClick={() => onSeekToSegment?.(i)}
                    title="Play segment"
                  >
                    <Icon name="play" size={12} />
                  </button>
                  {isEdited && (
                    <button
                      type="button"
                      className={styles.resetBtn}
                      onClick={() => void onResetSegment?.(i)}
                      title="Reset to original"
                    >
                      <Icon name="rotate-cw" size={12} />
                    </button>
                  )}
                </div>

                {editingIndex === i ? (
                  <div className={styles.editWrap}>
                    <textarea
                      className={styles.editInput}
                      value={editText}
                      onChange={(e) => setEditText(e.target.value)}
                      onBlur={() => void handleSave()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void handleSave();
                        }
                        if (e.key === "Escape") handleCancel();
                      }}
                      rows={2}
                      autoFocus
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    className={styles.segmentText}
                    onClick={() => handleStartEdit(i, seg.text)}
                  >
                    {seg.text}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
