import { useCallback, useRef, useState } from "react";
import { Icon } from "./Icon";
import styles from "./DropZone.module.css";

export interface DropZoneProps {
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  onFiles?: (files: File[]) => void;
  label?: string;
  hint?: string;
  sublabel?: string;
}

export function DropZone({
  accept,
  multiple = true,
  disabled = false,
  onFiles,
  label = "Drop files here or click to browse",
  hint,
  sublabel,
}: DropZoneProps) {
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFiles = useCallback(
    (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0 || disabled) return;
      onFiles?.(Array.from(fileList));
    },
    [disabled, onFiles],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      if (disabled) return;
      handleFiles(e.dataTransfer.files);
    },
    [disabled, handleFiles],
  );

  const handleClick = () => {
    if (!disabled) inputRef.current?.click();
  };

  const cls = [
    styles.root,
    dragOver && styles.active,
    disabled && styles.disabled,
  ]
    .filter(Boolean)
    .join(" ");

  const helperText = hint ?? sublabel;

  return (
    <div
      className={cls}
      onClick={handleClick}
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handleClick();
        }
      }}
    >
      <span className={styles.icon} aria-hidden>
        <Icon name="upload-cloud" size={28} color="currentColor" />
      </span>
      <span className={styles.label}>{label}</span>
      {helperText && (
        <span className={`${styles.hint} ${styles.sublabel ?? ""}`.trim()}>
          {helperText}
        </span>
      )}
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        className={styles.input}
        onChange={(e) => handleFiles(e.target.files)}
        tabIndex={-1}
        aria-hidden
      />
    </div>
  );
}
