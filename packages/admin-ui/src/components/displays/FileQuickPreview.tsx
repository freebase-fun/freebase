import { Button } from '@ds/components/primitives/Button';
import { Card } from '@ds/components/primitives/Card';
import { Chip } from '@ds/components/primitives/Chip';
import { Icon } from '@ds/components/primitives/Icon';
import { Notice } from '@ds/components/primitives/Notice';
import { Text } from '@ds/components/primitives/Text';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { fetchFileContentBlob } from '../../api/files';
import { queryKeys } from '../../api/query-keys';
import type { SystemFileRecord } from '../../api/types';
import { formatHumanBytes } from '../inputs/FileMetadataForm';
import styles from './FileQuickPreview.module.css';

export interface FileQuickPreviewProps {
  file: SystemFileRecord;
}

type PreviewKind =
  'raster-image' | 'audio' | 'video' | 'pdf' | 'text' | 'text-too-large' | 'unsupported';

const SAFE_RASTER_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
]);

const MAX_INLINE_TEXT_BYTES = 262_144;
const MAX_AUTO_PREVIEW_BYTES = 15 * 1024 * 1024;

function normalizeBaseMimeType(mimeType: string): string {
  return mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
}

function resolvePreviewKind(mimeType: string, sizeBytes: string): PreviewKind {
  const normalized = normalizeBaseMimeType(mimeType);
  if (SAFE_RASTER_MIMES.has(normalized)) {
    return 'raster-image';
  }
  if (normalized.startsWith('audio/')) {
    return 'audio';
  }
  if (normalized.startsWith('video/')) {
    return 'video';
  }
  if (normalized === 'application/pdf') {
    return 'pdf';
  }
  const numericSize = Number(sizeBytes);
  if (normalized.startsWith('text/') || normalized === 'application/json') {
    if (Number.isFinite(numericSize) && numericSize > MAX_INLINE_TEXT_BYTES) {
      return 'text-too-large';
    }
    if (Number.isFinite(numericSize) && numericSize >= 0) {
      return 'text';
    }
  }
  return 'unsupported';
}

function getPreviewIconName(mimeType: string): string {
  const normalized = normalizeBaseMimeType(mimeType);
  if (normalized.startsWith('image/')) {
    return 'image';
  }
  if (normalized.startsWith('video/')) {
    return 'film';
  }
  if (normalized.startsWith('audio/')) {
    return 'headphones';
  }
  return 'file-text';
}

