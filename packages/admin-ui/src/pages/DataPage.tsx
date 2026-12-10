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
import { Card } from '@ds/components/primitives/Card';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Dialog } from '@ds/components/primitives/Dialog';
import { DropdownItem, DropdownMenu } from '@ds/components/primitives/DropdownMenu';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Input } from '@ds/components/primitives/Input';
import { Spinner } from '@ds/components/primitives/Spinner';
import { Text } from '@ds/components/primitives/Text';
import { ModuleSidebar, type SidebarRow } from '@ds/components/widgets/ModuleSidebar';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { queryKeys } from '../api/query-keys';
import { createTable, deleteTable, fetchSchema, renameTable } from '../api/schema';
import { DataRowFormDrawer } from '../components/widgets/DataRowFormDrawer';
import { AdminAppShell } from '../components/shells/AdminAppShell';
import { DataExplorerWidget } from '../components/widgets/DataExplorerWidget';
import { useAdminShellProps } from '../hooks/useAdminShellProps';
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
  const [createDraft, setCreateDraft] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const openCreateDialog = () => {
    setCreateDraft('');
    setCreateError(null);
    setCreateBusy(false);
    setCreateDialogOpen(true);
  };

  const handleConfirmCreateDialog = async () => {
    const trimmed = createDraft.trim();
    if (!trimmed || createBusy) {
      return;
    }
    setCreateBusy(true);
    setCreateError(null);
    try {
      await handleCreateTable(trimmed);
      setCreateDialogOpen(false);
      setCreateDraft('');
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Failed to create table.');
    } finally {
      setCreateBusy(false);
    }
  };

  useEffect(() => {
    setDrawerState(null);
  }, [activeTable?.name]);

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

  const handleCreateTable = async (newTableName: string) => {
    const created = await createTable({
      name: newTableName,
      primaryKey: 'uuid',
      timestamps: true,
    });
    await queryClient.invalidateQueries({ queryKey: queryKeys.schema });
    onSelectTable(created.name);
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

  return (
    <AdminAppShell
      {...shellProps}
      sideBar={sideBarContent}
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
                label:
                  drawerState.mode === 'create'
                    ? `New ${activeTable.name} row`
                    : `Edit ${activeTable.name} row`,
                icon: drawerState.mode === 'create' ? 'plus' : 'edit-2',
              },
            ]
          : undefined
      }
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
          <DataRowFormDrawer
            table={activeTable}
            mode={drawerState.mode}
            initialRow={drawerState.mode === 'edit' ? drawerState.row : undefined}
            onClose={() => setDrawerState(null)}
          />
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
          onRequestRenameTable={openRenameDialog}
          onRequestDeleteTable={handleRequestDeleteTable}
        />
      ) : (
        <div className={styles.emptyWrap}>
          <Card>
            <div className={styles.emptyBody}>
              <span className={styles.emptyIcon} aria-hidden>
                <Icon name="table" size={22} color="var(--fg-muted)" />
              </span>
              <Text preset="heading-lg">No tables yet</Text>
              <Text preset="body-sm" color="muted">
                Create your first Postgres table to start storing rows.
              </Text>
              <Button kind="primary" small onClick={openCreateDialog}>
                Create your first table
              </Button>
            </div>
          </Card>
        </div>
      )}

      {createDialogOpen ? (
        <Dialog
          open
          portal
          preventClose={createBusy}
          onOpenChange={(nextOpen) => {
            if (!nextOpen && !createBusy) {
              setCreateDialogOpen(false);
            }
          }}
          title={
            allTables.some((t) => !t.isSystem)
              ? 'Create new table'
              : 'Create your first table'
          }
          maxWidth="420px"
          actions={
            <>
              <Button
                kind="info"
                outlined
                small
                disabled={createBusy}
                onClick={() => setCreateDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button
                kind="primary"
                small
                disabled={createBusy || createDraft.trim().length === 0}
                onClick={() => void handleConfirmCreateDialog()}
              >
                {createBusy ? 'Creating…' : 'Create table'}
              </Button>
            </>
          }
        >
          <Input
            value={createDraft}
            placeholder="Table name"
            aria-label="Table name"
            disabled={createBusy}
            onChange={(e) => setCreateDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleConfirmCreateDialog();
              }
            }}
          />
          {createError ? (
            <AlertBanner variant="warning" hideIcon>
              {createError}
            </AlertBanner>
          ) : null}
        </Dialog>
      ) : null}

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
