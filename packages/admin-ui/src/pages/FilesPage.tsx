import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { ModuleSidebar, type SidebarRow } from '@ds/components/widgets/ModuleSidebar';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { listFiles } from '../api/files';
import { queryKeys } from '../api/query-keys';
import type { SystemFileRecord } from '../api/types';
import {
  FileMetadataForm,
  formatHumanBytes,
} from '../components/inputs/FileMetadataForm';
import { AdminAppShell } from '../components/shells/AdminAppShell';
import { FilesWorkspaceWidget } from '../components/widgets/FilesWorkspaceWidget';
import { useAdminShellProps } from '../hooks/useAdminShellProps';

export interface FilesPageProps {
  fileId?: string;
  onSelectFile: (fileId: string | undefined) => void;
}

type FileMimeTab = 'all' | 'image' | 'media' | 'doc';

const FILE_TABS: { id: FileMimeTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'image', label: 'Images' },
  { id: 'media', label: 'Media' },
  { id: 'doc', label: 'Docs' },
];

const INSPECTOR_TABS = [{ id: 'details', label: 'Details', icon: 'layers' }];

function getSidebarMimeIcon(mimeType: string): string {
  const normalized = mimeType.toLowerCase();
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

function matchesMimeTab(file: SystemFileRecord, tab: FileMimeTab): boolean {
  if (tab === 'all') {
    return true;
  }
  const normalized = file.mime_type.toLowerCase();
  const isImage = normalized.startsWith('image/');
  const isMedia = normalized.startsWith('audio/') || normalized.startsWith('video/');
  if (tab === 'image') {
    return isImage;
  }
  if (tab === 'media') {
    return isMedia;
  }
  return !isImage && !isMedia;
}

export function FilesPage({ fileId, onSelectFile }: FilesPageProps) {
  const shellProps = useAdminShellProps('files');
  const [activeTab, setActiveTab] = useState<FileMimeTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(true);

  const filesQuery = useQuery({
    queryKey: queryKeys.files(),
    queryFn: () => listFiles(),
  });

  const allFiles = useMemo(() => filesQuery.data?.data ?? [], [filesQuery.data]);

  const filteredFiles = useMemo(() => {
    const trimmedSearch = searchQuery.trim().toLowerCase();
    return allFiles.filter((file) => {
      if (!matchesMimeTab(file, activeTab)) {
        return false;
      }
      if (trimmedSearch.length === 0) {
        return true;
      }
      const inFilename = file.filename_download.toLowerCase().includes(trimmedSearch);
      const inTitle = (file.title ?? '').toLowerCase().includes(trimmedSearch);
      const inMime = file.mime_type.toLowerCase().includes(trimmedSearch);
      return inFilename || inTitle || inMime;
    });
  }, [allFiles, activeTab, searchQuery]);

  const activeFile = useMemo(() => {
    if (fileId) {
      const exact = allFiles.find((item) => item.id === fileId);
      if (exact) {
        return exact;
      }
    }
    return filteredFiles.at(0) ?? allFiles.at(0);
  }, [allFiles, filteredFiles, fileId]);

  const sidebarRows: SidebarRow[] = useMemo(
    () =>
      filteredFiles.map((file) => {
        const displayLabel =
          file.title !== null && file.title.trim().length > 0
            ? file.title
            : file.filename_download;
        return {
          id: file.id,
          icon: <Icon name={getSidebarMimeIcon(file.mime_type)} size={14} />,
          label: displayLabel,
          meta: formatHumanBytes(Number(file.size_bytes)),
          active: file.id === activeFile?.id,
          onClick: () => {
            onSelectFile(file.id);
            setDetailsOpen(true);
          },
        };
      }),
    [filteredFiles, activeFile?.id, onSelectFile],
  );

  const handleFileDeleted = (deletedId: string) => {
    const remaining = allFiles.filter((item) => item.id !== deletedId);
    onSelectFile(remaining.at(0)?.id);
  };

  const loadError = filesQuery.error ? filesQuery.error.message : null;
  const showInspector = Boolean(activeFile) && detailsOpen;

  return (
    <AdminAppShell
      {...shellProps}
      sideBar={
        <ModuleSidebar
          title="Files"
          headerAction={
            <IconButton
              icon="upload"
              size="sm"
              variant="ghost"
              active={uploadOpen}
              label="Upload files"
              onClick={() => setUploadOpen((prev) => !prev)}
            />
          }
          tabs={FILE_TABS}
          activeTab={activeTab}
          onTabChange={(nextId) => {
            if (
              nextId === 'all' ||
              nextId === 'image' ||
              nextId === 'media' ||
              nextId === 'doc'
            ) {
              setActiveTab(nextId);
            }
          }}
          searchPlaceholder="Search files..."
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          rows={sidebarRows}
          emptyMessage={
            filesQuery.isPending
              ? 'Loading files…'
              : allFiles.length === 0
                ? 'No files uploaded yet.'
                : 'No files match the current filter.'
          }
        />
      }
      inspectorOpen={showInspector}
      onInspectorOpenChange={setDetailsOpen}
      inspectorTabs={INSPECTOR_TABS}
      inspectorPanels={
        activeFile
          ? {
              details: (
                <FileMetadataForm file={activeFile} onDeleted={handleFileDeleted} />
              ),
            }
          : undefined
      }
    >
      <FilesWorkspaceWidget
        files={allFiles}
        activeFile={activeFile}
        isLoading={filesQuery.isPending}
        loadError={loadError}
        onRetryLoad={() => {
          void filesQuery.refetch();
        }}
        uploadOpen={uploadOpen}
        onToggleUpload={() => setUploadOpen((prev) => !prev)}
        detailsOpen={showInspector}
        onToggleDetails={() => setDetailsOpen((prev) => !prev)}
        onSelectFile={(nextId) => {
          onSelectFile(nextId);
          setDetailsOpen(true);
        }}
      />
    </AdminAppShell>
  );
}
