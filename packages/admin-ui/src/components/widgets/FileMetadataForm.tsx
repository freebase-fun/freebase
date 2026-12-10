import { Button } from '@ds/components/primitives/Button';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Divider } from '@ds/components/primitives/Divider';
import { Icon } from '@ds/components/primitives/Icon';
import {
  RecordFormWidget,
  type RecordFieldDef,
} from '@ds/components/widgets/RecordFormWidget';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  deleteFile,
  fetchFileContentBlob,
  getFileContentStreamUrl,
  updateFileMetadata,
} from '../../api/files';
import { queryKeys } from '../../api/query-keys';
import type { SystemFileRecord } from '../../api/types';
import { useNotificationsStore } from '../../state/notifications-store';
import { FileThumbnail, formatHumanBytes } from '../displays/FileQuickPreview';
import styles from './FileMetadataForm.module.css';

export { formatHumanBytes };

export interface FileMetadataFormProps {
  file: SystemFileRecord;
  onOpenPreview?: () => void;
  onDeleted: (deletedId: string) => void;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function formatMetadataJson(metadata: Record<string, unknown>): string {
  return JSON.stringify(metadata, null, 2);
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function FileMetadataForm({
  file,
  onOpenPreview,
  onDeleted,
}: FileMetadataFormProps) {
  const queryClient = useQueryClient();

  const [title, setTitle] = useState<string>(file.title ?? '');
  const [filenameDownload, setFilenameDownload] = useState<string>(
    file.original_filename,
  );
  const [metadataText, setMetadataText] = useState<string>(() =>
    formatMetadataJson(file.metadata),
  );
  const [downloading, setDownloading] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  useEffect(() => {
    setTitle(file.title ?? '');
    setFilenameDownload(file.original_filename);
    setMetadataText(formatMetadataJson(file.metadata));
    setCopiedUrl(false);
  }, [file.id, file.updated_at, file.title, file.original_filename, file.metadata]);

  const saveMutation = useMutation({
    mutationFn: (patch: {
      title: string | null;
      original_filename: string;
      metadata: Record<string, unknown>;
    }) => updateFileMetadata(file.id, patch),
    onSuccess: async (updated) => {
      setTitle(updated.title ?? '');
      setFilenameDownload(updated.original_filename);
      setMetadataText(formatMetadataJson(updated.metadata));
      useNotificationsStore.getState().pushNotification({
        id: 'file-metadata-save',
        variant: 'info',
        message: `Saved metadata for ${updated.original_filename}.`,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.files() });
    },
    onError: (err: unknown) => {
      useNotificationsStore.getState().pushNotification({
        id: 'file-metadata-save',
        variant: 'warning',
        message:
          err instanceof Error
            ? `Unable to save metadata: ${err.message}`
            : 'Unable to save metadata.',
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteFile(file.id),
    onSuccess: async () => {
      useNotificationsStore.getState().pushNotification({
        id: 'file-delete',
        variant: 'info',
        message: `Deleted ${file.original_filename}.`,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.files() });
      onDeleted(file.id);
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

  const contentUrl = getFileContentStreamUrl(file.id);
  const initialMetadataText = formatMetadataJson(file.metadata);
  const isDirty =
    title !== (file.title ?? '') ||
    filenameDownload !== file.original_filename ||
    metadataText !== initialMetadataText;

  const handleReset = () => {
    setTitle(file.title ?? '');
    setFilenameDownload(file.original_filename);
    setMetadataText(formatMetadataJson(file.metadata));
  };

  const handleSave = () => {
    const trimmedFilename = filenameDownload.trim();
    if (trimmedFilename.length === 0) {
      useNotificationsStore.getState().pushNotification({
        id: 'file-metadata-save',
        variant: 'warning',
        message: 'Download filename cannot be empty.',
      });
      return;
    }

    let parsedMetadata: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(metadataText);
      if (!isPlainObject(parsed)) {
        useNotificationsStore.getState().pushNotification({
          id: 'file-metadata-save',
          variant: 'warning',
          message: 'Metadata must be a JSON object (e.g. {"tag": "hero"}).',
        });
        return;
      }
      parsedMetadata = parsed;
    } catch (err: unknown) {
      useNotificationsStore.getState().pushNotification({
        id: 'file-metadata-save',
        variant: 'warning',
        message:
          err instanceof Error
            ? `Invalid metadata JSON: ${err.message}`
            : 'Metadata must be valid JSON.',
      });
      return;
    }

    const normalizedTitle = title.trim().length > 0 ? title.trim() : null;
    saveMutation.mutate({
      title: normalizedTitle,
      original_filename: trimmedFilename,
      metadata: parsedMetadata,
    });
  };

  const handleDownload = async () => {
    setDownloading(true);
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
        id: 'file-action-error',
        variant: 'warning',
        message:
          err instanceof Error ? `Download failed: ${err.message}` : 'Download failed.',
      });
    } finally {
      setDownloading(false);
    }
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(contentUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
      useNotificationsStore.getState().pushNotification({
        id: 'file-copy-url',
        variant: 'info',
        message: 'Copied file content URL to clipboard.',
      });
    } catch {
      useNotificationsStore.getState().pushNotification({
        id: 'file-copy-url',
        variant: 'warning',
        message: 'Clipboard write was blocked by the browser.',
      });
    }
  };

  const displayName =
    file.title && file.title.trim().length > 0 ? file.title : file.original_filename;

  return (
    <div className={styles.inspectorRoot}>
      <button
        type="button"
        className={styles.previewButton}
        onClick={onOpenPreview}
        aria-label={`Open full preview of ${displayName}`}
      >
        <div className={styles.previewBox}>
          <FileThumbnail file={file} size="md" fit="contain" />
          <span className={styles.previewExpandHint}>
            <Icon name="maximize-2" size={12} />
            <span>Expand</span>
          </span>
        </div>
      </button>

      <div className={styles.actionRow}>
        <Button
          type="button"
          outlined
          small
          disabled={downloading}
          onClick={() => {
            void handleDownload();
          }}
        >
          <span className={styles.buttonInner}>
            <Icon name="download" size={13} />
            <span>{downloading ? 'Saving…' : 'Download'}</span>
          </span>
        </Button>

        <Button
          type="button"
          outlined
          small
          onClick={() => {
            void handleCopyUrl();
          }}
        >
          <span className={styles.buttonInner}>
            <Icon name={copiedUrl ? 'check' : 'copy'} size={13} />
            <span>{copiedUrl ? 'Copied' : 'Copy URL'}</span>
          </span>
        </Button>

        <Button
          type="button"
          kind="danger"
          outlined
          small
          disabled={deleteMutation.isPending}
          onClick={() => setConfirmDeleteOpen(true)}
        >
          <span className={styles.buttonInner}>
            <Icon name="trash-2" size={13} />
            <span>Delete</span>
          </span>
        </Button>
      </div>

      <Divider />

      <RecordFormWidget
        fields={
          [
            {
              name: 'title',
              label: 'Title',
              type: 'text',
              value: title,
              placeholder: 'Optional display title',
              onChange: (next) => setTitle(String(next)),
            },
            {
              name: 'original_filename',
              label: 'Download filename',
              type: 'text',
              value: filenameDownload,
              placeholder: 'example.png',
              onChange: (next) => setFilenameDownload(String(next)),
            },
            {
              name: 'metadata',
              label: 'Metadata JSON',
              type: 'json',
              value: metadataText,
              rows: 4,
              onChange: (next) => setMetadataText(String(next)),
            },
            {
              name: 'id',
              label: 'ID',
              type: 'text',
              value: file.id,
              readOnly: true,
              mono: true,
              copyable: true,
            },
            {
              name: 'storage',
              label: 'Storage',
              type: 'badge',
              value: file.storage === 'local' ? 'LOCAL' : 'S3',
              badgeTone: file.storage === 'local' ? 'info' : 'neutral',
              readOnly: true,
              width: 'half',
            },
            {
              name: 'size_bytes',
              label: 'Size',
              type: 'text',
              value: formatHumanBytes(file.size_bytes),
              readOnly: true,
              width: 'half',
            },
            {
              name: 'mime_type',
              label: 'MIME',
              type: 'text',
              value: file.mime_type,
              readOnly: true,
              mono: true,
              width: 'half',
            },
            {
              name: 'created_at',
              label: 'Created',
              type: 'text',
              value: formatTimestamp(file.created_at),
              readOnly: true,
              width: 'half',
            },
            {
              name: 'checksum_sha256',
              label: 'SHA-256',
              type: 'text',
              value: file.checksum_sha256,
              readOnly: true,
              mono: true,
              copyable: true,
            },
          ] satisfies RecordFieldDef[]
        }
        isDirty={isDirty}
        isSaving={saveMutation.isPending}
        onReset={handleReset}
        onSubmit={handleSave}
      />

      <ConfirmDialog
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        title="Delete file?"
        description={`Permanently delete "${file.original_filename}" from ${file.storage === 'local' ? 'local ./storage' : 'S3'} and system_files? This cannot be undone.`}
        confirmLabel="Delete file"
        variant="destructive"
        onConfirm={async () => {
          await deleteMutation.mutateAsync();
        }}
      />
    </div>
  );
}
