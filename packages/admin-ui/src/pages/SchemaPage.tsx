import { Icon } from '@ds/components/primitives/Icon';
import { ModuleSidebar, type SidebarRow } from '@ds/components/widgets/ModuleSidebar';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { queryKeys } from '../api/query-keys';
import { createTable, fetchSchema } from '../api/schema';
import type { ManagedColumnMetadata, ManagedTableMetadata } from '../api/types';
import { SchemaInspectorPane } from '../components/displays/SchemaInspectorPane';
import { DataColumnModal } from '../components/inputs/DataColumnModal';
import { InlineCreateTableFooter } from '../components/inputs/InlineCreateTableFooter';
import { SchemaCreateTableModal } from '../components/inputs/SchemaCreateTableModal';
import { SchemaRelationshipModal } from '../components/inputs/SchemaRelationshipModal';
import { AdminAppShell } from '../components/shells/AdminAppShell';
import { SchemaCanvasWidget } from '../components/widgets/SchemaCanvasWidget';
import { useAdminShellProps } from '../hooks/useAdminShellProps';

export interface SchemaPageProps {
  table?: string;
  onSelectTable: (table: string | undefined) => void;
  onOpenTableData: (table: string) => void;
}

type SchemaSidebarTab = 'user' | 'all';

const SIDEBAR_TABS: { id: SchemaSidebarTab; label: string }[] = [
  { id: 'user', label: 'User Tables' },
  { id: 'all', label: 'All (+ System)' },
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

  const [sidebarTab, setSidebarTab] = useState<SchemaSidebarTab>('user');
  const [sidebarSearch, setSidebarSearch] = useState('');
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(Boolean(selectedTableName));
  const [focusRequestCounter, setFocusRequestCounter] = useState(0);

  const [createTableModalOpen, setCreateTableModalOpen] = useState(false);
  const [relModalState, setRelModalState] = useState<{
    open: boolean;
    sourceTable?: string;
    targetTable?: string;
  }>({ open: false });

  const [columnModalState, setColumnModalState] = useState<{
    open: boolean;
    tableName: string | null;
    mode: 'create' | 'edit';
    column?: ManagedColumnMetadata;
  }>({ open: false, tableName: null, mode: 'create' });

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

  const columnModalTable = useMemo(
    () =>
      columnModalState.tableName
        ? allTables.find((t) => t.name === columnModalState.tableName)
        : undefined,
    [allTables, columnModalState.tableName],
  );

  const handleOpenAddColumnModal = useCallback((targetTable: ManagedTableMetadata) => {
    setColumnModalState({
      open: true,
      tableName: targetTable.name,
      mode: 'create',
    });
  }, []);

  const handleOpenEditColumnModal = useCallback(
    (targetTable: ManagedTableMetadata, column: ManagedColumnMetadata) => {
      setColumnModalState({
        open: true,
        tableName: targetTable.name,
        mode: 'edit',
        column,
      });
    },
    [],
  );

  // Sidebar table list filtered by tab + search query
  const sidebarRows = useMemo<SidebarRow[]>(() => {
    const query = sidebarSearch.trim().toLowerCase();
    const tabFiltered =
      sidebarTab === 'all' ? allTables : allTables.filter((t) => !t.isSystem);
    const searchFiltered = query
      ? tabFiltered.filter((t) => t.name.toLowerCase().includes(query))
      : tabFiltered;

    return searchFiltered.map((t) => ({
      id: t.name,
      label: t.name,
      icon: <Icon name={t.isView ? 'eye' : t.isSystem ? 'shield' : 'table'} size={14} />,
      badge: t.columns.length,
      active: t.name === selectedTableName,
      sortable: false,
      onClick: () => {
        onSelectTable(t.name);
        setInspectorOpen(true);
        setFocusRequestCounter((c) => c + 1);
      },
    }));
  }, [allTables, sidebarTab, sidebarSearch, selectedTableName, onSelectTable]);

  // Visible tables on ERD canvas:
  // - 'all': all tables
  // - 'user': all user tables + selected table (if system) + any system_* table referenced by a visible FK or relation
  const visibleCanvasTables = useMemo<ManagedTableMetadata[]>(() => {
    if (sidebarTab === 'all') {
      return allTables;
    }

    const baseSet = new Set<string>();
    for (const t of allTables) {
      if (!t.isSystem || t.name === selectedTableName) {
        baseSet.add(t.name);
      }
    }

    // Pull in any system_* table referenced by a visible table's FK or relation
    const referencedNames = new Set<string>();
    for (const t of allTables) {
      if (!baseSet.has(t.name)) {
        continue;
      }
      for (const fk of t.foreignKeys) {
        referencedNames.add(fk.referencedTable);
      }
      for (const rel of t.relations) {
        if (rel.kind === 'polymorphic') {
          for (const allowed of rel.allowedTables) {
            referencedNames.add(allowed);
          }
        } else if (rel.kind === 'many-to-many') {
          referencedNames.add(rel.targetTable);
          referencedNames.add(rel.junctionTable);
        }
      }
    }

    return allTables.filter((t) => baseSet.has(t.name) || referencedNames.has(t.name));
  }, [allTables, sidebarTab, selectedTableName]);

  const handleInlineCreateTable = useCallback(
    async (name: string) => {
      const created = await createTable({
        name,
        primaryKey: 'uuid',
        timestamps: true,
      });
      await invalidateSchema();
      onSelectTable(created.name);
      setInspectorOpen(true);
      setFocusRequestCounter((c) => c + 1);
    },
    [invalidateSchema, onSelectTable],
  );

  const handleCanvasSelectTable = useCallback(
    (nextTable: string | undefined) => {
      onSelectTable(nextTable);
      setInspectorOpen(Boolean(nextTable));
    },
    [onSelectTable],
  );

  const handleOpenRelationshipModal = useCallback(
    (sourceTable?: string, targetTable?: string) => {
      setRelModalState({
        open: true,
        sourceTable,
        targetTable,
      });
    },
    [],
  );

  const loadErrorMessage = schemaQuery.error ? schemaQuery.error.message : null;

  const sideBarNode = (
    <ModuleSidebar
      title="Schema"
      tabs={SIDEBAR_TABS}
      activeTab={sidebarTab}
      onTabChange={(id) => setSidebarTab(id === 'all' ? 'all' : 'user')}
      searchPlaceholder="Search tables..."
      searchValue={sidebarSearch}
      onSearchChange={setSidebarSearch}
      rows={sidebarRows}
      emptyMessage={
        schemaQuery.isLoading
          ? 'Loading tables…'
          : schemaQuery.isError
            ? 'Failed to load tables.'
            : sidebarSearch.trim()
              ? 'No tables match your search.'
              : sidebarTab === 'user'
                ? 'No user tables yet. Create one below.'
                : 'No tables found.'
      }
      footer={<InlineCreateTableFooter onCreateTable={handleInlineCreateTable} />}
    />
  );

  const inspectorNode = selectedTable ? (
    <SchemaInspectorPane
      table={selectedTable}
      allTables={allTables}
      warnings={warnings}
      onOpenTableData={onOpenTableData}
      onAddColumn={() => handleOpenAddColumnModal(selectedTable)}
      onEditColumn={(col) => handleOpenEditColumnModal(selectedTable, col)}
      onOpenRelationshipModal={(source) => handleOpenRelationshipModal(source)}
      onSchemaChanged={invalidateSchema}
      onTableDeleted={(deleted) => {
        if (selectedTableName === deleted) {
          onSelectTable(undefined);
          setInspectorOpen(false);
        }
      }}
    />
  ) : undefined;

  return (
    <>
      <AdminAppShell
        {...shellProps}
        sideBar={sideBarNode}
        inspectorTabs={
          selectedTable
            ? [{ id: 'details', label: selectedTable.name, icon: 'table' }]
            : undefined
        }
        inspectorPanels={
          selectedTable && inspectorNode ? { details: inspectorNode } : undefined
        }
        inspectorOpen={Boolean(selectedTable) && inspectorOpen}
        onInspectorOpenChange={(open) => {
          setInspectorOpen(open);
          if (!open) {
            onSelectTable(undefined);
          }
        }}
      >
        <SchemaCanvasWidget
          visibleTables={visibleCanvasTables}
          isLoading={schemaQuery.isLoading}
          loadError={loadErrorMessage}
          onRetry={() => void schemaQuery.refetch()}
          selectedTable={selectedTableName}
          focusRequestCounter={focusRequestCounter}
          onSelectTable={handleCanvasSelectTable}
          onOpenTableData={onOpenTableData}
          onOpenCreateTableModal={() => setCreateTableModalOpen(true)}
          onOpenAddColumnModal={handleOpenAddColumnModal}
          onOpenRelationshipModal={handleOpenRelationshipModal}
          onSchemaChanged={invalidateSchema}
        />
      </AdminAppShell>

      <SchemaCreateTableModal
        open={createTableModalOpen}
        onOpenChange={setCreateTableModalOpen}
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
        onCreated={invalidateSchema}
      />

      {columnModalTable ? (
        <DataColumnModal
          open={columnModalState.open}
          onOpenChange={(open) => setColumnModalState((prev) => ({ ...prev, open }))}
          table={columnModalTable}
          allTables={allTables}
          mode={columnModalState.mode}
          column={columnModalState.column}
        />
      ) : null}
    </>
  );
}
