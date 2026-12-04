import { Avatar } from "../primitives/Avatar";
import { SafeImage } from "../primitives/SafeImage";
import { Text } from "../primitives/Text";
import { Chip } from "../primitives/Chip";
import styles from "./ProfileCarouselCard.module.css";

export interface ProfileCardData {
  _id: string;
  name?: string;
  username?: string;
  avatarUrl?: string;
  bio?: string;
  cefrLevel?: string;
  publishedCount: number;
}

export interface ProfileCarouselCardProps {
  profile?: ProfileCardData;
  href?: string;
  onClick?: (profile: ProfileCardData) => void;
}

const DEFAULT_PROFILE: ProfileCardData = {
  _id: "profile-1",
  name: "Elena Rostova",
  username: "elena",
  bio: "Polyglot & language coach sharing everyday stories.",
  cefrLevel: "C1",
  publishedCount: 12,
};

export function ProfileCarouselCard({
  profile = DEFAULT_PROFILE,
  href: hrefProp,
  onClick,
}: ProfileCarouselCardProps) {
  const href =
    hrefProp ??
    (profile.username ? `/users/${profile.username}` : `/users/${profile._id}`);

  return (
    <a
      href={href}
      className={styles.card}
      onClick={(e) => {
        if (onClick) {
          e.preventDefault();
          onClick(profile);
        }
      }}
    >
      <Avatar size="lg" shape="round">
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
      <Text preset="label-lg" clamp={1}>
        {profile.name ?? "Unknown"}
      </Text>
      {profile.username && (
        <Text preset="caption" color="muted" clamp={1}>
          @{profile.username}
        </Text>
      )}
      <div className={styles.badges}>
        {profile.cefrLevel && (
          <Chip label={profile.cefrLevel} tone="info" small />
        )}
        {profile.publishedCount > 0 && (
          <Chip
            label={`${profile.publishedCount} published`}
            tone="neutral"
            small
          />
        )}
      </div>
      {profile.bio && (
        <Text preset="body-sm" color="muted" clamp={2} className={styles.bio}>
          {profile.bio}
        </Text>
      )}
    </a>
  );
}
