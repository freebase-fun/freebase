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
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Dialog } from '@ds/components/primitives/Dialog';
import { DropdownItem, DropdownMenu } from '@ds/components/primitives/DropdownMenu';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Input } from '@ds/components/primitives/Input';
import { Spinner } from '@ds/components/primitives/Spinner';
import { Tooltip } from '@ds/components/primitives/Tooltip';
import { EmptyState } from '@ds/components/widgets/EmptyState';
import { ModuleSidebar, type SidebarRow } from '@ds/components/widgets/ModuleSidebar';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { deleteFile, fetchFileContentBlob, getFileContentStreamUrl } from '../api/files';
import { queryKeys } from '../api/query-keys';
import { deleteTable, fetchSchema, renameTable } from '../api/schema';
import type { SystemFileRecord, SystemUserRecord } from '../api/types';
import { FileQuickPreview } from '../components/displays/FileQuickPreview';
import { AdminAppShell } from '../components/shells/AdminAppShell';
import { DataExplorerWidget } from '../components/widgets/DataExplorerWidget';
import { DataRowFormDrawer } from '../components/widgets/DataRowFormDrawer';
import { ErdTableEditorModal } from '../components/widgets/ErdTableEditorModal';
import { FileDataItemInspector } from '../components/widgets/FileDataItemInspector';
import type { RelationPickerRequest } from '../components/widgets/RelationPickerField';
import { UserDataItemInspector } from '../components/widgets/UserDataItemInspector';
import { useAdminShellProps } from '../hooks/useAdminShellProps';
import { useNotificationsStore } from '../state/notifications-store';
import { useUiStore } from '../state/ui-store';
import styles from './DataPage.module.css';

const DATA_VIEW_OPTIONS: readonly ViewModeOption<'data' | 'schema'>[] = [
  { value: 'data', label: 'Data view', icon: 'table' },
  { value: 'schema', label: 'Schema view', icon: 'network' },
];

export interface DataPageProps {
  table?: string;
  filter?: string;
  onSelectTable: (table: string | undefined, filter?: string) => void;
  onOpenSchema?: (table?: string) => void;
}

