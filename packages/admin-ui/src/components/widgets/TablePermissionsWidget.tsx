import {
  CollectionControls,
  type CollectionSortField,
  type CollectionSortRule,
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
  PermissionsGrid,
  type PermissionsGridAction,
  type PermissionsGridGroup,
} from '@ds/components/inputs/PermissionsGrid';
import { Chip } from '@ds/components/primitives/Chip';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { DropdownItem } from '@ds/components/primitives/DropdownMenu';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Notice } from '@ds/components/primitives/Notice';
import { Popover } from '@ds/components/primitives/Popover';
import { Reveal } from '@ds/components/primitives/Reveal';
import { EmptyState } from '@ds/components/widgets/EmptyState';
import { ModuleWorkspace } from '@ds/components/widgets/ModuleWorkspace';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import {
  deleteRole,
  listPolicies,
  listRolePolicies,
  listRoles,
} from '../../api/access';
import { queryKeys } from '../../api/query-keys';
import type {
  ManagedTableMetadata,
  SystemPolicyRecord,
  SystemRoleRecord,
} from '../../api/types';
import {
  ALL_CRUD_ACTIONS,
  applyRoleTableRuleChanges,
  buildUnconditionalRule,
  CRUD_ACTION_META,
  evaluateRoleTableActionState,
  type TableCrudAction,
} from '../inputs/TableRuleEditorModal';
import styles from './TablePermissionsWidget.module.css';

export interface TablePermissionsWidgetProps {
  isVirtualAdmin?: boolean;
  selectedRole: SystemRoleRecord | null;
  tables: ManagedTableMetadata[];
  highlightTable?: string;
  onClearHighlightTable?: () => void;
  isSchemaLoading: boolean;
  schemaError?: string | null;
  onRetrySchema?: () => void;
  onSelectRole: (roleName: string | undefined) => void;
  activeCustomTarget?: { tableName: string; action: TableCrudAction } | null;
  onOpenCustomRule: (table: ManagedTableMetadata, action: TableCrudAction) => void;
}

const GRID_ACTIONS: ReadonlyArray<PermissionsGridAction> = ALL_CRUD_ACTIONS.map(
  (action) => ({
    id: action,
    label: CRUD_ACTION_META[action].label,
    icon: CRUD_ACTION_META[action].icon,
  }),
);

