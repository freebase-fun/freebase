import { Button } from '@ds/components/primitives/Button';
import { DropZone } from '@ds/components/primitives/DropZone';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Tooltip } from '@ds/components/primitives/Tooltip';
import { useEffect, useMemo, useState } from 'react';
import {
  deleteFile,
  fetchFileContentBlob,
  getFileContentStreamUrl,
  uploadFile,
} from '../../api/files';
import { queryKeys } from '../../api/query-keys';
import { updateRecord } from '../../api/records';
import type { ManagedTableMetadata, SystemFileRecord } from '../../api/types';
import { useNotificationsStore } from '../../state/notifications-store';
import { FileThumbnail, formatHumanBytes } from '../displays/FileQuickPreview';
import { DataRowFormDrawer, type DataRowFieldOverrideContext } from './DataRowFormDrawer';
import type { RelationPickerRequest } from './RelationPickerField';
import styles from './FileDataItemInspector.module.css';

export interface FileDataItemInspectorProps {
  table: ManagedTableMetadata;
  mode: 'create' | 'edit';
  initialRow?: Record<string, unknown>;
  onClose: () => void;
  onSaved?: (savedRow?: Record<string, unknown>) => void;
  onDeleted?: (deletedId: string) => void;
  onOpenPreview?: (file: SystemFileRecord) => void;
  onNavigateTable?: (targetTable: string, targetFilter?: string) => void;
  onOpenRelationPicker?: (request: RelationPickerRequest) => void;
}

const CREATE_AUTO_COLUMNS = [
  'storage',
  'storage_key',
  'size_bytes',
  'checksum_sha256',
  'mime_type',
  'uploaded_by',
] as const;

