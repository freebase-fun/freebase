import styles from "./InputFiles.module.css";

export interface FileItem {
  name: string;
  type: string;
  size: string;
}

export interface InputFilesProps {
  files?: FileItem[];
  onAdd?: () => void;
}

function FileTypeIcon({ type }: { type: string }) {
  const isImage = /^image/i.test(type);
  if (isImage) {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
        <path d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z" />
      </svg>
    );
  }
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z" />
    </svg>
  );
}

function AddIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z" />
    </svg>
  );
}

export function InputFiles({ files = [], onAdd }: InputFilesProps) {
  return (
    <div className={styles.grid}>
      {files.map((file) => (
        <div key={file.name} className={styles.card}>
          <span className={styles.cardIcon}>
            <FileTypeIcon type={file.type} />
          </span>
          <span className={styles.cardName}>{file.name}</span>
          <span className={styles.cardSize}>{file.size}</span>
        </div>
      ))}
      <button type="button" className={`${styles.card} ${styles.addCard}`} onClick={onAdd}>
        <AddIcon />
        <span className={styles.addLabel}>Add File</span>
      </button>
    </div>
  );
}
