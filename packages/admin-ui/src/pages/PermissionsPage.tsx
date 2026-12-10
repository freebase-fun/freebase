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
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { ModuleSidebar, type SidebarRow } from '@ds/components/widgets/ModuleSidebar';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createRole, listPolicies, listRolePolicies, listRoles } from '../api/access';
import { queryKeys } from '../api/query-keys';
import { fetchSchema } from '../api/schema';
import type { ManagedTableMetadata, SystemRoleRecord } from '../api/types';
import {
  CreateRoleModal,
  isReservedAdminRoleName,
} from '../components/inputs/CreateRoleModal';
import {
  CRUD_ACTION_META,
  TableRuleEditorModal,
  type TableCrudAction,
} from '../components/inputs/TableRuleEditorModal';
import { AdminAppShell } from '../components/shells/AdminAppShell';
import { TablePermissionsWidget } from '../components/widgets/TablePermissionsWidget';
import { useAdminShellProps } from '../hooks/useAdminShellProps';

export interface PermissionsPageProps {
  role?: string;
  table?: string;
  onSelectRole: (role: string | undefined, options?: { replace?: boolean }) => void;
  onSelectTable: (table: string | undefined) => void;
}

const VIRTUAL_ADMIN_ROLE_NAME = 'admin';

const ROLE_FILTER_FIELDS: readonly FilterFieldDefinition[] = [
  {
    id: 'name',
    label: 'Role name',
    type: 'text',
    operators: ['_icontains', '_starts_with', '_eq', '_neq'],
  },
  {
    id: 'description',
    label: 'Description',
    type: 'text',
    operators: ['_icontains', '_nempty', '_empty'],
  },
];

const ROLE_SORT_FIELDS: readonly CollectionSortField[] = [
  { id: 'name', label: 'Name', kind: 'alpha' },
];

