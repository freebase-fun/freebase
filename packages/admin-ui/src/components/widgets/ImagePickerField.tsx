import { Button } from '@ds/components/primitives/Button';
import { Dialog } from '@ds/components/primitives/Dialog';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { ImagePlaceholder } from '@ds/components/primitives/ImagePlaceholder';
import { Input } from '@ds/components/primitives/Input';
import { Text } from '@ds/components/primitives/Text';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState, type DragEvent } from 'react';
import { listFiles, uploadFile } from '../../api/files';
import { queryKeys } from '../../api/query-keys';
import type { SystemFileRecord } from '../../api/types';
import {
  FileThumbnail,
  formatHumanBytes,
  isRasterImageMime,
} from '../displays/FileQuickPreview';
import styles from './ImagePickerField.module.css';

export interface ImagePickerFieldProps {
  /** Currently linked `system_files.id`, or null if none. */
  value: string | null;
  onChange: (fileId: string | null) => void;
  readOnly?: boolean;
  disabled?: boolean;
  /** Optional default title prefix when uploading a brand-new image. */
  uploadTitlePrefix?: string;
}

function getFileLabel(file: SystemFileRecord): string {
  return file.title && file.title.trim().length > 0
    ? file.title.trim()
    : file.original_filename;
}

export function ImagePickerField({
  value,
  onChange,
  readOnly = false,
  disabled = false,
  uploadTitlePrefix,
}: ImagePickerFieldProps) {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const filesQuery = useQuery({
    queryKey: queryKeys.files(),
    queryFn: () => listFiles({ limit: 200 }),
    enabled: pickerOpen || Boolean(value),
    staleTime: 30_000,
  });

  const imageFiles = useMemo(
    () => (filesQuery.data?.data ?? []).filter((f) => isRasterImageMime(f.mime_type)),
    [filesQuery.data],
  );

  const selectedFile = useMemo(
    () => (value ? (filesQuery.data?.data ?? []).find((f) => f.id === value) ?? null : null),
    [filesQuery.data, value],
  );

  const filteredImages = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) {
      return imageFiles;
    }
    return imageFiles.filter((f) => {
      const title = (f.title ?? '').toLowerCase();
      const name = f.original_filename.toLowerCase();
      return title.includes(q) || name.includes(q);
    });
  }, [imageFiles, search]);

  const handleUploadNew = async (file: File) => {
    if (uploading || disabled) {
      return;
    }
    setUploading(true);
    setUploadError(null);
    try {
      const created = await uploadFile({
        file,
        title: uploadTitlePrefix || undefined,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.files() });
      onChange(created.id);
      setPickerOpen(false);
      setSearch('');
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to upload image.');
    } finally {
      setUploading(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (readOnly || disabled || uploading) {
      return;
    }
    const dropped = Array.from(e.dataTransfer.files).find((f) =>
      f.type.startsWith('image/'),
    );
    if (dropped) {
      void handleUploadNew(dropped);
    }
  };

  const canInteract = !readOnly && !disabled && !uploading;

  return (
    <>
      <div
        className={[
          styles.frame,
          canInteract && !value && styles.frameEmptyEditable,
          dragActive && styles.frameDragActive,
        ]
          .filter(Boolean)
          .join(' ')}
        onDragOver={(e) => {
          if (!canInteract) {
            return;
          }
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={handleDrop}
        onClick={() => {
          if (canInteract && !value) {
            setUploadError(null);
            setPickerOpen(true);
          }
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
          className={styles.hiddenInput}
          onChange={(e) => {
            const picked = e.target.files?.[0];
            if (picked) {
              void handleUploadNew(picked);
            }
            e.target.value = '';
          }}
        />

        {value ? (
          <div className={styles.populatedWrap}>
            <div className={styles.previewStage}>
              {selectedFile ? (
                <FileThumbnail file={selectedFile} size="md" fit="contain" />
              ) : (
                <ImagePlaceholder size="fill" shape="tile" borderless />
              )}

              <div className={styles.overlayActions}>
                <IconButton
                  icon="plus"
                  size="sm"
                  variant="ghost"
                  disabled={readOnly || disabled || uploading}
                  label="Change image"
                  onClick={() => {
                    setUploadError(null);
                    setPickerOpen(true);
                  }}
                />
                <IconButton
                  icon="x"
                  size="sm"
                  variant="ghost"
                  disabled={readOnly || disabled || uploading}
                  label="Remove image"
                  onClick={() => onChange(null)}
                />
              </div>
            </div>

            <div className={styles.captionBar}>
              <span className={styles.fileName}>
                {selectedFile ? getFileLabel(selectedFile) : value.slice(0, 8)}
              </span>
              {selectedFile ? (
                <span className={styles.fileMeta}>
                  {formatHumanBytes(selectedFile.size_bytes)}
                </span>
              ) : null}
            </div>
          </div>
        ) : readOnly ? (
          <ImagePlaceholder size="fill" shape="tile" borderless label="No image" />
        ) : (
          <div className={styles.emptyStage}>
            <span className={styles.plusCircle} aria-hidden>
              <Icon name={uploading ? 'loader' : 'plus'} size={18} />
            </span>
            <span className={styles.emptyLabel}>
              {uploading ? 'Uploading image…' : 'Drop an image or click + to add'}
            </span>
          </div>
        )}
      </div>

      {uploadError && !pickerOpen ? (
        <span className={styles.errorText} role="alert">
          {uploadError}
        </span>
      ) : null}

      <Dialog
        open={pickerOpen}
        onOpenChange={(open) => {
          if (!uploading) {
            setPickerOpen(open);
            if (!open) {
              setSearch('');
              setUploadError(null);
            }
          }
        }}
        title="Select or upload image"
        maxWidth="580px"
        portal
      >
        <div
          className={styles.modalBody}
          onDragOver={(e) => {
            e.preventDefault();
          }}
          onDrop={(e) => {
            e.preventDefault();
            const dropped = Array.from(e.dataTransfer.files).find((f) =>
              f.type.startsWith('image/'),
            );
            if (dropped) {
              void handleUploadNew(dropped);
            }
          }}
        >
          <div className={styles.modalToolbar}>
            <div className={styles.searchWrap}>
              <Input
                small
                value={search}
                placeholder="Search images…"
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Button
              type="button"
              small
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              <span className={styles.btnInline}>
                <Icon name="upload" size={14} />
                <span>{uploading ? 'Uploading…' : 'Upload new'}</span>
              </span>
            </Button>
          </div>

          {uploadError ? (
            <span className={styles.errorText} role="alert">
              {uploadError}
            </span>
          ) : null}

          {filesQuery.isLoading ? (
            <div className={styles.modalEmpty}>
              <Text preset="body-sm" color="muted">
                Loading images…
              </Text>
            </div>
          ) : filteredImages.length === 0 ? (
            <div className={styles.modalEmpty}>
              <Text preset="body-sm" color="muted">
                {search.trim()
                  ? 'No images match your search.'
                  : 'No images uploaded yet — click Upload new or drop one here.'}
              </Text>
            </div>
          ) : (
            <div className={styles.imageGrid}>
              {filteredImages.map((file) => {
                const isSelected = file.id === value;
                const label = getFileLabel(file);
                const selectImage = () => {
                  onChange(file.id);
                  setPickerOpen(false);
                  setSearch('');
                };
                return (
                  <div
                    key={file.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    className={
                      isSelected ? styles.imageCardSelected : styles.imageCard
                    }
                    onClick={selectImage}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectImage();
                      }
                    }}
                  >
                    <div className={styles.imageCardThumb}>
                      <FileThumbnail file={file} size="md" fit="cover" />
                    </div>
                    <span className={styles.imageCardTitle} title={label}>
                      {label}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Dialog>
    </>
  );
}
