import { Icon } from "../primitives/Icon";
import { Button } from "../primitives/Button";
import { SafeImage } from "../primitives/SafeImage";
import { Chip } from "../primitives/Chip";
import { SkeletonLoader } from "../primitives/SkeletonLoader";
import { StatusMessage } from "../primitives/StatusMessage";
import { VideoPlayer } from "./VideoPlayer";
import styles from "./VideoPlayerView.module.css";

export interface VideoDetailData {
  _id: string;
  title?: string;
  description?: string;
  coverImageUrl?: string;
  thumbnailUrl?: string;
  youtubeVideoId?: string;
  tags?: string[];
  publishedAt?: number;
  duration?: number;
  locale?: string;
  author?: {
    profileId: string;
    name?: string;
    username?: string;
    avatarUrl?: string;
  };
}

export interface VideoPlayerViewProps {
  videoId?: string;
  video?: VideoDetailData | null;
  loading?: boolean;
  backOverride?: { href: string; label: string };
  onBack?: () => void;
  onWordClick?: (word: string) => void;
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

const DEFAULT_VIDEO: VideoDetailData = {
  _id: "vid-1",
  title: "A Morning Walk Through Madrid",
  description: "Listen to authentic street conversations and everyday expressions.",
  youtubeVideoId: "dQw4w9WgXcQ",
  tags: ["A2", "Listening", "Culture"],
  publishedAt: Date.now() - 86_400_000 * 5,
  duration: 360,
  locale: "en",
  author: {
    profileId: "p1",
    name: "Elena Rostova",
    username: "elena",
  },
};

export function VideoPlayerView({
  video = DEFAULT_VIDEO,
  loading = false,
  backOverride,
  onBack,
  onWordClick,
}: VideoPlayerViewProps) {
  const back = backOverride ?? { href: "/explore", label: "Back to Explore" };

  if (loading) {
    return (
      <StatusMessage
        variant="info"
        title="Loading video..."
        action={<SkeletonLoader width="100%" height={300} />}
      />
    );
  }

  if (!video || !video.youtubeVideoId) {
    return (
      <StatusMessage
        variant="error"
        title="Video not found"
        message="This video may have been removed or is unavailable."
        action={
          <Button outlined onClick={onBack}>
            {back.label}
          </Button>
        }
      />
    );
  }

  const heroImage = video.coverImageUrl ?? video.thumbnailUrl;

  return (
    <div className={styles.root}>
      <button
        type="button"
        onClick={onBack}
        className={styles.backButton}
      >
        <Icon name="chevron-left" size={16} />
        {back.label}
      </button>

      <div className={styles.surface}>
        {heroImage && (
          <div className={styles.cover}>
            <SafeImage
              src={heroImage}
              alt={video.title ?? ""}
              className={styles.coverImage}
              fallback={
                <div className={styles.coverPlaceholder}>
                  <Icon name="film" size={56} />
                </div>
              }
            />
          </div>
        )}

        <div className={styles.detailHeader}>
          <h1 className={styles.title}>{video.title}</h1>

          {video.description && (
            <p className={styles.description}>{video.description}</p>
          )}

          <div className={styles.meta}>
            {video.author && (
              <div className={styles.authorBlock}>
                {video.author.avatarUrl ? (
                  <SafeImage
                    src={video.author.avatarUrl}
                    alt={video.author.name ?? ""}
                    className={styles.avatar}
                    fallback={
                      <span className={styles.avatarFallback}>
                        <Icon name="user" size={16} />
                      </span>
                    }
                  />
                ) : (
                  <span className={styles.avatarFallback}>
                    <Icon name="user" size={16} />
                  </span>
                )}
                <span className={styles.authorName}>
                  {video.author.name ?? video.author.username}
                </span>
              </div>
            )}

            {video.publishedAt && (
              <span className={styles.date}>{formatDate(video.publishedAt)}</span>
            )}

            {video.duration != null && video.duration > 0 && (
              <span className={styles.duration}>
                <Icon name="clock" size={14} />
                {Math.ceil(video.duration / 60)} min
              </span>
            )}
          </div>

          {video.tags && video.tags.length > 0 && (
            <div className={styles.tags}>
              {video.tags.map((tag) => (
                <Chip key={tag} label={tag} tone="neutral" small outlined />
              ))}
            </div>
          )}
        </div>

        <div className={styles.divider} />

        <div className={styles.playerWrap}>
          <VideoPlayer
            videoId={video.youtubeVideoId}
            language={video.locale ?? "en"}
            nodeId={video._id}
            onWordClick={onWordClick}
          />
        </div>
      </div>
    </div>
  );
}
