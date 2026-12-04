import { Text } from "../primitives/Text";
import { Chip } from "../primitives/Chip";
import { Icon } from "../primitives/Icon";
import { SafeImage } from "../primitives/SafeImage";
import styles from "./ProfileContentCard.module.css";

export interface ContentNode {
  _id: string;
  type: string;
  title?: string;
  slug?: string;
  summary?: string;
  coverImageUrl?: string;
  publishedAt?: number;
  likeCount?: number;
  replyCount?: number;
  locale?: string;
}

export interface ProfileContentCardProps {
  node?: ContentNode;
  href?: string;
  onClick?: (node: ContentNode) => void;
}

const TYPE_ICONS: Record<string, string> = {
  article: "file-text",
  video: "play-circle",
  audio: "headphones",
  course: "book",
  social_post: "message-circle",
  lesson: "presentation",
};

const TYPE_COLORS: Record<string, "primary" | "info" | "success" | "warning" | "neutral"> = {
  article: "primary",
  video: "info",
  audio: "success",
  course: "warning",
  social_post: "neutral",
  lesson: "primary",
};

function formatRelativeDate(ts?: number): string {
  if (!ts) return "";
  const diff = Date.now() - ts;
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}

const ROUTE_MAP: Record<string, { segment: string; useSlug: boolean }> = {
  article: { segment: "articles", useSlug: true },
  video: { segment: "videos", useSlug: false },
  course: { segment: "courses", useSlug: false },
  journey: { segment: "journeys", useSlug: false },
  audio: { segment: "articles", useSlug: false },
  social_post: { segment: "articles", useSlug: false },
  lesson: { segment: "courses", useSlug: false },
};

function buildContentHref(node: ContentNode): string {
  const route = ROUTE_MAP[node.type];
  if (!route) return "#";
  const id = route.useSlug && node.slug ? node.slug : node._id;
  return `/explore/${route.segment}/${id}`;
}

const DEFAULT_NODE: ContentNode = {
  _id: "node-1",
  type: "article",
  title: "How Context Accelerates Vocabulary Retention",
  summary: "Why learning words inside real stories beats isolated flashcards.",
  publishedAt: Date.now() - 86_400_000 * 3,
  likeCount: 14,
  replyCount: 5,
};

export function ProfileContentCard({
  node = DEFAULT_NODE,
  href: hrefProp,
  onClick,
}: ProfileContentCardProps) {
  const icon = TYPE_ICONS[node.type] ?? "file";
  const chipTone = TYPE_COLORS[node.type] ?? "neutral";
  const href = hrefProp ?? buildContentHref(node);

  return (
    <a
      href={href}
      className={styles.card}
      onClick={(e) => {
        if (onClick) {
          e.preventDefault();
          onClick(node);
        }
      }}
    >
      {node.coverImageUrl ? (
        <div className={styles.thumbnail}>
          <SafeImage
            src={node.coverImageUrl}
            alt=""
            className={styles.thumbnailImg}
            fallback={
              <div className={styles.thumbnailFallback}>
                <Icon name={icon} size={32} />
              </div>
            }
          />
          {node.type === "video" && (
            <div className={styles.playOverlay}>
              <Icon name="play" size={24} />
            </div>
          )}
        </div>
      ) : (
        <div className={styles.thumbnailFallback}>
          <Icon name={icon} size={32} />
        </div>
      )}

      <div className={styles.body}>
        <div className={styles.meta}>
          <Chip label={node.type.replace("_", " ")} tone={chipTone} small />
          {node.publishedAt && (
            <Text preset="caption" color="muted">
              {formatRelativeDate(node.publishedAt)}
            </Text>
          )}
        </div>

        <Text preset="heading-lg" as="h3" clamp={2}>
          {node.title || "Untitled"}
        </Text>

        {node.summary && (
          <Text preset="body-sm" color="muted" clamp={2}>
            {node.summary}
          </Text>
        )}

        <div className={styles.engagement}>
          {(node.likeCount ?? 0) > 0 && (
            <span className={styles.stat}>
              <Icon name="heart" size={14} />
              <Text preset="caption" color="muted">
                {node.likeCount}
              </Text>
            </span>
          )}
          {(node.replyCount ?? 0) > 0 && (
            <span className={styles.stat}>
              <Icon name="message-circle" size={14} />
              <Text preset="caption" color="muted">
                {node.replyCount}
              </Text>
            </span>
          )}
        </div>
      </div>
    </a>
  );
}
