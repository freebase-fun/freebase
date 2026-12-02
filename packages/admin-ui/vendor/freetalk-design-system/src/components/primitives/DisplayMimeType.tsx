import styles from "./DisplayMimeType.module.css";

export interface DisplayMimeTypeProps {
  type: string;
}

const categoryIcons: Record<string, string> = {
  image: "M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z",
  video: "M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z",
  audio: "M12 3v9.28c-.47-.17-.97-.28-1.5-.28C8.01 12 6 14.01 6 16.5S8.01 21 10.5 21c2.31 0 4.2-1.75 4.45-4H15V6h4V3h-7z",
  text: "M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zM13 9V3.5L18.5 9H13z",
  application: "M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-5 14H7v-2h7v2zm3-4H7v-2h10v2zm0-4H7V7h10v2z",
};

function getCategory(type: string): string {
  const cat = type.split("/")[0];
  return cat in categoryIcons ? cat : "application";
}

export function DisplayMimeType({ type }: DisplayMimeTypeProps) {
  const category = getCategory(type);

  return (
    <span className={styles.wrapper}>
      <svg className={styles.icon} width={16} height={16} viewBox="0 0 24 24" fill="currentColor">
        <path d={categoryIcons[category]} />
      </svg>
      <span className={styles.type}>{type}</span>
    </span>
  );
}
