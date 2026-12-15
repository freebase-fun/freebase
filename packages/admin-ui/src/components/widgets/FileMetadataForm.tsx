import { IconButton } from '@ds/components/primitives/IconButton';
import { Tooltip } from '@ds/components/primitives/Tooltip';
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
import { ItemDetailsWidget, type ItemFieldDef } from './ItemDetailsWidget';

export { formatHumanBytes };

export interface FileMetadataFormProps {
  file: SystemFileRecord;
  onOpenPreview?: () => void;
  onUpdated?: (updated: SystemFileRecord) => void;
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
  onUpdated,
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
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.files() }),
        queryClient.invalidateQueries({ queryKey: ['table-rows', '/system/files'] }),
      ]);
      onUpdated?.(updated);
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
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.files() }),
        queryClient.invalidateQueries({ queryKey: ['table-rows', '/system/files'] }),
      ]);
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

  const handleSave = async (): Promise<boolean> => {
    const trimmedFilename = filenameDownload.trim();
    if (trimmedFilename.length === 0) {
      useNotificationsStore.getState().pushNotification({
        id: 'file-metadata-save',
        variant: 'warning',
        message: 'Download filename cannot be empty.',
      });
      return false;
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
        return false;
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
      return false;
    }

    const normalizedTitle = title.trim().length > 0 ? title.trim() : null;
    try {
      await saveMutation.mutateAsync({
        title: normalizedTitle,
        original_filename: trimmedFilename,
        metadata: parsedMetadata,
      });
      return true;
    } catch {
      return false;
    }
  };

  const validateFileJson = (parsed: Record<string, unknown>): string | null => {
    if (
      parsed.title !== undefined &&
      parsed.title !== null &&
      typeof parsed.title !== 'string'
    ) {
      return '"title" must be a string or null.';
    }
    if (
      parsed.original_filename !== undefined &&
      (typeof parsed.original_filename !== 'string' ||
        parsed.original_filename.trim().length === 0)
    ) {
      return '"original_filename" must be a non-empty string.';
    }
    if (parsed.metadata !== undefined && !isPlainObject(parsed.metadata)) {
      return '"metadata" must be a JSON object.';
    }
    return null;
  };

  const handleSaveJson = async (parsed: Record<string, unknown>): Promise<boolean> => {
    const nextTitle =
      typeof parsed.title === 'string' && parsed.title.trim().length > 0
        ? parsed.title.trim()
        : parsed.title === null
          ? null
          : file.title;
    const nextFilename =
      typeof parsed.original_filename === 'string'
        ? parsed.original_filename.trim()
        : file.original_filename;
    const nextMetadata = isPlainObject(parsed.metadata) ? parsed.metadata : file.metadata;

    try {
      await saveMutation.mutateAsync({
        title: nextTitle,
        original_filename: nextFilename,
        metadata: nextMetadata,
      });
      return true;
    } catch {
      return false;
    }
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

  const fields: ItemFieldDef[] = [
    {
      name: 'title',
      label: 'Title',
      meta: 'text',
      type: 'text',
      value: title,
      placeholder: 'Optional display title',
      onChange: (next) => setTitle(String(next)),
    },
    {
      name: 'original_filename',
      label: 'Download filename',
      meta: 'text',
      type: 'text',
      value: filenameDownload,
      placeholder: 'example.png',
      onChange: (next) => setFilenameDownload(String(next)),
    },
    {
      name: 'metadata',
      label: 'Metadata JSON',
      meta: 'jsonb',
      type: 'json',
      value: metadataText,
      rows: 4,
      onChange: (next) => setMetadataText(String(next)),
    },
    {
      name: 'id',
      label: 'ID',
      badge: 'PK',
      meta: 'uuid',
      type: 'text',
      value: file.id,
      readOnly: true,
      mono: true,
      copyable: true,
    },
    {
      name: 'storage',
      label: 'Storage',
      meta: 'text',
      type: 'badge',
      value: file.storage === 'local' ? 'LOCAL' : 'S3',
      badgeTone: file.storage === 'local' ? 'info' : 'neutral',
      readOnly: true,
      width: 'half',
    },
    {
      name: 'size_bytes',
      label: 'Size',
      meta: 'bigint',
      type: 'text',
      value: formatHumanBytes(file.size_bytes),
      readOnly: true,
      width: 'half',
    },
    {
      name: 'mime_type',
      label: 'MIME',
      meta: 'text',
      type: 'text',
      value: file.mime_type,
      readOnly: true,
      mono: true,
      width: 'half',
    },
    {
      name: 'created_at',
      label: 'Created',
      meta: 'timestamptz',
      type: 'text',
      value: formatTimestamp(file.created_at),
      readOnly: true,
      width: 'half',
    },
    {
      name: 'checksum_sha256',
      label: 'SHA-256',
      meta: 'text',
      type: 'text',
      value: file.checksum_sha256,
      readOnly: true,
      mono: true,
      copyable: true,
    },
  ];

  return (
    <ItemDetailsWidget
      itemKey={file.id}
      hero={
        <div className={styles.previewBox}>
          <FileThumbnail file={file} size="md" fit="contain" />
          <div className={styles.previewExpandAction}>
            <Tooltip content="Expand preview" side="left">
              <IconButton
                icon="maximize-2"
                size="sm"
                variant="overlay"
                disabled={!onOpenPreview}
                label={`Open full preview of ${displayName}`}
                onClick={onOpenPreview}
              />
            </Tooltip>
          </div>
        </div>
      }
      extraActions={
        <>
          <IconButton
            icon="download"
            size="sm"
            variant="ghost"
            disabled={downloading}
            label={downloading ? 'Downloading…' : 'Download file'}
            onClick={() => {
              void handleDownload();
            }}
          />
          <IconButton
            icon={copiedUrl ? 'check' : 'copy'}
            size="sm"
            variant="ghost"
            label={copiedUrl ? 'Copied URL' : 'Copy content URL'}
            onClick={() => {
              void handleCopyUrl();
            }}
          />
        </>
      }
      fields={fields}
      rawJson={file}
      isDirty={isDirty}
      isSaving={saveMutation.isPending}
      onSave={handleSave}
      onDiscard={handleReset}
      validateJson={validateFileJson}
      onSaveJson={handleSaveJson}
      onDelete={async () => {
        await deleteMutation.mutateAsync();
      }}
      deleteTitle="Delete file?"
      deleteDescription={`Permanently delete "${file.original_filename}" from ${file.storage === 'local' ? 'local ./storage' : 'S3'} and system_files? This cannot be undone.`}
      deleteConfirmLabel="Delete file"
      deleteDisabled={deleteMutation.isPending}
    />
  );
}
