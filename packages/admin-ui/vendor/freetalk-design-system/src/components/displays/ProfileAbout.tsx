import { Text } from "../primitives/Text";
import { List, ListItem } from "../primitives/List";
import { Icon } from "../primitives/Icon";
import styles from "./ProfileAbout.module.css";

export interface ProfileAboutData {
  _id?: string;
  _creationTime?: number;
  name?: string;
  bio?: string;
  nativeLanguage?: string;
  cefrLevel?: string;
  isPublic?: boolean;
}

export interface ProfileAboutProps {
  profile?: ProfileAboutData;
}

const DEFAULT_ABOUT_PROFILE: ProfileAboutData = {
  _id: "profile-1",
  _creationTime: Date.now() - 86_400_000 * 120,
  name: "Elena Rostova",
  bio: "Language learner and educator exploring Spanish, French, and Japanese.",
  nativeLanguage: "English",
  cefrLevel: "B2",
  isPublic: true,
};

export function ProfileAbout({ profile = DEFAULT_ABOUT_PROFILE }: ProfileAboutProps) {
  const joinedDate = new Date(profile._creationTime ?? Date.now()).toLocaleDateString(
    undefined,
    {
      year: "numeric",
      month: "long",
    },
  );

  const hasDetails =
    profile.bio || profile.nativeLanguage || profile.cefrLevel;

  if (!hasDetails) {
    return (
      <div className={styles.empty}>
        <Text preset="body-sm" color="muted">
          No bio or details added yet.
        </Text>
      </div>
    );
  }

  return (
    <div className={styles.about}>
      {profile.bio && <Text preset="body-base">{profile.bio}</Text>}

      <List>
        {profile.nativeLanguage && (
          <ListItem
            icon={<Icon name="globe" size={16} />}
            label="Native language"
            hint={profile.nativeLanguage}
          />
        )}
        {profile.cefrLevel && (
          <ListItem
            icon={<Icon name="award" size={16} />}
            label="CEFR level"
            hint={profile.cefrLevel}
          />
        )}
        <ListItem
          icon={<Icon name="calendar" size={16} />}
          label={`Joined ${joinedDate}`}
        />
      </List>
    </div>
  );
}