export function DataPage({ table, filter, onSelectTable, onOpenSchema }: DataPageProps) {
  const shellProps = useAdminShellProps('data');
  const queryClient = useQueryClient();

  const schemaQuery = useQuery({
    queryKey: queryKeys.schema,
    queryFn: fetchSchema,
  });

  const allTables = useMemo(
    () => schemaQuery.data?.tables ?? [],
    [schemaQuery.data?.tables],
  );

  const fallbackTable = useMemo(() => allTables.find((t) => !t.isSystem), [allTables]);

  const activeTable = useMemo(() => {
    if (allTables.length === 0) {
      return undefined;
    }
    if (table) {
      const exact = allTables.find((t) => t.name === table);
      if (exact) {
        return exact;
      }
    }
    return fallbackTable;
  }, [allTables, table, fallbackTable]);

  useEffect(() => {
    if (!schemaQuery.data) {
      return;
    }
    if (!table) {
      if (fallbackTable) {
        onSelectTable(fallbackTable.name, filter);
      }
      return;
    }
    const exists = allTables.some((t) => t.name === table);
    if (!exists) {
      onSelectTable(fallbackTable?.name);
    }
  }, [schemaQuery.data, table, allTables, fallbackTable, filter, onSelectTable]);

  const [searchQuery, setSearchQuery] = useState('');
  const [pageError, setPageError] = useState<string | null>(null);

  const [drawerState, setDrawerState] = useState<
    { mode: 'create' } | { mode: 'edit'; row: Record<string, unknown> } | null
  >(null);

  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  const [pendingDeleteTable, setPendingDeleteTable] = useState<string | null>(null);

  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [previewFile, setPreviewFile] = useState<SystemFileRecord | null>(null);
  const [relationPicker, setRelationPicker] = useState<RelationPickerRequest | null>(
    null,
  );
  const [relationPickerFilter, setRelationPickerFilter] = useState<string | undefined>(
    undefined,
  );

  useEffect(() => {
    if (!drawerState) {
      setRelationPicker(null);
      setRelationPickerFilter(undefined);
    }
  }, [drawerState]);

  useEffect(() => {
    setRelationPicker(null);
    setRelationPickerFilter(undefined);
  }, [activeTable?.name]);
  const [overlayDownloading, setOverlayDownloading] = useState(false);
  const [overlayCopiedUrl, setOverlayCopiedUrl] = useState(false);
  const [overlayDeleteOpen, setOverlayDeleteOpen] = useState(false);

  const openCreateDialog = () => {
    setCreateDialogOpen(true);
  };

  useEffect(() => {
    setDrawerState(null);
    setPreviewFile(null);
    setOverlayDeleteOpen(false);
  }, [activeTable?.name]);

  const overlayDeleteMutation = useMutation({
    mutationFn: (target: SystemFileRecord) => deleteFile(target.id),
    onSuccess: async (_data, target) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.files() }),
        queryClient.invalidateQueries({ queryKey: ['table-rows', '/system/files'] }),
      ]);
      setOverlayDeleteOpen(false);
      setPreviewFile(null);
      setDrawerState((prev) =>
        prev?.mode === 'edit' && prev.row.id === target.id ? null : prev,
      );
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

  const openRenameDialog = (targetName: string) => {
    setRenameTarget(targetName);
    setRenameDraft(targetName);
    setRenameError(null);
    setRenameBusy(false);
  };

  const handleConfirmRename = async () => {
    if (!renameTarget || renameBusy) {
      return;
    }
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === renameTarget) {
      setRenameTarget(null);
      return;
    }

    setRenameBusy(true);
    setRenameError(null);
    try {
      const updated = await renameTable(renameTarget, trimmed);
      useUiStore.getState().renameErdPosition(renameTarget, updated.name);
      await queryClient.invalidateQueries({ queryKey: queryKeys.schema });
      const wasActive = activeTable?.name === renameTarget;
      setRenameTarget(null);
      if (wasActive) {
        onSelectTable(updated.name);
      }
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : 'Failed to rename table.');
    } finally {
      setRenameBusy(false);
    }
  };

  const selectFallbackAfterDelete = (deletedName: string) => {
    if (activeTable?.name !== deletedName) {
      return;
    }
    const remaining = allTables.filter((t) => t.name !== deletedName);
    const nextUserTable = remaining.find((t) => !t.isSystem);
    if (nextUserTable) {
      onSelectTable(nextUserTable.name);
    } else {
      onSelectTable(undefined);
    }
  };

  const handleRequestDeleteTable = (targetName: string) => {
    setPageError(null);
    setPendingDeleteTable(targetName);
  };

  const handleConfirmDeleteTable = async () => {
    if (!pendingDeleteTable) {
      return;
    }
    const targetName = pendingDeleteTable;
    setPageError(null);
    try {
      await deleteTable(targetName, { confirmDelete: true, cascade: true });
      useUiStore.getState().removeErdPosition(targetName);
      setPendingDeleteTable(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.schema });
      selectFallbackAfterDelete(targetName);
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Failed to delete table.');
      throw err;
    }
  };

  const [tableFilters, setTableFilters] = useState<FilterGroupValue | null>(null);
  const [tableSort, setTableSort] = useState<CollectionSortRule | null>(null);

  const sidebarRows: SidebarRow[] = useMemo(() => {
    const normalizedSearch = searchQuery.trim().toLowerCase();
    const getTableValue = (t: (typeof allTables)[number], fieldId: string): unknown => {
      if (fieldId === 'columnCount') return t.columns.length;
      return (t as unknown as Record<string, unknown>)[fieldId];
    };
    const filtered = allTables
      .filter((t) =>
        normalizedSearch.length === 0
          ? true
          : t.name.toLowerCase().includes(normalizedSearch),
      )
      .filter((t) => matchesCollectionFilter(t, tableFilters, getTableValue));
    const sorted = sortCollection(filtered, tableSort, getTableValue);

    const toRow = (t: (typeof allTables)[number]): SidebarRow => {
      const isUserMutableTable = !t.isSystem && !t.isView;
      return {
        id: t.name,
        label: t.name,
        icon: (
          <Icon name={t.isView ? 'eye' : t.isSystem ? 'shield' : 'table'} size={14} />
        ),
        active: t.name === activeTable?.name,
        onClick: () => onSelectTable(t.name),
        action: isUserMutableTable ? (
          <DropdownMenu trigger={<Icon name="more-horizontal" size={14} />}>
            <DropdownItem onClick={() => openRenameDialog(t.name)}>
              <Icon name="edit-2" size={14} />
              <span>Rename table</span>
            </DropdownItem>
            <DropdownItem danger onClick={() => handleRequestDeleteTable(t.name)}>
              <Icon name="trash-2" size={14} />
              <span>Delete table</span>
            </DropdownItem>
          </DropdownMenu>
        ) : undefined,
      };
    };

    const appRows = sorted.filter((t) => !t.isSystem).map(toRow);
    const systemRows = sorted.filter((t) => t.isSystem).map(toRow);

    const groups: SidebarRow[] = [];
    if (appRows.length > 0) {
      groups.push({
        id: 'app-tables',
        label: 'App tables',
        icon: <Icon name="table" size={14} />,
        badge: appRows.length,
        children: appRows,
      });
    }
    if (systemRows.length > 0) {
      groups.push({
        id: 'system-tables',
        label: 'System tables',
        icon: <Icon name="shield" size={14} />,
        badge: systemRows.length,
        children: systemRows,
      });
    }
    return groups;
  }, [allTables, searchQuery, tableFilters, tableSort, activeTable?.name, onSelectTable]);

  const sideBarContent = (
    <ModuleSidebar
      title="Tables"
      titleAccessory={
        <ViewModeToggle
          options={DATA_VIEW_OPTIONS}
          value="data"
          ariaLabel="Switch between Data and Schema view"
          onChange={(next) => {
            if (next === 'schema') {
              onOpenSchema?.(activeTable?.name);
            }
          }}
        />
      }
      headerAction={
        <IconButton
          icon="plus"
          size="sm"
          variant="ghost"
          label="New table"
          onClick={openCreateDialog}
        />
      }
      persistKey="studio-tables"
      defaultExpandedIds={
        table?.startsWith('system_') ? ['app-tables', 'system-tables'] : ['app-tables']
      }
      searchPlaceholder="Search tables..."
      searchValue={searchQuery}
      onSearchChange={setSearchQuery}
      collectionFilter={{
        value: tableFilters,
        fields: [
          {
            id: 'name',
            label: 'Table name',
            type: 'text',
            operators: ['_icontains', '_starts_with', '_eq', '_neq'],
          },
          {
            id: 'isView',
            label: 'SQL View',
            type: 'boolean',
            operators: ['_eq'],
          },
        ] satisfies readonly FilterFieldDefinition[],
        onChange: setTableFilters,
      }}
      collectionSort={{
        value: tableSort,
        fields: [
          { id: 'name', label: 'Name', kind: 'alpha' },
          { id: 'columnCount', label: 'Columns', kind: 'numeric' },
        ] satisfies readonly CollectionSortField[],
        onChange: setTableSort,
        label: 'Sort tables',
      }}
      rows={sidebarRows}
      emptyMessage={
        searchQuery.trim().length > 0 ? 'No matching tables' : 'No tables yet'
      }
    />
  );

  const inspectorOpen = drawerState !== null && activeTable !== undefined;

  const isFilesEdit =
    drawerState?.mode === 'edit' && activeTable?.name === 'system_files';
  const isUsersEdit =
    drawerState?.mode === 'edit' && activeTable?.name === 'system_users';

  const editingFile = isFilesEdit
    ? (drawerState.row as unknown as SystemFileRecord)
    : null;
  const editingUser = isUsersEdit
    ? (drawerState.row as unknown as SystemUserRecord)
    : null;

  const inspectorTitle =
    drawerState?.mode === 'create'
      ? activeTable?.name === 'system_files'
        ? 'New file'
        : activeTable?.name === 'system_users'
          ? 'New user'
          : undefined
      : editingFile
        ? editingFile.title?.trim() || editingFile.original_filename
        : editingUser
          ? (editingUser.email ?? editingUser.id.slice(0, 8))
          : undefined;

  const focusOverlayNode = relationPicker ? (
    <FocusPointOverlay
      open
      fullWidth
      backLabel={`Back to ${activeTable?.name ?? 'table'}`}
      ariaLabel={`Select ${relationPicker.referencedTable.name}`}
      onClose={() => {
        setRelationPicker(null);
        setRelationPickerFilter(undefined);
      }}
      headerActions={
        <div className={styles.overlayActions}>
          <span className={styles.pickerHint}>
            Click a row to link {relationPicker.fieldLabel}
          </span>
          {relationPicker.nullable && relationPicker.currentValue ? (
            <Button
              type="button"
              small
              secondary
              onClick={() => {
                relationPicker.onSelect(null);
                setRelationPicker(null);
                setRelationPickerFilter(undefined);
              }}
            >
              Clear
            </Button>
          ) : null}
        </div>
      }
    >
      <div className={styles.pickerOverlayBody}>
        <DataExplorerWidget
          table={relationPicker.referencedTable}
          allTables={allTables}
          filter={relationPickerFilter}
          onChangeFilter={setRelationPickerFilter}
          onNavigateTable={() => undefined}
          onOpenCreateRow={() => undefined}
          onOpenEditRow={() => undefined}
          pickMode={{
            selectedValue: relationPicker.currentValue,
            targetColumn: relationPicker.referencedColumn,
            onPick: (pickedValue) => {
              relationPicker.onSelect(pickedValue);
              setRelationPicker(null);
              setRelationPickerFilter(undefined);
            },
          }}
        />
      </div>
    </FocusPointOverlay>
  ) : previewFile ? (
    <FocusPointOverlay
      open
      fullWidth
      backLabel="Back to system_files"
      ariaLabel={`Preview ${previewFile.title ?? previewFile.original_filename}`}
      onClose={() => setPreviewFile(null)}
      headerActions={
        <div className={styles.overlayActions}>
          <Tooltip
            content={overlayDownloading ? 'Downloading…' : 'Download file'}
            side="bottom"
          >
            <IconButton
              icon="download"
              size="sm"
              variant="ghost"
              disabled={overlayDownloading}
              label={overlayDownloading ? 'Downloading…' : 'Download file'}
              onClick={() => {
                void handleOverlayDownload(previewFile);
              }}
            />
          </Tooltip>
          <Tooltip
            content={overlayCopiedUrl ? 'Copied URL' : 'Copy content URL'}
            side="bottom"
          >
            <IconButton
              icon={overlayCopiedUrl ? 'check' : 'copy'}
              size="sm"
              variant="ghost"
              label={overlayCopiedUrl ? 'Copied URL' : 'Copy content URL'}
              onClick={() => {
                void handleOverlayCopyUrl(previewFile);
              }}
            />
          </Tooltip>
          <Tooltip content="Delete file" side="bottom">
            <IconButton
              icon="trash-2"
              size="sm"
              variant="ghost"
              disabled={overlayDeleteMutation.isPending}
              label="Delete file"
              onClick={() => setOverlayDeleteOpen(true)}
            />
          </Tooltip>
        </div>
      }
    >
      <FileQuickPreview file={previewFile} />
    </FocusPointOverlay>
  ) : undefined;

  return (
    <AdminAppShell
      {...shellProps}
      sideBar={sideBarContent}
      inspectorTitle={inspectorTitle}
      inspectorOpen={inspectorOpen}
      onInspectorOpenChange={(open) => {
        if (!open) {
          setDrawerState(null);
        }
      }}
      inspectorTabs={
        drawerState && activeTable
          ? [
              {
                id: 'row-form',
                label: drawerState.mode === 'create' ? 'New row' : 'Details',
                icon: drawerState.mode === 'create' ? 'plus' : 'layers',
              },
            ]
          : undefined
      }
      focusOverlay={focusOverlayNode}
      topBarBanner={
        pageError ? (
          <AlertBanner variant="warning" onDismiss={() => setPageError(null)}>
            {pageError}
          </AlertBanner>
        ) : schemaQuery.error ? (
          <AlertBanner
            variant="warning"
            action={{
              label: 'Retry',
              onClick: () => {
                void schemaQuery.refetch();
              },
            }}
          >
            {schemaQuery.error instanceof Error
              ? schemaQuery.error.message
              : 'Failed to load database schema.'}
          </AlertBanner>
        ) : undefined
      }
      inspector={
        drawerState && activeTable ? (
          activeTable.name === 'system_files' ? (
            <FileDataItemInspector
              table={activeTable}
              mode={drawerState.mode}
              initialRow={drawerState.mode === 'edit' ? drawerState.row : undefined}
              onClose={() => setDrawerState(null)}
              onSaved={(savedRow) => {
                if (savedRow) setDrawerState({ mode: 'edit', row: savedRow });
              }}
              onDeleted={(deletedId) => {
                setDrawerState(null);
                if (previewFile?.id === deletedId) setPreviewFile(null);
              }}
              onOpenPreview={(file) => setPreviewFile(file)}
            />
          ) : activeTable.name === 'system_users' ? (
            <UserDataItemInspector
              table={activeTable}
              mode={drawerState.mode}
              initialRow={drawerState.mode === 'edit' ? drawerState.row : undefined}
              onClose={() => setDrawerState(null)}
              onSaved={(savedRow) => {
                if (savedRow) setDrawerState({ mode: 'edit', row: savedRow });
              }}
              onDeleted={() => setDrawerState(null)}
            />
          ) : (
            <DataRowFormDrawer
              table={activeTable}
              mode={drawerState.mode}
              initialRow={drawerState.mode === 'edit' ? drawerState.row : undefined}
              onClose={() => setDrawerState(null)}
              onNavigateTable={(targetTable, targetFilter) => {
                setDrawerState(null);
                onSelectTable(targetTable, targetFilter);
              }}
              onOpenRelationPicker={(req) => {
                setRelationPickerFilter(undefined);
                setRelationPicker(req);
              }}
            />
          )
        ) : undefined
      }
    >
      {schemaQuery.isLoading ? (
        <Spinner size={28} blockHeight={320} label="Loading schema" />
      ) : activeTable ? (
        <DataExplorerWidget
          table={activeTable}
          allTables={allTables}
          filter={filter}
          onChangeFilter={(nextFilter) => onSelectTable(activeTable.name, nextFilter)}
          onNavigateTable={(targetTable, targetFilter) =>
            onSelectTable(targetTable, targetFilter)
          }
          onOpenCreateRow={() => setDrawerState({ mode: 'create' })}
          onOpenEditRow={(row) => setDrawerState({ mode: 'edit', row })}
          onOpenPreviewFile={(file) => setPreviewFile(file)}
          onCloseRowInspector={() =>
            setDrawerState((prev) => (prev?.mode === 'edit' ? null : prev))
          }
          onRequestRenameTable={openRenameDialog}
          onRequestDeleteTable={handleRequestDeleteTable}
        />
      ) : (
        <div className={styles.emptyWrap}>
          <EmptyState message="No tables yet. Use + in the sidebar to create your first table." />
        </div>
      )}

      <ErdTableEditorModal
        open={createDialogOpen}
        onOpenChange={setCreateDialogOpen}
        allTables={allTables}
        mode="create-table"
        title={
          allTables.some((t) => !t.isSystem)
            ? 'Create new table'
            : 'Create your first table'
        }
        onCreated={(created) => {
          onSelectTable(created.name);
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

      {renameTarget !== null ? (
        <Dialog
          open
          portal
          preventClose={renameBusy}
          onOpenChange={(nextOpen) => {
            if (!nextOpen && !renameBusy) {
              setRenameTarget(null);
            }
          }}
          title={`Rename table "${renameTarget}"`}
          maxWidth="420px"
          actions={
            <>
              <Button
                kind="info"
                outlined
                small
                disabled={renameBusy}
                onClick={() => setRenameTarget(null)}
              >
                Cancel
              </Button>
              <Button
                kind="primary"
                small
                disabled={renameBusy || renameDraft.trim().length === 0}
                onClick={() => void handleConfirmRename()}
              >
                {renameBusy ? 'Renaming…' : 'Rename table'}
              </Button>
            </>
          }
        >
          <Input
            value={renameDraft}
            placeholder="New table name"
            aria-label="New table name"
            disabled={renameBusy}
            onChange={(e) => setRenameDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleConfirmRename();
              }
            }}
          />
          {renameError ? (
            <AlertBanner variant="warning" hideIcon>
              {renameError}
            </AlertBanner>
          ) : null}
        </Dialog>
      ) : null}

      {pendingDeleteTable !== null ? (
        <ConfirmDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              setPendingDeleteTable(null);
            }
          }}
          title={`Delete table "${pendingDeleteTable}"?`}
          description={`Deleting "${pendingDeleteTable}" will permanently drop the table, all of its rows, and any incoming foreign keys.`}
          confirmLabel="Delete table"
          variant="destructive"
          onConfirm={handleConfirmDeleteTable}
        />
      ) : null}
    </AdminAppShell>
  );
}
