import { useCallback, useRef, useState } from "react";
import { Avatar } from "../primitives/Avatar";
import { SafeImage } from "../primitives/SafeImage";
import { IconButton } from "../primitives/IconButton";
import { Text } from "../primitives/Text";
import styles from "./AvatarEditor.module.css";

const ACCEPTED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
] as const;

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

export interface AvatarEditorProps {
  fallbackInitial?: string;
  avatarUrl?: string;
  hasCustom?: boolean;
  onUpload?: (file: File) => Promise<void> | void;
  onReset?: () => Promise<void> | void;
}

export function AvatarEditor({
  fallbackInitial = "E",
  avatarUrl,
  hasCustom = false,
  onUpload,
  onReset,
}: AvatarEditorProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"upload" | "reset" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleChangeClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileSelected = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;

      setError(null);

      if (!ACCEPTED_MIME_TYPES.includes(file.type as (typeof ACCEPTED_MIME_TYPES)[number])) {
        setError("Unsupported file type");
        return;
      }
      if (file.size > MAX_AVATAR_BYTES) {
        setError("File exceeds 2 MB limit");
        return;
      }

      setBusy("upload");
      try {
        await onUpload?.(file);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Upload failed");
      } finally {
        setBusy(null);
      }
    },
    [onUpload],
  );

  const handleReset = useCallback(async () => {
    setError(null);
    setBusy("reset");
    try {
      await onReset?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reset failed");
    } finally {
      setBusy(null);
    }
  }, [onReset]);

  return (
    <div className={styles.root}>
      <Avatar size="xl" shape="round">
        <SafeImage
          src={avatarUrl}
          alt=""
          className={styles.avatarImg}
          fallback={
            <span className={styles.avatarFallback}>{fallbackInitial}</span>
          }
        />
      </Avatar>
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPTED_MIME_TYPES.join(",")}
        onChange={handleFileSelected}
        className={styles.hiddenInput}
        aria-hidden
        tabIndex={-1}
      />
      <div className={styles.controls}>
        <IconButton
          icon="camera"
          size="sm"
          label={hasCustom ? "Change avatar" : "Upload avatar"}
          onClick={handleChangeClick}
          disabled={busy !== null}
        />
        {hasCustom && (
          <button
            type="button"
            className={styles.resetButton}
            onClick={handleReset}
            disabled={busy !== null}
          >
            Reset
          </button>
        )}
      </div>
      {(busy || error) && (
        <Text
          preset="caption"
          color={error ? "default" : "muted"}
          role="status"
          aria-live="polite"
        >
          {busy === "upload"
            ? "Uploading..."
            : busy === "reset"
              ? "Resetting..."
              : error}
        </Text>
      )}
    </div>
  );
}
