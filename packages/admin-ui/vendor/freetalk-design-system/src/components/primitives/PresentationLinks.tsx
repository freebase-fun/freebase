import styles from "./PresentationLinks.module.css";
import { Icon } from "../primitives/Icon";

export interface LinkItem {
  label: string;
  url: string;
  icon?: string;
}

export interface PresentationLinksProps {
  links?: LinkItem[];
}

function ExternalArrow() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M19 19H5V5h7V3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z" />
    </svg>
  );
}

export function PresentationLinks({
  links = [],
}: PresentationLinksProps) {
  if (links.length === 0) {
    return (
      <div className={styles.empty}>No links configured</div>
    );
  }

  return (
    <div className={styles.list}>
      {links.map((link) => (
        <a
          key={link.url}
          href={link.url}
          className={styles.link}
          target="_blank"
          rel="noopener noreferrer"
        >
          <span className={styles.linkIcon}>
            <Icon name={link.icon ?? "mail"} size={20} />
          </span>
          <span className={styles.label}>{link.label}</span>
          <span className={styles.arrow}>
            <ExternalArrow />
          </span>
        </a>
      ))}
    </div>
  );
}
