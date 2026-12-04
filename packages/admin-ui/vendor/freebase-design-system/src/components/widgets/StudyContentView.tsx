import { Icon } from "../primitives/Icon";
import { StatusMessage } from "../primitives/StatusMessage";
import { AnnotatedText } from "../displays/AnnotatedText";
import { ArticleReaderView, type ArticleReaderData } from "./ArticleReaderView";
import { VideoPlayerView, type VideoDetailData } from "./VideoPlayerView";
import { BlockNoteReadOnly } from "./BlockNoteReadOnly";
import styles from "./StudyContentView.module.css";

export interface StudyContentNode {
  _id: string;
  type?: string;
  title?: string;
  summary?: string;
  description?: string;
  slug?: string;
  body?: unknown;
  article?: ArticleReaderData;
  video?: VideoDetailData;
}

export interface StudyContentViewProps {
  nodeId?: string;
  node?: StudyContentNode | null;
  loading?: boolean;
  backOverride?: { href: string; label: string };
  onBack?: () => void;
  onWordClick?: (word: string, parentLabel?: string) => void;
}

export function StudyContentView({
  node,
  loading = false,
  backOverride = { href: "/dashboard/my-learning", label: "Back to Study" },
  onBack,
  onWordClick,
}: StudyContentViewProps) {
  if (loading) {
    return (
      <div className={styles.loadingWrap}>
        <Icon name="loader" size={32} />
      </div>
    );
  }

  if (!node) {
    return (
      <StatusMessage
        variant="info"
        title="Content unavailable"
        message="This content could not be loaded."
      />
    );
  }

  if (node.type === "article" && node.slug) {
    return (
      <ArticleReaderView
        slug={node.slug}
        article={node.article ?? {
          _id: node._id,
          slug: node.slug,
          title: node.title,
          description: node.description ?? node.summary,
          body: typeof node.body === "string" ? node.body : undefined,
        }}
        backOverride={backOverride}
        onBack={onBack}
        onWordClick={onWordClick}
      />
    );
  }

  if (node.type === "video") {
    return (
      <VideoPlayerView
        videoId={node._id}
        video={node.video ?? null}
        backOverride={backOverride}
        onBack={onBack}
        onWordClick={(word) => onWordClick?.(word, "content")}
      />
    );
  }

  const title = node.title ?? "Untitled";
  const description = node.summary ?? node.description;
  const body = node.body ?? null;

  return (
    <article className={styles.root}>
      {onBack ? (
        <button type="button" onClick={onBack} className={styles.backButton}>
          <Icon name="chevron-left" size={16} />
          {backOverride.label}
        </button>
      ) : (
        <a href={backOverride.href} className={styles.backButton}>
          <Icon name="chevron-left" size={16} />
          {backOverride.label}
        </a>
      )}

      <header className={styles.header}>
        <h1 className={styles.title}>{title}</h1>
        {description && <p className={styles.description}>{description}</p>}
      </header>

      {body ? (
        typeof body === "string" ? (
          body.split("\n\n").map((paragraph, index) => (
            <AnnotatedText
              key={index}
              text={paragraph}
              parentLabel="content"
              onWordClick={onWordClick}
            />
          ))
        ) : (
          <BlockNoteReadOnly content={body} />
        )
      ) : (
        <StatusMessage
          variant="info"
          title={title}
          message="This content could not be loaded."
        />
      )}
    </article>
  );
}
