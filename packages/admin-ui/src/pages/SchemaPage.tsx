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
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Tooltip } from '@ds/components/primitives/Tooltip';
import { ModuleSidebar, type SidebarRow } from '@ds/components/widgets/ModuleSidebar';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { queryKeys } from '../api/query-keys';
import { fetchSchema } from '../api/schema';
import type { ManagedTableMetadata } from '../api/types';
import { SchemaInspectorPane } from '../components/displays/SchemaInspectorPane';
import { DataRowFormDrawer } from '../components/widgets/DataRowFormDrawer';
import { FileDataItemInspector } from '../components/widgets/FileDataItemInspector';
import { SchemaRelationshipModal } from '../components/inputs/SchemaRelationshipModal';
import { ErdTableEditorModal } from '../components/widgets/ErdTableEditorModal';
import { AdminAppShell } from '../components/shells/AdminAppShell';
import { DataExplorerWidget } from '../components/widgets/DataExplorerWidget';
import { SchemaCanvasWidget } from '../components/widgets/SchemaCanvasWidget';
import { UserDataItemInspector } from '../components/widgets/UserDataItemInspector';
import { useAdminShellProps } from '../hooks/useAdminShellProps';

export interface SchemaPageProps {
  table?: string;
  onSelectTable: (table: string | undefined) => void;
  onOpenTableData: (table: string) => void;
}

const SCHEMA_VIEW_OPTIONS: readonly ViewModeOption<'data' | 'schema'>[] = [
  { value: 'data', label: 'Data view', icon: 'table' },
  { value: 'schema', label: 'Schema view', icon: 'network' },
];

