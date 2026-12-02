import { Button } from '@ds/components/primitives/Button';
import { Card } from '@ds/components/primitives/Card';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { DropdownItem, DropdownMenu } from '@ds/components/primitives/DropdownMenu';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Input } from '@ds/components/primitives/Input';
import { Notice } from '@ds/components/primitives/Notice';
import { Popover } from '@ds/components/primitives/Popover';
import { Reveal } from '@ds/components/primitives/Reveal';
import { Text } from '@ds/components/primitives/Text';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import {
  createRole,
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
  onOpenCreateRole: () => void;
  onSelectRole: (roleName: string | undefined) => void;
  activeCustomTarget?: { tableName: string; action: TableCrudAction } | null;
  onOpenCustomRule: (table: ManagedTableMetadata, action: TableCrudAction) => void;
}

export function TablePermissionsWidget({
  isVirtualAdmin = false,
  selectedRole,
  tables,
  highlightTable,
  onClearHighlightTable,
  isSchemaLoading,
  schemaError,
  onRetrySchema,
  onOpenCreateRole,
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
  const [creatingPublic, setCreatingPublic] = useState(false);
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

  const hasPublicRole = useMemo(() => roles.some((r) => r.name === 'public'), [roles]);

  const normalizedQuery = collectionSearch.trim().toLowerCase();

  const filteredUserTables = useMemo(
    () =>
      tables
        .filter((t) => !t.isSystem)
        .filter((t) =>
          normalizedQuery.length === 0
            ? true
            : t.name.toLowerCase().includes(normalizedQuery),
        ),
    [tables, normalizedQuery],
  );

  const filteredSystemTables = useMemo(
    () =>
      tables
        .filter((t) => t.isSystem)
        .filter((t) =>
          normalizedQuery.length === 0
            ? true
            : t.name.toLowerCase().includes(normalizedQuery),
        ),
    [tables, normalizedQuery],
  );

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

  const handleQuickCreatePublic = async () => {
    if (creatingPublic || hasPublicRole) {
      return;
    }
    setCreatingPublic(true);
    setActionError(null);
    try {
      const created = await createRole({
        name: 'public',
        description: 'Baseline access for anonymous and signed-in callers',
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.roles });
      onSelectRole(created.name);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not create public role');
    } finally {
      setCreatingPublic(false);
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
        err instanceof Error ? err.message : 'Failed to update collection permissions',
      );
    } finally {
      setPendingTarget(null);
    }
  };

  if (isSchemaLoading || rolesQuery.isLoading) {
    return (
      <div className={styles.emptyState}>
        <Text preset="body-sm" color="muted">
          Loading roles &amp; collections…
        </Text>
      </div>
    );
  }

  if (schemaError && tables.length === 0) {
    return (
      <div className={styles.emptyState}>
        <div className={styles.errorBox}>
          <Notice type="danger" title="Failed to load schema">
            <div className={styles.noticeRow}>
              <p className={styles.noticeText}>{schemaError}</p>
              {onRetrySchema ? (
                <Button type="button" kind="primary" small onClick={onRetrySchema}>
                  Retry
                </Button>
              ) : null}
            </div>
          </Notice>
        </div>
      </div>
    );
  }

  if (accessQueryErrorMessage) {
    return (
      <div className={styles.emptyState}>
        <div className={styles.errorBox}>
          <Notice type="danger" title="Failed to load roles &amp; policies">
            <div className={styles.noticeRow}>
              <p className={styles.noticeText}>{accessQueryErrorMessage}</p>
              <Button
                type="button"
                kind="primary"
                small
                onClick={handleRetryAccessQueries}
              >
                Retry
              </Button>
            </div>
          </Notice>
        </div>
      </div>
    );
  }

  if (!isVirtualAdmin && !selectedRole) {
    return (
      <div className={styles.emptyState}>
        <Card>
          <div className={styles.emptyBody}>
            <span className={styles.emptyIcon} aria-hidden>
              <Icon name="shield" size={20} color="var(--fg-muted)" />
            </span>
            <Text preset="heading-lg">
              {roles.length === 0 ? 'No custom roles configured yet' : 'Select a role'}
            </Text>
            <Text preset="body-sm" color="muted">
              {roles.length === 0
                ? 'Every collection starts denied (404). Create the baseline "public" role or a custom role to configure collection permissions.'
                : 'Choose a role from the left sidebar to manage its collection permissions.'}
            </Text>
            <div className={styles.emptyActions}>
              {!hasPublicRole ? (
                <Button
                  type="button"
                  kind="info"
                  outlined
                  small
                  disabled={creatingPublic}
                  onClick={() => void handleQuickCreatePublic()}
                >
                  {creatingPublic ? 'Creating…' : '+ Create "public" role'}
                </Button>
              ) : null}
              <Button type="button" kind="primary" small onClick={onOpenCreateRole}>
                + New Role
              </Button>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  const isPublicRole = !isVirtualAdmin && selectedRole?.name === 'public';
  const roleDisplayName = isVirtualAdmin ? 'admin' : (selectedRole?.name ?? 'role');
  const roleSubtitle = isVirtualAdmin
    ? 'Full schema, system, and collection access for accounts with Administrator enabled in Users. Locked and non-editable.'
    : selectedRole?.name === 'public'
      ? (selectedRole.description ??
        'Baseline permissions applied to both anonymous and signed-in callers.')
      : selectedRole?.description
        ? `${selectedRole.description} · Permissions union with public and other assigned roles.`
        : 'Allow-only union — permissions granted here combine with public and other assigned roles.';

  const isPoliciesLoading = policiesQuery.isLoading || rolePoliciesQuery.isLoading;
  const isSystemOpen =
    systemExpanded ||
    (normalizedQuery.length > 0 &&
      filteredUserTables.length === 0 &&
      filteredSystemTables.length > 0);

  const renderCollectionRow = (table: ManagedTableMetadata) => {
    const isRowPending = pendingTarget === `${table.name}:*`;
    const isRowHighlighted = highlightTable === table.name;

    return (
      <tr
        key={table.name}
        className={`${styles.tr}${isRowHighlighted ? ` ${styles.trHighlighted}` : ''}`}
      >
        <td className={styles.tdCollection}>
          <div className={styles.collectionInfo}>
            <span className={styles.collectionIcon} aria-hidden>
              <Icon name={table.isView ? 'eye' : 'table'} size={15} />
            </span>
            <span className={styles.collectionName} title={table.name}>
              {table.name}
            </span>
            {table.isView ? <span className={styles.viewBadge}>view</span> : null}
          </div>
        </td>

        {ALL_CRUD_ACTIONS.map((action) => {
          const actionMeta = CRUD_ACTION_META[action];
          const isReadOnlyCell = table.isView && action !== 'read';

          if (isReadOnlyCell) {
            return (
              <td key={action} className={styles.tdCell}>
                <button
                  type="button"
                  className={styles.cellHitTarget}
                  disabled
                  title="Read-only SQL view"
                  aria-label={`${actionMeta.label} unavailable on read-only view ${table.name}`}
                >
                  <span className={`${styles.statusBadge} ${styles.statusReadOnly}`}>
                    <Icon name="lock" size={12} />
                  </span>
                </button>
              </td>
            );
          }

          if (isVirtualAdmin || !selectedRole) {
            return (
              <td key={action} className={styles.tdCell}>
                <button
                  type="button"
                  className={styles.cellHitTarget}
                  disabled
                  title={`Locked: admin has full ${actionMeta.label.toLowerCase()} access`}
                  aria-label={`${actionMeta.label}: All Access (locked for admin) on ${table.name}`}
                >
                  <span className={`${styles.statusBadge} ${styles.statusAllLocked}`}>
                    <Icon name="check" size={14} />
                  </span>
                </button>
              </td>
            );
          }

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

          const statusClass =
            state.kind === 'all'
              ? `${styles.statusBadge} ${styles.statusAll}`
              : state.kind === 'custom'
                ? `${styles.statusBadge} ${styles.statusCustom}`
                : `${styles.statusBadge} ${styles.statusDenied}`;

          const statusTooltip =
            state.kind === 'all'
              ? `${actionMeta.label}: All Access`
              : state.kind === 'custom'
                ? `${actionMeta.label}: Custom (${state.detail})`
                : `${actionMeta.label}: No Access`;

          return (
            <td key={action} className={styles.tdCell}>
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
                  <button
                    type="button"
                    className={[
                      styles.cellHitTarget,
                      isInspectedInBrainZone && styles.cellHitTargetActive,
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    disabled={isCellBusy || isPoliciesLoading}
                    title={statusTooltip}
                    aria-label={`${statusTooltip} on ${table.name}`}
                    aria-haspopup="menu"
                    aria-expanded={isPopoverOpen}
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
                  </button>
                }
              >
                <div className={styles.popoverList}>
                  <button
                    type="button"
                    role="menuitem"
                    className={`${styles.popoverOption}${state.kind === 'all' ? ` ${styles.popoverOptionActive}` : ''}`}
                    onClick={() => void handleQuickCellPermission(table, action, 'all')}
                  >
                    <span className={styles.popoverOptionLeft}>
                      <span className={`${styles.popoverOptionDot} ${styles.statusAll}`}>
                        <Icon name="check" size={11} />
                      </span>
                      <span>All Access</span>
                    </span>
                    {state.kind === 'all' ? <Icon name="check" size={13} /> : null}
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    className={`${styles.popoverOption}${state.kind === 'denied' ? ` ${styles.popoverOptionActive}` : ''}`}
                    onClick={() => void handleQuickCellPermission(table, action, 'none')}
                  >
                    <span className={styles.popoverOptionLeft}>
                      <span
                        className={`${styles.popoverOptionDot} ${styles.statusDenied}`}
                      >
                        <Icon name="x" size={11} />
                      </span>
                      <span>No Access</span>
                    </span>
                    {state.kind === 'denied' ? <Icon name="check" size={13} /> : null}
                  </button>

                  <div className={styles.popoverDivider} role="separator" />

                  <button
                    type="button"
                    role="menuitem"
                    className={`${styles.popoverOption}${state.kind === 'custom' ? ` ${styles.popoverOptionActive}` : ''}`}
                    onClick={() => {
                      setOpenCellKey(null);
                      onOpenCustomRule(table, action);
                    }}
                  >
                    <span className={styles.popoverOptionLeft}>
                      <span
                        className={`${styles.popoverOptionDot} ${styles.statusCustom}`}
                      >
                        <Icon name="sliders" size={11} />
                      </span>
                      <span>Use Custom…</span>
                    </span>
                    <Icon name="chevron-right" size={13} />
                  </button>

                  {state.inheritedNames.length > 0 ? (
                    <div className={styles.popoverFootnote}>
                      {`Union with ${state.inheritedNames.join(', ')}`}
                    </div>
                  ) : null}
                </div>
              </Popover>
            </td>
          );
        })}

        <td className={styles.tdBulk}>
          {isVirtualAdmin ? (
            <span
              className={styles.lockedBulkIcon}
              title="Locked: admin permissions cannot be modified"
              aria-label={`Permissions locked for ${table.name}`}
            >
              <Icon name="lock" size={13} />
            </span>
          ) : (
            <DropdownMenu
              trigger={
                <span
                  className={styles.bulkTriggerIcon}
                  title={`Bulk actions for ${table.name}`}
                >
                  <Icon name="more-horizontal" size={15} />
                </span>
              }
            >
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
            </DropdownMenu>
          )}
        </td>
      </tr>
    );
  };

  return (
    <div className={styles.workspace}>
      <div className={styles.header}>
        <div className={styles.roleHeaderLeft}>
          <span
            className={`${styles.roleAvatar}${isPublicRole || isVirtualAdmin ? ` ${styles.roleAvatarPublic}` : ''}`}
            aria-hidden
          >
            <Icon
              name={isVirtualAdmin ? 'lock' : isPublicRole ? 'globe' : 'shield'}
              size={18}
            />
          </span>

          <div className={styles.titleStack}>
            <div className={styles.titleRow}>
              <Text preset="heading-2xl">{roleDisplayName}</Text>
              {isVirtualAdmin ? (
                <span className={styles.rolePill}>Locked · is_admin</span>
              ) : isPublicRole ? (
                <span className={styles.rolePill}>Public baseline</span>
              ) : null}
            </div>
            <Text preset="body-sm" color="muted">
              {roleSubtitle}
            </Text>
          </div>
        </div>

        <div className={styles.headerRight}>
          <div className={styles.searchWrap}>
            <Input
              small
              value={collectionSearch}
              placeholder="Filter collections…"
              aria-label="Filter collections"
              prefix={<Icon name="search" size={14} />}
              suffix={
                collectionSearch.length > 0 ? (
                  <button
                    type="button"
                    className={styles.clearSearchBtn}
                    aria-label="Clear collection filter"
                    onClick={() => handleSearchChange('')}
                  >
                    <Icon name="x" size={12} />
                  </button>
                ) : undefined
              }
              onChange={(e) => handleSearchChange(e.target.value)}
            />
          </div>

          {!hasPublicRole ? (
            <Button
              type="button"
              kind="info"
              outlined
              small
              disabled={creatingPublic}
              onClick={() => void handleQuickCreatePublic()}
            >
              {creatingPublic ? 'Creating…' : '+ Create "public"'}
            </Button>
          ) : null}

          <Button type="button" kind="primary" small onClick={onOpenCreateRole}>
            + New Role
          </Button>

          {!isVirtualAdmin && !isPublicRole && selectedRole ? (
            <IconButton
              icon="trash-2"
              size="sm"
              variant="ghost"
              label={`Delete role ${selectedRole.name}`}
              onClick={() => setRolePendingDelete(selectedRole)}
            />
          ) : null}
        </div>
      </div>

      <Reveal open={Boolean(schemaError)} duration={500}>
        {schemaError ? (
          <Notice type="danger" title="Failed to refresh schema">
            <div className={styles.noticeRow}>
              <p className={styles.noticeText}>{schemaError}</p>
              {onRetrySchema ? (
                <Button type="button" kind="primary" small onClick={onRetrySchema}>
                  Retry
                </Button>
              ) : null}
            </div>
          </Notice>
        ) : null}
      </Reveal>

      <Reveal open={Boolean(actionError)} duration={500}>
        {actionError ? (
          <Notice type="danger" title="Permissions error">
            <p className={styles.noticeText}>{actionError}</p>
          </Notice>
        ) : null}
      </Reveal>

      <div className={styles.matrixCard}>
        <div className={styles.matrixInner}>
          <table className={styles.matrixTable}>
            <colgroup>
              <col className={styles.colCollection} />
              {ALL_CRUD_ACTIONS.map((action) => (
                <col key={action} className={styles.colAction} />
              ))}
              <col className={styles.colBulk} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className={styles.thCollection}>
                  Collection
                </th>
                {ALL_CRUD_ACTIONS.map((action) => {
                  const meta = CRUD_ACTION_META[action];
                  return (
                    <th
                      key={action}
                      scope="col"
                      className={styles.thAction}
                      title={meta.label}
                    >
                      <span className={styles.thIconWrap} aria-hidden>
                        <Icon name={meta.icon} size={15} />
                      </span>
                      <span className={styles.srOnly}>{meta.label}</span>
                    </th>
                  );
                })}
                <th scope="col" className={styles.thBulk}>
                  <span className={styles.srOnly}>Quick row permissions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {isPoliciesLoading ? (
                <tr>
                  <td colSpan={6} className={styles.emptyCollectionsRow}>
                    Loading role permissions…
                  </td>
                </tr>
              ) : filteredUserTables.length === 0 ? (
                <tr>
                  <td colSpan={6} className={styles.emptyCollectionsRow}>
                    {normalizedQuery.length > 0
                      ? `No user collections matching "${collectionSearch.trim()}"`
                      : 'No user collections in schema yet.'}
                  </td>
                </tr>
              ) : (
                filteredUserTables.map((table) => renderCollectionRow(table))
              )}
            </tbody>
          </table>

          {filteredSystemTables.length > 0 ? (
            <div className={styles.systemSection}>
              <button
                type="button"
                className={styles.systemToggleBtn}
                aria-expanded={isSystemOpen}
                onClick={() => setSystemExpanded((prev) => !prev)}
              >
                <span className={styles.systemToggleLeft}>
                  <span
                    className={`${styles.systemChevron}${isSystemOpen ? ` ${styles.systemChevronOpen}` : ''}`}
                    aria-hidden
                  >
                    <Icon name="chevron-right" size={14} />
                  </span>
                  <Icon name="settings" size={13} />
                  <span>System Collections</span>
                </span>
                <span className={styles.systemCountBadge}>
                  {filteredSystemTables.length}
                </span>
              </button>

              <Reveal open={isSystemOpen} duration={500}>
                <div className={styles.systemInner}>
                  <table className={styles.matrixTable}>
                    <colgroup>
                      <col className={styles.colCollection} />
                      {ALL_CRUD_ACTIONS.map((action) => (
                        <col key={action} className={styles.colAction} />
                      ))}
                      <col className={styles.colBulk} />
                    </colgroup>
                    <tbody>
                      {filteredSystemTables.map((table) => renderCollectionRow(table))}
                    </tbody>
                  </table>
                </div>
              </Reveal>
            </div>
          ) : null}
        </div>
      </div>

      <div className={styles.legendBar}>
        <div className={styles.legendItems}>
          <span className={styles.legendItem}>
            <span className={`${styles.legendDot} ${styles.statusAll}`}>
              <Icon name="check" size={11} />
            </span>
            <span>All Access</span>
          </span>
          <span className={styles.legendItem}>
            <span className={`${styles.legendDot} ${styles.statusCustom}`}>
              <Icon name="sliders" size={11} />
            </span>
            <span>Custom Access</span>
          </span>
          <span className={styles.legendItem}>
            <span className={`${styles.legendDot} ${styles.statusDenied}`}>
              <Icon name="x" size={11} />
            </span>
            <span>No Access</span>
          </span>
        </div>
        <span>
          {isVirtualAdmin
            ? 'Administrator permissions are locked — assign admin status per user in Users.'
            : 'Click any cell to grant All Access, No Access, or Use Custom…'}
        </span>
      </div>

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
        description="Users assigned to this role will immediately lose any collection access granted through it."
        confirmLabel="Delete role"
        onConfirm={handleConfirmDeleteRole}
      />
    </div>
  );
}
