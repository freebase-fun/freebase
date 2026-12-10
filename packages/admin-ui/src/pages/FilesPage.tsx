import { FocusPointOverlay } from '@ds/components/containers/FocusPoint';
import type {
  CollectionSortField,
  CollectionSortRule,
} from '@ds/components/inputs/CollectionControls';
import {
  matchesCollectionFilter,
  sortCollection,
} from '@ds/components/inputs/collectionQuery';
import type {
  FilterFieldDefinition,
  FilterGroupValue,
} from '@ds/components/inputs/FilterBuilder';
import {
  ViewModeToggle,
  type ViewModeOption,
} from '@ds/components/inputs/ViewModeToggle';
import { AlertBanner } from '@ds/components/primitives/AlertBanner';
import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Text } from '@ds/components/primitives/Text';
import { ModuleSidebar, type SidebarRow } from '@ds/components/widgets/ModuleSidebar';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import {
  deleteFile,
  fetchFileContentBlob,
  getFileContentStreamUrl,
  listFiles,
} from '../api/files';
import { queryKeys } from '../api/query-keys';
import type { SystemFileRecord } from '../api/types';
import {
  FileQuickPreview,
  formatHumanBytes,
} from '../components/displays/FileQuickPreview';
import { CreateFileModal } from '../components/widgets/CreateFileModal';
import { FileMetadataForm } from '../components/widgets/FileMetadataForm';
import { AdminAppShell } from '../components/shells/AdminAppShell';
import {
  FilesWorkspaceWidget,
  type FilesViewMode,
} from '../components/widgets/FilesWorkspaceWidget';
import { useAdminShellProps } from '../hooks/useAdminShellProps';
import { useNotificationsStore } from '../state/notifications-store';

const FILE_FILTER_FIELDS: readonly FilterFieldDefinition[] = [
  {
    id: 'original_filename',
    label: 'Filename',
    type: 'text',
    operators: ['_icontains', '_starts_with', '_ends_with', '_eq'],
  },
  {
    id: 'mime_type',
    label: 'MIME type',
    type: 'text',
    operators: ['_icontains', '_starts_with', '_eq'],
  },
  {
    id: 'storage',
    label: 'Storage',
    type: 'enum',
    operators: ['_eq', '_neq'],
    choices: [
      { label: 'Local', value: 'local' },
      { label: 'S3', value: 's3' },
    ],
  },
  {
    id: 'size_bytes',
    label: 'Size (bytes)',
    type: 'number',
    operators: ['_gt', '_gte', '_lt', '_lte', '_between'],
  },
];

const FILE_SORT_FIELDS: readonly CollectionSortField[] = [
  { id: 'created_at', label: 'Date', kind: 'date' },
  { id: 'name', label: 'Name', kind: 'alpha' },
  { id: 'size_bytes', label: 'Size', kind: 'numeric' },
];

const FILES_VIEW_MODE_STORAGE_KEY = 'freebase:files:view-mode';

const FILES_VIEW_MODE_OPTIONS: readonly ViewModeOption<FilesViewMode>[] = [
  { value: 'grid', label: 'Grid view', icon: 'layout-dashboard' },
  { value: 'list', label: 'List view', icon: 'list' },
];

function loadFilesViewMode(): FilesViewMode {
  try {
    const stored = localStorage.getItem(FILES_VIEW_MODE_STORAGE_KEY);
    if (stored === 'grid' || stored === 'list') return stored;
  } catch {
    /* ignore storage errors */
  }
  return 'grid';
}

export interface FilesPageProps {
  fileId?: string;
  onSelectFile: (fileId: string | undefined) => void;
}

type FileCategory = 'all' | 'image' | 'media' | 'doc';
type StorageFilter = 'all' | 'local' | 's3';

const CATEGORY_LABELS: Record<FileCategory, string> = {
  all: 'All files',
  image: 'Images',
  media: 'Audio & Video',
  doc: 'Documents',
};

const STORAGE_TABS: { id: StorageFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'local', label: 'Local' },
  { id: 's3', label: 'S3' },
];

const INSPECTOR_TABS = [{ id: 'details', label: 'Details', icon: 'layers' }];

function matchesCategory(file: SystemFileRecord, category: FileCategory): boolean {
  if (category === 'all') {
    return true;
  }
  const normalized = file.mime_type.toLowerCase();
  const isImage = normalized.startsWith('image/');
  const isMedia = normalized.startsWith('audio/') || normalized.startsWith('video/');
  if (category === 'image') {
    return isImage;
  }
  if (category === 'media') {
    return isMedia;
  }
  return !isImage && !isMedia;
}

