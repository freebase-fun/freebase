import styles from "./Banner.module.css";

export type BannerAccent = "info" | "warning" | "success" | "danger";

export interface BannerProps {
  accent: BannerAccent;
  headline: string;
  title: string;
  subtitle: string;
}

const accentVar: Record<BannerAccent, string> = {
  info: "var(--semantic-info)",
  warning: "var(--semantic-warning)",
  success: "var(--semantic-success)",
  danger: "var(--semantic-danger)",
};

function InfoCircleIcon({ color }: { color: string }) {
  return (
    <svg width={22} height={22} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="10" stroke={color} strokeWidth="2" />
      <path d="M12 16v-5M12 8h.01" stroke={color} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function Banner({ accent, headline, title, subtitle }: BannerProps) {
  const color = accentVar[accent];

  return (
    <div className={styles.banner}>
      <div className={styles.accentBar} style={{ backgroundColor: color }} aria-hidden />
      <div className={styles.body}>
        <div className={styles.icon}>
          <InfoCircleIcon color={color} />
        </div>
        <div className={styles.textCol}>
          <div className={styles.headline} style={{ color }}>{headline}</div>
          <div className={styles.title}>{title}</div>
          <div className={styles.subtitle}>{subtitle}</div>
        </div>
      </div>
    </div>
  );
}
