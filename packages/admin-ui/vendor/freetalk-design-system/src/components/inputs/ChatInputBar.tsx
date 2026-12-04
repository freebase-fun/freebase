import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../primitives/Icon";
import { SafeImage } from "../primitives/SafeImage";
import { IconButton } from "../primitives/IconButton";
import { StatusIndicator } from "../primitives/StatusIndicator";
import { WaveformCanvas } from "../primitives/WaveformCanvas";
import { useMicRecorder } from "../../hooks/useMicRecorder";
import styles from "./ChatInputBar.module.css";

export interface ModelOption {
  id: string;
  name: string;
  shortName: string;
  available: boolean;
}

export interface PendingFile {
  file: File;
  preview?: string;
}

export interface ChatInputBarProps {
  onSubmit: (text: string, voiceBlob?: Blob) => void;
  placeholder?: string;
  disabled?: boolean;
  isLoading?: boolean;

  models?: ModelOption[];
  selectedModel?: string;
  onModelChange?: (modelId: string) => void;

  onCancelStreaming?: () => void;
  cancelLabel?: string;

  isAtLimit?: boolean;
  limitText?: string;

  pendingFiles?: PendingFile[];
  onFilesSelected?: (files: File[]) => void;
  onRemoveFile?: (index: number) => void;

  enableVoice?: boolean;

  onInput?: () => void;
}

