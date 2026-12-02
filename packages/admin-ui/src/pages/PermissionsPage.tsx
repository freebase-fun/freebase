import { Icon } from '@ds/components/primitives/Icon';
import { ModuleSidebar, type SidebarRow } from '@ds/components/widgets/ModuleSidebar';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { queryKeys } from '../api/query-keys';
import { fetchSchema } from '../api/schema';
import { AdminAppShell } from '../components/shells/AdminAppShell';
import { TablePermissionsWidget } from '../components/widgets/TablePermissionsWidget';
import { useAdminShellProps } from '../hooks/useAdminShellProps';

export interface PermissionsPageProps {
  table?: string;
  onSelectTable: (table: string | undefined) => void;
}

type TableScopeTab = 'user' | 'system';

const PERMISSION_TABS: { id: TableScopeTab; label: string }[] = [
  { id: 'user', label: 'User Tables' },
  { id: 'system', label: 'System Tables' },
];

export function PermissionsPage({ table, onSelectTable }: PermissionsPageProps) {
  const shellProps = useAdminShellProps('permissions');
  const [activeTab, setActiveTab] = useState<TableScopeTab>(() =>
    table?.startsWith('system_') ? 'system' : 'user',
  );
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (table !== undefined) {
      setActiveTab(table.startsWith('system_') ? 'system' : 'user');
    }
  }, [table]);

  const schemaQuery = useQuery({
    queryKey: queryKeys.schema,
    queryFn: fetchSchema,
  });

  const allTables = useMemo(() => schemaQuery.data?.tables ?? [], [schemaQuery.data]);

  const firstDefaultTableName = useMemo(() => {
    const firstUserTable = allTables.find((t) => !t.isSystem);
    return (firstUserTable ?? allTables.at(0))?.name;
  }, [allTables]);

  useEffect(() => {
    if (table === undefined && firstDefaultTableName !== undefined) {
      onSelectTable(firstDefaultTableName);
    }
  }, [table, firstDefaultTableName, onSelectTable]);

  const selectedTable = useMemo(() => {
    if (table !== undefined) {
      return allTables.find((t) => t.name === table) ?? null;
    }
    const firstUserTable = allTables.find((t) => !t.isSystem);
    return firstUserTable ?? allTables.at(0) ?? null;
  }, [allTables, table]);

  const filteredTables = useMemo(() => {
    const query = search.trim().toLowerCase();
    return allTables.filter((t) => {
      if (activeTab === 'system' ? !t.isSystem : t.isSystem) {
        return false;
      }
      if (query.length === 0) {
        return true;
      }
      return t.name.toLowerCase().includes(query);
    });
  }, [allTables, activeTab, search]);

  const sidebarRows = useMemo<SidebarRow[]>(
    () =>
      filteredTables.map((t) => ({
        id: t.name,
        icon: <Icon name={t.isView ? 'eye' : 'table'} size={14} />,
        label: t.name,
        active: t.name === selectedTable?.name,
        onClick: () => onSelectTable(t.name),
      })),
    [filteredTables, selectedTable?.name, onSelectTable],
  );

  const schemaErrorMessage = schemaQuery.error ? schemaQuery.error.message : null;

  return (
    <AdminAppShell
      {...shellProps}
      sideBar={
        <ModuleSidebar
          title="Permissions"
          tabs={PERMISSION_TABS}
          activeTab={activeTab}
          onTabChange={(id) => {
            if (id === 'user' || id === 'system') {
              setActiveTab(id);
            }
          }}
          searchPlaceholder="Search tables..."
          searchValue={search}
          onSearchChange={setSearch}
          rows={sidebarRows}
          emptyMessage={
            schemaQuery.isLoading
              ? 'Loading tables…'
              : schemaQuery.isError
                ? 'Failed to load tables'
                : activeTab === 'system'
                  ? 'No matching system tables'
                  : 'No matching user tables'
          }
        />
      }
    >
      <TablePermissionsWidget
        selectedTable={selectedTable}
        isSchemaLoading={schemaQuery.isLoading}
        schemaError={schemaErrorMessage}
        onRetrySchema={() => void schemaQuery.refetch()}
      />
    </AdminAppShell>
  );
}
