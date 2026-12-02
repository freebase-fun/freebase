import { parseFilterInput } from '@baas/filters';
import { Button } from '@ds/components/primitives/Button';
import { Checkbox } from '@ds/components/primitives/Checkbox';
import { Chip } from '@ds/components/primitives/Chip';
import { Dialog } from '@ds/components/primitives/Dialog';
import { Notice } from '@ds/components/primitives/Notice';
import { Text } from '@ds/components/primitives/Text';
import { Textarea } from '@ds/components/primitives/Textarea';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { attachPolicyToRole, createPolicy, updatePolicy } from '../../api/access';
import { queryKeys } from '../../api/query-keys';
import type {
  ManagedTableMetadata,
  PolicyRuleDefinition,
  SystemPolicyRecord,
  SystemRolePolicyRecord,
  SystemRoleRecord,
} from '../../api/types';
import styles from './TableRuleEditorModal.module.css';

export type TableCrudAction = 'read' | 'create' | 'update' | 'delete';

export interface TableRuleEditorModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: SystemRoleRecord | null;
  table: ManagedTableMetadata | null;
  action: TableCrudAction;
  policies: SystemPolicyRecord[];
  rolePolicies: SystemRolePolicyRecord[];
}

interface ParsedFilterResult {
  value: Record<string, unknown> | null;
  error: string | null;
}

function parseFilterJson(raw: string): ParsedFilterResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { value: null, error: null };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        value: null,
        error: 'Filter must be a JSON object (for example, {}).',
      };
    }
    const record = parsed as Record<string, unknown>;
    if (Object.keys(record).length === 0) {
      return { value: null, error: null };
    }
    try {
      parseFilterInput(record);
    } catch (filterErr) {
      return {
        value: null,
        error:
          filterErr instanceof Error ? filterErr.message : 'Invalid filter expression',
      };
    }
    return {
      value: record,
      error: null,
    };
  } catch (err) {
    return {
      value: null,
      error: err instanceof Error ? err.message : 'Invalid JSON syntax',
    };
  }
}

function formatInitialFilter(filter: Record<string, unknown> | null | undefined): string {
  if (!filter || Object.keys(filter).length === 0) {
    return '{}';
  }
  return JSON.stringify(filter, null, 2);
}

function getSelectableFieldNames(
  table: ManagedTableMetadata,
  action: TableCrudAction,
): string[] {
  const names = table.columns.map((c) => c.name);
  if (action === 'create' || action === 'update') {
    if (table.name === 'system_users' && !names.includes('password')) {
      names.push('password');
    } else if (table.name === 'system_triggers') {
      for (const virtualField of ['signing_secret', 'webhook_secret']) {
        if (!names.includes(virtualField)) {
          names.push(virtualField);
        }
      }
    }
  }
  return names;
}

function expandWildcardActionForTable(
  rules: PolicyRuleDefinition[],
  tableName: string,
): PolicyRuleDefinition[] {
  const expanded: PolicyRuleDefinition[] = [];
  for (const rule of rules) {
    if (rule.table === tableName && rule.action === '*') {
      for (const act of ['read', 'create', 'update', 'delete'] as const) {
        if (act === 'create') {
          expanded.push({
            table: rule.table,
            action: 'create',
            fields: rule.fields,
            rowFilter: null,
            checkFilter: rule.checkFilter ?? rule.rowFilter ?? null,
          });
        } else if (act === 'update') {
          expanded.push({
            table: rule.table,
            action: 'update',
            fields: rule.fields,
            ...(rule.rowFilter !== undefined ? { rowFilter: rule.rowFilter } : {}),
            ...(rule.checkFilter !== undefined ? { checkFilter: rule.checkFilter } : {}),
          });
        } else {
          expanded.push({
            table: rule.table,
            action: act,
            fields: rule.fields,
            ...(rule.rowFilter !== undefined ? { rowFilter: rule.rowFilter } : {}),
          });
        }
      }
    } else {
      expanded.push(rule);
    }
  }
  return expanded;
}

