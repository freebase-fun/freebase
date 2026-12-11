import {
  DataTable,
  type DataColumn,
  type DataTableDisplayMode,
} from '@ds/components/displays/DataTable';
import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { DropZone } from '@ds/components/primitives/DropZone';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Text } from '@ds/components/primitives/Text';
import { ModuleWorkspace } from '@ds/components/widgets/ModuleWorkspace';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  type DragEvent,
  type RefObject,
  useCallback,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  deleteFile,
  fetchFileContentBlob,
  updateFileMetadata,
  uploadFile,
} from '../../api/files';
import { queryKeys } from '../../api/query-keys';
import type { SystemFileRecord } from '../../api/types';
import { useNotificationsStore } from '../../state/notifications-store';
import {
  FileThumbnail,
  formatHumanBytes,
  getFileExtension,
} from '../displays/FileQuickPreview';
import styles from './FilesWorkspaceWidget.module.css';

export type FilesViewMode = 'grid' | 'list';

export interface FilesWorkspaceWidgetProps {
  files: SystemFileRecord[];
  totalFilesCount: number;
  categoryLabel: string;
  activeFileId?: string;
  isLoading: boolean;
  viewMode: FilesViewMode;
  fileInputRef?: RefObject<HTMLInputElement | null>;
  onClearFilters: () => void;
  hasActiveFilters: boolean;
  onSelectFile: (fileId: string) => void;
  onOpenPreview: (fileId: string) => void;
  onDeletedFile: (deletedId: string) => void;
}

function getDisplayName(file: SystemFileRecord): string {
  return file.title && file.title.trim().length > 0 ? file.title : file.original_filename;
}

function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  });
}

