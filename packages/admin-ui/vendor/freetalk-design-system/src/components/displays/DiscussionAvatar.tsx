import { Icon } from "../primitives/Icon";
import { Avatar, type AvatarSize } from "../primitives/Avatar";
import { SafeImage } from "../primitives/SafeImage";
import styles from "./DiscussionAvatar.module.css";

export interface DiscussionAvatarProps {
  size?: AvatarSize;
  name?: string;
  avatarUrl?: string;
  kind?: "human" | "ai" | "service_account";
  /** @deprecated Use kind="ai". */
  isStudyBuddy?: boolean;
}

export function DiscussionAvatar({
  size = "sm",
  name,
  avatarUrl,
  kind = "human",
  isStudyBuddy,
}: DiscussionAvatarProps) {
  const isAssistant = Boolean(isStudyBuddy || kind === "ai");

  if (avatarUrl) {
    const fallbackContent = isAssistant
      ? <Icon name="star" size={size === "xs" ? 10 : 14} />
      : <span>{name?.trim().charAt(0).toUpperCase() || "?"}</span>;

    return (
      <Avatar size={size} shape="round">
        <SafeImage
          src={avatarUrl}
          alt={name ?? ""}
          className={styles.avatarImg}
          fallback={fallbackContent}
        />
      </Avatar>
    );
  }

  if (isAssistant) {
    return (
      <Avatar size={size} shape="round" color="var(--semantic-primary)">
        <Icon name="star" size={size === "xs" ? 10 : 14} />
      </Avatar>
    );
  }

  const initial = name?.trim().charAt(0).toUpperCase() || "?";
  return (
    <Avatar size={size} shape="round" color="var(--tint-primary)">
      {initial}
    </Avatar>
  );
}