export function TableRuleEditorModal({
  open,
  onOpenChange,
  role,
  table,
  action,
  policies,
  rolePolicies,
}: TableRuleEditorModalProps) {
  const queryClient = useQueryClient();

  const [columnMode, setColumnMode] = useState<'all' | 'custom'>('all');
  const [selectedColumns, setSelectedColumns] = useState<Set<string>>(new Set());
  const [rowFilterText, setRowFilterText] = useState('{}');
  const [checkFilterText, setCheckFilterText] = useState('{}');
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const supportsRowFilter = action !== 'create';
  const supportsCheckFilter = action === 'create' || action === 'update';

  const rolePolicyAnalysis = useMemo(() => {
    if (!role || !table) {
      return {
        attachedPolicyIds: new Set<string>(),
        attachedPolicies: [] as SystemPolicyRecord[],
        exclusivePolicies: [] as SystemPolicyRecord[],
        editablePoliciesWithRule: [] as SystemPolicyRecord[],
        inheritedPolicyNames: [] as string[],
        initialRule: undefined as PolicyRuleDefinition | undefined,
      };
    }

    const attachedPolicyIds = new Set(
      rolePolicies.filter((rp) => rp.role_id === role.id).map((rp) => rp.policy_id),
    );

    const attachedPolicies = policies.filter((p) => attachedPolicyIds.has(p.id));

    const isExclusive = (policyId: string): boolean => {
      const links = rolePolicies.filter((rp) => rp.policy_id === policyId);
      return links.length > 0 && links.every((rp) => rp.role_id === role.id);
    };

    const exclusivePolicies = attachedPolicies.filter((p) => isExclusive(p.id));

    const matchesDirect = (r: PolicyRuleDefinition): boolean =>
      r.table === table.name && (r.action === action || r.action === '*');

    const matchesWildcardTable = (r: PolicyRuleDefinition): boolean =>
      !table.isSystem && r.table === '*' && (r.action === action || r.action === '*');

    const editablePoliciesWithRule = exclusivePolicies.filter((p) =>
      p.rules.some(matchesDirect),
    );

    const inheritedPolicyNames = attachedPolicies
      .filter((p) => {
        const hasWildcard = p.rules.some(matchesWildcardTable);
        const hasSharedDirect = !isExclusive(p.id) && p.rules.some(matchesDirect);
        return hasWildcard || hasSharedDirect;
      })
      .map((p) => p.name);

    const exactExclusive = exclusivePolicies
      .flatMap((p) => p.rules)
      .find((r) => r.table === table.name && r.action === action);
    const wildcardActionExclusive = exclusivePolicies
      .flatMap((p) => p.rules)
      .find((r) => r.table === table.name && r.action === '*');
    const anyDirect = attachedPolicies.flatMap((p) => p.rules).find(matchesDirect);
    const anyWildcard = attachedPolicies
      .flatMap((p) => p.rules)
      .find(matchesWildcardTable);

    const initialRule =
      exactExclusive ?? wildcardActionExclusive ?? anyDirect ?? anyWildcard;

    return {
      attachedPolicyIds,
      attachedPolicies,
      exclusivePolicies,
      editablePoliciesWithRule,
      inheritedPolicyNames,
      initialRule,
    };
  }, [role, table, action, policies, rolePolicies]);

  const allColumnNames = useMemo(
    () => (table ? getSelectableFieldNames(table, action) : []),
    [table, action],
  );

  useEffect(() => {
    if (!open || !table) {
      return;
    }
    const selectableNames = getSelectableFieldNames(table, action);
    const existing = rolePolicyAnalysis.initialRule;
    if (existing) {
      if (existing.fields === '*') {
        setColumnMode('all');
        setSelectedColumns(new Set(selectableNames));
      } else {
        setColumnMode('custom');
        setSelectedColumns(new Set(existing.fields));
      }
      if (action === 'create') {
        setRowFilterText('{}');
        setCheckFilterText(
          formatInitialFilter(existing.checkFilter ?? existing.rowFilter),
        );
      } else {
        setRowFilterText(formatInitialFilter(existing.rowFilter));
        setCheckFilterText(formatInitialFilter(existing.checkFilter));
      }
    } else {
      setColumnMode('all');
      setSelectedColumns(new Set(selectableNames));
      setRowFilterText('{}');
      setCheckFilterText('{}');
    }
    setBusy(false);
    setServerError(null);
  }, [open, table, action, rolePolicyAnalysis.initialRule]);

  const parsedRowFilter = useMemo(
    () =>
      supportsRowFilter ? parseFilterJson(rowFilterText) : { value: null, error: null },
    [supportsRowFilter, rowFilterText],
  );

  const parsedCheckFilter = useMemo(
    () =>
      supportsCheckFilter
        ? parseFilterJson(checkFilterText)
        : { value: null, error: null },
    [supportsCheckFilter, checkFilterText],
  );

  if (!role || !table) {
    return null;
  }

  const checkedOrderedColumns = allColumnNames.filter((name) =>
    selectedColumns.has(name),
  );
  const noColumnsSelected = columnMode === 'custom' && checkedOrderedColumns.length === 0;
  const hasValidationError =
    Boolean(parsedRowFilter.error) ||
    Boolean(parsedCheckFilter.error) ||
    noColumnsSelected;

  const invalidateAccessQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.policies }),
      queryClient.invalidateQueries({ queryKey: queryKeys.rolePolicies }),
      queryClient.invalidateQueries({ queryKey: queryKeys.roles }),
    ]);
  };

  const handleToggleColumn = (colName: string, checked: boolean) => {
    setSelectedColumns((prev) => {
      const next = new Set(prev);
      if (checked) {
        next.add(colName);
      } else {
        next.delete(colName);
      }
      return next;
    });
  };

  const handleSave = async () => {
    if (busy || hasValidationError) {
      return;
    }

    setBusy(true);
    setServerError(null);

    const nextRule: PolicyRuleDefinition =
      action === 'create'
        ? {
            table: table.name,
            action: 'create',
            fields: columnMode === 'all' ? '*' : checkedOrderedColumns,
            rowFilter: null,
            checkFilter: parsedCheckFilter.value,
          }
        : action === 'update'
          ? {
              table: table.name,
              action: 'update',
              fields: columnMode === 'all' ? '*' : checkedOrderedColumns,
              rowFilter: parsedRowFilter.value,
              checkFilter: parsedCheckFilter.value,
            }
          : {
              table: table.name,
              action,
              fields: columnMode === 'all' ? '*' : checkedOrderedColumns,
              rowFilter: parsedRowFilter.value,
            };

    try {
      const {
        attachedPolicyIds,
        attachedPolicies,
        exclusivePolicies,
        editablePoliciesWithRule,
      } = rolePolicyAnalysis;

      if (editablePoliciesWithRule.length > 0) {
        const [primaryPolicy, ...duplicatePolicies] = editablePoliciesWithRule;
        const expanded = expandWildcardActionForTable(primaryPolicy.rules, table.name);
        const withoutTarget = expanded.filter(
          (r) => !(r.table === table.name && r.action === action),
        );
        await updatePolicy(primaryPolicy.id, {
          rules: [...withoutTarget, nextRule],
        });

        for (const extraPolicy of duplicatePolicies) {
          const expandedExtra = expandWildcardActionForTable(
            extraPolicy.rules,
            table.name,
          );
          const withoutTargetExtra = expandedExtra.filter(
            (r) => !(r.table === table.name && r.action === action),
          );
          await updatePolicy(extraPolicy.id, { rules: withoutTargetExtra });
        }
      } else {
        const managedName = `ui-role-${role.name}`;
        const attachedManaged = exclusivePolicies.find((p) => p.name === managedName);
        const singleCandidate = exclusivePolicies.at(0);
        const singleExclusiveNonWildcard =
          attachedPolicies.length === 1 &&
          exclusivePolicies.length === 1 &&
          singleCandidate !== undefined &&
          !singleCandidate.rules.some((r) => r.table === '*')
            ? singleCandidate
            : undefined;

        const targetAttached = attachedManaged ?? singleExclusiveNonWildcard;

        if (targetAttached) {
          const expanded = expandWildcardActionForTable(targetAttached.rules, table.name);
          const withoutTarget = expanded.filter(
            (r) => !(r.table === table.name && r.action === action),
          );
          await updatePolicy(targetAttached.id, {
            rules: [...withoutTarget, nextRule],
          });
        } else {
          const existingByName = policies.find((p) => p.name === managedName);
          const canReuseExistingByName =
            existingByName !== undefined &&
            rolePolicies
              .filter((rp) => rp.policy_id === existingByName.id)
              .every((rp) => rp.role_id === role.id);

          if (existingByName && canReuseExistingByName) {
            const expanded = expandWildcardActionForTable(
              existingByName.rules,
              table.name,
            );
            const withoutTarget = expanded.filter(
              (r) => !(r.table === table.name && r.action === action),
            );
            await updatePolicy(existingByName.id, {
              rules: [...withoutTarget, nextRule],
            });
            if (!attachedPolicyIds.has(existingByName.id)) {
              await attachPolicyToRole(role.id, existingByName.id);
            }
          } else {
            const freshName = existingByName
              ? `${managedName}-${role.id.slice(0, 6)}`
              : managedName;
            const createdPolicy = await createPolicy({
              name: freshName,
              description: `Managed permissions for role ${role.name}`,
              rules: [nextRule],
            });
            await attachPolicyToRole(role.id, createdPolicy.id);
          }
        }
      }

      await invalidateAccessQueries();
      onOpenChange(false);
    } catch (err) {
      setServerError(
        err instanceof Error ? err.message : 'Failed to save permission rule',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePermission = async () => {
    if (busy || rolePolicyAnalysis.editablePoliciesWithRule.length === 0) {
      return;
    }

    setBusy(true);
    setServerError(null);

    try {
      for (const policy of rolePolicyAnalysis.editablePoliciesWithRule) {
        const expanded = expandWildcardActionForTable(policy.rules, table.name);
        const nextRules = expanded.filter(
          (r) => !(r.table === table.name && r.action === action),
        );
        await updatePolicy(policy.id, { rules: nextRules });
      }

      await invalidateAccessQueries();
      onOpenChange(false);
    } catch (err) {
      setServerError(
        err instanceof Error ? err.message : 'Failed to delete permission rule',
      );
    } finally {
      setBusy(false);
    }
  };

  const canDeleteRule = rolePolicyAnalysis.editablePoliciesWithRule.length > 0;

  return (
    <Dialog
      open={open}
      onOpenChange={busy ? undefined : onOpenChange}
      title="Edit table permission"
      maxWidth="560px"
      portal
    >
      <div className={`ft-base ${styles.root}`}>
        <div className={styles.contextBar}>
          <Text preset="label-sm" color="muted">
            Role
          </Text>
          <Chip label={role.name} tone="primary" small />
          <Text preset="label-sm" color="muted">
            Table
          </Text>
          <Chip label={table.name} tone="neutral" small outlined />
          <Text preset="label-sm" color="muted">
            Action
          </Text>
          <Chip label={action.toUpperCase()} tone="info" small />
        </div>

        {rolePolicyAnalysis.inheritedPolicyNames.length > 0 ? (
          <Notice type="info" title="Shared or wildcard policy active">
            <p>
              This role also receives access via{' '}
              <strong>{rolePolicyAnalysis.inheritedPolicyNames.join(', ')}</strong>. Rules
              saved here union with any shared or wildcard policies.
            </p>
          </Notice>
        ) : null}

        {/* 1. Allowed Columns */}
        <div className={styles.section}>
          <span className={styles.label}>Allowed columns</span>
          <div className={styles.modeSwitch} role="group" aria-label="Column scope">
            <button
              type="button"
              className={`${styles.modeBtn}${columnMode === 'all' ? ` ${styles.modeBtnActive}` : ''}`}
              disabled={busy}
              onClick={() => setColumnMode('all')}
            >
              All columns (*)
            </button>
            <button
              type="button"
              className={`${styles.modeBtn}${columnMode === 'custom' ? ` ${styles.modeBtnActive}` : ''}`}
              disabled={busy}
              onClick={() => {
                setColumnMode('custom');
                if (selectedColumns.size === 0) {
                  setSelectedColumns(new Set(allColumnNames));
                }
              }}
            >
              Specific columns ({checkedOrderedColumns.length}/{allColumnNames.length})
            </button>
          </div>

          {columnMode === 'custom' ? (
            <div className={styles.columnsBox}>
              <div className={styles.columnsToolbar}>
                <Text preset="caption" color="muted">
                  Choose columns visible or writable for {action}
                </Text>
                <div className={styles.quickLinks}>
                  <button
                    type="button"
                    className={styles.linkBtn}
                    disabled={busy}
                    onClick={() => setSelectedColumns(new Set(allColumnNames))}
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    className={styles.linkBtn}
                    disabled={busy}
                    onClick={() => setSelectedColumns(new Set())}
                  >
                    Clear
                  </button>
                </div>
              </div>

              <div className={styles.columnsGrid}>
                {allColumnNames.map((colName) => (
                  <Checkbox
                    key={colName}
                    checked={selectedColumns.has(colName)}
                    disabled={busy}
                    label={colName}
                    onChange={(checked) => handleToggleColumn(colName, checked)}
                  />
                ))}
              </div>
            </div>
          ) : (
            <span className={styles.hint}>
              Grants access to every column on{' '}
              <code className={styles.codeInline}>{table.name}</code>, including columns
              added later.
            </span>
          )}

          {noColumnsSelected ? (
            <span className={styles.errorText}>
              Select at least one column, or switch to All columns (*).
            </span>
          ) : null}
        </div>

        {/* 2. Row Filter (read / update / delete only) */}
        {supportsRowFilter ? (
          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <label className={styles.label} htmlFor="rule-row-filter">
                Row filter (rowFilter JSON)
              </label>
              <Text preset="caption" color="muted">
                {parsedRowFilter.value === null && !parsedRowFilter.error
                  ? 'Unconditional ({} = all rows)'
                  : 'Filtered subset'}
              </Text>
            </div>
            <Textarea
              id="rule-row-filter"
              className={styles.jsonTextarea}
              rows={5}
              spellCheck={false}
              disabled={busy}
              value={rowFilterText}
              onChange={(e) => setRowFilterText(e.target.value)}
            />
            {parsedRowFilter.error ? (
              <span className={styles.errorText}>{parsedRowFilter.error}</span>
            ) : (
              <span className={styles.hint}>
                CamelCase <code className={styles.codeInline}>@baas/filters</code> JSON.
                Example:{' '}
                <code className={styles.codeInline}>
                  {'{ "assignee_id": { "_equals": "$CURRENT_USER" } }'}
                </code>
              </span>
            )}
          </div>
        ) : null}

        {/* 3. After-Save Check Filter (create / update only) */}
        {supportsCheckFilter ? (
          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <label className={styles.label} htmlFor="rule-check-filter">
                After-save check (checkFilter JSON)
              </label>
              <Text preset="caption" color="muted">
                {parsedCheckFilter.value === null && !parsedCheckFilter.error
                  ? action === 'create'
                    ? 'Unconditional ({} = all new rows)'
                    : 'No post-write check'
                  : 'Enforced after write'}
              </Text>
            </div>
            <Textarea
              id="rule-check-filter"
              className={styles.jsonTextarea}
              rows={action === 'create' ? 5 : 4}
              spellCheck={false}
              disabled={busy}
              value={checkFilterText}
              onChange={(e) => setCheckFilterText(e.target.value)}
            />
            {parsedCheckFilter.error ? (
              <span className={styles.errorText}>{parsedCheckFilter.error}</span>
            ) : (
              <span className={styles.hint}>
                Verified against the resulting row before committing{' '}
                <code className={styles.codeInline}>{action}</code>. Leave{' '}
                <code className={styles.codeInline}>{'{}'}</code> for none. Example:{' '}
                <code className={styles.codeInline}>
                  {'{ "author_id": { "_equals": "$CURRENT_USER" } }'}
                </code>
              </span>
            )}
          </div>
        ) : null}

        {serverError ? (
          <Notice type="danger" title="Could not save permission">
            <p>{serverError}</p>
          </Notice>
        ) : null}

        <div className={styles.footer}>
          {canDeleteRule ? (
            <Button
              type="button"
              kind="danger"
              outlined
              disabled={busy}
              onClick={() => void handleDeletePermission()}
            >
              Delete permission
            </Button>
          ) : (
            <span />
          )}

          <div className={styles.footerRight}>
            <Button
              type="button"
              kind="info"
              outlined
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              kind="primary"
              disabled={busy || hasValidationError}
              onClick={() => void handleSave()}
            >
              {busy ? 'Saving…' : 'Save permission'}
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
