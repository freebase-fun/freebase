import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Divider } from '@ds/components/primitives/Divider';
import { Icon } from '@ds/components/primitives/Icon';
import { Input } from '@ds/components/primitives/Input';
import { Notice } from '@ds/components/primitives/Notice';
import { Reveal } from '@ds/components/primitives/Reveal';
import { Text } from '@ds/components/primitives/Text';
import { Textarea } from '@ds/components/primitives/Textarea';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useEffect, useId, useState } from 'react';
import {
  deleteFile,
  fetchFileContentBlob,
  getFileContentStreamUrl,
  updateFileMetadata,
} from '../../api/files';
import { queryKeys } from '../../api/query-keys';
import type { SystemFileRecord } from '../../api/types';
import styles from './FileMetadataForm.module.css';

export interface FileMetadataFormProps {
  file: SystemFileRecord;
  onDeleted: (deletedId: string) => void;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function formatHumanBytes(rawBytes: string | number): string {
  const bytes = typeof rawBytes === 'number' ? rawBytes : Number(rawBytes);
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const unit = units.at(unitIndex) ?? 'TB';
  const formatted = value < 10 ? value.toFixed(1) : String(Math.round(value));
  return `${formatted} ${unit}`;
}

function formatMetadataJson(metadata: Record<string, unknown>): string {
  return JSON.stringify(metadata, null, 2);
}

export function FileMetadataForm({ file, onDeleted }: FileMetadataFormProps) {
  const queryClient = useQueryClient();
  const baseId = useId();
  const titleInputId = `${baseId}-title`;
  const filenameInputId = `${baseId}-filename-download`;
  const metadataInputId = `${baseId}-metadata`;

  const [title, setTitle] = useState<string>(file.title ?? '');
  const [filenameDownload, setFilenameDownload] = useState<string>(
    file.original_filename,
  );
  const [metadataText, setMetadataText] = useState<string>(() =>
    formatMetadataJson(file.metadata),
  );
  const [validationError, setValidationError] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  useEffect(() => {
    setTitle(file.title ?? '');
    setFilenameDownload(file.original_filename);
    setMetadataText(formatMetadataJson(file.metadata));
    setValidationError(null);
    setSavedBanner(false);
    setActionError(null);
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
      setValidationError(null);
      setSavedBanner(true);
      await queryClient.invalidateQueries({ queryKey: queryKeys.files() });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteFile(file.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.files() });
      onDeleted(file.id);
    },
    onError: (err: unknown) => {
      setActionError(err instanceof Error ? err.message : 'Failed to delete file.');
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
    setValidationError(null);
    setSavedBanner(false);
  };

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    setValidationError(null);
    setSavedBanner(false);

    const trimmedFilename = filenameDownload.trim();
    if (trimmedFilename.length === 0) {
      setValidationError('Download filename cannot be empty.');
      return;
    }

    let parsedMetadata: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(metadataText);
      if (!isPlainObject(parsed)) {
        setValidationError('Metadata must be a JSON object (e.g. {"tag": "hero"}).');
        return;
      }
      parsedMetadata = parsed;
    } catch (err: unknown) {
      setValidationError(
        err instanceof Error
          ? `Invalid JSON: ${err.message}`
          : 'Metadata must be valid JSON.',
      );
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
    setActionError(null);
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
      setActionError(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloading(false);
    }
  };

  const handleCopyUrl = async () => {
    setActionError(null);
    try {
      await navigator.clipboard.writeText(contentUrl);
      setCopiedUrl(true);
    } catch {
      setActionError('Clipboard write was blocked by the browser.');
    }
  };

  const saveErrorMessage =
    validationError ?? (saveMutation.error ? saveMutation.error.message : null);

  const [lastActionError, setLastActionError] = useState('');
  const [lastSaveError, setLastSaveError] = useState('');

  useEffect(() => {
    if (actionError) {
      setLastActionError(actionError);
    }
  }, [actionError]);

  useEffect(() => {
    if (saveErrorMessage) {
      setLastSaveError(saveErrorMessage);
    }
  }, [saveErrorMessage]);

  const showSavedNotice = savedBanner && !isDirty;

