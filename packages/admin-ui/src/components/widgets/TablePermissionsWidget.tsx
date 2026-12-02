import { Button } from '@ds/components/primitives/Button';
import { Card } from '@ds/components/primitives/Card';
import { Chip } from '@ds/components/primitives/Chip';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Notice } from '@ds/components/primitives/Notice';
import { Text } from '@ds/components/primitives/Text';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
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
  PolicyRuleDefinition,
  SystemPolicyRecord,
  SystemRolePolicyRecord,
  SystemRoleRecord,
} from '../../api/types';
import { CreateRoleModal } from '../inputs/CreateRoleModal';
import {
  TableRuleEditorModal,
  type TableCrudAction,
} from '../inputs/TableRuleEditorModal';
import styles from './TablePermissionsWidget.module.css';

export interface TablePermissionsWidgetProps {
  selectedTable: ManagedTableMetadata | null;
  isSchemaLoading: boolean;
  schemaError?: string | null;
  onRetrySchema?: () => void;
}

const MATRIX_ACTIONS: { key: TableCrudAction; label: string }[] = [
  { key: 'read', label: 'Read' },
  { key: 'create', label: 'Create' },
  { key: 'update', label: 'Update' },
  { key: 'delete', label: 'Delete' },
];

type EffectiveCellState =
  { kind: 'denied' } | { kind: 'all' } | { kind: 'custom'; detail: string };

function isEmptyFilter(filter: Record<string, unknown> | null | undefined): boolean {
  return !filter || Object.keys(filter).length === 0;
}

function isRuleFilteredForAction(
  rule: PolicyRuleDefinition,
  action: TableCrudAction,
): boolean {
  if (action === 'create') {
    const effectiveCheckFilter =
      rule.action === '*' && rule.checkFilter === undefined
        ? rule.rowFilter
        : rule.checkFilter;
    return !isEmptyFilter(effectiveCheckFilter);
  }
  if (action === 'update') {
    return !isEmptyFilter(rule.rowFilter) || !isEmptyFilter(rule.checkFilter);
  }
  return !isEmptyFilter(rule.rowFilter);
}

function evaluateCellState(
  roleId: string,
  table: ManagedTableMetadata,
  action: TableCrudAction,
  policiesById: Map<string, SystemPolicyRecord>,
  rolePolicies: SystemRolePolicyRecord[],
): EffectiveCellState {
  const matchingRules: PolicyRuleDefinition[] = [];

  for (const rp of rolePolicies) {
    if (rp.role_id !== roleId) {
      continue;
    }
    const policy = policiesById.get(rp.policy_id);
    if (!policy) {
      continue;
    }
    for (const rule of policy.rules) {
      const tableMatches =
        rule.table === table.name || (!table.isSystem && rule.table === '*');
      const actionMatches = rule.action === action || rule.action === '*';
      if (tableMatches && actionMatches) {
        matchingRules.push(rule);
      }
    }
  }

  if (matchingRules.length === 0) {
    return { kind: 'denied' };
  }

  const hasUnconditional = matchingRules.some(
    (r) => r.fields === '*' && !isRuleFilteredForAction(r, action),
  );

  if (hasUnconditional) {
    return { kind: 'all' };
  }

  const hasAllFields = matchingRules.some((r) => r.fields === '*');
  const grantedFields = new Set<string>();
  if (!hasAllFields) {
    for (const r of matchingRules) {
      if (Array.isArray(r.fields)) {
        for (const col of r.fields) {
          grantedFields.add(col);
        }
      }
    }
  }

  const hasFilter = matchingRules.some((r) => isRuleFilteredForAction(r, action));

  const parts: string[] = [];
  if (!hasAllFields) {
    parts.push(`${grantedFields.size} ${grantedFields.size === 1 ? 'col' : 'cols'}`);
  }
  if (hasFilter) {
    parts.push('Filtered');
  }

  return {
    kind: 'custom',
    detail: parts.join(' · '),
  };
}