function formatMmSs(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function fileExtension(name: string): string {
  const i = name.lastIndexOf(".");
  if (i < 0 || i === name.length - 1) return "";
  return name.slice(i + 1).toUpperCase().slice(0, 6);
}

function fileKind(file: File): "image" | "video" | "audio" | "doc" {
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  if (file.type.startsWith("audio/")) return "audio";
  return "doc";
}

export function ChatInputBar({
  onSubmit,
  placeholder = "Message…",
  disabled = false,
  isLoading = false,
  models,
  selectedModel,
  onModelChange,
  onCancelStreaming,
  cancelLabel = "Cancel",
  isAtLimit = false,
  limitText = "Rate limit reached",
  pendingFiles = [],
  onFilesSelected,
  onRemoveFile,
  enableVoice = false,
  onInput,
}: ChatInputBarProps) {
  const [text, setText] = useState("");
  const [modelOpen, setModelOpen] = useState(false);
  const [playbackPlaying, setPlaybackPlaying] = useState(false);
  const [playbackProgress, setPlaybackProgress] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modelWrapRef = useRef<HTMLDivElement>(null);
  const playbackAudioRef = useRef<HTMLAudioElement | null>(null);
  const playbackRafRef = useRef(0);

  const [mic, micActions] = useMicRecorder();

  const [internalModelId, setInternalModelId] = useState(
    () => selectedModel ?? models?.[0]?.id ?? "",
  );

  useEffect(() => {
    if (selectedModel !== undefined) {
      setInternalModelId(selectedModel);
    }
  }, [selectedModel]);

  const effectiveModelId =
    selectedModel !== undefined ? selectedModel : internalModelId;

  const selectedModelMeta = useMemo(
    () => models?.find((m) => m.id === effectiveModelId),
    [models, effectiveModelId],
  );

  useEffect(() => {
    if (!modelOpen) return;
    const onDoc = (e: MouseEvent) => {
      const el = modelWrapRef.current;
      if (el && !el.contains(e.target as Node)) {
        setModelOpen(false);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [modelOpen]);

  const trimmed = text.trim();
  const hasPendingVoice = mic.phase === "recorded" && mic.audioBlob !== null;
  const hasContent =
    trimmed.length > 0 || pendingFiles.length > 0 || hasPendingVoice;
  const isRecording = mic.phase === "recording";
  const inputLocked = disabled || isAtLimit;

  const setModel = useCallback(
    (id: string) => {
      if (selectedModel === undefined) {
        setInternalModelId(id);
      }
      onModelChange?.(id);
    },
    [onModelChange, selectedModel],
  );

  const handleSubmit = useCallback(() => {
    if (inputLocked || isLoading) return;
    if (!hasContent) return;
    const blob = mic.phase === "recorded" ? mic.audioBlob ?? undefined : undefined;
    onSubmit(trimmed, blob);
    setText("");
    cancelAnimationFrame(playbackRafRef.current);
    micActions.discard();
    setPlaybackPlaying(false);
    setPlaybackProgress(0);
    playbackAudioRef.current?.pause();
    playbackAudioRef.current = null;
  }, [hasContent, inputLocked, isLoading, onSubmit, trimmed, mic.phase, mic.audioBlob, micActions]);

  const onTextKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSubmit();
      }
    },
    [handleSubmit],
  );

  const startRecording = useCallback(() => {
    if (!enableVoice || inputLocked || isLoading) return;
    setPlaybackPlaying(false);
    micActions.start();
  }, [enableVoice, inputLocked, isLoading, micActions]);

  const stopRecording = useCallback(() => {
    micActions.stop();
  }, [micActions]);

  const discardRecording = useCallback(() => {
    cancelAnimationFrame(playbackRafRef.current);
    playbackAudioRef.current?.pause();
    playbackAudioRef.current = null;
    setPlaybackPlaying(false);
    setPlaybackProgress(0);
    micActions.discard();
  }, [micActions]);

  const tickPlayback = useCallback(() => {
    const audio = playbackAudioRef.current;
    if (!audio || audio.paused) return;
    const p = audio.duration > 0 ? audio.currentTime / audio.duration : 0;
    setPlaybackProgress(p);
    playbackRafRef.current = requestAnimationFrame(tickPlayback);
  }, []);

  const togglePlayback = useCallback(() => {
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

  const onPlusClick = useCallback(() => {
    if (!onFilesSelected || inputLocked) return;
    fileInputRef.current?.click();
  }, [onFilesSelected, inputLocked]);

  const onFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const list = e.target.files;
      if (!list?.length || !onFilesSelected) return;
      onFilesSelected(Array.from(list));
      e.target.value = "";
    },
    [onFilesSelected],
  );

  const effectivePlaceholder = isAtLimit ? limitText : placeholder;

  const showModelPicker = Boolean(models && models.length > 0);

  const renderRightControl = () => {
    if (isLoading && onCancelStreaming) {
      return (
        <button
          type="button"
          className={styles.cancelPill}
          onClick={onCancelStreaming}
          aria-label={cancelLabel}
        >
          {cancelLabel}
        </button>
      );
    }
    if (isLoading) {
      return <IconButton icon="circle-stop" size="md" disabled label="Streaming" />;
    }
    if (isRecording || mic.phase === "requesting") {
      return <IconButton icon="circle-stop" size="md" variant="danger" onClick={stopRecording} label="Stop recording" />;
    }
    if (hasContent) {
      return <IconButton icon="arrow-up" size="md" onClick={handleSubmit} disabled={inputLocked} label="Send message" />;
    }
    if (enableVoice) {
      return <IconButton icon="audio-lines" size="md" onClick={startRecording} disabled={inputLocked} label="Start voice recording" />;
    }
    return <IconButton icon="audio-lines" size="md" disabled label="Send message" />;
  };

  return (
    <div className={styles.card}>
      {pendingFiles.length > 0 && (
        <div className={styles.filesRow}>
          {pendingFiles.map((pf, index) => {
            const ext = fileExtension(pf.file.name);
            const kind = fileKind(pf.file);
            const iconName =
              kind === "image"
                ? "image"
                : kind === "video"
                  ? "film"
                  : kind === "audio"
                    ? "music"
                    : "file-text";
            return (
              <div key={`${pf.file.name}-${index}`} className={styles.fileChip}>
                <SafeImage
                  src={kind === "image" ? pf.preview : undefined}
                  alt=""
                  className={styles.fileThumb}
                  fallback={
                    <div className={styles.fileIconCard}>
                      <Icon name={iconName} size={22} />
                      {ext && <span className={styles.fileExt}>{ext}</span>}
                    </div>
                  }
                />
                {onRemoveFile && (
                  <span className={styles.fileRemoveWrap}>
                    <IconButton icon="x" size="sm" variant="ghost" onClick={() => onRemoveFile(index)} label={`Remove ${pf.file.name}`} />
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {(mic.phase === "recording" || mic.phase === "requesting") && (
        <div className={styles.voiceBar}>
          <div className={styles.recordingLeft}>
            <StatusIndicator variant="recording" size="sm" />
            <span className={styles.recLabel}>
              {mic.phase === "requesting" ? "Requesting mic…" : "Recording"}
            </span>
          </div>
          <div className={styles.waveformWrap}>
            <WaveformCanvas
              mode="recording"
              amplitudes={mic.waveformHistory}
              height={32}
              activeColor="var(--semantic-danger)"
            />
          </div>
          <span className={styles.timer}>{formatMmSs(mic.seconds)}</span>
        </div>
      )}

      {mic.phase === "recorded" && (
        <div className={styles.voiceBar}>
          <IconButton
            icon={playbackPlaying ? "pause" : "play"}
            size="sm"
            onClick={togglePlayback}
            label={playbackPlaying ? "Pause" : "Play"}
          />
          <div className={styles.waveformWrap}>
            <WaveformCanvas
              mode="playback"
              amplitudes={mic.waveformHistory}
              progress={playbackProgress}
              height={32}
              onScrub={handleScrub}
            />
          </div>
          <span className={styles.timer}>
            {formatMmSs(mic.seconds)}
          </span>
          <IconButton icon="trash-2" size="sm" variant="ghost" onClick={discardRecording} label="Delete recording" />
        </div>
      )}

      {mic.error && (
        <div className={styles.voiceBar}>
          <span className={styles.recLabel} style={{ color: "var(--semantic-danger)" }}>
            {mic.error}
          </span>
        </div>
      )}

      <textarea
        className={styles.textarea}
        rows={1}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onInput?.();
        }}
        onKeyDown={onTextKeyDown}
        placeholder={effectivePlaceholder}
        disabled={inputLocked}
        aria-label="Message"
      />

      <div className={styles.toolbar}>
        <div className={styles.toolbarLeft}>
          <IconButton icon="plus" size="sm" variant="ghost" onClick={onPlusClick} disabled={!onFilesSelected || inputLocked} label="Attach files" />
          <input
            ref={fileInputRef}
            type="file"
            className={styles.hiddenFile}
            multiple
            onChange={onFileChange}
            tabIndex={-1}
            aria-hidden
          />
          {showModelPicker && (
            <div className={styles.modelWrap} ref={modelWrapRef}>
              <button
                type="button"
                className={styles.modelTrigger}
                onClick={() => setModelOpen((o) => !o)}
                disabled={inputLocked}
                aria-expanded={modelOpen}
                aria-haspopup="listbox"
              >
                <span className={styles.modelShort}>
                  {selectedModelMeta?.shortName ?? "Model"}
                </span>
                <Icon name="chevron-down" size={16} />
              </button>
              {modelOpen && (
                <ul className={styles.modelList} role="listbox">
                  {models!.map((m) => {
                    const active = m.id === effectiveModelId;
                    return (
                      <li key={m.id} role="option" aria-selected={active}>
                        <button
                          type="button"
                          className={`${styles.modelRow} ${active ? styles.modelRowActive : ""}`}
                          disabled={!m.available}
                          onClick={() => {
                            if (!m.available) return;
                            setModel(m.id);
                            setModelOpen(false);
                          }}
                        >
                          <span className={styles.modelName}>{m.name}</span>
                          {!m.available && (
                            <span className={styles.modelSoon}>
                              <Icon name="lock" size={14} />
                              <span>Coming soon</span>
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
        <div className={styles.toolbarRight}>{renderRightControl()}</div>
      </div>
    </div>
  );
}