export function FileQuickPreview({ file }: FileQuickPreviewProps) {
  const normalizedMime = normalizeBaseMimeType(file.mime_type);
  const previewKind = resolvePreviewKind(file.mime_type, file.size_bytes);
  const numericSize = Number(file.size_bytes);

  const [forceLoadLarge, setForceLoadLarge] = useState(false);
  const [loadedFileId, setLoadedFileId] = useState<string | null>(null);

  useEffect(() => {
    setForceLoadLarge(false);
    setLoadedFileId(null);
  }, [file.id]);

  const effectiveForceLoadLarge = forceLoadLarge && loadedFileId === file.id;
  const isSupportedPreview =
    previewKind !== 'unsupported' && previewKind !== 'text-too-large';
  const isLargePreviewDeferred =
    isSupportedPreview &&
    Number.isFinite(numericSize) &&
    numericSize > MAX_AUTO_PREVIEW_BYTES &&
    !effectiveForceLoadLarge;
  const shouldFetchBlob = isSupportedPreview && !isLargePreviewDeferred;

  const contentQuery = useQuery({
    queryKey: queryKeys.fileContent(file.id),
    queryFn: () => fetchFileContentBlob(file.id),
    enabled: shouldFetchBlob,
    staleTime: 60_000,
  });

  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [pdfHeaderInvalid, setPdfHeaderInvalid] = useState(false);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [textReadError, setTextReadError] = useState<string | null>(null);

  useEffect(() => {
    const blob = contentQuery.data;
    setPdfHeaderInvalid(false);

    if (!blob || !shouldFetchBlob || previewKind === 'text') {
      setObjectUrl(null);
      return undefined;
    }

    let cancelled = false;
    let createdUrl: string | null = null;

    if (previewKind === 'pdf') {
      setObjectUrl(null);
      void blob
        .slice(0, 5)
        .text()
        .then((header) => {
          if (cancelled) {
            return;
          }
          if (header !== '%PDF-') {
            setPdfHeaderInvalid(true);
            setObjectUrl(null);
            return;
          }
          const safePdfBlob = new Blob([blob], { type: 'application/pdf' });
          createdUrl = URL.createObjectURL(safePdfBlob);
          setObjectUrl(createdUrl);
        })
        .catch(() => {
          if (!cancelled) {
            setPdfHeaderInvalid(true);
            setObjectUrl(null);
          }
        });

      return () => {
        cancelled = true;
        if (createdUrl) {
          URL.revokeObjectURL(createdUrl);
        }
      };
    }

    const typedBlob = new Blob([blob], { type: normalizedMime });
    createdUrl = URL.createObjectURL(typedBlob);
    setObjectUrl(createdUrl);

    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [contentQuery.data, shouldFetchBlob, previewKind, normalizedMime, file.id]);

  useEffect(() => {
    const blob = contentQuery.data;
    if (!blob || !shouldFetchBlob || previewKind !== 'text') {
      setTextContent(null);
      setTextReadError(null);
      return undefined;
    }

    let cancelled = false;
    setTextReadError(null);

    if (blob.size > MAX_INLINE_TEXT_BYTES) {
      setTextContent(null);
      setTextReadError(
        'File exceeds 256 KB inline text preview cap — download to inspect.',
      );
      return undefined;
    }

    void blob
      .text()
      .then((content) => {
        if (!cancelled) {
          setTextContent(content);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setTextReadError(
            err instanceof Error ? err.message : 'Unable to decode text content.',
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [contentQuery.data, shouldFetchBlob, previewKind, file.id]);

  const checksumPrefix = file.checksum_sha256.slice(0, 16);
  const errorMessage = contentQuery.error ? contentQuery.error.message : textReadError;

  return (
    <Card>
      <div className={styles.cardBody}>
        <div className={styles.header}>
          <div className={styles.headerTitleGroup}>
            <Icon name="eye" size={16} color="var(--fg-muted)" />
            <Text preset="heading-lg">Quick View</Text>
          </div>
          <div className={styles.badges}>
            <Chip
              label={file.storage === 'local' ? 'LOCAL' : 'S3'}
              tone={file.storage === 'local' ? 'info' : 'neutral'}
              small
              outlined
            />
            <Chip label={file.mime_type} tone="neutral" small outlined />
          </div>
        </div>

        {errorMessage ? (
          <Notice type="danger" title="Preview failed">
            <Text preset="body-sm">{errorMessage}</Text>
          </Notice>
        ) : null}

        {pdfHeaderInvalid ? (
          <Notice type="warning" title="PDF header mismatch">
            <Text preset="body-sm">
              File header does not match PDF format — download to inspect safely.
            </Text>
          </Notice>
        ) : null}

        <div className={styles.stage}>
          {previewKind === 'unsupported' ? (
            <div className={styles.fallback}>
              <span className={styles.iconCircle} aria-hidden>
                <Icon name={getPreviewIconName(file.mime_type)} size={22} />
              </span>
              <Text preset="label-base">{file.mime_type}</Text>
              <span className={styles.checksum}>sha256:{checksumPrefix}…</span>
              <Text preset="body-sm" color="muted">
                Inline preview unavailable for this file type — download to inspect.
              </Text>
            </div>
          ) : previewKind === 'text-too-large' ? (
            <div className={styles.fallback}>
              <span className={styles.iconCircle} aria-hidden>
                <Icon name={getPreviewIconName(file.mime_type)} size={22} />
              </span>
              <Text preset="label-base">{file.mime_type}</Text>
              <span className={styles.checksum}>sha256:{checksumPrefix}…</span>
              <Text preset="body-sm" color="muted">
                File exceeds 256 KB inline text preview cap — download to inspect.
              </Text>
            </div>
          ) : isLargePreviewDeferred ? (
            <div className={styles.fallback}>
              <span className={styles.iconCircle} aria-hidden>
                <Icon name={getPreviewIconName(file.mime_type)} size={22} />
              </span>
              <Text preset="label-base">{file.mime_type}</Text>
              <span className={styles.checksum}>sha256:{checksumPrefix}…</span>
              <Text preset="body-sm" color="muted">
                Auto-preview is paused for files over 15 MB.
              </Text>
              <Button
                type="button"
                outlined
                small
                onClick={() => {
                  setLoadedFileId(file.id);
                  setForceLoadLarge(true);
                }}
              >
                {`Load preview (${formatHumanBytes(file.size_bytes)})`}
              </Button>
            </div>
          ) : pdfHeaderInvalid ? (
            <div className={styles.fallback}>
              <span className={styles.iconCircle} aria-hidden>
                <Icon name="alert-triangle" size={22} />
              </span>
              <Text preset="label-base">{file.mime_type}</Text>
              <span className={styles.checksum}>sha256:{checksumPrefix}…</span>
              <Text preset="body-sm" color="muted">
                File header does not match PDF format — download to inspect safely.
              </Text>
            </div>
          ) : contentQuery.isPending ? (
            <div className={styles.fallback}>
              <Icon name="loader" size={22} color="var(--fg-muted)" />
              <Text preset="body-sm" color="muted">
                Loading authenticated preview…
              </Text>
            </div>
          ) : previewKind === 'raster-image' && objectUrl ? (
            <img
              src={objectUrl}
              alt={file.title ?? file.filename_download}
              className={styles.imagePreview}
            />
          ) : previewKind === 'audio' && objectUrl ? (
            <audio controls src={objectUrl} className={styles.audioPreview} />
          ) : previewKind === 'video' && objectUrl ? (
            <video controls src={objectUrl} className={styles.videoPreview} />
          ) : previewKind === 'pdf' && objectUrl ? (
            <iframe
              src={objectUrl}
              title={file.filename_download}
              className={styles.pdfFrame}
            />
          ) : previewKind === 'text' && textContent !== null ? (
            <pre className={styles.textPreview}>{textContent}</pre>
          ) : (
            <div className={styles.fallback}>
              <Text preset="body-sm" color="muted">
                Preparing preview…
              </Text>
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}
