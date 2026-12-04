import styles from "./DisplayFile.module.css";

export interface DisplayFileProps {
  name: string;
  type: string;
  size: string;
}

const typeIcons: Record<string, string> = {
  image: "M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z",
  video: "M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z",
  audio: "M12 3v9.28c-.47-.17-.97-.28-1.5-.28C8.01 12 6 14.01 6 16.5S8.01 21 10.5 21c2.31 0 4.2-1.75 4.45-4H15V6h4V3h-7z",
  pdf: "M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-9.5 8.5c0 .83-.67 1.5-1.5 1.5H7v2H5.5V9H8c.83 0 1.5.67 1.5 1.5v1zm5 2c0 .83-.67 1.5-1.5 1.5h-2.5V9H13c.83 0 1.5.67 1.5 1.5v3zm4-3H17v1h1.5V13H17v2h-1.5V9h3v1.5z",
  default: "M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zM13 9V3.5L18.5 9H13z",
};

function getIconPath(type: string): string {
  if (type.startsWith("image/")) return typeIcons.image;
  if (type.startsWith("video/")) return typeIcons.video;
  if (type.startsWith("audio/")) return typeIcons.audio;
  if (type === "application/pdf") return typeIcons.pdf;
  return typeIcons.default;
}

export function DisplayFile({ name, type, size }: DisplayFileProps) {
  return (
    <span className={styles.wrapper}>
      <svg className={styles.icon} width={20} height={20} viewBox="0 0 24 24" fill="currentColor">
        <path d={getIconPath(type)} />
      </svg>
      <span className={styles.info}>
        <span className={styles.name}>{name}</span>
        <span className={styles.size}>{size}</span>
      </span>
    </span>
  );
}
