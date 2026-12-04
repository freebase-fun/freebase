import styles from "./InputFileImage.module.css";

export interface InputFileImageProps {
  src?: string;
  alt?: string;
  empty?: boolean;
}

function ImagePlaceholderIcon() {
  return (
    <svg width="32" height="32" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z" />
    </svg>
  );
}

function EditIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" />
    </svg>
  );
}

function RemoveIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z" />
    </svg>
  );
}

export function InputFileImage({
  src,
  alt = "Image preview",
  empty = !src,
}: InputFileImageProps) {
  if (empty) {
    return (
      <div className={styles.dropzone}>
        <ImagePlaceholderIcon />
        <span className={styles.dropLabel}>Click to upload image</span>
      </div>
    );
  }

  return (
    <div className={styles.preview}>
      <div className={styles.imagePlaceholder} title={alt}>
        <ImagePlaceholderIcon />
      </div>
      <div className={styles.overlay}>
        <button type="button" className={styles.overlayBtn} aria-label="Edit image">
          <EditIcon />
        </button>
        <button type="button" className={`${styles.overlayBtn} ${styles.danger}`} aria-label="Remove image">
          <RemoveIcon />
        </button>
      </div>
    </div>
  );
}
