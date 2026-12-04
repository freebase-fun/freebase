import styles from "./InputFile.module.css";

export interface InputFileProps {
  fileName?: string;
  fileSize?: string;
  fileMeta?: string;
  empty?: boolean;
  onRemove?: () => void;
}

function UploadIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM14 13v4h-4v-4H7l5-5 5 5h-3z" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
    </svg>
  );
}

export function InputFile({
  fileName,
  fileSize,
  fileMeta,
  empty = !fileName,
  onRemove,
}: InputFileProps) {
  if (empty) {
    return (
      <div className={styles.dropzone}>
        <UploadIcon />
        <span className={styles.dropLabel}>Click to upload</span>
        <span className={styles.dropHint}>or drag and drop a file here</span>
      </div>
    );
  }

  return (
    <div className={styles.filled}>
      <span className={styles.fileIcon}>
        <FileIcon />
      </span>
      <div className={styles.fileInfo}>
        <span className={styles.fileName}>{fileName}</span>
        <span className={styles.fileMeta}>
          {[fileSize, fileMeta].filter(Boolean).join(" · ")}
        </span>
      </div>
      <button type="button" className={styles.removeBtn} aria-label="Remove file" onClick={onRemove}>
        <CloseIcon />
      </button>
    </div>
  );
}