export function TablePermissionsWidget({
  isVirtualAdmin = false,
  selectedRole,
  tables,
  highlightTable,
  onClearHighlightTable,
  isSchemaLoading,
  schemaError,
  onRetrySchema,
  onSelectRole,
  activeCustomTarget,
  onOpenCustomRule,
}: TablePermissionsWidgetProps) {
  const queryClient = useQueryClient();

  const [collectionSearch, setCollectionSearch] = useState<string>(
    () => highlightTable ?? '',
  );
  const [systemExpanded, setSystemExpanded] = useState<boolean>(() =>
    Boolean(highlightTable?.startsWith('system_')),
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingTarget, setPendingTarget] = useState<string | null>(null);
  const [openCellKey, setOpenCellKey] = useState<string | null>(null);
  const [rolePendingDelete, setRolePendingDelete] = useState<SystemRoleRecord | null>(
    null,
  );

  useEffect(() => {
    if (highlightTable !== undefined) {
      setCollectionSearch(highlightTable);
      if (highlightTable.startsWith('system_')) {
        setSystemExpanded(true);
      }
    }
  }, [highlightTable]);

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

  const roles = useMemo(() => rolesQuery.data ?? [], [rolesQuery.data]);
  const policies = useMemo(() => policiesQuery.data ?? [], [policiesQuery.data]);
  const rolePolicies = useMemo(
    () => rolePoliciesQuery.data ?? [],
    [rolePoliciesQuery.data],
  );

  const policiesById = useMemo(() => {
    const map = new Map<string, SystemPolicyRecord>();
    for (const p of policies) {
      map.set(p.id, p);
    }
    return map;
  }, [policies]);

  const tablesByName = useMemo(() => {
    const map = new Map<string, ManagedTableMetadata>();
    for (const t of tables) {
      map.set(t.name, t);
    }
    return map;
  }, [tables]);

  const normalizedQuery = collectionSearch.trim().toLowerCase();

  const [tableFilters, setTableFilters] = useState<FilterGroupValue | null>(null);
  const [tableSort, setTableSort] = useState<CollectionSortRule | null>(null);

  const tableValueGetter = (t: ManagedTableMetadata, fieldId: string): unknown => {
    if (fieldId === 'scope') return t.isSystem ? 'system' : 'user';
    if (fieldId === 'columnCount') return t.columns.length;
    return (t as unknown as Record<string, unknown>)[fieldId];
  };

  const filteredUserTables = useMemo(
    () =>
      sortCollection(
        tables
          .filter((t) => !t.isSystem)
          .filter((t) =>
            normalizedQuery.length === 0
              ? true
              : t.name.toLowerCase().includes(normalizedQuery),
          )
          .filter((t) => matchesCollectionFilter(t, tableFilters, tableValueGetter)),
        tableSort,
        tableValueGetter,
      ),
    [tables, normalizedQuery, tableFilters, tableSort],
  );

  const filteredSystemTables = useMemo(
    () =>
      sortCollection(
        tables
          .filter((t) => t.isSystem)
          .filter((t) =>
            normalizedQuery.length === 0
              ? true
              : t.name.toLowerCase().includes(normalizedQuery),
          )
          .filter((t) => matchesCollectionFilter(t, tableFilters, tableValueGetter)),
        tableSort,
        tableValueGetter,
      ),
    [tables, normalizedQuery, tableFilters, tableSort],
  );

  const isSystemOpen =
    systemExpanded ||
    ((normalizedQuery.length > 0 ||
      Boolean(tableFilters && tableFilters.children.length > 0)) &&
      filteredUserTables.length === 0 &&
      filteredSystemTables.length > 0);

  const gridGroups = useMemo<PermissionsGridGroup[]>(() => {
    const groups: PermissionsGridGroup[] = [];
    if (filteredUserTables.length > 0) {
      groups.push({
        id: 'user',
        label: '',
        collections: filteredUserTables.map((t) => t.name),
        collapsible: false,
      });
    }
    if (filteredSystemTables.length > 0) {
      groups.push({
        id: 'system',
        label: 'System tables',
        collections: filteredSystemTables.map((t) => t.name),
        collapsible: true,
        expanded: isSystemOpen,
        onExpandedChange: setSystemExpanded,
        badge: filteredSystemTables.length,
      });
    }
    return groups;
  }, [filteredUserTables, filteredSystemTables, isSystemOpen]);

  const accessQueryError =
    rolesQuery.error ?? policiesQuery.error ?? rolePoliciesQuery.error;
  const accessQueryErrorMessage = accessQueryError ? accessQueryError.message : null;

  const invalidatePermissionsCache = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.policies }),
      queryClient.invalidateQueries({ queryKey: queryKeys.rolePolicies }),
      queryClient.invalidateQueries({ queryKey: queryKeys.roles }),
    ]);
  };

  const handleRetryAccessQueries = () => {
    if (rolesQuery.isError) {
      void rolesQuery.refetch();
    }
    if (policiesQuery.isError) {
      void policiesQuery.refetch();
    }
    if (rolePoliciesQuery.isError) {
      void rolePoliciesQuery.refetch();
    }
  };

  const handleSearchChange = (nextValue: string) => {
    setCollectionSearch(nextValue);
    if (highlightTable !== undefined && nextValue !== highlightTable) {
      onClearHighlightTable?.();
    }
  };

  const handleConfirmDeleteRole = async () => {
    if (!rolePendingDelete) {
      return;
    }
    setActionError(null);
    try {
      await deleteRole(rolePendingDelete.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.roles }),
        queryClient.invalidateQueries({ queryKey: queryKeys.rolePolicies }),
      ]);
      setRolePendingDelete(null);
      onSelectRole(undefined);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not delete role');
      throw err;
    }
  };

  const handleQuickCellPermission = async (
    table: ManagedTableMetadata,
    action: TableCrudAction,
    mode: 'all' | 'none',
  ) => {
    if (!selectedRole || pendingTarget !== null) {
      return;
    }
    const cellKey = `${table.name}:${action}`;
    setOpenCellKey(null);
    setPendingTarget(cellKey);
    setActionError(null);
    try {
      await applyRoleTableRuleChanges({
        role: selectedRole,
        tableName: table.name,
        upsertRules: mode === 'all' ? [buildUnconditionalRule(table.name, action)] : [],
        removeActions: mode === 'none' ? [action] : [],
        policies,
        rolePolicies,
      });
      await invalidatePermissionsCache();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update permission');
    } finally {
      setPendingTarget(null);
    }
  };

  const handleBulkRowPermission = async (
    table: ManagedTableMetadata,
    mode: 'all' | 'none',
  ) => {
    if (!selectedRole || pendingTarget !== null) {
      return;
    }
    const writableActions: readonly TableCrudAction[] = table.isView
      ? ['read']
      : ALL_CRUD_ACTIONS;
    setOpenCellKey(null);
    setPendingTarget(`${table.name}:*`);
    setActionError(null);
    try {
      await applyRoleTableRuleChanges({
        role: selectedRole,
        tableName: table.name,
        upsertRules:
          mode === 'all'
            ? writableActions.map((act) => buildUnconditionalRule(table.name, act))
            : [],
        removeActions: mode === 'none' ? [...ALL_CRUD_ACTIONS] : [],
        policies,
        rolePolicies,
      });
      await invalidatePermissionsCache();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to update table permissions',
      );
    } finally {
      setPendingTarget(null);
    }
  };

  const isInitialLoading = isSchemaLoading || rolesQuery.isLoading;
  const isSchemaBlocked = Boolean(schemaError && tables.length === 0);
  const isNoRoleSelected = !isVirtualAdmin && !selectedRole;
  const isPublicRole = !isVirtualAdmin && selectedRole?.name === 'public';
  const roleDisplayName = isVirtualAdmin
    ? 'admin'
    : (selectedRole?.name ?? 'Permissions');
  const roleSubtitle = isVirtualAdmin
    ? 'Full schema, system, and table access for accounts with Administrator enabled in Users. Locked and non-editable.'
    : selectedRole?.name === 'public'
      ? (selectedRole.description ??
        'Baseline permissions applied to both anonymous and signed-in callers.')
      : selectedRole?.description
        ? `${selectedRole.description} · Permissions union with public and other assigned roles.`
        : selectedRole
          ? 'Allow-only union — permissions granted here combine with public and other assigned roles.'
          : 'Select or create a role to configure table permissions.';

  const isPoliciesLoading = policiesQuery.isLoading || rolePoliciesQuery.isLoading;

  const renderCollection = (collection: string) => {
    const table = tablesByName.get(collection);
    if (!table) {
      return collection;
    }

    return (
      <div className={styles.collectionInfo}>
        <span className={styles.collectionIcon} aria-hidden>
          <Icon name={table.isView ? 'eye' : 'table'} size={15} />
        </span>
        <span className={styles.collectionName} title={table.name}>
          {table.name}
        </span>
        {table.isView ? <Chip label="view" tone="neutral" small outlined /> : null}
      </div>
    );
  };

  const renderCell = (collection: string, actionId: string) => {
    const table = tablesByName.get(collection);
    if (!table) {
      return null;
    }

    const action = actionId as TableCrudAction;
    const actionMeta = CRUD_ACTION_META[action];
    const isReadOnlyCell = table.isView && action !== 'read';

    if (isReadOnlyCell) {
      return (
        <IconButton
          size="sm"
          variant="ghost"
          disabled
          label={`${actionMeta.label} unavailable on read-only view ${table.name}`}
        >
          <span
            className={[styles.statusBadge, styles.statusReadOnly]
              .filter(Boolean)
              .join(' ')}
          >
            <Icon name="lock" size={12} />
          </span>
        </IconButton>
      );
    }

    if (isVirtualAdmin || !selectedRole) {
      return (
        <IconButton
          size="sm"
          variant="ghost"
          disabled
          label={`${actionMeta.label}: All Access (locked for admin) on ${table.name}`}
        >
          <span
            className={[styles.statusBadge, styles.statusAllLocked]
              .filter(Boolean)
              .join(' ')}
          >
            <Icon name="check" size={14} />
          </span>
        </IconButton>
      );
    }

    const isRowPending = pendingTarget === `${table.name}:*`;
    const cellKey = `${table.name}:${action}`;
    const isCellBusy = isRowPending || pendingTarget === cellKey;
    const isPopoverOpen = openCellKey === cellKey;
    const isInspectedInBrainZone =
      activeCustomTarget?.tableName === table.name &&
      activeCustomTarget.action === action;
    const state = evaluateRoleTableActionState(
      selectedRole.id,
      table,
      action,
      policiesById,
      rolePolicies,
    );

    const statusClass = [
      styles.statusBadge,
      state.kind === 'all'
        ? styles.statusAll
        : state.kind === 'custom'
          ? styles.statusCustom
          : styles.statusDenied,
    ]
      .filter(Boolean)
      .join(' ');

    const statusTooltip =
      state.kind === 'all'
        ? `${actionMeta.label}: All Access`
        : state.kind === 'custom'
          ? `${actionMeta.label}: Custom (${state.detail})`
          : `${actionMeta.label}: No Access`;

    return (
      <Popover
        open={isPopoverOpen}
        onOpenChange={(nextOpen) => {
          setOpenCellKey(nextOpen ? cellKey : null);
        }}
        minWidth={188}
        panelClassName={styles.popoverMenu}
        role="menu"
        ariaLabel={`${actionMeta.label} permission options for ${table.name}`}
        trigger={
          <IconButton
            size="sm"
            variant="ghost"
            active={isInspectedInBrainZone}
            disabled={isCellBusy || isPoliciesLoading}
            label={`${statusTooltip} on ${table.name}`}
            onClick={() => {
              setOpenCellKey((prev) => (prev === cellKey ? null : cellKey));
            }}
          >
            <span className={statusClass}>
              {isCellBusy ? (
                <Icon name="loader" size={13} />
              ) : state.kind === 'all' ? (
                <Icon name="check" size={14} />
              ) : state.kind === 'custom' ? (
                <Icon name="sliders" size={13} />
              ) : (
                <Icon name="x" size={13} />
              )}
            </span>
          </IconButton>
        }
      >
        <div className={styles.popoverList}>
          <DropdownItem
            onClick={() => void handleQuickCellPermission(table, action, 'all')}
          >
            <span
              className={[
                styles.popoverOptionRow,
                state.kind === 'all' && styles.popoverOptionActive,
              ]
                .filter(Boolean)
                .join(' ')}
            >
              <span className={styles.popoverOptionLeft}>
                <span
                  className={[styles.popoverOptionDot, styles.statusAll]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <Icon name="check" size={11} />
                </span>
                <span>All Access</span>
              </span>
              {state.kind === 'all' ? <Icon name="check" size={13} /> : null}
            </span>
          </DropdownItem>

          <DropdownItem
            onClick={() => void handleQuickCellPermission(table, action, 'none')}
          >
            <span
              className={[
                styles.popoverOptionRow,
                state.kind === 'denied' && styles.popoverOptionActive,
              ]
                .filter(Boolean)
                .join(' ')}
            >
              <span className={styles.popoverOptionLeft}>
                <span
                  className={[styles.popoverOptionDot, styles.statusDenied]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <Icon name="x" size={11} />
                </span>
                <span>No Access</span>
              </span>
              {state.kind === 'denied' ? <Icon name="check" size={13} /> : null}
            </span>
          </DropdownItem>

          <div className={styles.popoverDivider} role="separator" />

          <DropdownItem
            onClick={() => {
              setOpenCellKey(null);
              onOpenCustomRule(table, action);
            }}
          >
            <span
              className={[
                styles.popoverOptionRow,
                state.kind === 'custom' && styles.popoverOptionActive,
              ]
                .filter(Boolean)
                .join(' ')}
            >
              <span className={styles.popoverOptionLeft}>
                <span
                  className={[styles.popoverOptionDot, styles.statusCustom]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <Icon name="sliders" size={11} />
                </span>
                <span>Use Custom…</span>
              </span>
              <Icon name="chevron-right" size={13} />
            </span>
          </DropdownItem>

          {state.inheritedNames.length > 0 ? (
            <div className={styles.popoverFootnote}>
              {`Union with ${state.inheritedNames.join(', ')}`}
            </div>
          ) : null}
        </div>
      </Popover>
    );
  };

  const renderRowActions = (collection: string) => {
    const table = tablesByName.get(collection);
    if (!table) {
      return null;
    }

    if (isVirtualAdmin) {
      return (
        <span
          className={styles.lockedBulkIcon}
          title="Locked: admin permissions cannot be modified"
          aria-label={`Permissions locked for ${table.name}`}
        >
          <Icon name="lock" size={13} />
        </span>
      );
    }

    const bulkKey = `bulk:${table.name}`;
    const isBulkOpen = openCellKey === bulkKey;

    return (
      <Popover
        open={isBulkOpen}
        onOpenChange={(nextOpen) => {
          setOpenCellKey(nextOpen ? bulkKey : null);
        }}
        align="end"
        minWidth={160}
        panelClassName={styles.popoverMenu}
        role="menu"
        ariaLabel={`Bulk actions for ${table.name}`}
        trigger={
          <IconButton
            icon="more-horizontal"
            size="sm"
            variant="ghost"
            label={`Bulk actions for ${table.name}`}
            onClick={() => {
              setOpenCellKey((prev) => (prev === bulkKey ? null : bulkKey));
            }}
          />
        }
      >
        <div className={styles.popoverList}>
          <DropdownItem onClick={() => void handleBulkRowPermission(table, 'all')}>
            <span className={styles.dropdownRow}>
              <Icon name="check" size={14} />
              <span>All Access (CRUD)</span>
            </span>
          </DropdownItem>
          <DropdownItem onClick={() => void handleBulkRowPermission(table, 'none')}>
            <span className={styles.dropdownRow}>
              <Icon name="x" size={14} />
              <span>No Access (CRUD)</span>
            </span>
          </DropdownItem>
        </div>
      </Popover>
    );
  };

  const hasNotices = Boolean(schemaError || accessQueryErrorMessage || actionError);

  return (
    <>
      <ModuleWorkspace
        layout="padded"
        icon={
          <Icon
            name={isVirtualAdmin ? 'lock' : isPublicRole ? 'globe' : 'shield'}
            size={18}
          />
        }
        title={roleDisplayName}
        subtitle={roleSubtitle}
        badges={
          isVirtualAdmin ? (
            <Chip label="Locked · is_admin" tone="neutral" small outlined />
          ) : isPublicRole ? (
            <Chip label="Public baseline" tone="info" small outlined />
          ) : undefined
        }
        actions={
          <IconButton
            icon="trash-2"
            size="sm"
            variant="ghost"
            disabled={isVirtualAdmin || isPublicRole || !selectedRole}
            label={selectedRole ? `Delete role ${selectedRole.name}` : 'Delete role'}
            onClick={() => {
              if (selectedRole && !isVirtualAdmin && !isPublicRole) {
                setRolePendingDelete(selectedRole);
              }
            }}
          />
        }
        toolbar={
          <CollectionControls
            search={{
              value: collectionSearch,
              onChange: handleSearchChange,
              placeholder: 'Filter tables…',
              label: 'Filter tables',
            }}
            filter={{
              value: tableFilters,
              fields: [
                {
                  id: 'name',
                  label: 'Table name',
                  type: 'text',
                  operators: ['_icontains', '_starts_with', '_eq', '_neq'],
                },
                {
                  id: 'scope',
                  label: 'Scope',
                  type: 'enum',
                  operators: ['_eq', '_neq'],
                  choices: [
                    { label: 'User', value: 'user' },
                    { label: 'System', value: 'system' },
                  ],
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
            sort={{
              value: tableSort,
              fields: [
                { id: 'name', label: 'Name', kind: 'alpha' },
                { id: 'columnCount', label: 'Columns', kind: 'numeric' },
              ] satisfies readonly CollectionSortField[],
              onChange: setTableSort,
              label: 'Sort tables',
            }}
          />
        }
        notices={
          hasNotices ? (
            <>
              <Reveal open={Boolean(schemaError)} duration={500}>
                {schemaError ? (
                  <Notice
                    type="danger"
                    title={
                      isSchemaBlocked
                        ? 'Failed to load schema'
                        : 'Failed to refresh schema'
                    }
                  >
                    <div className={styles.noticeRow}>
                      <p className={styles.noticeText}>{schemaError}</p>
                      {onRetrySchema ? (
                        <IconButton
                          icon="rotate-cw"
                          size="sm"
                          variant="ghost"
                          label="Retry loading schema"
                          onClick={onRetrySchema}
                        />
                      ) : null}
                    </div>
                  </Notice>
                ) : null}
              </Reveal>

              <Reveal open={Boolean(accessQueryErrorMessage)} duration={500}>
                {accessQueryErrorMessage ? (
                  <Notice type="danger" title="Failed to load roles & policies">
                    <div className={styles.noticeRow}>
                      <p className={styles.noticeText}>{accessQueryErrorMessage}</p>
                      <IconButton
                        icon="rotate-cw"
                        size="sm"
                        variant="ghost"
                        label="Retry loading roles and policies"
                        onClick={handleRetryAccessQueries}
                      />
                    </div>
                  </Notice>
                ) : null}
              </Reveal>

              <Reveal open={Boolean(actionError)} duration={500}>
                {actionError ? (
                  <Notice type="danger" title="Permissions error">
                    <div className={styles.noticeRow}>
                      <p className={styles.noticeText}>{actionError}</p>
                      <IconButton
                        icon="x"
                        size="sm"
                        variant="ghost"
                        label="Dismiss error"
                        onClick={() => setActionError(null)}
                      />
                    </div>
                  </Notice>
                ) : null}
              </Reveal>
            </>
          ) : undefined
        }
      >
        {isInitialLoading ? (
          <EmptyState message="Loading roles & tables…" />
        ) : isSchemaBlocked ? (
          <EmptyState message="Unable to load schema." />
        ) : accessQueryErrorMessage ? (
          <EmptyState message="Unable to load roles & policies." />
        ) : isNoRoleSelected ? (
          <EmptyState
            message={
              roles.length === 0
                ? 'No custom roles configured yet. Use + in the sidebar to create a role.'
                : 'Select a role from the sidebar to manage its table permissions.'
            }
          />
        ) : (
          <PermissionsGrid
            actions={GRID_ACTIONS}
            groups={gridGroups}
            collectionHeader="Table"
            renderCollection={renderCollection}
            renderCell={renderCell}
            renderRowActions={renderRowActions}
            highlightedCollection={highlightTable}
            loading={isPoliciesLoading}
            loadingMessage="Loading role permissions…"
            emptyMessage={
              normalizedQuery.length > 0
                ? `No tables matching "${collectionSearch.trim()}"`
                : 'No tables in schema yet.'
            }
          />
        )}
      </ModuleWorkspace>

      <ConfirmDialog
        open={rolePendingDelete !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setRolePendingDelete(null);
          }
        }}
        variant="destructive"
        title={
          rolePendingDelete ? `Delete role "${rolePendingDelete.name}"?` : 'Delete role?'
        }
        description="Users assigned to this role will immediately lose any table access granted through it."
        confirmLabel="Delete role"
        onConfirm={handleConfirmDeleteRole}
      />
    </>
  );
}
