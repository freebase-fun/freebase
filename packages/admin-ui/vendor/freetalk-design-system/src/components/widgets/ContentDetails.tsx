import { ConnectButton } from "../inputs/ConnectButton";
import { AddContentButton } from "../displays/AddContentButton";
import { DetailsWidget } from "./DetailsWidget";
import { Chip } from "../primitives/Chip";
import { Icon } from "../primitives/Icon";
import { SafeImage } from "../primitives/SafeImage";
import styles from "./ContentDetails.module.css";

export interface ContentDetailsAuthor {
  profileId: string;
  kind: "human" | "ai" | "service_account";
  name?: string;
  username?: string;
  avatarUrl?: string;
}

export interface ContentDetailsProps {
  nodeId?: string;
  title?: string;
  tags?: string[];
  isOfficialLearningContent?: boolean;
  provenance?: "authored" | "curated";
  publishedAt?: number;
  parentId?: string;
  author?: ContentDetailsAuthor;
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function ContentDetails({
  nodeId = "content-1",
  title = "The Science of Spaced Repetition",
  tags = ["B2", "Reading"],
  isOfficialLearningContent = true,
  provenance = "authored",
  publishedAt = Date.now() - 86_400_000 * 3,
  parentId,
  author = {
    profileId: "p1",
    kind: "human",
    name: "Elena Rostova",
    username: "elena",
  },
}: ContentDetailsProps) {
  const provenanceLabel =
    author.kind === "ai"
      ? "Created by"
      : provenance === "curated"
        ? "Curated by"
        : "Authored by";

  return (
    <DetailsWidget title={title} tags={tags}>
      {isOfficialLearningContent && (
        <Chip label="Official" small tone="success" />
      )}

      <div className={styles.authorSection}>
        <span className={styles.provenanceLabel}>{provenanceLabel}</span>
        <div className={styles.authorRow}>
          <div className={styles.authorIdentity}>
            <SafeImage
              src={author.avatarUrl}
              alt={author.name ?? ""}
              className={styles.avatar}
              fallback={
                <div className={styles.avatarFallback}>
                  {(author.name ?? author.username ?? "?")[0]}
                </div>
              }
            />
            <div className={styles.authorInfo}>
              <span className={styles.authorName}>
                {author.name ?? author.username}
                {author.kind === "ai" && (
                  <Chip label="AI" small outlined tone="neutral" />
                )}
              </span>
              {author.username && (
                <span className={styles.authorHandle}>@{author.username}</span>
              )}
            </div>
          </div>
          <ConnectButton
            profileId={author.profileId}
            targetKind={author.kind === "ai" ? "ai" : "human"}
            compact
          />
        </div>
      </div>

      {publishedAt && (
        <span className={styles.dateLine}>{formatDate(publishedAt)}</span>
      )}

      {parentId && (
        <div className={styles.derivedRow}>
          <Icon name="git-branch" size={14} />
          <span className={styles.derivedLabel}>Derived from parent content</span>
        </div>
      )}

      <div className={styles.actionsBar}>
        <AddContentButton nodeId={nodeId} />
      </div>
    </DetailsWidget>
  );
}
