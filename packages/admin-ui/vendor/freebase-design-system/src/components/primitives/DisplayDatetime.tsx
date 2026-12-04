import styles from "./DisplayDatetime.module.css";

export interface DisplayDatetimeProps {
  value: string;
  format?: "short" | "long" | "relative";
}

function formatDate(value: string, format: "short" | "long" | "relative"): string {
  const date = new Date(value);

  if (format === "relative") {
    const now = Date.now();
    const diff = now - date.getTime();
    const seconds = Math.floor(diff / 1000);
    if (seconds < 60) return "just now";
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days}d ago`;
    const months = Math.floor(days / 30);
    return `${months}mo ago`;
  }

  if (format === "long") {
    return date.toLocaleDateString("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function DisplayDatetime({ value, format = "short" }: DisplayDatetimeProps) {
  return <span className={styles.datetime}>{formatDate(value, format)}</span>;
}
