import styles from "./DisplayFilesize.module.css";

export interface DisplayFilesizeProps {
  value: number;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  const val = bytes / Math.pow(1024, i);
  return `${val < 10 && i > 0 ? val.toFixed(1) : Math.round(val)} ${units[i]}`;
}

export function DisplayFilesize({ value }: DisplayFilesizeProps) {
  return <span className={styles.filesize}>{formatBytes(value)}</span>;
}
