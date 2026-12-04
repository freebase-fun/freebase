import { useState, useRef } from "react";
import { Input } from "../primitives/Input";
import { Textarea } from "../primitives/Textarea";
import { Select } from "../primitives/Select";
import { Text } from "../primitives/Text";
import { AvatarEditor } from "./AvatarEditor";
import styles from "./ProfileHeaderEditor.module.css";

const BIO_MAX = 300;

const CEFR_OPTIONS = [
  { label: "A1", value: "A1" },
  { label: "A2", value: "A2" },
  { label: "B1", value: "B1" },
  { label: "B2", value: "B2" },
  { label: "C1", value: "C1" },
  { label: "C2", value: "C2" },
];

export interface ProfileHeaderEditorData {
  _id?: string;
  name?: string;
  username?: string;
  avatarUrl?: string;
  bio?: string;
  cefrLevel?: string;
}

export interface ProfileHeaderEditorProps {
  profile?: ProfileHeaderEditorData;
  hideHumanFields?: boolean;
  usernameCheck?: { available: boolean; reason?: string } | null;
  onChange?: (patch: Partial<ProfileHeaderEditorData>) => void;
}

const DEFAULT_PROFILE_DATA: ProfileHeaderEditorData = {
  _id: "profile-1",
  name: "Elena Rostova",
  username: "elena",
  bio: "Polyglot & language coach sharing everyday stories.",
  cefrLevel: "C1",
};

export function ProfileHeaderEditor({
  profile = DEFAULT_PROFILE_DATA,
  hideHumanFields,
  usernameCheck,
  onChange,
}: ProfileHeaderEditorProps) {
  const firstInputRef = useRef<HTMLInputElement>(null);

  const [name, setName] = useState(profile.name ?? "");
  const [username, setUsername] = useState(profile.username ?? "");
  const [bio, setBio] = useState(profile.bio ?? "");
  const [cefr, setCefr] = useState(profile.cefrLevel ?? "B1");

  return (
    <div className={styles.editor}>
      <AvatarEditor
        fallbackInitial={(name || "?")[0].toUpperCase()}
        avatarUrl={profile.avatarUrl}
      />

      <div className={styles.fields}>
        <label className={styles.field}>
          <Text preset="label-sm" color="muted" as="span">
            Name
          </Text>
          <Input
            ref={firstInputRef}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              onChange?.({ name: e.target.value });
            }}
            placeholder="Name"
          />
        </label>

        <label className={styles.field}>
          <Text preset="label-sm" color="muted" as="span">
            Username
          </Text>
          <Input
            value={username}
            prefix={<span>@</span>}
            onChange={(e) => {
              const val = e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "");
              setUsername(val);
              onChange?.({ username: val });
            }}
            suffix={
              usernameCheck ? (
                <Text
                  preset="caption"
                  color={usernameCheck.available ? "default" : "muted"}
                  aria-live="polite"
                >
                  {usernameCheck.available
                    ? "Available"
                    : usernameCheck.reason ?? "Username taken"}
                </Text>
              ) : null
            }
          />
        </label>

        {!hideHumanFields && (
          <label className={styles.field}>
            <Text preset="label-sm" color="muted" as="span">
              CEFR level
            </Text>
            <Select
              value={cefr}
              options={CEFR_OPTIONS}
              onChange={(val) => {
                setCefr(val);
                onChange?.({ cefrLevel: val });
              }}
              small
            />
          </label>
        )}

        <label className={styles.field}>
          <Text preset="label-sm" color="muted" as="span">
            Bio
          </Text>
          <Textarea
            value={bio}
            maxLength={BIO_MAX}
            rows={3}
            onChange={(e) => {
              setBio(e.target.value);
              onChange?.({ bio: e.target.value });
            }}
          />
          <Text preset="caption" color="muted" align="end">
            {bio.length} / {BIO_MAX}
          </Text>
        </label>
      </div>
    </div>
  );
}
