import { Icon } from "../primitives/Icon";
import { AudienceSelector, type AudienceVisibility } from "./AudienceSelector";
import styles from "./EditorToolbar.module.css";

export type ViewMode = "edit" | "preview";
export type SaveStatus = "idle" | "saving" | "saved" | "error";
export type PublishMode = "social" | "curriculum";

export interface EditorToolbarProps {
  onBack?: () => void;
  saveStatus?: SaveStatus;
  viewMode?: ViewMode;
  onViewModeChange?: (mode: ViewMode) => void;
  visibility?: AudienceVisibility;
  onVisibilityChange?: (v: AudienceVisibility) => Promise<void> | void;
  disabledAudienceOptions?: AudienceVisibility[];
  canPublish?: boolean;
  onPublish?: () => void;
  isPublishing?: boolean;
  publishMode?: PublishMode;
  onPublishModeChange?: (mode: PublishMode) => void;
  showPublishModeSelector?: boolean;
}

export function EditorToolbar({
  onBack,
  saveStatus = "saved",
  viewMode = "edit",
  onViewModeChange,
  visibility = "public",
  onVisibilityChange,
  disabledAudienceOptions,
  canPublish = true,
  onPublish,
  isPublishing,
  publishMode = "social",
  onPublishModeChange,
  showPublishModeSelector = true,
}: EditorToolbarProps) {
  return (
    <div className={styles.root}>
      <div className={styles.left}>
        <button type="button" className={styles.backBtn} onClick={onBack}>
          <Icon name="arrow-left" size={16} />
        </button>

        <span className={styles.saveIndicator} data-status={saveStatus}>
          {saveStatus === "saving" && "Saving..."}
          {saveStatus === "saved" && "Saved"}
          {saveStatus === "error" && "Save failed"}
        </span>
      </div>

      <div className={styles.right}>
        <div className={styles.segmented}>
          <button
            type="button"
            className={viewMode === "edit" ? styles.segmentActive : styles.segment}
            onClick={() => onViewModeChange?.("edit")}
          >
            Edit
          </button>
          <button
            type="button"
            className={viewMode === "preview" ? styles.segmentActive : styles.segment}
            onClick={() => onViewModeChange?.("preview")}
          >
            Preview
          </button>
        </div>

        <span className={styles.divider} />

        <AudienceSelector
          value={visibility}
          onChange={onVisibilityChange}
          disabledOptions={disabledAudienceOptions}
        />

        <span className={styles.divider} />
        <span className={`${styles.publishAsLabel} ${!showPublishModeSelector ? styles.disabled : ""}`}>
          publish as:
        </span>
        <div className={`${styles.segmented} ${!showPublishModeSelector ? styles.segmentedDisabled : ""}`}>
          <button
            type="button"
            className={publishMode === "social" ? styles.segmentActive : styles.segment}
            onClick={() => onPublishModeChange?.("social")}
            disabled={!showPublishModeSelector}
          >
            social
          </button>
          <button
            type="button"
            className={publishMode === "curriculum" ? styles.segmentActive : styles.segment}
            onClick={() => onPublishModeChange?.("curriculum")}
            disabled={!showPublishModeSelector}
          >
            curriculum
          </button>
        </div>

        <button
          type="button"
          className={canPublish ? styles.republishActive : styles.republish}
          disabled={!canPublish || isPublishing}
          onClick={onPublish}
        >
          {isPublishing ? "Saving..." : "Publish"}
        </button>
      </div>
    </div>
  );
}