export function FilesPage({ fileId, onSelectFile }: FilesPageProps) {
  const shellProps = useAdminShellProps('files');
  const queryClient = useQueryClient();

  const [activeCategory, setActiveCategory] = useState<FileCategory>('all');
  const [storageFilter, setStorageFilter] = useState<StorageFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [detailsOpen, setDetailsOpen] = useState(Boolean(fileId));
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);
  const [overlayDownloading, setOverlayDownloading] = useState(false);
  const [overlayCopiedUrl, setOverlayCopiedUrl] = useState(false);
  const [overlayDeleteOpen, setOverlayDeleteOpen] = useState(false);

  const filesQuery = useQuery({
    queryKey: queryKeys.files(),
    queryFn: () => listFiles(),
  });

  const allFiles = useMemo(() => filesQuery.data?.data ?? [], [filesQuery.data]);

  const storageStats = useMemo(() => {
    let localCount = 0;
    let s3Count = 0;
    let totalBytes = 0;
    for (const file of allFiles) {
      if (file.storage === 'local') {
        localCount += 1;
      } else {
        s3Count += 1;
      }
      const n = Number(file.size_bytes);
      if (Number.isFinite(n) && n > 0) {
        totalBytes += n;
      }
    }
    return {
      localCount,
      s3Count,
      totalBytes,
      hasBothDrivers: localCount > 0 && s3Count > 0,
    };
  }, [allFiles]);

  const effectiveStorageFilter: StorageFilter = storageStats.hasBothDrivers
    ? storageFilter
    : 'all';

  const storageScopedFiles = useMemo(() => {
    if (effectiveStorageFilter === 'all') {
      return allFiles;
    }
    return allFiles.filter((file) => file.storage === effectiveStorageFilter);
  }, [allFiles, effectiveStorageFilter]);

  const categoryCounts = useMemo(() => {
    let image = 0;
    let media = 0;
    let doc = 0;
    for (const file of storageScopedFiles) {
      const normalized = file.mime_type.toLowerCase();
      if (normalized.startsWith('image/')) {
        image += 1;
      } else if (normalized.startsWith('audio/') || normalized.startsWith('video/')) {
        media += 1;
      } else {
        doc += 1;
      }
    }
    return {
      all: storageScopedFiles.length,
      image,
      media,
      doc,
    };
  }, [storageScopedFiles]);

  const [fileFilters, setFileFilters] = useState<FilterGroupValue | null>(null);
  const [fileSort, setFileSort] = useState<CollectionSortRule | null>({
    fieldId: 'created_at',
    direction: 'desc',
  });
  const [createFileOpen, setCreateFileOpen] = useState(false);
  const [viewMode, setViewMode] = useState<FilesViewMode>(loadFilesViewMode);

  const handleViewModeChange = (nextMode: FilesViewMode) => {
    setViewMode(nextMode);
    try {
      localStorage.setItem(FILES_VIEW_MODE_STORAGE_KEY, nextMode);
    } catch {
      /* ignore storage errors */
    }
  };

  const filteredFiles = useMemo(() => {
    const trimmedSearch = searchQuery.trim().toLowerCase();
    const matched = storageScopedFiles.filter((file) => {
      if (!matchesCategory(file, activeCategory)) {
        return false;
      }
      if (!matchesCollectionFilter(file, fileFilters)) {
        return false;
      }
      if (trimmedSearch.length === 0) {
        return true;
      }
      const inFilename = file.original_filename.toLowerCase().includes(trimmedSearch);
      const inTitle = (file.title ?? '').toLowerCase().includes(trimmedSearch);
      const inMime = file.mime_type.toLowerCase().includes(trimmedSearch);
      return inFilename || inTitle || inMime;
    });
    return sortCollection(matched, fileSort, (file, fieldId) => {
      if (fieldId === 'created_at') return new Date(file.created_at).getTime();
      if (fieldId === 'name') {
        return file.title && file.title.trim().length > 0
          ? file.title.trim()
          : file.original_filename;
      }
      if (fieldId === 'size_bytes') return Number(file.size_bytes);
      return (file as unknown as Record<string, unknown>)[fieldId];
    });
  }, [storageScopedFiles, activeCategory, searchQuery, fileFilters, fileSort]);

  const activeFile = useMemo(() => {
    if (!fileId) {
      return undefined;
    }
    return allFiles.find((item) => item.id === fileId);
  }, [allFiles, fileId]);

  const previewFile = useMemo(() => {
    if (!previewFileId) {
      return undefined;
    }
    return allFiles.find((item) => item.id === previewFileId);
  }, [allFiles, previewFileId]);

  const handleFileDeleted = (deletedId: string) => {
    if (fileId === deletedId) {
      onSelectFile(undefined);
      setDetailsOpen(false);
    }
    if (previewFileId === deletedId) {
      setPreviewFileId(null);
    }
  };

  const overlayDeleteMutation = useMutation({
    mutationFn: (target: SystemFileRecord) => deleteFile(target.id),
    onSuccess: async (_data, target) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.files() });
      setOverlayDeleteOpen(false);
      handleFileDeleted(target.id);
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

  const handleOverlayDownload = async (file: SystemFileRecord) => {
    setOverlayDownloading(true);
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
    } finally {
      setOverlayDownloading(false);
    }
  };

  const handleOverlayCopyUrl = async (file: SystemFileRecord) => {
    try {
      await navigator.clipboard.writeText(getFileContentStreamUrl(file.id));
      setOverlayCopiedUrl(true);
      window.setTimeout(() => setOverlayCopiedUrl(false), 2000);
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

  const categoryRows: SidebarRow[] = useMemo(
    () => [
      {
        id: 'all',
        label: 'All files',
        icon: <Icon name="folder" size={14} />,
        badge: categoryCounts.all,
        active: activeCategory === 'all',
        onClick: () => setActiveCategory('all'),
      },
      {
        id: 'image',
        label: 'Images',
        icon: <Icon name="image" size={14} />,
        badge: categoryCounts.image,
        active: activeCategory === 'image',
        onClick: () => setActiveCategory('image'),
      },
      {
        id: 'media',
        label: 'Audio & Video',
        icon: <Icon name="film" size={14} />,
        badge: categoryCounts.media,
        active: activeCategory === 'media',
        onClick: () => setActiveCategory('media'),
      },
      {
        id: 'doc',
        label: 'Documents',
        icon: <Icon name="file-text" size={14} />,
        badge: categoryCounts.doc,
        active: activeCategory === 'doc',
        onClick: () => setActiveCategory('doc'),
      },
    ],
    [categoryCounts, activeCategory],
  );

  const sidebarFooter = (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-xs)',
        padding: 'var(--space-sm) var(--space-md)',
        borderTop: '1px solid var(--border-subtle)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 'var(--space-xs)',
        }}
      >
        <Text preset="label-sm" color="muted">
          Storage
        </Text>
        <Text preset="body-sm" color="muted">
          {formatHumanBytes(storageStats.totalBytes)}
        </Text>
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 'var(--space-xs)',
          flexWrap: 'wrap',
        }}
      >
        {storageStats.localCount > 0 || storageStats.s3Count === 0 ? (
          <Chip label="LOCAL · ./storage" tone="info" small outlined />
        ) : null}
        {storageStats.s3Count > 0 ? (
          <Chip label={`S3 · ${storageStats.s3Count}`} tone="neutral" small outlined />
        ) : null}
      </div>
    </div>
  );

  const loadError = filesQuery.error ? filesQuery.error.message : null;
  const showInspector = Boolean(activeFile) && detailsOpen;
  const hasActiveFilters =
    activeCategory !== 'all' ||
    effectiveStorageFilter !== 'all' ||
    searchQuery.trim().length > 0 ||
    Boolean(fileFilters && fileFilters.children.length > 0);

  const focusOverlayNode = previewFile ? (
    <FocusPointOverlay
      open
      fullWidth
      backLabel="Back to Files"
      ariaLabel={`Preview ${previewFile.title ?? previewFile.original_filename}`}
      onClose={() => setPreviewFileId(null)}
      headerActions={
        <div
          style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-xs)' }}
        >
          <Button
            type="button"
            outlined
            small
            disabled={overlayDownloading}
            onClick={() => {
              void handleOverlayDownload(previewFile);
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Icon name="download" size={13} />
              <span>{overlayDownloading ? 'Downloading…' : 'Download'}</span>
            </span>
          </Button>
          <Button
            type="button"
            outlined
            small
            onClick={() => {
              void handleOverlayCopyUrl(previewFile);
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Icon name={overlayCopiedUrl ? 'check' : 'copy'} size={13} />
              <span>{overlayCopiedUrl ? 'Copied' : 'Copy URL'}</span>
            </span>
          </Button>
          <Button
            type="button"
            kind="danger"
            outlined
            small
            disabled={overlayDeleteMutation.isPending}
            onClick={() => setOverlayDeleteOpen(true)}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Icon name="trash-2" size={13} />
              <span>Delete</span>
            </span>
          </Button>
        </div>
      }
    >
      <FileQuickPreview file={previewFile} />
    </FocusPointOverlay>
  ) : undefined;

  return (
    <>
      <AdminAppShell
        {...shellProps}
        topBarBanner={
          loadError ? (
            <AlertBanner
              variant="warning"
              action={{
                label: 'Retry',
                onClick: () => {
                  void filesQuery.refetch();
                },
              }}
            >
              Failed to load files: {loadError}
            </AlertBanner>
          ) : undefined
        }
        sideBar={
          <ModuleSidebar
            title="Files"
            titleAccessory={
              <ViewModeToggle
                options={FILES_VIEW_MODE_OPTIONS}
                value={viewMode}
                onChange={handleViewModeChange}
              />
            }
            headerAction={
              <IconButton
                icon="plus"
                size="sm"
                variant="ghost"
                label="New file"
                onClick={() => setCreateFileOpen(true)}
              />
            }
            tabs={storageStats.hasBothDrivers ? STORAGE_TABS : undefined}
            activeTab={storageStats.hasBothDrivers ? effectiveStorageFilter : undefined}
            onTabChange={
              storageStats.hasBothDrivers
                ? (nextId) => {
                    if (nextId === 'all' || nextId === 'local' || nextId === 's3') {
                      setStorageFilter(nextId);
                    }
                  }
                : undefined
            }
            searchPlaceholder="Search files…"
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            collectionFilter={{
              value: fileFilters,
              fields: FILE_FILTER_FIELDS,
              onChange: setFileFilters,
            }}
            collectionSort={{
              value: fileSort,
              fields: FILE_SORT_FIELDS,
              onChange: setFileSort,
              label: 'Sort files',
            }}
            rows={categoryRows}
            footer={sidebarFooter}
          />
        }
        inspectorTitle={
          activeFile
            ? activeFile.title && activeFile.title.trim().length > 0
              ? activeFile.title
              : activeFile.original_filename
            : 'Details'
        }
        inspectorOpen={showInspector}
        onInspectorOpenChange={setDetailsOpen}
        inspectorTabs={INSPECTOR_TABS}
        inspectorPanels={
          activeFile
            ? {
                details: (
                  <FileMetadataForm
                    file={activeFile}
                    onOpenPreview={() => setPreviewFileId(activeFile.id)}
                    onDeleted={handleFileDeleted}
                  />
                ),
              }
            : undefined
        }
        focusOverlay={focusOverlayNode}
      >
        <FilesWorkspaceWidget
          files={filteredFiles}
          totalFilesCount={allFiles.length}
          categoryLabel={CATEGORY_LABELS[activeCategory]}
          activeFileId={activeFile?.id}
          isLoading={filesQuery.isPending}
          viewMode={viewMode}
          hasActiveFilters={hasActiveFilters}
          onClearFilters={() => {
            setActiveCategory('all');
            setStorageFilter('all');
            setSearchQuery('');
            setFileFilters(null);
          }}
          onSelectFile={(nextId) => {
            onSelectFile(nextId);
            setDetailsOpen(true);
          }}
          onOpenPreview={(nextId) => {
            onSelectFile(nextId);
            setPreviewFileId(nextId);
          }}
          onDeletedFile={handleFileDeleted}
        />
      </AdminAppShell>

      <CreateFileModal
        open={createFileOpen}
        onOpenChange={setCreateFileOpen}
        onCreated={(created) => {
          onSelectFile(created.id);
          setDetailsOpen(true);
        }}
      />

      <ConfirmDialog
        open={overlayDeleteOpen && Boolean(previewFile)}
        onOpenChange={setOverlayDeleteOpen}
        title="Delete file?"
        description={
          previewFile
            ? `Permanently delete "${previewFile.original_filename}" from ${previewFile.storage === 'local' ? 'local ./storage' : 'S3'} and system_files? This cannot be undone.`
            : ''
        }
        confirmLabel="Delete file"
        variant="destructive"
        onConfirm={async () => {
          if (previewFile) {
            await overlayDeleteMutation.mutateAsync(previewFile);
          }
        }}
      />
    </>
  );
}
