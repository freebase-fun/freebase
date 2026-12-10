import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { Icon } from '@ds/components/primitives/Icon';
import { Text } from '@ds/components/primitives/Text';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { fetchFileContentBlob } from '../../api/files';
import { queryKeys } from '../../api/query-keys';
import type { SystemFileRecord } from '../../api/types';
import { useNotificationsStore } from '../../state/notifications-store';
import styles from './FileQuickPreview.module.css';

export interface FileQuickPreviewProps {
  file: SystemFileRecord;
}

export interface FileThumbnailProps {
  file: SystemFileRecord;
  size?: 'sm' | 'md';
  fit?: 'cover' | 'contain';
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

export function normalizeBaseMimeType(mimeType: string): string {
  return mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
}

export function isRasterImageMime(mimeType: string): boolean {
  return SAFE_RASTER_MIMES.has(normalizeBaseMimeType(mimeType));
}

export function getFileMimeIcon(mimeType: string): string {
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
  if (
    normalized === 'application/pdf' ||
    normalized.startsWith('text/') ||
    normalized === 'application/json'
  ) {
    return 'file-text';
  }
  return 'file';
}

export function getFileExtension(filename: string, mimeType: string): string {
  const dotIndex = filename.lastIndexOf('.');
  if (dotIndex > 0 && dotIndex < filename.length - 1) {
    const ext = filename.slice(dotIndex + 1).trim();
    if (ext.length > 0 && ext.length <= 6) {
      return ext.toUpperCase();
    }
  }
  const normalized = normalizeBaseMimeType(mimeType);
  const subtype = normalized.split('/')[1] ?? '';
  if (subtype.length > 0) {
    return subtype.replace(/^x-/, '').slice(0, 6).toUpperCase();
  }
  return 'FILE';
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

export function FileThumbnail({ file, size = 'md', fit = 'cover' }: FileThumbnailProps) {
  const normalizedMime = normalizeBaseMimeType(file.mime_type);
  const numericSize = Number(file.size_bytes);
  const canLoadThumb =
    isRasterImageMime(file.mime_type) &&
    Number.isFinite(numericSize) &&
    numericSize <= MAX_AUTO_PREVIEW_BYTES;

  const contentQuery = useQuery({
    queryKey: queryKeys.fileContent(file.id),
    queryFn: () => fetchFileContentBlob(file.id),
    enabled: canLoadThumb,
    staleTime: 60_000,
    retry: false,
  });

  const [thumbUrl, setThumbUrl] = useState<string | null>(null);

  useEffect(() => {
    const blob = contentQuery.data;
    if (!blob || !canLoadThumb) {
      setThumbUrl(null);
      return undefined;
    }
    const typedBlob = new Blob([blob], { type: normalizedMime });
    const url = URL.createObjectURL(typedBlob);
    setThumbUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [contentQuery.data, canLoadThumb, normalizedMime]);

  const extension = getFileExtension(file.original_filename, file.mime_type);
  const iconName = getFileMimeIcon(file.mime_type);

  if (canLoadThumb && thumbUrl) {
    return (
      <div className={size === 'sm' ? styles.thumbSm : styles.thumbMd}>
        <img
          src={thumbUrl}
          alt={file.title ?? file.original_filename}
          className={fit === 'contain' ? styles.thumbImgContain : styles.thumbImgCover}
          loading="lazy"
        />
      </div>
    );
  }

  if (size === 'sm') {
    return (
      <div className={styles.thumbSm} aria-hidden>
        <Icon name={iconName} size={15} color="var(--fg-muted)" />
      </div>
    );
  }

  return (
    <div className={styles.thumbMd}>
      <div className={styles.thumbPlaceholder}>
        <span className={styles.thumbIconWrap} aria-hidden>
          <Icon
            name={canLoadThumb && contentQuery.isPending ? 'loader' : iconName}
            size={22}
            color="var(--fg-muted)"
          />
        </span>
        <span className={styles.extBadge}>{extension}</span>
      </div>
    </div>
  );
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

  const errorMessage = contentQuery.error ? contentQuery.error.message : textReadError;

  useEffect(() => {
    const store = useNotificationsStore.getState();
    if (errorMessage) {
      store.pushNotification({
        id: 'file-preview-error',
        variant: 'warning',
        message: `Preview failed: ${errorMessage}`,
        action: {
          label: 'Retry',
          onClick: () => {
            void contentQuery.refetch();
          },
        },
      });
    } else {
      store.dismissNotification('file-preview-error');
    }
    return () => {
      useNotificationsStore.getState().dismissNotification('file-preview-error');
    };
  }, [errorMessage, contentQuery]);

  useEffect(() => {
    const store = useNotificationsStore.getState();
    if (pdfHeaderInvalid) {
      store.pushNotification({
        id: 'file-preview-pdf-warning',
        variant: 'warning',
        message: 'File header does not match PDF format — download to inspect safely.',
      });
    } else {
      store.dismissNotification('file-preview-pdf-warning');
    }
    return () => {
      useNotificationsStore.getState().dismissNotification('file-preview-pdf-warning');
    };
  }, [pdfHeaderInvalid]);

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

  const displayName =
    file.title && file.title.trim().length > 0 ? file.title : file.original_filename;
  const checksumPrefix = file.checksum_sha256.slice(0, 16);

  return (
    <div className={styles.overlayBody}>
      <div className={styles.metaBar}>
        <div className={styles.metaTitleGroup}>
          <Text preset="heading-lg">{displayName}</Text>
          {file.title && file.title.trim().length > 0 ? (
            <Text preset="body-sm" color="muted">
              {file.original_filename}
            </Text>
          ) : null}
        </div>
        <div className={styles.badges}>
          <Chip
            label={file.storage === 'local' ? 'LOCAL' : 'S3'}
            tone={file.storage === 'local' ? 'info' : 'neutral'}
            small
            outlined
          />
          <Chip label={file.mime_type} tone="neutral" small outlined />
          <Chip label={formatHumanBytes(file.size_bytes)} tone="neutral" small outlined />
        </div>
      </div>

      <div className={styles.stage}>
        {errorMessage ? (
          <div className={styles.fallback}>
            <span className={styles.iconCircle} aria-hidden>
              <Icon name="alert-triangle" size={22} />
            </span>
            <Text preset="label-base">Unable to load preview</Text>
            <Text preset="body-sm" color="muted">
              {errorMessage}
            </Text>
            <Button
              type="button"
              outlined
              small
              onClick={() => {
                void contentQuery.refetch();
              }}
            >
              Retry
            </Button>
          </div>
        ) : previewKind === 'unsupported' ? (
          <div className={styles.fallback}>
            <span className={styles.iconCircle} aria-hidden>
              <Icon name={getFileMimeIcon(file.mime_type)} size={22} />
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
              <Icon name={getFileMimeIcon(file.mime_type)} size={22} />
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
              <Icon name={getFileMimeIcon(file.mime_type)} size={22} />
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
              Loading preview…
            </Text>
          </div>
        ) : previewKind === 'raster-image' && objectUrl ? (
          <img src={objectUrl} alt={displayName} className={styles.imagePreview} />
        ) : previewKind === 'audio' && objectUrl ? (
          <audio controls src={objectUrl} className={styles.audioPreview} />
        ) : previewKind === 'video' && objectUrl ? (
          <video controls src={objectUrl} className={styles.videoPreview} />
        ) : previewKind === 'pdf' && objectUrl ? (
          <iframe
            src={objectUrl}
            title={file.original_filename}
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
  );
}