export function SchemaPage({
  table: selectedTableName,
  onSelectTable,
  onOpenTableData,
}: SchemaPageProps) {
  const shellProps = useAdminShellProps('schema');
  const queryClient = useQueryClient();

  const schemaQuery = useQuery({
    queryKey: queryKeys.schema,
    queryFn: fetchSchema,
  });

  const allTables = useMemo<ManagedTableMetadata[]>(
    () => schemaQuery.data?.tables ?? [],
    [schemaQuery.data?.tables],
  );
  const warnings = useMemo(
    () => schemaQuery.data?.warnings ?? [],
    [schemaQuery.data?.warnings],
  );

  const [sidebarSearch, setSidebarSearch] = useState('');
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(Boolean(selectedTableName));
  const [focusRequestCounter, setFocusRequestCounter] = useState(0);

  const [createTableModalOpen, setCreateTableModalOpen] = useState(false);
  const [relModalState, setRelModalState] = useState<{
    open: boolean;
    sourceTable?: string;
    targetTable?: string;
    sourceColumn?: string;
  }>({ open: false });

  const [dataOverlayState, setDataOverlayState] = useState<{
    tableName: string;
    filter?: string;
  } | null>(null);

  const [rowDrawerState, setRowDrawerState] = useState<
    { mode: 'create' } | { mode: 'edit'; row: Record<string, unknown> } | null
  >(null);

  const overlayTable = useMemo(
    () =>
      dataOverlayState
        ? allTables.find((t) => t.name === dataOverlayState.tableName)
        : undefined,
    [allTables, dataOverlayState],
  );

  const handleOpenTableDataOverlay = useCallback((tableName: string) => {
    setRowDrawerState(null);
    setDataOverlayState({ tableName });
  }, []);

  const handleCloseTableDataOverlay = useCallback(() => {
    setRowDrawerState(null);
    setDataOverlayState(null);
  }, []);

  useEffect(() => {
    if (selectedTableName) {
      setInspectorOpen(true);
    }
  }, [selectedTableName]);

  const invalidateSchema = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.schema });
  }, [queryClient]);

  const selectedTable = useMemo(
    () =>
      selectedTableName ? allTables.find((t) => t.name === selectedTableName) : undefined,
    [allTables, selectedTableName],
  );

  const [sidebarFilters, setSidebarFilters] = useState<FilterGroupValue | null>(null);
  const [sidebarSort, setSidebarSort] = useState<CollectionSortRule | null>(null);

  // Sidebar table list grouped into collapsible App tables & System tables
  const sidebarRows = useMemo<SidebarRow[]>(() => {
    const query = sidebarSearch.trim().toLowerCase();
    const getTableValue = (t: ManagedTableMetadata, fieldId: string): unknown => {
      if (fieldId === 'columnCount') return t.columns.length;
      return (t as unknown as Record<string, unknown>)[fieldId];
    };
    const filtered = (
      query ? allTables.filter((t) => t.name.toLowerCase().includes(query)) : allTables
    ).filter((t) => matchesCollectionFilter(t, sidebarFilters, getTableValue));

    const sorted = sortCollection(filtered, sidebarSort, getTableValue);

    const toRow = (t: ManagedTableMetadata): SidebarRow => ({
      id: t.name,
      label: t.name,
      icon: <Icon name={t.isView ? 'eye' : t.isSystem ? 'shield' : 'table'} size={14} />,
      active: t.name === selectedTableName,
      sortable: false,
      onClick: () => {
        onSelectTable(t.name);
        setInspectorOpen(true);
        setFocusRequestCounter((c) => c + 1);
      },
    });

    const appRows = sorted.filter((t) => !t.isSystem).map(toRow);
    const systemRows = sorted.filter((t) => t.isSystem).map(toRow);

    const groups: SidebarRow[] = [];
    if (appRows.length > 0) {
      groups.push({
        id: 'app-tables',
        label: 'App tables',
        icon: <Icon name="table" size={14} />,
        badge: appRows.length,
        sortable: false,
        children: appRows,
      });
    }
    if (systemRows.length > 0) {
      groups.push({
        id: 'system-tables',
        label: 'System tables',
        icon: <Icon name="shield" size={14} />,
        badge: systemRows.length,
        sortable: false,
        children: systemRows,
      });
    }
    return groups;
  }, [
    allTables,
    sidebarSearch,
    sidebarFilters,
    sidebarSort,
    selectedTableName,
    onSelectTable,
  ]);

  const handleCanvasSelectTable = useCallback(
    (nextTable: string | undefined) => {
      onSelectTable(nextTable);
      setInspectorOpen(Boolean(nextTable));
    },
    [onSelectTable],
  );

  const handleOpenRelationshipModal = useCallback(
    (sourceTable?: string, targetTable?: string, sourceColumn?: string) => {
      setRelModalState({
        open: true,
        sourceTable,
        targetTable,
        sourceColumn,
      });
    },
    [],
  );

  const loadErrorMessage = schemaQuery.error ? schemaQuery.error.message : null;

  const sideBarNode = (
    <ModuleSidebar
      title="Tables"
      titleAccessory={
        <ViewModeToggle
          options={SCHEMA_VIEW_OPTIONS}
          value="schema"
          ariaLabel="Switch between Data and Schema view"
          onChange={(next) => {
            if (next === 'data') {
              onOpenTableData(
                selectedTableName ?? allTables.find((t) => !t.isSystem)?.name ?? '',
              );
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
          onClick={() => setCreateTableModalOpen(true)}
        />
      }
      persistKey="studio-tables"
      defaultExpandedIds={['app-tables']}
      searchPlaceholder="Search tables..."
      searchValue={sidebarSearch}
      onSearchChange={setSidebarSearch}
      collectionFilter={{
        value: sidebarFilters,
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
        onChange: setSidebarFilters,
      }}
      collectionSort={{
        value: sidebarSort,
        fields: [
          { id: 'name', label: 'Name', kind: 'alpha' },
          { id: 'columnCount', label: 'Columns', kind: 'numeric' },
        ] satisfies readonly CollectionSortField[],
        onChange: setSidebarSort,
        label: 'Sort tables',
      }}
      rows={sidebarRows}
      emptyMessage={
        schemaQuery.isLoading
          ? 'Loading tables…'
          : schemaQuery.isError
            ? 'Failed to load tables.'
            : sidebarSearch.trim()
              ? 'No tables match your search.'
              : 'No tables yet.'
      }
    />
  );

  const inspectorNode = selectedTable ? (
    <SchemaInspectorPane
      table={selectedTable}
      allTables={allTables}
      warnings={warnings}
      onOpenTableData={handleOpenTableDataOverlay}
      onOpenRelationshipModal={(source) => handleOpenRelationshipModal(source)}
      onSchemaChanged={invalidateSchema}
      onTableDeleted={(deleted) => {
        if (selectedTableName === deleted) {
          onSelectTable(undefined);
          setInspectorOpen(false);
        }
        if (dataOverlayState?.tableName === deleted) {
          handleCloseTableDataOverlay();
        }
      }}
    />
  ) : undefined;

  const isRowDrawerActive = Boolean(overlayTable && rowDrawerState);

  const focusOverlayNode = overlayTable ? (
    <FocusPointOverlay
      open
      fullWidth
      backLabel="Back to Schema"
      ariaLabel={`${overlayTable.name} table data`}
      onClose={handleCloseTableDataOverlay}
      headerActions={
        <Tooltip side="bottom" content="Open in Data">
          <IconButton
            icon="external-link"
            size="sm"
            variant="ghost"
            label="Open in Data"
            onClick={() => {
              const target = overlayTable.name;
              handleCloseTableDataOverlay();
              onOpenTableData(target);
            }}
          />
        </Tooltip>
      }
    >
      <DataExplorerWidget
        table={overlayTable}
        allTables={allTables}
        filter={dataOverlayState?.filter}
        onChangeFilter={(nextFilter) =>
          setDataOverlayState((prev) => (prev ? { ...prev, filter: nextFilter } : null))
        }
        onNavigateTable={(targetTable, targetFilter) => {
          setRowDrawerState(null);
          setDataOverlayState({ tableName: targetTable, filter: targetFilter });
        }}
        onOpenCreateRow={() => setRowDrawerState({ mode: 'create' })}
        onOpenEditRow={(row) => setRowDrawerState({ mode: 'edit', row })}
      />
    </FocusPointOverlay>
  ) : undefined;

  return (
    <>
      <AdminAppShell
        {...shellProps}
        sideBar={sideBarNode}
        topBarBanner={
          loadErrorMessage ? (
            <AlertBanner
              variant="warning"
              action={{
                label: 'Retry',
                onClick: () => {
                  void schemaQuery.refetch();
                },
              }}
            >
              Failed to load schema: {loadErrorMessage}
            </AlertBanner>
          ) : undefined
        }
        focusOverlay={focusOverlayNode}
        inspectorTitle={
          isRowDrawerActive && rowDrawerState
            ? rowDrawerState.mode === 'create'
              ? `New ${overlayTable?.name ?? ''} row`
              : `Edit ${overlayTable?.name ?? ''} row`
            : 'Inspector'
        }
        inspectorTabs={
          isRowDrawerActive
            ? [
                {
                  id: 'row',
                  label: rowDrawerState?.mode === 'create' ? 'New row' : 'Edit row',
                  icon: 'edit-2',
                },
              ]
            : selectedTable
              ? [{ id: 'details', label: selectedTable.name, icon: 'table' }]
              : undefined
        }
        inspectorPanels={
          isRowDrawerActive && overlayTable && rowDrawerState
            ? {
                row:
                  overlayTable.name === 'system_files' ? (
                    <FileDataItemInspector
                      table={overlayTable}
                      mode={rowDrawerState.mode}
                      initialRow={
                        rowDrawerState.mode === 'edit' ? rowDrawerState.row : undefined
                      }
                      onClose={() => setRowDrawerState(null)}
                      onSaved={(savedRow) => {
                        if (savedRow) {
                          setRowDrawerState({ mode: 'edit', row: savedRow });
                        }
                      }}
                      onDeleted={() => setRowDrawerState(null)}
                      onNavigateTable={(targetTable, targetFilter) => {
                        setRowDrawerState(null);
                        setDataOverlayState({
                          tableName: targetTable,
                          filter: targetFilter,
                        });
                      }}
                    />
                  ) : overlayTable.name === 'system_users' ? (
                    <UserDataItemInspector
                      table={overlayTable}
                      mode={rowDrawerState.mode}
                      initialRow={
                        rowDrawerState.mode === 'edit' ? rowDrawerState.row : undefined
                      }
                      onClose={() => setRowDrawerState(null)}
                      onSaved={(savedRow) => {
                        if (savedRow) {
                          setRowDrawerState({ mode: 'edit', row: savedRow });
                        }
                      }}
                      onDeleted={() => setRowDrawerState(null)}
                      onNavigateTable={(targetTable, targetFilter) => {
                        setRowDrawerState(null);
                        setDataOverlayState({
                          tableName: targetTable,
                          filter: targetFilter,
                        });
                      }}
                    />
                  ) : (
                    <DataRowFormDrawer
                      table={overlayTable}
                      mode={rowDrawerState.mode}
                      initialRow={
                        rowDrawerState.mode === 'edit' ? rowDrawerState.row : undefined
                      }
                      onClose={() => setRowDrawerState(null)}
                      onSaved={(savedRow) => {
                        if (savedRow) {
                          setRowDrawerState({ mode: 'edit', row: savedRow });
                        }
                      }}
                      onNavigateTable={(targetTable, targetFilter) => {
                        setRowDrawerState(null);
                        setDataOverlayState({
                          tableName: targetTable,
                          filter: targetFilter,
                        });
                      }}
                    />
                  ),
              }
            : selectedTable && inspectorNode
              ? { details: inspectorNode }
              : undefined
        }
        inspectorOpen={isRowDrawerActive || (Boolean(selectedTable) && inspectorOpen)}
        onInspectorOpenChange={(open) => {
          if (isRowDrawerActive) {
            if (!open) {
              setRowDrawerState(null);
            }
            return;
          }
          setInspectorOpen(open);
          if (!open) {
            onSelectTable(undefined);
          }
        }}
      >
        <SchemaCanvasWidget
          visibleTables={allTables}
          isLoading={schemaQuery.isLoading}
          loadError={loadErrorMessage}
          onRetry={() => void schemaQuery.refetch()}
          selectedTable={selectedTableName}
          focusRequestCounter={focusRequestCounter}
          onSelectTable={handleCanvasSelectTable}
          onOpenTableData={handleOpenTableDataOverlay}
          onOpenRelationshipModal={handleOpenRelationshipModal}
          onSchemaChanged={invalidateSchema}
          onTableDeleted={(deleted) => {
            if (selectedTableName === deleted) {
              onSelectTable(undefined);
              setInspectorOpen(false);
            }
            if (dataOverlayState?.tableName === deleted) {
              handleCloseTableDataOverlay();
            }
          }}
        />
      </AdminAppShell>

      <ErdTableEditorModal
        open={createTableModalOpen}
        onOpenChange={setCreateTableModalOpen}
        allTables={allTables}
        mode="create-table"
        onCreated={async (created) => {
          await invalidateSchema();
          onSelectTable(created.name);
          setInspectorOpen(true);
          setFocusRequestCounter((c) => c + 1);
        }}
      />

      <SchemaRelationshipModal
        open={relModalState.open}
        onOpenChange={(open) => setRelModalState((prev) => ({ ...prev, open }))}
        tables={allTables}
        defaultSourceTable={relModalState.sourceTable}
        defaultTargetTable={relModalState.targetTable}
        defaultSourceColumn={relModalState.sourceColumn}
        onCreated={invalidateSchema}
      />
    </>
  );
}
