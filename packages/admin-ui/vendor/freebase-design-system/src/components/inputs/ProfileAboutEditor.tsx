import { useState } from "react";
import { Select } from "../primitives/Select";
import { Text } from "../primitives/Text";
import styles from "./ProfileAboutEditor.module.css";

const TIMEZONE_OPTIONS = [
  { label: "UTC", value: "UTC" },
  { label: "America/New York", value: "America/New_York" },
  { label: "America/Chicago", value: "America/Chicago" },
  { label: "America/Los Angeles", value: "America/Los_Angeles" },
  { label: "Europe/London", value: "Europe/London" },
  { label: "Europe/Paris", value: "Europe/Paris" },
  { label: "Asia/Tokyo", value: "Asia/Tokyo" },
];

const LANGUAGE_OPTIONS = [
  { label: "English", value: "en" },
  { label: "Spanish", value: "es" },
  { label: "French", value: "fr" },
  { label: "German", value: "de" },
  { label: "Portuguese", value: "pt" },
  { label: "Italian", value: "it" },
  { label: "Japanese", value: "ja" },
  { label: "Korean", value: "ko" },
  { label: "Chinese", value: "zh" },
];

const DISCOVERABILITY_OPTIONS = [
  { label: "Public", value: "public" },
  { label: "Unlisted", value: "unlisted" },
  { label: "Private", value: "private" },
];

const DM_PERMISSION_OPTIONS = [
  { label: "Anyone", value: "anyone" },
  { label: "People I follow", value: "following" },
  { label: "Friends only", value: "friends" },
  { label: "No one", value: "off" },
];

export interface ProfileAboutEditorData {
  nativeLanguage?: string;
  timezone?: string;
  discoverability?: string;
  dmPermission?: string;
}

export interface ProfileAboutEditorProps {
  profile?: ProfileAboutEditorData;
  onChange?: (patch: Partial<ProfileAboutEditorData>) => void;
}

export function ProfileAboutEditor({
  profile = {
    nativeLanguage: "en",
    timezone: "UTC",
    discoverability: "public",
    dmPermission: "anyone",
  },
  onChange,
}: ProfileAboutEditorProps) {
  const [lang, setLang] = useState(profile.nativeLanguage ?? "en");
  const [tz, setTz] = useState(profile.timezone ?? "UTC");
  const [disc, setDisc] = useState(profile.discoverability ?? "public");
  const [dm, setDm] = useState(profile.dmPermission ?? "anyone");

  return (
    <div className={styles.editor}>
      <label className={styles.field}>
        <Text preset="label-sm" color="muted" as="span">
          Native language
        </Text>
        <Select
          value={lang}
          options={LANGUAGE_OPTIONS}
          onChange={(val) => {
            setLang(val);
            onChange?.({ nativeLanguage: val });
          }}
          small
        />
      </label>

      <label className={styles.field}>
        <Text preset="label-sm" color="muted" as="span">
          Timezone
        </Text>
        <Select
          value={tz}
          options={TIMEZONE_OPTIONS}
          onChange={(val) => {
            setTz(val);
            onChange?.({ timezone: val });
          }}
          small
        />
      </label>

      <label className={styles.field}>
        <Text preset="label-sm" color="muted" as="span">
          Discoverability
        </Text>
        <Select
          value={disc}
          options={DISCOVERABILITY_OPTIONS}
          onChange={(val) => {
            setDisc(val);
            onChange?.({ discoverability: val });
          }}
          small
        />
        <Text preset="body-sm" color="subdued" as="span">
          Controls who can find your profile in search and directory listings.
        </Text>
      </label>

      <label className={styles.field}>
        <Text preset="label-sm" color="muted" as="span">
          Direct messages
        </Text>
        <Select
          value={dm}
          options={DM_PERMISSION_OPTIONS}
          onChange={(val) => {
            setDm(val);
            onChange?.({ dmPermission: val });
          }}
          small
        />
        <Text preset="body-sm" color="subdued" as="span">
          Choose who can start direct conversations with you.
        </Text>
      </label>
    </div>
  );
}
