import { type ReactNode } from "react";
import { Chip } from "../primitives/Chip";
import { Icon } from "../primitives/Icon";
import { SafeImage } from "../primitives/SafeImage";
import styles from "./ExploreContentCard.module.css";

export type ExploreContentType =
  | "journey"
  | "course"
  | "video"
  | "article"
  | "audio"
  /** @deprecated Retained for ContentBrowser compatibility. */
  | "vocab";

export interface ExploreContentCardProps {
  title: string;
  description?: string;
  type: ExploreContentType;
  coverImageUrl?: string;
  meta?: string;
  tags?: string[];
  isEnrolled?: boolean;
  progressPercent?: number;
  isComplete?: boolean;
  onClick?: () => void;
}

const TYPE_CONFIG: Record<
  ExploreContentType,
  { label: string; icon: string; className: string }
> = {
  journey: { label: "Journey", icon: "route", className: styles.typeJourney },
  course: { label: "Course", icon: "graduation-cap", className: styles.typeCourse },
  video: { label: "Video", icon: "film", className: styles.typeVideo },
  article: { label: "Article", icon: "file-text", className: styles.typeArticle },
  audio: { label: "Audio", icon: "headphones", className: styles.typeAudio },
  vocab: { label: "Vocab", icon: "book-open", className: styles.typeVocab },
};

export function ExploreContentCard({
  title,
  description,
  type,
  coverImageUrl,
  meta,
  tags,
  isEnrolled,
  progressPercent,
  isComplete,
  onClick,
}: ExploreContentCardProps) {
  const config = TYPE_CONFIG[type];

  return (
    <article
      className={styles.card}
      onClick={onClick}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
    >
      <div className={styles.thumbnail}>
        <SafeImage
          src={coverImageUrl}
          alt=""
          className={styles.thumbnailImg}
          fallback={
            <div className={`${styles.thumbnailFallback} ${config.className}`}>
              <Icon name={config.icon} size={28} />
            </div>
          }
        />
        <span className={`${styles.typeBadge} ${config.className}`}>
          {config.label}
        </span>
        {isComplete && <span className={styles.doneBadge}>Done</span>}
      </div>

      <div className={styles.body}>
        <div className={styles.bodyContent}>
          <h3 className={styles.title}>{title}</h3>

          {description && !meta && (
            <p className={styles.description}>{description}</p>
          )}

          {meta && (
            <p className={styles.meta}>
              <Icon name="clock" size={12} />
              {meta}
            </p>
          )}

          {tags && tags.length > 0 && (
            <div className={styles.tags}>
              {tags.slice(0, 3).map((tag) => (
                <Chip key={tag} label={tag} tone="neutral" small outlined />
              ))}
            </div>
          )}
        </div>

        {isEnrolled && !isComplete && (
          <div className={styles.progressTrack}>
            <div
              className={styles.progressFill}
              style={{ width: `${progressPercent ?? 0}%` }}
            />
          </div>
        )}
      </div>
    </article>
  );
}
