import { Button } from '@ds/components/primitives/Button';
import { Card } from '@ds/components/primitives/Card';
import { Chip } from '@ds/components/primitives/Chip';
import { DropZone } from '@ds/components/primitives/DropZone';
import { Icon } from '@ds/components/primitives/Icon';
import { Notice } from '@ds/components/primitives/Notice';
import { Reveal } from '@ds/components/primitives/Reveal';
import { Text } from '@ds/components/primitives/Text';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { uploadFile } from '../../api/files';
import { queryKeys } from '../../api/query-keys';
import type { SystemFileRecord } from '../../api/types';
import { FileQuickPreview } from '../displays/FileQuickPreview';
import styles from './FilesWorkspaceWidget.module.css';

export interface FilesWorkspaceWidgetProps {
  files: SystemFileRecord[];
  activeFile?: SystemFileRecord;
  isLoading: boolean;
  loadError: string | null;
  onRetryLoad: () => void;
  uploadOpen: boolean;
  onToggleUpload: () => void;
  detailsOpen: boolean;
  onToggleDetails: () => void;
  onSelectFile: (fileId: string | undefined) => void;
}

export function FilesWorkspaceWidget({
  files,
  activeFile,
  isLoading,
  loadError,
  onRetryLoad,
  uploadOpen,
  onToggleUpload,
  detailsOpen,
  onToggleDetails,
  onSelectFile,
}: FilesWorkspaceWidgetProps) {
  const queryClient = useQueryClient();
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [lastLoadError, setLastLoadError] = useState('');
  const [lastUploadError, setLastUploadError] = useState('');

  useEffect(() => {
    if (loadError) {
      setLastLoadError(loadError);
    }
  }, [loadError]);

  useEffect(() => {
    if (uploadError) {
      setLastUploadError(uploadError);
    }
  }, [uploadError]);

  const uploadMutation = useMutation({
    mutationFn: async (incomingFiles: File[]) => {
      let latestUploaded: SystemFileRecord | undefined;
      for (const item of incomingFiles) {
        latestUploaded = await uploadFile({ file: item });
      }
      return latestUploaded;
    },
    onMutate: () => {
      setUploadError(null);
    },
    onSuccess: async (latestUploaded) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.files() });
      if (latestUploaded) {
        onSelectFile(latestUploaded.id);
      }
    },
    onError: (err: unknown) => {
      setUploadError(err instanceof Error ? err.message : 'File upload failed.');
    },
  });

  const localCount = files.filter((item) => item.storage === 'local').length;
  const s3Count = files.filter((item) => item.storage === 's3').length;
  const showDropZone = uploadOpen || files.length === 0;

  const summaryParts: string[] = [
    `${files.length} ${files.length === 1 ? 'file' : 'files'}`,
  ];
  if (localCount > 0) {
    summaryParts.push('Local dev disk ./storage');
  }
  if (s3Count > 0) {
    summaryParts.push(`${s3Count} on S3`);
  }

  return (
    <div className={styles.workspace}>
      <div className={styles.topBar}>
        <div className={styles.titleGroup}>
          <Text preset="heading-xl">
            {activeFile
              ? activeFile.title && activeFile.title.trim().length > 0
                ? activeFile.title
                : activeFile.filename_download
              : 'Files'}
          </Text>
          <div className={styles.summaryRow}>
            <Text preset="body-sm" color="muted">
              {summaryParts.join(' · ')}
            </Text>
            {activeFile ? (
              <Chip
                label={activeFile.storage === 'local' ? 'LOCAL · ./storage' : 'S3'}
                tone={activeFile.storage === 'local' ? 'info' : 'neutral'}
                small
                outlined
              />
            ) : null}
          </div>
        </div>

        <div className={styles.topActions}>
          {activeFile ? (
            <Button type="button" outlined={!detailsOpen} small onClick={onToggleDetails}>
              <span className={styles.buttonInner}>
                <Icon name="layers" size={14} />
                <span>{detailsOpen ? 'Hide details' : 'Details'}</span>
              </span>
            </Button>
          ) : null}
          <Button type="button" outlined={!uploadOpen} small onClick={onToggleUpload}>
            <span className={styles.buttonInner}>
              <Icon name="upload" size={14} />
              <span>{uploadOpen ? 'Hide uploader' : 'Upload files'}</span>
            </span>
          </Button>
        </div>
      </div>

      <Reveal open={Boolean(loadError)} spaced="lg">
        <Notice type="danger" title="Failed to load files">
          <div className={styles.summaryRow}>
            <Text preset="body-sm">{loadError ?? lastLoadError}</Text>
            <Button type="button" outlined small onClick={onRetryLoad}>
              Retry
            </Button>
          </div>
        </Notice>
      </Reveal>

      <Reveal open={showDropZone} spaced="lg">
        <div className={styles.uploadSection}>
          <Reveal open={Boolean(uploadError)}>
            <div className={styles.uploadErrorWrap}>
              <Notice type="danger" title="Upload failed">
                <Text preset="body-sm">{uploadError ?? lastUploadError}</Text>
              </Notice>
            </div>
          </Reveal>
          <DropZone
            multiple
            disabled={uploadMutation.isPending}
            label={
              uploadMutation.isPending
                ? 'Uploading to storage…'
                : 'Drop files here or click to upload'
            }
            hint="Multipart upload to POST /system/files/upload"
            onFiles={(selected) => {
              uploadMutation.mutate(selected);
            }}
          />
        </div>
      </Reveal>

      {isLoading ? (
        <div className={styles.mainStage}>
          <Card>
            <div className={styles.emptySelection}>
              <Icon name="loader" size={22} color="var(--fg-muted)" />
              <Text preset="body-sm" color="muted">
                Loading files…
              </Text>
            </div>
          </Card>
        </div>
      ) : activeFile ? (
        <div className={styles.mainStage}>
          <FileQuickPreview file={activeFile} />
        </div>
      ) : files.length > 0 ? (
        <div className={styles.mainStage}>
          <Card>
            <div className={styles.emptySelection}>
              <Icon name="folder" size={22} color="var(--fg-muted)" />
              <Text preset="body-sm" color="muted">
                Select a file from the sidebar to inspect its preview and metadata.
              </Text>
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