export function FilesWorkspaceWidget({
  files,
  totalFilesCount,
  categoryLabel,
  activeFileId,
  isLoading,
  viewMode,
  fileInputRef: externalFileInputRef,
  onClearFilters,
  hasActiveFilters,
  onSelectFile,
  onOpenPreview,
  onDeletedFile,
}: FilesWorkspaceWidgetProps) {
  const queryClient = useQueryClient();
  const internalFileInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = externalFileInputRef ?? internalFileInputRef;
  const dragDepthRef = useRef(0);

  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SystemFileRecord | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [displayMode, setDisplayMode] = useState<DataTableDisplayMode>('styled');

  const uploadMutation = useMutation({
    mutationFn: async (incomingFiles: File[]) => {
      const uploaded: SystemFileRecord[] = [];
      for (const item of incomingFiles) {
        uploaded.push(await uploadFile({ file: item }));
      }
      return uploaded;
    },
    onSuccess: async (uploaded) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.files() });
      const latest = uploaded.at(-1);
      if (latest) {
        onSelectFile(latest.id);
      }
      useNotificationsStore.getState().pushNotification({
        id: 'files-upload',
        variant: 'info',
        message:
          uploaded.length === 1 && latest
            ? `Uploaded ${latest.original_filename}.`
            : `Uploaded ${uploaded.length} files.`,
      });
    },
    onError: (err: unknown) => {
      useNotificationsStore.getState().pushNotification({
        id: 'files-upload',
        variant: 'warning',
        message:
          err instanceof Error ? `Upload failed: ${err.message}` : 'File upload failed.',
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (target: SystemFileRecord) => deleteFile(target.id),
    onSuccess: async (_data, target) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.files() });
      onDeletedFile(target.id);
      setDeleteTarget(null);
      useNotificationsStore.getState().pushNotification({
        id: 'file-delete',
        variant: 'info',
        message: `Deleted ${target.original_filename}.`,
      });
    },
    onError: (err: unknown) => {
      useNotificationsStore.getState().pushNotification({
        id: 'file-delete',
        variant: 'warning',
        message:
          err instanceof Error
            ? `Failed to delete file: ${err.message}`
            : 'Failed to delete file.',
      });
    },
  });

  const handleDownload = useCallback(async (file: SystemFileRecord) => {
    try {
      const blob = await fetchFileContentBlob(file.id, true);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.original_filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err: unknown) {
      useNotificationsStore.getState().pushNotification({
        id: 'file-download-error',
        variant: 'warning',
        message:
          err instanceof Error ? `Download failed: ${err.message}` : 'Download failed.',
      });
    }
  }, []);

  const sortedFiles = files;

  const tableColumns = useMemo<DataColumn<SystemFileRecord>[]>(
    () => [
      {
        key: 'preview',
        label: 'Preview',
        width: '56px',
        renderStyled: (file) => <FileThumbnail file={file} size="sm" fit="cover" />,
        renderRaw: (file) => <span className={styles.tdMono}>{file.id.slice(0, 8)}</span>,
      },
      {
        key: 'title',
        label: 'Title',
        meta: 'text',
        cellClassName: styles.tdName,
        editable: true,
        onCommitEdit: async (file, nextRaw) => {
          await updateFileMetadata(file.id, { title: nextRaw.trim() || null });
          await queryClient.invalidateQueries({ queryKey: queryKeys.files() });
        },
        renderStyled: (file) =>
          file.title && file.title.trim().length > 0 ? (
            <span className={styles.rowTitle} title={file.title}>
              {file.title}
            </span>
          ) : (
            <span className={styles.tdMuted}>—</span>
          ),
      },
      {
        key: 'original_filename',
        label: 'Filename',
        meta: 'text',
        cellClassName: styles.tdName,
        renderStyled: (file) => (
          <span className={styles.rowTitle} title={file.original_filename}>
            {file.original_filename}
          </span>
        ),
      },
      {
        key: 'mime_type',
        label: 'MIME',
        meta: 'text',
        cellClassName: styles.tdMono,
        renderStyled: (file) => file.mime_type,
      },
      {
        key: 'size_bytes',
        label: 'Size',
        meta: 'int8',
        cellClassName: styles.tdMuted,
        renderStyled: (file) => formatHumanBytes(file.size_bytes),
      },
      {
        key: 'storage',
        label: 'Storage',
        meta: 'text',
        renderStyled: (file) => (
          <Chip
            label={file.storage === 'local' ? 'LOCAL' : 'S3'}
            tone={file.storage === 'local' ? 'info' : 'neutral'}
            small
            outlined
          />
        ),
      },
      {
        key: 'created_at',
        label: 'Created',
        meta: 'timestamptz',
        cellClassName: styles.tdMuted,
        renderStyled: (file) => formatShortDate(file.created_at),
      },
    ],
    [queryClient],
  );

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) {
      return;
    }
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) {
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('Files')) {
      return;
    }
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length > 0 && !uploadMutation.isPending) {
      uploadMutation.mutate(dropped);
    }
  };

  const handleBulkDownload = async () => {
    const selectedFiles = sortedFiles.filter((f) => selectedIds.has(f.id));
    for (const file of selectedFiles) {
      await handleDownload(file);
    }
  };

  const handleBulkDelete = async () => {
    const targets = sortedFiles.filter((f) => selectedIds.has(f.id));
    await Promise.all(targets.map((file) => deleteFile(file.id)));
    for (const file of targets) {
      onDeletedFile(file.id);
    }
    setSelectedIds(new Set());
    await queryClient.invalidateQueries({ queryKey: queryKeys.files() });
  };

  const isBleedTable =
    !isLoading && totalFilesCount > 0 && sortedFiles.length > 0 && viewMode === 'list';

  const selectedFiles = sortedFiles.filter((f) => selectedIds.has(f.id));
  const singleSelectedFile = selectedFiles.length === 1 ? selectedFiles[0] : undefined;

  const headerActions = (
    <>
      <IconButton
        icon="code"
        size="sm"
        variant={displayMode === 'raw' ? 'default' : 'ghost'}
        label={displayMode === 'raw' ? 'Show styled cells' : 'Show raw values'}
        disabled={viewMode !== 'list'}
        onClick={() => setDisplayMode((m) => (m === 'raw' ? 'styled' : 'raw'))}
      />
      <IconButton
        icon="eye"
        size="sm"
        variant="ghost"
        label={
          singleSelectedFile
            ? `Preview ${getDisplayName(singleSelectedFile)}`
            : 'Select a file to preview'
        }
        disabled={!singleSelectedFile}
        onClick={() => {
          if (singleSelectedFile) onOpenPreview(singleSelectedFile.id);
        }}
      />
      <IconButton
        icon="download"
        size="sm"
        variant="ghost"
        label={
          selectedFiles.length > 0
            ? `Download ${selectedFiles.length} selected ${selectedFiles.length === 1 ? 'file' : 'files'}`
            : 'Select files to download'
        }
        disabled={selectedFiles.length === 0}
        onClick={() => {
          void handleBulkDownload();
        }}
      />
      <IconButton
        icon="pencil"
        size="sm"
        variant="ghost"
        label={
          singleSelectedFile
            ? `Edit ${getDisplayName(singleSelectedFile)}`
            : 'Select a file to edit'
        }
        disabled={!singleSelectedFile}
        onClick={() => {
          if (singleSelectedFile) onSelectFile(singleSelectedFile.id);
        }}
      />
      <IconButton
        icon="trash-2"
        size="sm"
        variant="ghost"
        label={
          selectedFiles.length > 0
            ? `Delete ${selectedFiles.length} selected ${selectedFiles.length === 1 ? 'file' : 'files'}`
            : 'Select files to delete'
        }
        disabled={selectedFiles.length === 0}
        onClick={() => setBulkDeleteOpen(true)}
      />
    </>
  );

  return (
    <div
      className={styles.workspace}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className={styles.hiddenFileInput}
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          if (picked.length > 0) {
            uploadMutation.mutate(picked);
          }
          e.target.value = '';
        }}
      />

      <ModuleWorkspace
        layout={isBleedTable ? 'bleed' : 'padded'}
        title={categoryLabel}
        count={`${sortedFiles.length} ${sortedFiles.length === 1 ? 'file' : 'files'}`}
        actions={headerActions}
      >
        {isLoading ? (
          <div className={styles.emptyState}>
            <Icon name="loader" size={22} color="var(--fg-muted)" />
            <Text preset="body-sm" color="muted">
              Loading files…
            </Text>
          </div>
        ) : totalFilesCount === 0 ? (
          <div className={styles.emptyDropWrap}>
            <DropZone
              multiple
              disabled={uploadMutation.isPending}
              label={
                uploadMutation.isPending
                  ? 'Adding to storage…'
                  : 'Drop files here or click to add'
              }
              hint="Images, audio, video, PDFs, or any document"
              onFiles={(selected) => {
                uploadMutation.mutate(selected);
              }}
            />
          </div>
        ) : sortedFiles.length === 0 ? (
          <div className={styles.emptyState}>
            <span className={styles.emptyIconCircle} aria-hidden>
              <Icon name="folder-open" size={22} color="var(--fg-muted)" />
            </span>
            <Text preset="label-base">No files match the current filter</Text>
            <Text preset="body-sm" color="muted">
              Try a different search term or switch categories.
            </Text>
            {hasActiveFilters ? (
              <Button type="button" outlined small onClick={onClearFilters}>
                Clear filters
              </Button>
            ) : null}
          </div>
        ) : viewMode === 'grid' ? (
          <div className={styles.grid}>
            {sortedFiles.map((file) => {
              const isSelected = file.id === activeFileId;
              const displayName = getDisplayName(file);
              const extension = getFileExtension(file.original_filename, file.mime_type);

              return (
                <div
                  key={file.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  className={isSelected ? styles.gridCardSelected : styles.gridCard}
                  onClick={() => onSelectFile(file.id)}
                  onDoubleClick={() => onOpenPreview(file.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectFile(file.id);
                    }
                  }}
                >
                  <div className={styles.cardThumbBox}>
                    <FileThumbnail file={file} size="md" fit="cover" />
                    <div
                      className={styles.cardQuickActions}
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className={styles.quickActionBtn}
                        aria-label={`Preview ${displayName}`}
                        title="Preview"
                        onClick={() => onOpenPreview(file.id)}
                      >
                        <Icon name="eye" size={13} />
                      </button>
                      <button
                        type="button"
                        className={styles.quickActionBtn}
                        aria-label={`Download ${displayName}`}
                        title="Download"
                        onClick={() => {
                          void handleDownload(file);
                        }}
                      >
                        <Icon name="download" size={13} />
                      </button>
                      <button
                        type="button"
                        className={styles.quickActionBtn}
                        aria-label={`Delete ${displayName}`}
                        title="Delete"
                        onClick={() => setDeleteTarget(file)}
                      >
                        <Icon name="trash-2" size={13} />
                      </button>
                    </div>
                  </div>

                  <div className={styles.cardBody}>
                    <span className={styles.cardTitle} title={displayName}>
                      {displayName}
                    </span>
                    <span className={styles.cardSubtitle}>
                      {formatHumanBytes(file.size_bytes)} · {extension} ·{' '}
                      {formatShortDate(file.created_at)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <DataTable<SystemFileRecord>
            displayMode={displayMode}
            selectable
            selectedKeys={selectedIds}
            onSelectChange={setSelectedIds}
            columns={tableColumns}
            rows={sortedFiles}
            rowKey={(file) => file.id}
            activeRowKey={activeFileId}
            onRowClick={(file) => onSelectFile(file.id)}
            onRowDoubleClick={(file) => onOpenPreview(file.id)}
          />
        )}
      </ModuleWorkspace>

      {isDraggingFiles ? (
        <div className={styles.dragOverlay} aria-live="polite">
          <div className={styles.dragOverlayCard}>
            <span className={styles.dragOverlayIcon} aria-hidden>
              <Icon name="upload-cloud" size={28} />
            </span>
            <Text preset="heading-lg">Drop files to add</Text>
            <Text preset="body-sm" color="muted">
              Release to add to Freebase storage
            </Text>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
          }
        }}
        title="Delete file?"
        description={
          deleteTarget
            ? `Permanently delete "${deleteTarget.original_filename}" from ${deleteTarget.storage === 'local' ? 'local ./storage' : 'S3'} and system_files? This cannot be undone.`
            : ''
        }
        confirmLabel="Delete file"
        variant="destructive"
        onConfirm={async () => {
          if (deleteTarget) {
            await deleteMutation.mutateAsync(deleteTarget);
          }
        }}
      />

      <ConfirmDialog
        open={bulkDeleteOpen}
        onOpenChange={setBulkDeleteOpen}
        title={`Delete ${selectedIds.size} selected ${selectedIds.size === 1 ? 'file' : 'files'}?`}
        description="Permanently delete the selected files from storage and system_files? This cannot be undone."
        confirmLabel={`Delete ${selectedIds.size} ${selectedIds.size === 1 ? 'file' : 'files'}`}
        variant="destructive"
        onConfirm={handleBulkDelete}
      />
    </div>
  );
}
