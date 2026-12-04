import { Button } from "../primitives/Button";
import { StatusMessage } from "../primitives/StatusMessage";
import { ProfileContentCard, type ContentNode } from "./ProfileContentCard";
import styles from "./ProfileContentGrid.module.css";

/** @deprecated Filtering is owned by ProfileView's CollectionControls. */
export type ContentFilter =
  | "all"
  | "article"
  | "video"
  | "course"
  | "audio"
  | "social_post";

export interface ProfileContentGridProps {
  authorId?: string;
  isOwn?: boolean;
  items?: ContentNode[];
  canLoadMore?: boolean;
  onLoadMore?: () => void;
  onGoToStudio?: () => void;
  onSelectContent?: (node: ContentNode) => void;
  emptyTitle?: string;
}

export function ProfileContentGrid({
  isOwn = false,
  items = [],
  canLoadMore = false,
  onLoadMore,
  onGoToStudio,
  onSelectContent,
  emptyTitle,
}: ProfileContentGridProps) {
  return (
    <div className={styles.container}>
      {items.length === 0 ? (
        <StatusMessage
          variant="info"
          title={
            emptyTitle ??
            (isOwn
              ? "You haven't published any content yet."
              : "No published content yet.")
          }
          action={
            isOwn ? (
              <Button small onClick={onGoToStudio}>
                Go to Studio
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className={styles.grid}>
            {items.map((node) => (
              <ProfileContentCard
                key={node._id}
                node={node}
                onClick={onSelectContent}
              />
            ))}
          </div>

          {canLoadMore && (
            <div className={styles.loadMore}>
              <Button secondary small onClick={onLoadMore}>
                Load more
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
