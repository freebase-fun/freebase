import { useState, useRef, useEffect, useCallback } from "react";
import { DropZone } from "../primitives/DropZone";
import { Icon } from "../primitives/Icon";
import { SafeImage } from "../primitives/SafeImage";
import styles from "./MediaLibraryView.module.css";

export interface MediaFolderItem {
  _id: string;
  name: string;
  parentId?: string;
}

export interface MediaAssetItem {
  _id: string;
  name: string;
  mimeType: string;
  size: number;
  url?: string;
  alt?: string;
  usageCount?: number;
}

export interface MediaLibraryViewProps {
  folders?: MediaFolderItem[];
  assets?: MediaAssetItem[];
  initialShowNewFolder?: boolean;
  onCreateFolder?: (name: string, parentId?: string) => void;
  onDeleteFolder?: (id: string) => void;
  onRemoveAsset?: (id: string) => void;
  onUploadFiles?: (files: File[]) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function mimeTypeIconName(mimeType: string): string {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "film";
  if (mimeType.startsWith("audio/")) return "headphones";
  return "file-text";
}

const DEFAULT_FOLDERS: MediaFolderItem[] = [
  { _id: "f1", name: "Course Covers" },
  { _id: "f2", name: "Audio Clips" },
];

const DEFAULT_ASSETS: MediaAssetItem[] = [
  {
    _id: "m1",
    name: "madrid-walk-cover.jpg",
    mimeType: "image/jpeg",
    size: 420_000,
    usageCount: 2,
  },
  {
    _id: "m2",
    name: "cafe-dialogue.mp3",
    mimeType: "audio/mpeg",
    size: 1_850_000,
    usageCount: 1,
  },
];

export function MediaLibraryView({
  folders = DEFAULT_FOLDERS,
  assets = DEFAULT_ASSETS,
  initialShowNewFolder = false,
  onCreateFolder,
  onDeleteFolder,
  onRemoveAsset,
  onUploadFiles,
}: MediaLibraryViewProps) {
  const [currentFolder, setCurrentFolder] = useState<string | undefined>(undefined);
  const [newFolderName, setNewFolderName] = useState("");
  const [showNewFolder, setShowNewFolder] = useState(initialShowNewFolder);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [showUploader, setShowUploader] = useState(false);
  const dragCounter = useRef(0);
  const menuRef = useRef<HTMLDivElement>(null);

  const handleCreateFolder = () => {
    if (!newFolderName.trim()) return;
    onCreateFolder?.(newFolderName.trim(), currentFolder);
    setNewFolderName("");
    setShowNewFolder(false);
  };

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current++;
    if (e.dataTransfer.types.includes("Files")) setDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current--;
    if (dragCounter.current === 0) setDragging(false);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current = 0;
    setDragging(false);
    if (e.dataTransfer.files.length > 0) {
      setShowUploader(true);
    }
  }, []);

  return (
    <div
      className={styles.page}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {dragging && (
        <div className={styles.dropOverlay}>
          <div className={styles.dropOverlayInner}>
            <Icon name="upload" size={40} />
            <p className={styles.dropOverlayText}>Drop files to upload</p>
          </div>
        </div>
      )}

      {showUploader && (
        <div className={styles.uploaderWrap}>
          <DropZone
            onFiles={(files) => {
              onUploadFiles?.(files);
              setShowUploader(false);
            }}
          />
        </div>
      )}

      {showNewFolder && (
        <div className={styles.newFolderBar}>
          <Icon name="folder-open" size={20} color="var(--fg-subdued)" />
          <input
            autoFocus
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreateFolder();
              if (e.key === "Escape") setShowNewFolder(false);
            }}
            placeholder="Folder name"
            className={styles.newFolderInput}
          />
          <button
            type="button"
            onClick={handleCreateFolder}
            className={styles.newFolderCreate}
          >
            Create
          </button>
          <button
            type="button"
            onClick={() => setShowNewFolder(false)}
            className={styles.newFolderCancel}
          >
            Cancel
          </button>
        </div>
      )}

      {currentFolder && (
        <button
          type="button"
          onClick={() => setCurrentFolder(undefined)}
          className={styles.backBtn}
        >
          <Icon name="chevron-left" size={14} />
          Back to root
        </button>
      )}

      {folders.length > 0 && (
        <div className={styles.folderGrid}>
          {folders.map((folder) => (
            <div
              key={folder._id}
              onClick={() => setCurrentFolder(folder._id)}
              className={styles.folderCard}
            >
              <Icon name="folder-open" size={24} color="var(--semantic-warning)" />
              <span className={styles.folderName}>{folder.name}</span>
              <div
                className={styles.dropdown}
                ref={openMenu === folder._id ? menuRef : undefined}
              >
                <button
                  type="button"
                  className={styles.folderMore}
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenMenu((v) => (v === folder._id ? null : folder._id));
                  }}
                >
                  <Icon name="sliders" size={14} />
                </button>
                {openMenu === folder._id && (
                  <div className={styles.dropdownPanel}>
                    <button
                      type="button"
                      className={styles.dropdownItemDanger}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteFolder?.(folder._id);
                        setOpenMenu(null);
                      }}
                    >
                      <Icon name="trash-2" size={16} />
                      Delete
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className={styles.assetGrid}>
        {assets.map((asset) => (
          <div key={asset._id} className={styles.assetCard}>
            <div className={styles.assetPreview}>
              <SafeImage
                src={asset.mimeType.startsWith("image/") ? asset.url : undefined}
                alt={asset.alt ?? asset.name}
                fallback={
                  <div className={styles.assetTypeIcon}>
                    <Icon name={mimeTypeIconName(asset.mimeType)} size={32} />
                  </div>
                }
              />
            </div>
            <div className={styles.assetInfo}>
              <p className={styles.assetName}>{asset.name}</p>
              <p className={styles.assetSize}>
                {formatBytes(asset.size)}
                {(asset.usageCount ?? 0) > 0 && ` · ${asset.usageCount} uses`}
              </p>
            </div>
            <div className={styles.assetOverlay}>
              <button
                type="button"
                onClick={() => onRemoveAsset?.(asset._id)}
                className={styles.assetDeleteBtn}
              >
                <Icon name="trash-2" size={14} />
              </button>
            </div>
          </div>
        ))}
      </div>

      {assets.length === 0 && folders.length === 0 && !showUploader && (
        <div className={styles.empty}>
          <div className={styles.emptyIcon}>
            <Icon name="image" size={48} />
          </div>
          <p className={styles.emptyTitle}>No media assets</p>
          <p className={styles.emptyHint}>Drop files anywhere to upload</p>
        </div>
      )}
    </div>
  );
}