  return (
    <div className={styles.inspectorRoot}>
      <section className={styles.section}>
        <div className={styles.headerWithNotices}>
          <div className={styles.sectionHeader}>
            <Text preset="label-lg" weight="semibold">
              Metadata & Actions
            </Text>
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
                  <Icon name="download" size={14} />
                  <span>{downloading ? 'Downloading…' : 'Download'}</span>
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
                  <Icon name="trash-2" size={14} />
                  <span>Delete</span>
                </span>
              </Button>
            </div>
          </div>

          <Reveal open={Boolean(actionError)} spaced="md">
            <Notice type="danger" title="File action failed">
              <Text preset="body-sm">{actionError ?? lastActionError}</Text>
            </Notice>
          </Reveal>

          <Reveal open={Boolean(saveErrorMessage)} spaced="md">
            <Notice type="danger" title="Unable to save metadata">
              <Text preset="body-sm">{saveErrorMessage ?? lastSaveError}</Text>
            </Notice>
          </Reveal>

          <Reveal open={showSavedNotice} spaced="md">
            <Notice type="success" title="Metadata saved">
              <Text preset="body-sm">Updated metadata for {file.original_filename}.</Text>
            </Notice>
          </Reveal>
        </div>

        <form className={styles.form} onSubmit={handleSubmit}>
          <div className={styles.field}>
            <label htmlFor={titleInputId} className={styles.fieldLabel}>
              <Text preset="label-sm" color="muted">
                Title
              </Text>
            </label>
            <Input
              id={titleInputId}
              small
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setSavedBanner(false);
              }}
              placeholder="Optional display title"
              disabled={saveMutation.isPending}
            />
          </div>

          <div className={styles.field}>
            <label htmlFor={filenameInputId} className={styles.fieldLabel}>
              <Text preset="label-sm" color="muted">
                Download filename
              </Text>
            </label>
            <Input
              id={filenameInputId}
              small
              value={filenameDownload}
              onChange={(e) => {
                setFilenameDownload(e.target.value);
                setSavedBanner(false);
              }}
              placeholder="example.png"
              disabled={saveMutation.isPending}
            />
          </div>

          <div className={styles.field}>
            <label htmlFor={metadataInputId} className={styles.fieldLabel}>
              <Text preset="label-sm" color="muted">
                Metadata JSON
              </Text>
            </label>
            <Textarea
              id={metadataInputId}
              className={styles.monoTextarea}
              value={metadataText}
              onChange={(e) => {
                setMetadataText(e.target.value);
                setSavedBanner(false);
              }}
              disabled={saveMutation.isPending}
              spellCheck={false}
            />
          </div>

          <div className={styles.formFooter}>
            <Button
              type="button"
              outlined
              small
              disabled={!isDirty || saveMutation.isPending}
              onClick={handleReset}
            >
              Reset
            </Button>
            <Button type="submit" small disabled={!isDirty || saveMutation.isPending}>
              {saveMutation.isPending ? 'Saving…' : 'Save metadata'}
            </Button>
          </div>
        </form>
      </section>

      <Divider />

      <section className={styles.section}>
        <Text preset="label-lg" weight="semibold">
          System Details
        </Text>

        <div className={styles.field}>
          <Text preset="label-sm" color="muted">
            Authenticated content URL
          </Text>
          <div className={styles.urlBox}>
            <span className={styles.urlText}>{contentUrl}</span>
            <Button
              type="button"
              outlined
              small
              onClick={() => {
                void handleCopyUrl();
              }}
            >
              <span className={styles.buttonInner}>
                <Icon name={copiedUrl ? 'check' : 'copy'} size={14} />
                <span>{copiedUrl ? 'Copied' : 'Copy'}</span>
              </span>
            </Button>
          </div>
        </div>

        <div className={styles.detailsStack}>
          <div className={styles.detailItem}>
            <span className={styles.detailKey}>File ID</span>
            <span className={styles.monoValue}>{file.id}</span>
          </div>

          <div className={styles.detailItem}>
            <span className={styles.detailKey}>Storage driver</span>
            <span className={styles.storageValue}>
              <Chip
                label={file.storage === 'local' ? 'LOCAL' : 'S3'}
                tone={file.storage === 'local' ? 'info' : 'neutral'}
                small
                outlined
              />
              <span className={styles.monoValue}>
                {file.storage === 'local' ? 'local (./storage)' : 's3'}
              </span>
            </span>
          </div>

          <div className={styles.detailItem}>
            <span className={styles.detailKey}>MIME type</span>
            <span className={styles.monoValue}>{file.mime_type}</span>
          </div>

          <div className={styles.detailItem}>
            <span className={styles.detailKey}>Size</span>
            <span className={styles.detailValue}>
              {formatHumanBytes(file.size_bytes)} ({file.size_bytes} bytes)
            </span>
          </div>

          <div className={styles.detailItem}>
            <span className={styles.detailKey}>SHA-256</span>
            <span className={styles.monoValue}>{file.checksum_sha256}</span>
          </div>

          <div className={styles.detailItem}>
            <span className={styles.detailKey}>Created at</span>
            <span className={styles.monoValue}>{file.created_at}</span>
          </div>
        </div>
      </section>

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