export function TablePermissionsWidget({
  selectedTable,
  isSchemaLoading,
  schemaError,
  onRetrySchema,
}: TablePermissionsWidgetProps) {
  const queryClient = useQueryClient();

  const [createRoleOpen, setCreateRoleOpen] = useState(false);
  const [creatingPublic, setCreatingPublic] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [rolePendingDelete, setRolePendingDelete] = useState<SystemRoleRecord | null>(
    null,
  );
  const [editingCell, setEditingCell] = useState<{
    role: SystemRoleRecord;
    action: TableCrudAction;
  } | null>(null);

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

  const accessQueryError =
    rolesQuery.error ?? policiesQuery.error ?? rolePoliciesQuery.error;
  const accessQueryErrorMessage = accessQueryError ? accessQueryError.message : null;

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

  const handleQuickCreatePublic = async () => {
    if (creatingPublic || hasPublicRole) {
      return;
    }
    setCreatingPublic(true);
    setActionError(null);
    try {
      await createRole({
        name: 'public',
        description: 'Baseline access for anonymous and signed-in callers',
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.roles });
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
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not delete role');
      throw err;
    }
  };

  if (isSchemaLoading) {
    return (
      <div className={styles.emptyState}>
        <Text preset="body-sm" color="muted">
          Loading schema…
        </Text>
      </div>
    );
  }

  if (schemaError && !selectedTable) {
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

  if (!selectedTable) {
    return (
      <div className={styles.emptyState}>
        <Card>
          <div className={styles.emptyBody}>
            <span className={styles.emptyIcon} aria-hidden>
              <Icon name="shield" size={20} color="var(--fg-muted)" />
            </span>
            <Text preset="heading-lg">Select a table</Text>
            <Text preset="body-sm" color="muted">
              Choose a user table or exposed system table from the sidebar to configure
              role permissions.
            </Text>
          </div>
        </Card>
      </div>
    );
  }

  const isMatrixLoading =
    rolesQuery.isLoading || policiesQuery.isLoading || rolePoliciesQuery.isLoading;

  return (
    <div className={styles.workspace}>
      {/* Header */}
      <div className={styles.header}>
        <div className={styles.titleStack}>
          <div className={styles.titleRow}>
            <Text preset="heading-2xl">{selectedTable.name}</Text>
            {selectedTable.isView ? (
              <Chip label="Read-only view" tone="warning" small outlined />
            ) : null}
            {selectedTable.isSystem ? (
              <Chip label="System table" tone="neutral" small outlined />
            ) : null}
          </div>
          <Text preset="body-sm" color="muted">
            {selectedTable.columns.length}{' '}
            {selectedTable.columns.length === 1 ? 'column' : 'columns'} · Route{' '}
            <code className={styles.inlineCode}>{selectedTable.routePath}</code>
          </Text>
        </div>

        <div className={styles.headerActions}>
          {!hasPublicRole && !rolesQuery.isLoading && !accessQueryErrorMessage ? (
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
          <Button
            type="button"
            kind="primary"
            small
            onClick={() => setCreateRoleOpen(true)}
          >
            + New Role
          </Button>
        </div>
      </div>

      {/* Allow-only summary strip */}
      <div className={styles.summaryStrip}>
        <span className={styles.summaryIcon} aria-hidden>
          <Icon name="shield" size={16} />
        </span>
        <span>
          <strong>Allow-only access:</strong> Every table and column starts denied (
          <code className={styles.inlineCode}>404</code>). The{' '}
          <code className={styles.inlineCode}>public</code> role applies to anonymous and
          signed-in callers alike, and multiple roles union together.
        </span>
      </div>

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

      {actionError ? (
        <Notice type="danger" title="Permissions error">
          <p>{actionError}</p>
        </Notice>
      ) : null}

      {/* Roles x Actions Matrix */}
      <div className={styles.matrixWrap}>
        {isMatrixLoading ? (
          <div className={styles.emptyRoles}>
            <Text preset="body-sm" color="muted">
              Loading roles &amp; policies…
            </Text>
          </div>
        ) : accessQueryErrorMessage ? (
          <div className={styles.emptyRoles}>
            <div className={styles.errorBox}>
              <Notice type="danger" title="Failed to load permissions">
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
        ) : roles.length === 0 ? (
          <div className={styles.emptyRoles}>
            <Text preset="heading-lg">No roles defined yet</Text>
            <Text preset="body-sm" color="muted">
              Create a role (or add the &quot;public&quot; role) to start granting access
              on {selectedTable.name}.
            </Text>
            <div className={styles.headerActions}>
              <Button
                type="button"
                kind="info"
                outlined
                small
                disabled={creatingPublic}
                onClick={() => void handleQuickCreatePublic()}
              >
                + Create &quot;public&quot; role
              </Button>
              <Button
                type="button"
                kind="primary"
                small
                onClick={() => setCreateRoleOpen(true)}
              >
                + New Role
              </Button>
            </div>
          </div>
        ) : (
          <table className={styles.matrixTable}>
            <thead>
              <tr>
                <th className={styles.th}>Role</th>
                {MATRIX_ACTIONS.map((act) => (
                  <th key={act.key} className={`${styles.th} ${styles.thAction}`}>
                    {act.label}
                  </th>
                ))}
                <th
                  className={`${styles.th} ${styles.thDelete}`}
                  aria-label="Role actions"
                />
              </tr>
            </thead>
            <tbody>
              {roles.map((role) => (
                <tr key={role.id} className={styles.tr}>
                  <td className={styles.tdRole}>
                    <div className={styles.roleMeta}>
                      <div className={styles.roleTitleRow}>
                        <Text preset="label-lg">{role.name}</Text>
                        {role.name === 'public' ? (
                          <Chip label="anon + signed-in" tone="neutral" small outlined />
                        ) : null}
                      </div>
                      {role.description ? (
                        <Text preset="caption" color="muted">
                          {role.description}
                        </Text>
                      ) : null}
                    </div>
                  </td>

                  {MATRIX_ACTIONS.map((act) => {
                    const isReadOnlyWriteCell =
                      selectedTable.isView && act.key !== 'read';

                    if (isReadOnlyWriteCell) {
                      return (
                        <td key={act.key} className={styles.tdCell}>
                          <button type="button" className={styles.cellReadOnly} disabled>
                            View is read-only
                          </button>
                        </td>
                      );
                    }

                    const state = evaluateCellState(
                      role.id,
                      selectedTable,
                      act.key,
                      policiesById,
                      rolePolicies,
                    );

                    const cellClass =
                      state.kind === 'all'
                        ? `${styles.cellBtn} ${styles.cellAllRows}`
                        : state.kind === 'custom'
                          ? `${styles.cellBtn} ${styles.cellCustom}`
                          : `${styles.cellBtn} ${styles.cellDenied}`;

                    return (
                      <td key={act.key} className={styles.tdCell}>
                        <button
                          type="button"
                          className={cellClass}
                          aria-label={`Configure ${act.key} permission for ${role.name} on ${selectedTable.name}`}
                          onClick={() => setEditingCell({ role, action: act.key })}
                        >
                          {state.kind === 'all' ? (
                            <span>✓ All rows</span>
                          ) : state.kind === 'custom' ? (
                            <>
                              <span>● Custom rule</span>
                              {state.detail ? (
                                <span className={styles.cellCustomDetail}>
                                  {state.detail}
                                </span>
                              ) : null}
                            </>
                          ) : (
                            <span>– Denied</span>
                          )}
                        </button>
                      </td>
                    );
                  })}

                  <td className={styles.tdDelete}>
                    <IconButton
                      icon="trash-2"
                      size="sm"
                      variant="ghost"
                      label={`Delete role ${role.name}`}
                      onClick={() => setRolePendingDelete(role)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <CreateRoleModal open={createRoleOpen} onOpenChange={setCreateRoleOpen} />

      <TableRuleEditorModal
        open={editingCell !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setEditingCell(null);
          }
        }}
        role={editingCell?.role ?? null}
        table={selectedTable}
        action={editingCell?.action ?? 'read'}
        policies={policies}
        rolePolicies={rolePolicies}
      />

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
    </div>
  );
}
