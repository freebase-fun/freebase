import { useState } from "react";
import { DetailsWidget } from "./DetailsWidget";
import { ListRow } from "../primitives/ListRow";
import { Icon } from "../primitives/Icon";
import { Input } from "../primitives/Input";
import { Chip } from "../primitives/Chip";
import styles from "./StudioDetails.module.css";

export interface StudioVersionItem {
  _id: string;
  label: string;
  createdAt: number;
  isCurrent?: boolean;
}

export interface StudioDetailsProps {
  title?: string;
  type?: string;
  slug?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  youtubeUrl?: string;
  versions?: StudioVersionItem[];
  onChange?: (patch: {
    summary?: string;
    description?: string;
    tags?: string[];
    youtubeUrl?: string;
  }) => void;
}

export function StudioDetails({
  title = "The Science of Spaced Repetition",
  type = "article",
  slug = "spaced-repetition-in-context",
  summary: summaryProp = "How stories anchor new vocabulary.",
  description: descProp = "A deep dive into contextual language acquisition.",
  tags: tagsProp = ["B2", "Reading"],
  youtubeUrl: ytProp = "",
  versions = [
    { _id: "v2", label: "v2", createdAt: Date.now() - 3_600_000, isCurrent: true },
    { _id: "v1", label: "v1", createdAt: Date.now() - 86_400_000 },
  ],
  onChange,
}: StudioDetailsProps) {
  const [summary, setSummary] = useState(summaryProp);
  const [description, setDescription] = useState(descProp);
  const [tagInput, setTagInput] = useState("");
  const [tags, setTags] = useState<string[]>(tagsProp);
  const [youtubeUrl, setYoutubeUrl] = useState(ytProp);
  const [versionsOpen, setVersionsOpen] = useState(false);

  const isVideo = type === "video" || type === "audio";

  const handleAddTag = () => {
    const tag = tagInput.trim();
    if (!tag || tags.includes(tag)) return;
    const next = [...tags, tag];
    setTags(next);
    setTagInput("");
    onChange?.({ tags: next });
  };

  const handleRemoveTag = (tag: string) => {
    const next = tags.filter((existing) => existing !== tag);
    setTags(next);
    onChange?.({ tags: next });
  };

  return (
    <DetailsWidget title={title || "Untitled"} tags={tags}>
      <ListRow
        leading={<Icon name={isVideo ? "film" : "file-text"} size={16} />}
        title={type.charAt(0).toUpperCase() + type.slice(1)}
      />

      {versions && versions.length > 0 && (
        <div className={styles.field}>
          <button
            type="button"
            className={styles.versionToggle}
            onClick={() => setVersionsOpen((v) => !v)}
          >
            <Icon name={versionsOpen ? "chevron-down" : "chevron-right"} size={14} />
            <Icon name="git-commit" size={14} />
            <span>Versions</span>
            <span className={styles.versionCount}>{versions.length}</span>
          </button>
          {versionsOpen && (
            <ul className={styles.versionList}>
              {versions.map((v) => (
                <li
                  key={v._id}
                  className={v.isCurrent ? styles.versionItemCurrent : styles.versionItem}
                >
                  <span className={styles.versionLabel}>{v.label}</span>
                  <span className={styles.versionDate}>
                    {new Date(v.createdAt).toLocaleDateString(undefined, {
                      month: "short",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                  {v.isCurrent && (
                    <Chip label="Current" tone="neutral" small />
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {isVideo && (
        <div className={styles.field}>
          <label className={styles.label}>
            <Icon name="film" size={14} />
            YouTube URL
          </label>
          <Input
            value={youtubeUrl}
            onChange={(e) => {
              setYoutubeUrl(e.target.value);
              onChange?.({ youtubeUrl: e.target.value });
            }}
            placeholder="https://www.youtube.com/watch?v=..."
          />
        </div>
      )}

      {slug && (
        <ListRow
          leading={<Icon name="link" size={16} />}
          title={slug}
          subtitle="Slug"
        />
      )}

      <div className={styles.field}>
        <label className={styles.label}>
          <Icon name="align-left" size={14} />
          Summary
        </label>
        <textarea
          className={styles.textarea}
          value={summary}
          onChange={(e) => {
            setSummary(e.target.value);
            onChange?.({ summary: e.target.value });
          }}
          placeholder="Short summary..."
          rows={2}
        />
      </div>

      <div className={styles.field}>
        <label className={styles.label}>
          <Icon name="align-left" size={14} />
          Description
        </label>
        <textarea
          className={styles.textarea}
          value={description}
          onChange={(e) => {
            setDescription(e.target.value);
            onChange?.({ description: e.target.value });
          }}
          placeholder="Detailed description..."
          rows={4}
        />
      </div>

      <div className={styles.field}>
        <label className={styles.label}>
          <Icon name="hash" size={14} />
          Tags
        </label>
        {tags.length > 0 && (
          <div className={styles.tagList}>
            {tags.map((tag) => (
              <Chip
                key={tag}
                label={tag}
                tone="neutral"
                small
                onClose={() => handleRemoveTag(tag)}
              />
            ))}
          </div>
        )}
        <Input
          value={tagInput}
          onChange={(e) => setTagInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              handleAddTag();
            }
          }}
          placeholder="Add a tag..."
        />
      </div>
    </DetailsWidget>
  );
}
