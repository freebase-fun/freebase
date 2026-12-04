import { useState } from "react";
import { EditorToolbar, type ViewMode, type SaveStatus, type PublishMode } from "../inputs/EditorToolbar";
import type { AudienceVisibility } from "../inputs/AudienceSelector";
import { ArticleSurface } from "../displays/ArticleSurface";
import { Prose } from "../displays/Prose";
import { Icon } from "../primitives/Icon";
import { SafeImage } from "../primitives/SafeImage";
import { DropZone } from "../primitives/DropZone";
import { InputBlockEditor } from "../inputs/InputBlockEditor";
import type { PartialBlock } from "@blocknote/core";
import { BlockNoteReadOnly } from "./BlockNoteReadOnly";
import styles from "./ContentEditor.module.css";

const ACCEPTED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

export interface ContentEditorProps {
  documentId?: string;
  initialTitle?: string;
  initialBody?: string;
  initialBlocks?: PartialBlock[];
  coverImageUrl?: string;
  visibility?: AudienceVisibility;
  publishMode?: PublishMode;
  canPublish?: boolean;
  isPublishing?: boolean;
  disabledAudienceOptions?: AudienceVisibility[];
  showPublishModeSelector?: boolean;
  onBack?: () => void;
  onPublish?: () => void;
  onSave?: (data: { title: string; body: string }) => void;
  onCoverFiles?: (files: File[]) => void;
  onRemoveCover?: () => void;
  onVisibilityChange?: (v: AudienceVisibility) => void;
  onPublishModeChange?: (mode: PublishMode) => void;
  /** Document lookup state. */
  status?: "ready" | "loading" | "not-found";
  loadingLabel?: string;
  notFoundLabel?: string;
}

export function ContentEditor({
  initialTitle = "The Science of Spaced Repetition",
  initialBody = "Language acquisition thrives on context.",
  initialBlocks,
  coverImageUrl: coverProp,
  visibility = "public",
  publishMode = "social",
  canPublish = true,
  isPublishing = false,
  disabledAudienceOptions,
  showPublishModeSelector = true,
  onBack,
  onPublish,
  onSave,
  onCoverFiles,
  onRemoveCover,
  onVisibilityChange,
  onPublishModeChange,
  status = "ready",
  loadingLabel = "Loading document…",
  notFoundLabel = "Document not found",
}: ContentEditorProps) {
  const [title, setTitle] = useState(initialTitle);
  const [body, setBody] = useState(initialBody);
  const [blocks, setBlocks] = useState<PartialBlock[] | undefined>(initialBlocks);
  const [coverImageUrl, setCoverImageUrl] = useState<string | undefined>(coverProp);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [viewMode, setViewMode] = useState<ViewMode>("edit");

  const coverSlot =
    viewMode === "edit" ? (
      coverImageUrl ? (
        <div className={styles.heroPreview}>
          <SafeImage src={coverImageUrl} alt="" className={styles.heroImg} />
          <button
            type="button"
            className={styles.heroRemove}
            onClick={() => {
              setCoverImageUrl(undefined);
              onRemoveCover?.();
            }}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      ) : (
        <DropZone
          accept={ACCEPTED_IMAGE_TYPES.join(",")}
          multiple={false}
          onFiles={onCoverFiles}
          label="Drop an image here"
        />
      )
    ) : coverImageUrl ? (
      <SafeImage src={coverImageUrl} alt="" />
    ) : null;

  const titleSlot =
    viewMode === "edit" ? (
      <input
        className={styles.titleInput}
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
          setSaveStatus("saved");
          onSave?.({ title: e.target.value, body });
        }}
        placeholder="Untitled document"
      />
    ) : (
      <h1 className={styles.previewTitle}>{title || "Untitled document"}</h1>
    );

  const bodySlot =
    viewMode === "edit" ? (
      <div style={{ padding: "0 54px" }}>
        <InputBlockEditor
          initialContent={initialBlocks}
          onChange={(nextBlocks) => {
            const text = JSON.stringify(nextBlocks);
            setBlocks(nextBlocks);
            setBody(text);
            setSaveStatus("saved");
            onSave?.({ title, body: text });
          }}
        />
      </div>
    ) : (
      <div style={{ padding: "0 54px" }}>
        {blocks ? <BlockNoteReadOnly content={blocks} /> : <Prose>{body}</Prose>}
      </div>
    );

  if (status === "loading") return <div className={styles.loading}>{loadingLabel}</div>;
  if (status === "not-found") return <div className={styles.loading}>{notFoundLabel}</div>;

  return (
    <div className={styles.root}>
      <EditorToolbar
        onBack={onBack}
        saveStatus={saveStatus}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        visibility={visibility}
        onVisibilityChange={onVisibilityChange}
        disabledAudienceOptions={disabledAudienceOptions}
        canPublish={canPublish}
        onPublish={onPublish}
        isPublishing={isPublishing}
        showPublishModeSelector={showPublishModeSelector}
        publishMode={publishMode}
        onPublishModeChange={onPublishModeChange}
      />

      <div className={styles.editorArea}>
        <ArticleSurface
          cover={coverSlot}
          title={titleSlot}
          body={bodySlot}
        />
      </div>
    </div>
  );
}
