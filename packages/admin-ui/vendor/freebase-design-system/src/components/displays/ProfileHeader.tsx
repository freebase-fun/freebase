import { useState } from "react";
import { ConnectButton } from "../inputs/ConnectButton";
import { Avatar } from "../primitives/Avatar";
import { SafeImage } from "../primitives/SafeImage";
import { Text } from "../primitives/Text";
import { Chip } from "../primitives/Chip";
import { Button } from "../primitives/Button";
import { FollowerListModal, type FollowerItem } from "./FollowerListModal";
import styles from "./ProfileHeader.module.css";

export interface ProfileHeaderData {
  _id: string;
  _creationTime?: number;
  name?: string;
  username?: string;
  avatarUrl?: string;
  bio?: string;
  nativeLanguage?: string;
  cefrLevel?: string;
  followerCount: number;
  followingCount: number;
}

export interface ProfileHeaderProps {
  profile?: ProfileHeaderData;
  isOwn?: boolean;
  followers?: FollowerItem[];
  following?: FollowerItem[];
  onMessageClick?: (profileId: string) => void;
}

const DEFAULT_HEADER_PROFILE: ProfileHeaderData = {
  _id: "profile-1",
  _creationTime: Date.now() - 86_400_000 * 90,
  name: "Elena Rostova",
  username: "elena",
  bio: "Polyglot & language coach sharing everyday stories.",
  nativeLanguage: "English",
  cefrLevel: "C1",
  followerCount: 142,
  followingCount: 58,
};

export function ProfileHeader({
  profile = DEFAULT_HEADER_PROFILE,
  isOwn = false,
  followers = [],
  following = [],
  onMessageClick,
}: ProfileHeaderProps) {
  const [followerModal, setFollowerModal] = useState<"followers" | "following" | null>(null);

  return (
    <div className={styles.header}>
      <div className={styles.top}>
        <Avatar size="xl" shape="round">
          <SafeImage
            src={profile.avatarUrl}
            alt={profile.name ?? ""}
            className={styles.avatarImg}
            fallback={
              <span className={styles.avatarFallback}>
                {(profile.name ?? "?")[0].toUpperCase()}
              </span>
            }
          />
        </Avatar>

        <div className={styles.identity}>
          <Text preset="heading-2xl" as="h1">
            {profile.name ?? "Unknown"}
          </Text>
          {profile.username && (
            <Text preset="body-sm" color="muted">
              @{profile.username}
            </Text>
          )}
          <div className={styles.badges}>
            {profile.cefrLevel && (
              <Chip label={profile.cefrLevel} tone="info" small />
            )}
            {profile.nativeLanguage && (
              <Chip label={profile.nativeLanguage} tone="neutral" small />
            )}
          </div>
        </div>

        {!isOwn && (
          <div className={styles.actions}>
            <ConnectButton profileId={profile._id} />
            <Button
              secondary
              small
              onClick={() => onMessageClick?.(profile._id)}
            >
              Message
            </Button>
          </div>
        )}
      </div>

      {profile.bio && (
        <Text preset="body-base" clamp={3} className={styles.bio}>
          {profile.bio}
        </Text>
      )}

      <div className={styles.socialRow}>
        <button
          type="button"
          className={styles.socialLink}
          onClick={() => setFollowerModal("followers")}
        >
          <Text preset="label-lg">
            {profile.followerCount} Followers
          </Text>
        </button>
        <button
          type="button"
          className={styles.socialLink}
          onClick={() => setFollowerModal("following")}
        >
          <Text preset="label-lg">
            {profile.followingCount} Following
          </Text>
        </button>
      </div>

      <FollowerListModal
        profileId={profile._id}
        mode={followerModal}
        items={followerModal === "followers" ? followers : following}
        onClose={() => setFollowerModal(null)}
      />
    </div>
  );
}
