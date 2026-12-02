import { type ReactNode } from "react";
import { Chip } from "../primitives/Chip";
import { DiscussionAvatar } from "./DiscussionAvatar";
import styles from "./ChatBubble.module.css";

export interface ChatBubbleProps {
  role: "ai" | "user";
  avatar: string;
  avatarUrl?: string;
  avatarAlt?: string;
  children: ReactNode;
  /** Formatted time string shown below the bubble */
  timestamp?: string;
  /** Shows an "edited" chip next to the timestamp */
  isEdited?: boolean;
  /** Replaces children with a "Message deleted" placeholder */
  isDeleted?: boolean;
  /** Slot above content for a reply quote (e.g. QuoteBlock) */
  replyTo?: ReactNode;
  /** Slot below the bubble for reactions (e.g. ReactionStrip) */
  reactions?: ReactNode;
  /** Slot for message actions shown on hover (e.g. MessageActions) */
  actions?: ReactNode;
  /** Slot above text content for media (e.g. MediaAttachment) */
  media?: ReactNode;
}

export function ChatBubble({
  role,
  avatar,
  avatarUrl,
  avatarAlt,
  children,
  timestamp,
  isEdited,
  isDeleted,
  replyTo,
  reactions,
  actions,
  media,
}: ChatBubbleProps) {
  const isUser = role === "user";
  const rowCls = [styles.row, isUser ? styles.user : styles.ai].join(" ");
  const bubbleCls = [styles.bubble, isDeleted && styles.deleted]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={rowCls}>
      <DiscussionAvatar
        size="sm"
        name={avatarAlt ?? avatar}
        avatarUrl={avatarUrl}
        kind={role === "ai" ? "ai" : "human"}
        isStudyBuddy={role === "ai"}
      />

      <div className={styles.wrap}>
        {actions && <div className={styles.actions}>{actions}</div>}

        <div className={bubbleCls}>
          {replyTo}
          {media}
          {isDeleted ? <em className={styles.deletedText}>Message deleted</em> : children}
        </div>

        {reactions}

        {(timestamp || isEdited) && (
          <div className={styles.meta}>
            {timestamp && <span className={styles.time}>{timestamp}</span>}
            {isEdited && !isDeleted && <Chip label="edited" small tone="neutral" />}
          </div>
        )}
      </div>
    </div>
  );
}