export function PermissionsPage({
  role,
  table,
  onSelectRole,
  onSelectTable,
}: PermissionsPageProps) {
  const shellProps = useAdminShellProps('permissions');
  const queryClient = useQueryClient();

  const [roleSearch, setRoleSearch] = useState('');
  const [roleFilters, setRoleFilters] = useState<FilterGroupValue | null>(null);
  const [roleSort, setRoleSort] = useState<CollectionSortRule | null>(null);
  const [createRoleOpen, setCreateRoleOpen] = useState(false);
  const [creatingPublic, setCreatingPublic] = useState(false);
  const [customRuleTarget, setCustomRuleTarget] = useState<{
    tableName: string;
    action: TableCrudAction;
  } | null>(null);

  const schemaQuery = useQuery({
    queryKey: queryKeys.schema,
    queryFn: fetchSchema,
  });

  const rolesQuery = useQuery({
    queryKey: queryKeys.roles,
    queryFn: listRoles,
  });

  const policiesQuery = useQuery({
    queryKey: queryKeys.policies,
    queryFn: listPolicies,
  });

  const rolePoliciesQuery = useQuery({
    queryKey: queryKeys.rolePolicies,
    queryFn: listRolePolicies,
  });

  const allTables = useMemo(() => schemaQuery.data?.tables ?? [], [schemaQuery.data]);
  const policies = useMemo(() => policiesQuery.data ?? [], [policiesQuery.data]);
  const rolePolicies = useMemo(
    () => rolePoliciesQuery.data ?? [],
    [rolePoliciesQuery.data],
  );

  const sortedRoles = useMemo<SystemRoleRecord[]>(() => {
    const raw = (rolesQuery.data ?? []).filter((r) => !isReservedAdminRoleName(r.name));
    const publicRole = raw.find((r) => r.name === 'public');
    const others = raw
      .filter((r) => r.name !== 'public')
      .sort((a, b) => a.name.localeCompare(b.name));
    return publicRole ? [publicRole, ...others] : others;
  }, [rolesQuery.data]);

  const hasPublicRole = useMemo(
    () => sortedRoles.some((r) => r.name === 'public'),
    [sortedRoles],
  );

  const isVirtualAdminSelected = role !== undefined && isReservedAdminRoleName(role);

  const selectedRole = useMemo<SystemRoleRecord | null>(() => {
    if (isVirtualAdminSelected) {
      return null;
    }
    if (role !== undefined) {
      const matched = sortedRoles.find((r) => r.name === role || r.id === role);
      if (matched) {
        return matched;
      }
    }
    return sortedRoles.at(0) ?? null;
  }, [isVirtualAdminSelected, sortedRoles, role]);

  const activeRuleTable = useMemo<ManagedTableMetadata | null>(() => {
    if (!customRuleTarget || isVirtualAdminSelected) {
      return null;
    }
    return allTables.find((t) => t.name === customRuleTarget.tableName) ?? null;
  }, [allTables, customRuleTarget, isVirtualAdminSelected]);

  useEffect(() => {
    setCustomRuleTarget(null);
  }, [selectedRole?.id, isVirtualAdminSelected]);

  useEffect(() => {
    if (rolesQuery.isLoading || isVirtualAdminSelected) {
      return;
    }
    const defaultRoleName = sortedRoles.at(0)?.name ?? VIRTUAL_ADMIN_ROLE_NAME;
    if (role === undefined) {
      onSelectRole(defaultRoleName, { replace: true });
      return;
    }
    if (!sortedRoles.some((r) => r.name === role || r.id === role)) {
      onSelectRole(defaultRoleName, { replace: true });
    }
  }, [role, isVirtualAdminSelected, sortedRoles, rolesQuery.isLoading, onSelectRole]);

  const handleQuickCreatePublic = useCallback(async () => {
    if (creatingPublic || hasPublicRole) {
      return;
    }
    setCreatingPublic(true);
    try {
      const created = await createRole({
        name: 'public',
        description: 'Baseline access for anonymous and signed-in callers',
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.roles });
      onSelectRole(created.name);
    } catch {
      setCreateRoleOpen(true);
    } finally {
      setCreatingPublic(false);
    }
  }, [creatingPublic, hasPublicRole, queryClient, onSelectRole]);

  const sidebarRows = useMemo<SidebarRow[]>(() => {
    const query = roleSearch.trim().toLowerCase();
    const rows: SidebarRow[] = [];

    if (
      query.length === 0 ||
      'admin'.includes(query) ||
      'administrator'.includes(query)
    ) {
      rows.push({
        id: '__virtual_admin__',
        icon: <Icon name="lock" size={14} />,
        label: VIRTUAL_ADMIN_ROLE_NAME,
        active: isVirtualAdminSelected,
        sortable: false,
        onClick: () => onSelectRole(VIRTUAL_ADMIN_ROLE_NAME),
      });
    }

    if (
      !rolesQuery.isLoading &&
      !rolesQuery.isError &&
      !hasPublicRole &&
      (query.length === 0 || 'public'.includes(query))
    ) {
      rows.push({
        id: '__quick_create_public__',
        icon: <Icon name="plus" size={14} />,
        label: creatingPublic ? 'Creating public…' : 'Create "public" role',
        sortable: false,
        onClick: () => void handleQuickCreatePublic(),
      });
    }

    const visibleRoles = sortCollection(
      sortedRoles.filter((r) => {
        if (!matchesCollectionFilter(r, roleFilters)) {
          return false;
        }
        if (
          query.length > 0 &&
          !r.name.toLowerCase().includes(query) &&
          !(r.description ?? '').toLowerCase().includes(query)
        ) {
          return false;
        }
        return true;
      }),
      roleSort,
    );

    for (const r of visibleRoles) {
      const isPublic = r.name === 'public';
      rows.push({
        id: r.id,
        icon: <Icon name={isPublic ? 'globe' : 'shield'} size={14} />,
        label: r.name,
        active: !isVirtualAdminSelected && r.id === selectedRole?.id,
        sortable: false,
        onClick: () => onSelectRole(r.name),
      });
    }

    return rows;
  }, [
    roleSearch,
    roleFilters,
    roleSort,
    isVirtualAdminSelected,
    rolesQuery.isLoading,
    rolesQuery.isError,
    hasPublicRole,
    creatingPublic,
    handleQuickCreatePublic,
    sortedRoles,
    selectedRole?.id,
    onSelectRole,
  ]);

  const schemaErrorMessage = schemaQuery.error ? schemaQuery.error.message : null;
  const inspectorOpen = Boolean(
    !isVirtualAdminSelected && selectedRole && activeRuleTable && customRuleTarget,
  );

  return (
    <AdminAppShell
      {...shellProps}
      sideBar={
        <ModuleSidebar
          title="Roles & Permissions"
          headerAction={
            <IconButton
              icon="plus"
              size="sm"
              variant="ghost"
              label="Create role"
              onClick={() => setCreateRoleOpen(true)}
            />
          }
          searchPlaceholder="Search roles..."
          searchValue={roleSearch}
          onSearchChange={setRoleSearch}
          collectionFilter={{
            value: roleFilters,
            fields: ROLE_FILTER_FIELDS,
            onChange: setRoleFilters,
          }}
          collectionSort={{
            value: roleSort,
            fields: ROLE_SORT_FIELDS,
            onChange: setRoleSort,
            label: 'Sort roles',
          }}
          rows={sidebarRows}
          emptyMessage={
            rolesQuery.isLoading
              ? 'Loading roles…'
              : rolesQuery.isError
                ? 'Failed to load roles'
                : 'No matching roles'
          }
        />
      }
      inspectorOpen={inspectorOpen}
      onInspectorOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setCustomRuleTarget(null);
        }
      }}
      inspectorTabs={
        customRuleTarget && activeRuleTable
          ? [
              {
                id: 'custom-permission',
                label: `${activeRuleTable.name} · ${CRUD_ACTION_META[customRuleTarget.action].label}`,
                icon: CRUD_ACTION_META[customRuleTarget.action].icon,
              },
            ]
          : undefined
      }
      inspector={
        !isVirtualAdminSelected && selectedRole && activeRuleTable && customRuleTarget ? (
          <TableRuleEditorModal
            open
            onOpenChange={(nextOpen) => {
              if (!nextOpen) {
                setCustomRuleTarget(null);
              }
            }}
            role={selectedRole}
            table={activeRuleTable}
            action={customRuleTarget.action}
            policies={policies}
            rolePolicies={rolePolicies}
          />
        ) : undefined
      }
    >
      <TablePermissionsWidget
        isVirtualAdmin={isVirtualAdminSelected}
        selectedRole={selectedRole}
        tables={allTables}
        highlightTable={table}
        onClearHighlightTable={() => onSelectTable(undefined)}
        isSchemaLoading={schemaQuery.isLoading}
        schemaError={schemaErrorMessage}
        onRetrySchema={() => void schemaQuery.refetch()}
        onOpenCreateRole={() => setCreateRoleOpen(true)}
        onSelectRole={(nextRole) => onSelectRole(nextRole)}
        activeCustomTarget={customRuleTarget}
        onOpenCustomRule={(targetTable, action) => {
          if (!isVirtualAdminSelected) {
            setCustomRuleTarget({ tableName: targetTable.name, action });
          }
        }}
      />

      <CreateRoleModal
        open={createRoleOpen}
        onOpenChange={setCreateRoleOpen}
        onCreated={(created) => onSelectRole(created.name)}
      />
    </AdminAppShell>
  );
}
