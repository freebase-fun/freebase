import { useCallback, useState } from "react";
import { DropZone } from "../primitives/DropZone";
import { Icon } from "../primitives/Icon";
import { IconButton } from "../primitives/IconButton";
import { ProgressLinear } from "../primitives/ProgressLinear";
import { TextOverflow } from "../primitives/TextOverflow";
import styles from "./FileUpload.module.css";

export interface UploadedFile {
  name: string;
  size: string;
  progress: number;
  status: "uploading" | "complete" | "error";
}

export interface FileUploadProps {
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  files?: UploadedFile[];
  onFiles?: (files: File[]) => void;
  onRemove?: (index: number) => void;
  label?: string;
  hint?: string;
}

function fileIcon(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["jpg", "jpeg", "png", "gif", "webp", "svg"].includes(ext)) return "image";
  if (["mp4", "webm", "mov"].includes(ext)) return "film";
  if (["mp3", "wav", "ogg", "m4a"].includes(ext)) return "music";
  return "file-text";
}

export function FileUpload({
  accept,
  multiple = true,
  disabled = false,
  files = [],
  onFiles,
  onRemove,
  label,
  hint,
}: FileUploadProps) {
  return (
    <div className={styles.root}>
      <DropZone
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        onFiles={onFiles}
        label={label}
        hint={hint}
      />

      {files.length > 0 && (
        <div className={styles.list}>
          {files.map((f, i) => (
            <div key={`${f.name}-${i}`} className={styles.row}>
              <div className={styles.iconWrap}>
                <Icon name={fileIcon(f.name)} size={18} color="var(--fg-subdued)" />
              </div>
              <div className={styles.info}>
                <TextOverflow>
                  <span className={styles.fileName}>{f.name}</span>
                </TextOverflow>
                <span className={styles.fileSize}>{f.size}</span>
                {f.status === "uploading" && (
                  <ProgressLinear percent={f.progress} color="primary" />
                )}
              </div>
              {f.status === "error" && (
                <span className={styles.errorLabel}>Failed</span>
              )}
              {onRemove && (
                <IconButton
                  icon="x"
                  size="sm"
                  variant="ghost"
                  onClick={() => onRemove(i)}
                  label={`Remove ${f.name}`}
                />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
