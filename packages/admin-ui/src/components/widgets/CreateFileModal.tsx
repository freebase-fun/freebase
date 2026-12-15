import { Button } from '@ds/components/primitives/Button';
import { Dialog } from '@ds/components/primitives/Dialog';
import { Divider } from '@ds/components/primitives/Divider';
import { DropZone } from '@ds/components/primitives/DropZone';
import { Icon } from '@ds/components/primitives/Icon';
import { Notice } from '@ds/components/primitives/Notice';
import {
  RecordFormWidget,
  type RecordFieldDef,
} from '@ds/components/widgets/RecordFormWidget';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { uploadFile } from '../../api/files';
import { queryKeys } from '../../api/query-keys';
import type { SystemFileRecord } from '../../api/types';
import { useNotificationsStore } from '../../state/notifications-store';
import { formatHumanBytes } from '../displays/FileQuickPreview';
import styles from './CreateFileModal.module.css';

export interface CreateFileModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (created: SystemFileRecord) => void;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function CreateFileModal({ open, onOpenChange, onCreated }: CreateFileModalProps) {
  const queryClient = useQueryClient();
  const replaceInputRef = useRef<HTMLInputElement>(null);

  const [pickedFile, setPickedFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [filenameDownload, setFilenameDownload] = useState('');
  const [metadataText, setMetadataText] = useState('{}');
  const [formError, setFormError] = useState<string | null>(null);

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
    if (!open) {
      setPickedFile(null);
      setTitle('');
      setFilenameDownload('');
      setMetadataText('{}');
      setFormError(null);
    }
  }, [open]);

  const handleSelectFile = (files: File[]) => {
    if (files.length === 0) return;
    const first = files[0];
    setPickedFile(first);
    setFilenameDownload((prev) => (prev.trim().length === 0 ? first.name : prev));
    setFormError(null);
  };

  const createMutation = useMutation({
    mutationFn: async () => {
      let parsedMetadata: Record<string, unknown> | undefined;
      const trimmedMeta = metadataText.trim();
      if (trimmedMeta.length > 0 && trimmedMeta !== '{}') {
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmedMeta);
        } catch (err: unknown) {
          throw new Error(
            err instanceof Error
              ? `Invalid metadata JSON: ${err.message}`
              : 'Metadata must be valid JSON.',
          );
        }
        if (!isPlainObject(parsed)) {
          throw new Error('Metadata must be a JSON object (e.g. {"tag": "hero"}).');
        }
        parsedMetadata = parsed;
      }

      const trimmedTitle = title.trim();
      const trimmedFilename = filenameDownload.trim();
      const resolvedName =
        trimmedFilename || pickedFile?.name || trimmedTitle || 'untitled';

      const fileToUpload = pickedFile
        ? resolvedName !== pickedFile.name
          ? new File([pickedFile], resolvedName, {
              type: pickedFile.type || 'application/octet-stream',
            })
          : pickedFile
        : new File([], resolvedName, { type: 'application/octet-stream' });

      return uploadFile({
        file: fileToUpload,
        title: trimmedTitle.length > 0 ? trimmedTitle : undefined,
        metadata: parsedMetadata,
      });
    },
    onSuccess: async (created) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.files() }),
        queryClient.invalidateQueries({ queryKey: ['table-rows', '/system/files'] }),
      ]);
      useNotificationsStore.getState().pushNotification({
        id: 'file-create',
        variant: 'info',
        message: `Created ${created.title || created.original_filename}.`,
      });
      onCreated(created);
      onOpenChange(false);
    },
    onError: (err: unknown) => {
      setFormError(err instanceof Error ? err.message : 'Failed to create file.');
    },
  });

  const canSubmit =
    Boolean(pickedFile) ||
    title.trim().length > 0 ||
    filenameDownload.trim().length > 0 ||
    (metadataText.trim().length > 0 && metadataText.trim() !== '{}');

  const fields: RecordFieldDef[] = [
    {
      name: 'title',
      label: 'Title',
      type: 'text',
      value: title,
      placeholder: 'Optional display title',
      onChange: (next) => {
        setTitle(String(next));
        setFormError(null);
      },
    },
    {
      name: 'original_filename',
      label: 'Download filename',
      type: 'text',
      value: filenameDownload,
      placeholder: 'example.png',
      onChange: (next) => {
        setFilenameDownload(String(next));
        setFormError(null);
      },
    },
    {
      name: 'metadata',
      label: 'Metadata JSON',
      type: 'json',
      value: metadataText,
      rows: 4,
      onChange: (next) => {
        setMetadataText(String(next));
        setFormError(null);
      },
    },
  ];

  return (
    <Dialog
      open={open}
      portal
      preventClose={createMutation.isPending}
      onOpenChange={(next) => {
        if (!createMutation.isPending) {
          onOpenChange(next);
        }
      }}
      title="New file"
      maxWidth="560px"
      actions={
        <>
          <Button
            type="button"
            kind="info"
            outlined
            small
            disabled={createMutation.isPending}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            kind="primary"
            small
            disabled={!canSubmit || createMutation.isPending}
            onClick={() => {
              setFormError(null);
              createMutation.mutate();
            }}
          >
            {createMutation.isPending ? 'Saving…' : 'Create file'}
          </Button>
        </>
      }
    >
      <div className={styles.root}>
        <input
          ref={replaceInputRef}
          type="file"
          className={styles.hiddenInput}
          onChange={(e) => {
            const picked = e.target.files ? Array.from(e.target.files) : [];
            if (picked.length > 0) {
              handleSelectFile(picked);
            }
            e.target.value = '';
          }}
        />

        {pickedFile ? (
          <div className={styles.selectedPreview}>
            <div className={styles.previewBox}>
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
                <Button
                  type="button"
                  outlined
                  small
                  disabled={createMutation.isPending}
                  onClick={() => replaceInputRef.current?.click()}
                >
                  Replace
                </Button>
                <Button
                  type="button"
                  kind="danger"
                  outlined
                  small
                  disabled={createMutation.isPending}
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
            disabled={createMutation.isPending}
            label="Drop a file here or click to browse"
            sublabel="Optional — you can also save file details without attaching a file yet"
            onFiles={handleSelectFile}
          />
        )}

        <Divider />

        <RecordFormWidget fields={fields} disabled={createMutation.isPending} />

        {formError ? (
          <Notice type="danger" title="Could not create file">
            <p className={styles.errorText}>{formError}</p>
          </Notice>
        ) : null}
      </div>
    </Dialog>
  );
}