const UPLOAD_MANAGED_COLUMNS = new Set<string>([
  'id',
  'storage',
  'storage_key',
  'original_filename',
  'title',
  'mime_type',
  'size_bytes',
  'checksum_sha256',
  'uploaded_by',
  'metadata',
  'created_at',
  'updated_at',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function FileDataItemInspector({
  table,
  mode,
  initialRow,
  onClose,
  onSaved,
  onDeleted,
  onOpenPreview,
  onNavigateTable,
  onOpenRelationPicker,
}: FileDataItemInspectorProps) {
  const file =
    mode === 'edit' && initialRow
      ? (initialRow as unknown as SystemFileRecord)
      : undefined;

  const [pickedFile, setPickedFile] = useState<File | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const previewUrl = useMemo(() => {
    if (!pickedFile || !pickedFile.type.startsWith('image/')) {
      return null;
    }
    return URL.createObjectURL(pickedFile);
  }, [pickedFile]);

  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  useEffect(() => {
    setCopiedUrl(false);
    if (mode === 'edit') {
      setPickedFile(null);
    }
  }, [mode, file?.id]);

  const handleSelectFile = (files: File[]) => {
    if (files.length === 0) return;
    setPickedFile(files[0]);
  };

  const handlePickReplacementFile = () => {
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.onchange = () => {
      const picked = picker.files ? Array.from(picker.files) : [];
      if (picked.length > 0) {
        handleSelectFile(picked);
      }
    };
    picker.click();
  };

  const handleDownload = async () => {
    if (!file) return;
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
    if (!file) return;
    const contentUrl = getFileContentStreamUrl(file.id);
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

  const handleCreateSubmit = async (
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    const rawTitle = typeof payload.title === 'string' ? payload.title.trim() : '';
    const rawFilename =
      typeof payload.original_filename === 'string'
        ? payload.original_filename.trim()
        : '';

    let parsedMetadata: Record<string, unknown> | undefined;
    if (payload.metadata !== undefined && payload.metadata !== null) {
      if (!isPlainObject(payload.metadata)) {
        throw new Error('Metadata must be a JSON object (e.g. {"tag": "hero"}).');
      }
      if (Object.keys(payload.metadata).length > 0) {
        parsedMetadata = payload.metadata;
      }
    }

    const resolvedName = rawFilename || pickedFile?.name || rawTitle || 'untitled';
    const fileToUpload = pickedFile
      ? resolvedName !== pickedFile.name
        ? new File([pickedFile], resolvedName, {
            type: pickedFile.type || 'application/octet-stream',
          })
        : pickedFile
      : new File([], resolvedName, { type: 'application/octet-stream' });

    const created = await uploadFile({
      file: fileToUpload,
      title: rawTitle.length > 0 ? rawTitle : undefined,
      metadata: parsedMetadata,
    });

    const extraCols: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(payload)) {
      if (!UPLOAD_MANAGED_COLUMNS.has(key)) {
        extraCols[key] = val;
      }
    }

    setPickedFile(null);

    let finalRow: Record<string, unknown> = created;
    if (Object.keys(extraCols).length > 0) {
      try {
        finalRow = await updateRecord(table.routePath, created.id, extraCols);
      } catch (err) {
        useNotificationsStore.getState().pushNotification({
          id: 'file-create-partial',
          variant: 'warning',
          message:
            err instanceof Error
              ? `File uploaded, but saving extra fields failed: ${err.message}`
              : 'File uploaded, but saving extra fields failed. Retry Save to update.',
        });
        return created;
      }
    }

    useNotificationsStore.getState().pushNotification({
      id: 'file-create',
      variant: 'info',
      message: `Created ${created.title || created.original_filename}.`,
    });

    return finalRow;
  };

  if (mode === 'edit' && file) {
    const displayName =
      file.title && file.title.trim().length > 0 ? file.title : file.original_filename;

    const editFieldOverrides: Record<
      string,
      (ctx: DataRowFieldOverrideContext) => DataRowFieldOverrideContext['defaultField']
    > = {
      size_bytes: ({ defaultField }) => ({
        ...defaultField,
        value: formatHumanBytes(file.size_bytes),
        readOnly: true,
      }),
      storage: ({ defaultField }) => ({
        ...defaultField,
        type: 'badge',
        value: file.storage === 'local' ? 'LOCAL' : 'S3',
        badgeTone: file.storage === 'local' ? 'info' : 'neutral',
        readOnly: true,
      }),
    };

    return (
      <DataRowFormDrawer
        table={table}
        mode="edit"
        initialRow={initialRow}
        onClose={onClose}
        onSaved={onSaved}
        onDeleted={onDeleted}
        closeOnSave={false}
        extraInvalidateKeys={[queryKeys.files()]}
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
                  onClick={() => onOpenPreview?.(file)}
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
        fieldOverrides={editFieldOverrides}
        onCustomDelete={async () => {
          await deleteFile(file.id);
          useNotificationsStore.getState().pushNotification({
            id: 'file-delete',
            variant: 'info',
            message: `Deleted ${file.original_filename}.`,
          });
        }}
        deleteTitle="Delete file?"
        deleteDescription={`Permanently delete "${file.original_filename}" from ${file.storage === 'local' ? 'local ./storage' : 'S3'} and system_files? This cannot be undone.`}
        deleteConfirmLabel="Delete file"
        onNavigateTable={onNavigateTable}
        onOpenRelationPicker={onOpenRelationPicker}
      />
    );
  }

  const createFieldOverrides: Record<
    string,
    (ctx: DataRowFieldOverrideContext) => DataRowFieldOverrideContext['defaultField']
  > = {
    original_filename: ({ defaultField }) => ({
      ...defaultField,
      placeholder: pickedFile ? pickedFile.name : 'example.png',
    }),
  };

  for (const colName of CREATE_AUTO_COLUMNS) {
    const label = colName === 'uploaded_by' ? '$USER_ID' : 'Auto-generated';
    createFieldOverrides[colName] = ({ defaultField }) => ({
      ...defaultField,
      value: label,
      placeholder: label,
      readOnly: true,
    });
  }

  return (
    <DataRowFormDrawer
      table={table}
      mode="create"
      initialRow={initialRow}
      onClose={onClose}
      onSaved={onSaved}
      onDeleted={onDeleted}
      closeOnSave={false}
      extraDirty={Boolean(pickedFile)}
      onDiscardExtra={() => setPickedFile(null)}
      extraInvalidateKeys={[queryKeys.files()]}
      fieldOverrides={createFieldOverrides}
      onCustomSubmit={handleCreateSubmit}
      onNavigateTable={onNavigateTable}
      onOpenRelationPicker={onOpenRelationPicker}
      hero={
        pickedFile ? (
          <div className={styles.selectedPreview}>
            <div className={styles.createPreviewBox}>
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt={pickedFile.name}
                  className={styles.previewImg}
                />
              ) : (
                <div className={styles.fileIconFallback}>
                  <Icon name="file" size={28} color="var(--fg-muted)" />
                  <span className={styles.fileName}>{pickedFile.name}</span>
                  <span className={styles.fileMeta}>
                    {pickedFile.type || 'application/octet-stream'} ·{' '}
                    {formatHumanBytes(pickedFile.size)}
                  </span>
                </div>
              )}
            </div>

            <div className={styles.previewActions}>
              <span className={styles.selectedMeta} title={pickedFile.name}>
                {pickedFile.name} ({formatHumanBytes(pickedFile.size)})
              </span>
              <div className={styles.previewActionBtns}>
                <Button type="button" outlined small onClick={handlePickReplacementFile}>
                  Replace
                </Button>
                <Button
                  type="button"
                  kind="danger"
                  outlined
                  small
                  onClick={() => setPickedFile(null)}
                >
                  Remove
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <DropZone
            multiple={false}
            label="Drop a file here or click to browse"
            sublabel="Optional — you can also save file details without attaching a file yet"
            onFiles={handleSelectFile}
          />
        )
      }
    />
  );
}
