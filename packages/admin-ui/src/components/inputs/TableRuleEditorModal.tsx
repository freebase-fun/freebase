import { parseFilterInput } from '@baas/filters';
import { Tabs, type TabDef } from '@ds/components/inputs/Tabs';
import { Button } from '@ds/components/primitives/Button';
import { Checkbox } from '@ds/components/primitives/Checkbox';
import { Icon } from '@ds/components/primitives/Icon';
import { Input } from '@ds/components/primitives/Input';
import { Notice } from '@ds/components/primitives/Notice';
import { Reveal } from '@ds/components/primitives/Reveal';
import { Select } from '@ds/components/primitives/Select';
import { Textarea } from '@ds/components/primitives/Textarea';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { attachPolicyToRole, createPolicy, updatePolicy } from '../../api/access';
import { queryKeys } from '../../api/query-keys';
import type {
  ManagedColumnMetadata,
  ManagedTableMetadata,
  PolicyRuleDefinition,
  SystemPolicyRecord,
  SystemRolePolicyRecord,
  SystemRoleRecord,
} from '../../api/types';
import styles from './TableRuleEditorModal.module.css';

export type TableCrudAction = 'create' | 'read' | 'update' | 'delete';

export const ALL_CRUD_ACTIONS: readonly TableCrudAction[] = [
  'create',
  'read',
  'update',
  'delete',
];

export const CRUD_ACTION_META: Record<TableCrudAction, { label: string; icon: string }> =
  {
    create: { label: 'Create', icon: 'plus' },
    read: { label: 'Read', icon: 'eye' },
    update: { label: 'Update', icon: 'edit-2' },
    delete: { label: 'Delete', icon: 'trash-2' },
  };

export type EffectiveCellState =
  | { kind: 'denied'; inheritedNames: string[] }
  | { kind: 'all'; inheritedNames: string[] }
  | { kind: 'custom'; detail: string; inheritedNames: string[] };

export interface TableRuleEditorModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: SystemRoleRecord | null;
  table: ManagedTableMetadata | null;
  action: TableCrudAction;
  policies: SystemPolicyRecord[];
  rolePolicies: SystemRolePolicyRecord[];
}

type BuilderOperator =
  | '_equals'
  | '_notEquals'
  | '_containsInsensitive'
  | '_greaterThan'
  | '_greaterThanOrEquals'
  | '_lessThan'
  | '_lessThanOrEquals'
  | '_in'
  | '_notIn'
  | '_isNull'
  | '_isNotNull';

interface BuilderRuleRow {
  id: string;
  field: string;
  operator: BuilderOperator;
  value: string;
}

const BUILDER_OPERATORS: Array<{ label: string; value: BuilderOperator }> = [
  { label: 'Equals (=)', value: '_equals' },
  { label: 'Does not equal (≠)', value: '_notEquals' },
  { label: 'Contains (text)', value: '_containsInsensitive' },
  { label: 'Greater than (>)', value: '_greaterThan' },
  { label: 'Greater or equal (≥)', value: '_greaterThanOrEquals' },
  { label: 'Less than (<)', value: '_lessThan' },
  { label: 'Less or equal (≤)', value: '_lessThanOrEquals' },
  { label: 'In list (a, b, c)', value: '_in' },
  { label: 'Not in list (a, b, c)', value: '_notIn' },
  { label: 'Is null (empty)', value: '_isNull' },
  { label: 'Is not null (set)', value: '_isNotNull' },
];

const BUILDER_OPERATOR_SET = new Set<string>(BUILDER_OPERATORS.map((o) => o.value));

function isBuilderOperator(op: string): op is BuilderOperator {
  return BUILDER_OPERATOR_SET.has(op);
}

function isNullaryOperator(op: BuilderOperator): boolean {
  return op === '_isNull' || op === '_isNotNull';
}

function isListOperator(op: BuilderOperator): boolean {
  return op === '_in' || op === '_notIn';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isEmptyFilter(
  filter: Record<string, unknown> | null | undefined,
): boolean {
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

export function evaluateRoleTableActionState(
  roleId: string,
  table: ManagedTableMetadata,
  action: TableCrudAction,
  policiesById: Map<string, SystemPolicyRecord>,
  rolePolicies: SystemRolePolicyRecord[],
): EffectiveCellState {
  const matchingRules: PolicyRuleDefinition[] = [];
  const inheritedNameSet = new Set<string>();

  const isExclusivePolicy = (policyId: string): boolean => {
    const links = rolePolicies.filter((rp) => rp.policy_id === policyId);
    return links.length > 0 && links.every((rp) => rp.role_id === roleId);
  };

  for (const rp of rolePolicies) {
    if (rp.role_id !== roleId) {
      continue;
    }
    const policy = policiesById.get(rp.policy_id);
    if (!policy) {
      continue;
    }
    const exclusive = isExclusivePolicy(policy.id);
    for (const rule of policy.rules) {
      const isDirectTable = rule.table === table.name;
      const isWildcardTable = !table.isSystem && rule.table === '*';
      const actionMatches = rule.action === action || rule.action === '*';
      if ((isDirectTable || isWildcardTable) && actionMatches) {
        matchingRules.push(rule);
        if (!exclusive || isWildcardTable) {
          inheritedNameSet.add(policy.name);
        }
      }
    }
  }

  const inheritedNames = [...inheritedNameSet];

  if (matchingRules.length === 0) {
    return { kind: 'denied', inheritedNames };
  }

  const hasUnconditional = matchingRules.some(
    (r) =>
      (action === 'delete' || r.fields === '*') && !isRuleFilteredForAction(r, action),
  );

  if (hasUnconditional) {
    return { kind: 'all', inheritedNames };
  }

  const hasAllFields = action === 'delete' || matchingRules.some((r) => r.fields === '*');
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

  const hasItemFilter =
    action !== 'create' && matchingRules.some((r) => !isEmptyFilter(r.rowFilter));
  const hasValidationFilter =
    (action === 'create' || action === 'update') &&
    matchingRules.some((r) => {
      const effectiveCheck =
        action === 'create' && r.action === '*' && r.checkFilter === undefined
          ? r.rowFilter
          : r.checkFilter;
      return !isEmptyFilter(effectiveCheck);
    });

  const parts: string[] = [];
  if (!hasAllFields) {
    parts.push(`${grantedFields.size} ${grantedFields.size === 1 ? 'field' : 'fields'}`);
  }
  if (hasItemFilter) {
    parts.push('Item filter');
  }
  if (hasValidationFilter) {
    parts.push('Validation');
  }

  return {
    kind: 'custom',
    detail: parts.length > 0 ? parts.join(' · ') : 'Custom rule',
    inheritedNames,
  };
}

export function buildUnconditionalRule(
  tableName: string,
  action: TableCrudAction,
): PolicyRuleDefinition {
  if (action === 'create') {
    return {
      table: tableName,
      action: 'create',
      fields: '*',
      rowFilter: null,
      checkFilter: null,
    };
  }
  if (action === 'update') {
    return {
      table: tableName,
      action: 'update',
      fields: '*',
      rowFilter: null,
      checkFilter: null,
    };
  }
  return {
    table: tableName,
    action,
    fields: '*',
    rowFilter: null,
  };
}

export function expandWildcardActionForTable(
  rules: PolicyRuleDefinition[],
  tableName: string,
): PolicyRuleDefinition[] {
  const expanded: PolicyRuleDefinition[] = [];
  for (const rule of rules) {
    if (rule.table === tableName && rule.action === '*') {
      for (const act of ALL_CRUD_ACTIONS) {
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

export interface ApplyRoleTableRuleChangesInput {
  role: SystemRoleRecord;
  tableName: string;
  upsertRules: PolicyRuleDefinition[];
  removeActions?: TableCrudAction[];
  policies: SystemPolicyRecord[];
  rolePolicies: SystemRolePolicyRecord[];
}

export async function applyRoleTableRuleChanges({
  role,
  tableName,
  upsertRules,
  removeActions = [],
  policies,
  rolePolicies,
}: ApplyRoleTableRuleChangesInput): Promise<void> {
  const attachedPolicyIds = new Set(
    rolePolicies.filter((rp) => rp.role_id === role.id).map((rp) => rp.policy_id),
  );
  const attachedPolicies = policies.filter((p) => attachedPolicyIds.has(p.id));

  const isExclusive = (policyId: string): boolean => {
    const links = rolePolicies.filter((rp) => rp.policy_id === policyId);
    return links.length > 0 && links.every((rp) => rp.role_id === role.id);
  };

  const exclusivePolicies = attachedPolicies.filter((p) => isExclusive(p.id));
  const editablePoliciesWithTable = exclusivePolicies.filter((p) =>
    p.rules.some((r) => r.table === tableName),
  );

  const affectedActions = new Set<string>([
    ...upsertRules.map((r) => r.action),
    ...removeActions,
  ]);

  if (upsertRules.length === 0) {
    if (affectedActions.size === 0 || editablePoliciesWithTable.length === 0) {
      return;
    }
    for (const policy of editablePoliciesWithTable) {
      const expanded = expandWildcardActionForTable(policy.rules, tableName);
      const nextRules = expanded.filter(
        (r) => !(r.table === tableName && affectedActions.has(r.action)),
      );
      await updatePolicy(policy.id, { rules: nextRules });
    }
    return;
  }

  if (editablePoliciesWithTable.length > 0) {
    const [primaryEditable, ...duplicateEditable] = editablePoliciesWithTable;
    const expanded = expandWildcardActionForTable(primaryEditable.rules, tableName);
    const withoutAffected = expanded.filter(
      (r) => !(r.table === tableName && affectedActions.has(r.action)),
    );
    await updatePolicy(primaryEditable.id, {
      rules: [...withoutAffected, ...upsertRules],
    });

    for (const extraPolicy of duplicateEditable) {
      const expandedExtra = expandWildcardActionForTable(extraPolicy.rules, tableName);
      const withoutAffectedExtra = expandedExtra.filter(
        (r) => !(r.table === tableName && affectedActions.has(r.action)),
      );
      await updatePolicy(extraPolicy.id, { rules: withoutAffectedExtra });
    }
    return;
  }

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
    const expanded = expandWildcardActionForTable(targetAttached.rules, tableName);
    const withoutAffected = expanded.filter(
      (r) => !(r.table === tableName && affectedActions.has(r.action)),
    );
    await updatePolicy(targetAttached.id, {
      rules: [...withoutAffected, ...upsertRules],
    });
    return;
  }

  const existingByName = policies.find((p) => p.name === managedName);
  const canReuseExistingByName =
    existingByName !== undefined &&
    rolePolicies
      .filter((rp) => rp.policy_id === existingByName.id)
      .every((rp) => rp.role_id === role.id);

  if (existingByName && canReuseExistingByName) {
    const expanded = expandWildcardActionForTable(existingByName.rules, tableName);
    const withoutAffected = expanded.filter(
      (r) => !(r.table === tableName && affectedActions.has(r.action)),
    );
    await updatePolicy(existingByName.id, {
      rules: [...withoutAffected, ...upsertRules],
    });
    if (!attachedPolicyIds.has(existingByName.id)) {
      await attachPolicyToRole(role.id, existingByName.id);
    }
    return;
  }

  const freshName = existingByName
    ? `${managedName}-${role.id.slice(0, 6)}`
    : managedName;
  const createdPolicy = await createPolicy({
    name: freshName,
    description: `Managed permissions for role ${role.name}`,
    rules: upsertRules,
  });
  await attachPolicyToRole(role.id, createdPolicy.id);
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
    if (!isPlainObject(parsed)) {
      return {
        value: null,
        error: 'Filter must be a JSON object (for example, {}).',
      };
    }
    if (Object.keys(parsed).length === 0) {
      return { value: null, error: null };
    }
    try {
      parseFilterInput(parsed);
    } catch (filterErr) {
      return {
        value: null,
        error:
          filterErr instanceof Error ? filterErr.message : 'Invalid filter expression',
      };
    }
    return {
      value: parsed,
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

function isUserOrIdColumn(
  col: ManagedColumnMetadata | undefined,
  table: ManagedTableMetadata,
): boolean {
  if (!col) {
    return false;
  }
  const hasUserFk = table.foreignKeys.some(
    (fk) => fk.columns.includes(col.name) && fk.referencedTable === 'system_users',
  );
  if (hasUserFk || col.isPrimaryKey || col.type === 'uuid') {
    return true;
  }
  const lower = col.name.toLowerCase();
  return (
    lower === 'id' ||
    lower.endsWith('_id') ||
    lower.endsWith('_by') ||
    lower.includes('user') ||
    lower.includes('author') ||
    lower.includes('owner') ||
    lower.includes('assignee')
  );
}

function findPreferredCurrentUserColumn(table: ManagedTableMetadata): string | null {
  const fkCol = table.foreignKeys.find((fk) => fk.referencedTable === 'system_users')
    ?.columns[0];
  if (fkCol) {
    return fkCol;
  }
  const preferredNames = [
    'user_id',
    'author_id',
    'owner_id',
    'assignee_id',
    'created_by',
    'uploaded_by',
  ];
  for (const candidate of preferredNames) {
    if (table.columns.some((c) => c.name === candidate)) {
      return candidate;
    }
  }
  if (table.name === 'system_users' && table.columns.some((c) => c.name === 'id')) {
    return 'id';
  }
  const anyIdLike = table.columns.find((c) => isUserOrIdColumn(c, table));
  return anyIdLike?.name ?? null;
}

function stringifyScalarOperand(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

function parseJsonToBuilderRules(rawJson: string): {
  representable: boolean;
  rules: BuilderRuleRow[];
} {
  const trimmed = rawJson.trim();
  if (trimmed.length === 0 || trimmed === '{}') {
    return { representable: true, rules: [] };
  }

  let parsed: unknown;
  try {
    parseFilterInput(trimmed);
    parsed = JSON.parse(trimmed);
  } catch {
    return { representable: false, rules: [] };
  }

  if (!isPlainObject(parsed)) {
    return { representable: false, rules: [] };
  }
  if (Object.keys(parsed).length === 0) {
    return { representable: true, rules: [] };
  }

  const rules: BuilderRuleRow[] = [];
  let seq = 0;

  const walkClause = (clause: Record<string, unknown>): boolean => {
    for (const [key, val] of Object.entries(clause)) {
      if (key === '_and') {
        if (!Array.isArray(val)) {
          return false;
        }
        for (const item of val) {
          if (!isPlainObject(item) || !walkClause(item)) {
            return false;
          }
        }
        continue;
      }

      if (key.startsWith('_') || !isPlainObject(val)) {
        return false;
      }

      const opEntries = Object.entries(val);
      if (opEntries.length === 0) {
        return false;
      }

      for (const [opKey, opVal] of opEntries) {
        if (!isBuilderOperator(opKey)) {
          return false;
        }
        if (isNullaryOperator(opKey)) {
          if (opVal !== true) {
            return false;
          }
          seq += 1;
          rules.push({
            id: `cond-${seq}`,
            field: key,
            operator: opKey,
            value: 'true',
          });
          continue;
        }
        if (isListOperator(opKey)) {
          if (!Array.isArray(opVal)) {
            return false;
          }
          const items = opVal.map((entry) => stringifyScalarOperand(entry));
          seq += 1;
          rules.push({
            id: `cond-${seq}`,
            field: key,
            operator: opKey,
            value: items.join(', '),
          });
          continue;
        }
        if (isPlainObject(opVal) || Array.isArray(opVal)) {
          return false;
        }
        seq += 1;
        rules.push({
          id: `cond-${seq}`,
          field: key,
          operator: opKey,
          value: stringifyScalarOperand(opVal),
        });
      }
    }
    return true;
  };

  if (!walkClause(parsed)) {
    return { representable: false, rules: [] };
  }

  return { representable: true, rules };
}

function coerceScalarForColumn(
  rawItem: string,
  operator: BuilderOperator,
  colMeta: ManagedColumnMetadata | undefined,
): unknown {
  const trimmed = rawItem.trim();
  if (trimmed === '$CURRENT_USER' || trimmed === '$NOW') {
    return trimmed;
  }
  if (operator === '_containsInsensitive') {
    return rawItem;
  }
  if (!colMeta) {
    return rawItem;
  }
  if (colMeta.jsonType === 'boolean') {
    const lower = trimmed.toLowerCase();
    if (lower === 'true' || lower === '1') {
      return true;
    }
    if (lower === 'false' || lower === '0') {
      return false;
    }
    return rawItem;
  }
  if (
    (colMeta.jsonType === 'integer' || colMeta.jsonType === 'number') &&
    !colMeta.isLargeInteger &&
    trimmed.length > 0
  ) {
    const num = Number(trimmed);
    if (!Number.isNaN(num) && Number.isFinite(num)) {
      return num;
    }
  }
  return rawItem;
}

function serializeBuilderRulesToJson(
  rules: BuilderRuleRow[],
  columns: ManagedColumnMetadata[],
): string {
  const clauses: Array<Record<string, unknown>> = [];

  for (const rule of rules) {
    if (!rule.field) {
      continue;
    }
    const colMeta = columns.find((c) => c.name === rule.field);
    if (isNullaryOperator(rule.operator)) {
      clauses.push({
        [rule.field]: {
          [rule.operator]: true,
        },
      });
      continue;
    }
    if (rule.value.trim().length === 0) {
      continue;
    }
    if (isListOperator(rule.operator)) {
      const parts = rule.value
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
        .map((part) => coerceScalarForColumn(part, rule.operator, colMeta));
      if (parts.length === 0) {
        continue;
      }
      clauses.push({
        [rule.field]: {
          [rule.operator]: parts,
        },
      });
      continue;
    }
    clauses.push({
      [rule.field]: {
        [rule.operator]: coerceScalarForColumn(rule.value, rule.operator, colMeta),
      },
    });
  }

  if (clauses.length === 0) {
    return '{}';
  }
  const filterObj = clauses.length === 1 && clauses[0] ? clauses[0] : { _and: clauses };
  return JSON.stringify(filterObj, null, 2);
}

function getDefaultBuilderValue(
  colMeta: ManagedColumnMetadata | undefined,
  operator: BuilderOperator,
): string {
  if (isNullaryOperator(operator)) {
    return 'true';
  }
  if (colMeta?.jsonType === 'boolean') {
    return 'true';
  }
  if (colMeta?.isEnum) {
    return colMeta.enumValues?.[0] ?? '';
  }
  return '';
}

interface FilterStepEditorProps {
  title: string;
  subtitle: string;
  emptyMessage: string;
  jsonHint: string;
  table: ManagedTableMetadata;
  jsonText: string;
  onChangeJsonText: (next: string) => void;
  parsedError: string | null;
  onIncompleteChange: (incomplete: boolean) => void;
  disabled: boolean;
  resetKey: string;
}

function FilterStepEditor({
  title,
  subtitle,
  emptyMessage,
  jsonHint,
  table,
  jsonText,
  onChangeJsonText,
  parsedError,
  onIncompleteChange,
  disabled,
  resetKey,
}: FilterStepEditorProps) {
  const [editorMode, setEditorMode] = useState<'builder' | 'json'>('builder');
  const [rules, setRules] = useState<BuilderRuleRow[]>([]);
  const [switchWarning, setSwitchWarning] = useState<string | null>(null);
  const seqRef = useRef(1);

  const latestJsonRef = useRef(jsonText);
  latestJsonRef.current = jsonText;
  const onIncompleteRef = useRef(onIncompleteChange);
  onIncompleteRef.current = onIncompleteChange;

  useEffect(() => {
    const parsed = parseJsonToBuilderRules(latestJsonRef.current);
    if (parsed.representable) {
      setEditorMode('builder');
      setRules(parsed.rules);
    } else {
      setEditorMode('json');
      setRules([]);
    }
    setSwitchWarning(null);
    onIncompleteRef.current(false);
  }, [resetKey]);

  const preferredUserCol = useMemo(() => findPreferredCurrentUserColumn(table), [table]);

  const fieldOptions = useMemo(
    () => table.columns.map((c) => ({ label: c.name, value: c.name })),
    [table.columns],
  );

  const syncRulesToParent = (nextRules: BuilderRuleRow[]) => {
    setRules(nextRules);
    const hasIncomplete = nextRules.some(
      (r) => !isNullaryOperator(r.operator) && r.value.trim().length === 0,
    );
    onIncompleteChange(hasIncomplete);
    onChangeJsonText(serializeBuilderRulesToJson(nextRules, table.columns));
  };

  const handleAddCondition = (presetCurrentUser = false) => {
    const targetColName =
      (presetCurrentUser ? preferredUserCol : null) ?? table.columns.at(0)?.name ?? '';
    if (!targetColName) {
      return;
    }
    const colMeta = table.columns.find((c) => c.name === targetColName);
    const defaultOp: BuilderOperator = '_equals';
    seqRef.current += 1;
    const nextRow: BuilderRuleRow = {
      id: `builder-${seqRef.current}`,
      field: targetColName,
      operator: defaultOp,
      value: presetCurrentUser
        ? '$CURRENT_USER'
        : getDefaultBuilderValue(colMeta, defaultOp),
    };
    syncRulesToParent([...rules, nextRow]);
  };

  const handlePatchRule = (id: string, patch: Partial<BuilderRuleRow>) => {
    const nextRules = rules.map((r) => (r.id === id ? { ...r, ...patch } : r));
    syncRulesToParent(nextRules);
  };

  const handleRemoveRule = (id: string) => {
    syncRulesToParent(rules.filter((r) => r.id !== id));
  };

  const handleClearAll = () => {
    setSwitchWarning(null);
    syncRulesToParent([]);
  };

  const handleSwitchMode = (target: 'builder' | 'json') => {
    if (target === editorMode) {
      return;
    }
    if (target === 'json') {
      setSwitchWarning(null);
      onIncompleteChange(false);
      setEditorMode('json');
      return;
    }
    const parsed = parseJsonToBuilderRules(jsonText);
    if (!parsed.representable) {
      setSwitchWarning(
        'Complex nested (_or / _not / relation) or invalid JSON filters stay in JSON mode so no structure is lost. Simplify or reset to {} to use Builder.',
      );
      return;
    }
    setSwitchWarning(null);
    setRules(parsed.rules);
    onIncompleteChange(false);
    setEditorMode('builder');
  };

  const hasIncompleteRow =
    editorMode === 'builder' &&
    rules.some((r) => !isNullaryOperator(r.operator) && r.value.trim().length === 0);

  return (
    <div className={styles.stepPane}>
      <div className={styles.stepHeader}>
        <div className={styles.stepTitleStack}>
          <span className={styles.stepTitle}>{title}</span>
          <span className={styles.stepSubtitle}>{subtitle}</span>
        </div>

        <div
          className={styles.segmentedSwitch}
          role="group"
          aria-label="Filter editor mode"
        >
          <button
            type="button"
            className={`${styles.segmentBtn}${editorMode === 'builder' ? ` ${styles.segmentBtnActive}` : ''}`}
            disabled={disabled}
            onClick={() => handleSwitchMode('builder')}
          >
            <Icon name="sliders" size={12} />
            <span>Builder</span>
          </button>
          <button
            type="button"
            className={`${styles.segmentBtn}${editorMode === 'json' ? ` ${styles.segmentBtnActive}` : ''}`}
            disabled={disabled}
            onClick={() => handleSwitchMode('json')}
          >
            <Icon name="code" size={12} />
            <span>JSON</span>
          </button>
        </div>
      </div>

      <Reveal open={Boolean(switchWarning)} duration={500}>
        {switchWarning ? <div className={styles.errorText}>{switchWarning}</div> : null}
      </Reveal>

      {editorMode === 'builder' ? (
        <>
          {rules.length === 0 ? (
            <div className={styles.emptyFilterState}>
              <Icon name="filter" size={18} color="var(--fg-subdued)" />
              <span className={styles.emptyFilterTitle}>{emptyMessage}</span>
              <div className={styles.emptyFilterActions}>
                <button
                  type="button"
                  className={styles.actionPillBtn}
                  disabled={disabled || table.columns.length === 0}
                  onClick={() => handleAddCondition(false)}
                >
                  <Icon name="plus" size={13} />
                  <span>Add Condition</span>
                </button>
                {preferredUserCol ? (
                  <button
                    type="button"
                    className={styles.presetBtn}
                    disabled={disabled}
                    onClick={() => handleAddCondition(true)}
                    title={`Add ${preferredUserCol} = $CURRENT_USER`}
                  >
                    <Icon name="user" size={12} />
                    <span>{`${preferredUserCol} = $CURRENT_USER`}</span>
                  </button>
                ) : null}
              </div>
            </div>
          ) : (
            <div className={styles.rulesStack}>
              {rules.map((rule) => {
                const colMeta = table.columns.find((c) => c.name === rule.field);
                const supportsUserPreset =
                  !isNullaryOperator(rule.operator) &&
                  rule.operator !== '_containsInsensitive' &&
                  isUserOrIdColumn(colMeta, table);
                const isCurrentUserActive = rule.value.trim() === '$CURRENT_USER';

                return (
                  <div key={rule.id} className={styles.ruleCard}>
                    <div className={styles.ruleCardTop}>
                      <div className={styles.ruleSelectPair}>
                        <Select
                          small
                          value={rule.field}
                          options={fieldOptions}
                          ariaLabel="Condition field"
                          onChange={(nextField) => {
                            const nextMeta = table.columns.find(
                              (c) => c.name === nextField,
                            );
                            handlePatchRule(rule.id, {
                              field: nextField,
                              value: getDefaultBuilderValue(nextMeta, rule.operator),
                            });
                          }}
                        />

                        <Select
                          small
                          value={rule.operator}
                          options={BUILDER_OPERATORS}
                          ariaLabel="Condition operator"
                          onChange={(nextOp) => {
                            if (!isBuilderOperator(nextOp)) {
                              return;
                            }
                            const nextVal = isNullaryOperator(nextOp)
                              ? 'true'
                              : isNullaryOperator(rule.operator)
                                ? getDefaultBuilderValue(colMeta, nextOp)
                                : rule.value;
                            handlePatchRule(rule.id, {
                              operator: nextOp,
                              value: nextVal,
                            });
                          }}
                        />
                      </div>

                      <button
                        type="button"
                        className={styles.removeCondBtn}
                        disabled={disabled}
                        aria-label="Remove condition"
                        title="Remove condition"
                        onClick={() => handleRemoveRule(rule.id)}
                      >
                        <Icon name="x" size={14} />
                      </button>
                    </div>

                    <div className={styles.valueCell}>
                      {isNullaryOperator(rule.operator) ? (
                        <span className={styles.nullaryTag}>
                          {rule.operator === '_isNull'
                            ? 'Matches NULL values'
                            : 'Matches non-NULL values'}
                        </span>
                      ) : colMeta?.jsonType === 'boolean' &&
                        (rule.operator === '_equals' ||
                          rule.operator === '_notEquals') ? (
                        <div className={styles.valueInputGrow}>
                          <Select
                            small
                            value={rule.value === 'false' ? 'false' : 'true'}
                            options={[
                              { label: 'true', value: 'true' },
                              { label: 'false', value: 'false' },
                            ]}
                            ariaLabel="Boolean value"
                            onChange={(val) => handlePatchRule(rule.id, { value: val })}
                          />
                        </div>
                      ) : colMeta?.isEnum &&
                        colMeta.enumValues &&
                        colMeta.enumValues.length > 0 &&
                        (rule.operator === '_equals' ||
                          rule.operator === '_notEquals') ? (
                        <div className={styles.valueInputGrow}>
                          <Select
                            small
                            value={rule.value || (colMeta.enumValues[0] ?? '')}
                            options={colMeta.enumValues.map((ev) => ({
                              label: ev,
                              value: ev,
                            }))}
                            ariaLabel="Enum value"
                            onChange={(val) => handlePatchRule(rule.id, { value: val })}
                          />
                        </div>
                      ) : (
                        <div className={styles.valueInputGrow}>
                          <Input
                            small
                            disabled={disabled}
                            value={rule.value}
                            placeholder={
                              isListOperator(rule.operator) ? 'val1, val2…' : 'Value…'
                            }
                            aria-label="Condition value"
                            onChange={(e) =>
                              handlePatchRule(rule.id, { value: e.target.value })
                            }
                          />
                        </div>
                      )}

                      {supportsUserPreset ? (
                        <button
                          type="button"
                          className={`${styles.presetBtn}${isCurrentUserActive ? ` ${styles.presetBtnActive}` : ''}`}
                          disabled={disabled}
                          title="Bind to signed-in caller ID ($CURRENT_USER)"
                          onClick={() =>
                            handlePatchRule(rule.id, {
                              value: isCurrentUserActive ? '' : '$CURRENT_USER',
                            })
                          }
                        >
                          $CURRENT_USER
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}

              <div className={styles.builderToolbar}>
                <div className={styles.builderToolbarLeft}>
                  <button
                    type="button"
                    className={styles.actionPillBtn}
                    disabled={disabled || table.columns.length === 0}
                    onClick={() => handleAddCondition(false)}
                  >
                    <Icon name="plus" size={13} />
                    <span>Add Condition</span>
                  </button>
                  {preferredUserCol ? (
                    <button
                      type="button"
                      className={styles.presetBtn}
                      disabled={disabled}
                      onClick={() => handleAddCondition(true)}
                    >
                      <Icon name="user" size={12} />
                      <span>+ $CURRENT_USER</span>
                    </button>
                  ) : null}
                </div>

                <button
                  type="button"
                  className={styles.actionPillBtn}
                  disabled={disabled}
                  onClick={handleClearAll}
                >
                  Clear All
                </button>
              </div>
            </div>
          )}

          <Reveal open={hasIncompleteRow} duration={500}>
            {hasIncompleteRow ? (
              <div className={styles.errorText}>
                Fill in a value for every condition row (or remove empty rows) before
                saving.
              </div>
            ) : null}
          </Reveal>
        </>
      ) : (
        <div className={styles.jsonEditorWrap}>
          <Textarea
            className={styles.jsonTextarea}
            rows={6}
            spellCheck={false}
            disabled={disabled}
            value={jsonText}
            onChange={(e) => {
              setSwitchWarning(null);
              onChangeJsonText(e.target.value);
            }}
          />
          {parsedError ? (
            <div className={styles.errorText}>{parsedError}</div>
          ) : (
            <span className={styles.hint}>{jsonHint}</span>
          )}
        </div>
      )}
    </div>
  );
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
  const [rowBuilderIncomplete, setRowBuilderIncomplete] = useState(false);
  const [checkBuilderIncomplete, setCheckBuilderIncomplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const supportsRowFilter = action !== 'create';
  const supportsFieldPermissions = action !== 'delete';
  const supportsCheckFilter = action === 'create' || action === 'update';

  const rolePolicyAnalysis = useMemo(() => {
    if (!role || !table) {
      return {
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
      editablePoliciesWithRule,
      inheritedPolicyNames,
      initialRule,
    };
  }, [role, table, action, policies, rolePolicies]);

  const allColumnNames = useMemo(
    () => (table ? getSelectableFieldNames(table, action) : []),
    [table, action],
  );

  const [resetEpoch, setResetEpoch] = useState(0);

  useEffect(() => {
    if (!open || !table) {
      return;
    }
    const selectableNames = getSelectableFieldNames(table, action);
    const existing = rolePolicyAnalysis.initialRule;
    if (existing) {
      if (action === 'delete' || existing.fields === '*') {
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
    setRowBuilderIncomplete(false);
    setCheckBuilderIncomplete(false);
    setBusy(false);
    setServerError(null);
    setResetEpoch((n) => n + 1);
  }, [open, table, action, role?.id, rolePolicyAnalysis.initialRule]);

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

  if (!open || !role || !table) {
    return null;
  }

  const checkedOrderedColumns = allColumnNames.filter((name) =>
    selectedColumns.has(name),
  );
  const noColumnsSelected =
    supportsFieldPermissions &&
    columnMode === 'custom' &&
    checkedOrderedColumns.length === 0;

  const hasValidationError =
    Boolean(parsedRowFilter.error) ||
    Boolean(parsedCheckFilter.error) ||
    (supportsRowFilter && rowBuilderIncomplete) ||
    (supportsCheckFilter && checkBuilderIncomplete) ||
    noColumnsSelected;

  const invalidateAccessQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.policies }),
      queryClient.invalidateQueries({ queryKey: queryKeys.rolePolicies }),
      queryClient.invalidateQueries({ queryKey: queryKeys.roles }),
    ]);
  };

  const handleToggleColumn = (colName: string, checked: boolean) => {
    if (columnMode === 'all') {
      if (!checked) {
        const next = new Set(allColumnNames);
        next.delete(colName);
        setColumnMode('custom');
        setSelectedColumns(next);
      }
      return;
    }

    const next = new Set(selectedColumns);
    if (checked) {
      next.add(colName);
    } else {
      next.delete(colName);
    }
    if (next.size === allColumnNames.length && allColumnNames.length > 0) {
      setColumnMode('all');
      setSelectedColumns(new Set(allColumnNames));
    } else {
      setSelectedColumns(next);
    }
  };

  const handleSelectAllFields = () => {
    setColumnMode('all');
    setSelectedColumns(new Set(allColumnNames));
  };

  const handleDeselectAllFields = () => {
    setColumnMode('custom');
    setSelectedColumns(new Set());
  };

  const handleSaveCustom = async () => {
    if (busy || hasValidationError) {
      return;
    }

    setBusy(true);
    setServerError(null);

    const resolvedFields: '*' | string[] =
      !supportsFieldPermissions || columnMode === 'all' ? '*' : checkedOrderedColumns;

    const nextRule: PolicyRuleDefinition =
      action === 'create'
        ? {
            table: table.name,
            action: 'create',
            fields: resolvedFields,
            rowFilter: null,
            checkFilter: parsedCheckFilter.value,
          }
        : action === 'update'
          ? {
              table: table.name,
              action: 'update',
              fields: resolvedFields,
              rowFilter: parsedRowFilter.value,
              checkFilter: parsedCheckFilter.value,
            }
          : {
              table: table.name,
              action,
              fields: resolvedFields,
              rowFilter: parsedRowFilter.value,
            };

    try {
      await applyRoleTableRuleChanges({
        role,
        tableName: table.name,
        upsertRules: [nextRule],
        policies,
        rolePolicies,
      });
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

  const handleGrantAllAccess = async () => {
    if (busy) {
      return;
    }
    setBusy(true);
    setServerError(null);
    try {
      await applyRoleTableRuleChanges({
        role,
        tableName: table.name,
        upsertRules: [buildUnconditionalRule(table.name, action)],
        policies,
        rolePolicies,
      });
      await invalidateAccessQueries();
      onOpenChange(false);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Failed to grant full access');
    } finally {
      setBusy(false);
    }
  };

  const handleSetNoAccess = async () => {
    if (busy) {
      return;
    }
    if (rolePolicyAnalysis.editablePoliciesWithRule.length === 0) {
      onOpenChange(false);
      return;
    }
    setBusy(true);
    setServerError(null);
    try {
      await applyRoleTableRuleChanges({
        role,
        tableName: table.name,
        upsertRules: [],
        removeActions: [action],
        policies,
        rolePolicies,
      });
      await invalidateAccessQueries();
      onOpenChange(false);
    } catch (err) {
      setServerError(
        err instanceof Error ? err.message : 'Failed to remove permission rule',
      );
    } finally {
      setBusy(false);
    }
  };

  const resetKey = `${resetEpoch}:${role.id}:${table.name}:${action}`;
  const actionMeta = CRUD_ACTION_META[action];

  const stepTabs: TabDef[] = [];

  if (supportsRowFilter) {
    stepTabs.push({
      label: 'Item Permissions',
      content: (
        <FilterStepEditor
          title="Item Permissions (rowFilter)"
          subtitle={`Choose which items in ${table.name} this role is allowed to ${action}.`}
          emptyMessage="No item filter — applies to all items"
          jsonHint='CamelCase @baas/filters JSON. Example: { "author_id": { "_equals": "$CURRENT_USER" } }'
          table={table}
          jsonText={rowFilterText}
          onChangeJsonText={setRowFilterText}
          parsedError={parsedRowFilter.error}
          onIncompleteChange={setRowBuilderIncomplete}
          disabled={busy}
          resetKey={`row:${resetKey}`}
        />
      ),
    });
  }

  if (supportsFieldPermissions) {
    stepTabs.push({
      label: 'Field Permissions',
      content: (
        <div className={styles.stepPane}>
          <div className={styles.fieldsToolbar}>
            <div className={styles.fieldsSummary}>
              {columnMode === 'all' ? (
                <>
                  <span>All fields allowed</span>
                  <span className={styles.wildcardBadge}>*</span>
                </>
              ) : (
                <span>
                  {`${checkedOrderedColumns.length} of ${allColumnNames.length} fields allowed`}
                </span>
              )}
            </div>

            <div className={styles.fieldsQuickActions}>
              <button
                type="button"
                className={styles.actionPillBtn}
                disabled={busy}
                onClick={handleSelectAllFields}
              >
                Select All (*)
              </button>
              <button
                type="button"
                className={styles.actionPillBtn}
                disabled={busy}
                onClick={handleDeselectAllFields}
              >
                Deselect All
              </button>
            </div>
          </div>

          <div className={styles.fieldsGrid}>
            {allColumnNames.map((colName) => {
              const colMeta = table.columns.find((c) => c.name === colName);
              const isChecked = columnMode === 'all' || selectedColumns.has(colName);
              const sqlBadge = colMeta ? colMeta.udtName || colMeta.type : 'secret';

              return (
                <div
                  key={colName}
                  className={`${styles.fieldItem}${isChecked ? ` ${styles.fieldItemChecked}` : ''}`}
                >
                  <div className={styles.fieldCheckWrap}>
                    <Checkbox
                      checked={isChecked}
                      disabled={busy}
                      label={colName}
                      onChange={(checked) => handleToggleColumn(colName, checked)}
                    />
                  </div>
                  <div className={styles.fieldBadges}>
                    {colMeta?.isPrimaryKey ? (
                      <span className={styles.pkBadge}>PK</span>
                    ) : null}
                    <span className={styles.sqlTypeBadge}>{sqlBadge}</span>
                  </div>
                </div>
              );
            })}
          </div>

          <Reveal open={noColumnsSelected} duration={500}>
            {noColumnsSelected ? (
              <div className={styles.errorText}>
                Select at least one field, or click Select All (*) to allow all fields.
              </div>
            ) : null}
          </Reveal>

          <span className={styles.hint}>
            {columnMode === 'all' ? (
              <>
                Grants access to every field on{' '}
                <code className={styles.codeInline}>{table.name}</code>, including columns
                added in the future (<code className={styles.codeInline}>*</code>).
              </>
            ) : (
              <>
                Unchecking fields restricts{' '}
                <code className={styles.codeInline}>{action}</code> to the explicitly
                checked column list.
              </>
            )}
          </span>
        </div>
      ),
    });
  }

  if (supportsCheckFilter) {
    stepTabs.push({
      label: 'Field Validation',
      content: (
        <FilterStepEditor
          title="Field Validation (checkFilter)"
          subtitle={`Submitted values must satisfy these rules after ${action} before the write commits.`}
          emptyMessage="No field validation — any submitted values allowed"
          jsonHint='Verified against the resulting row on save. Example: { "author_id": { "_equals": "$CURRENT_USER" } }'
          table={table}
          jsonText={checkFilterText}
          onChangeJsonText={setCheckFilterText}
          parsedError={parsedCheckFilter.error}
          onIncompleteChange={setCheckBuilderIncomplete}
          disabled={busy}
          resetKey={`check:${resetKey}`}
        />
      ),
    });
  }

  return (
    <div className={styles.drawerRoot}>
      <div className={styles.scrollBody}>
        <div className={styles.breadcrumbBar} aria-label="Permission target">
          <span className={styles.crumbItem}>
            <Icon name={role.name === 'public' ? 'globe' : 'shield'} size={13} />
            <span>{role.name}</span>
          </span>
          <span className={styles.crumbSeparator} aria-hidden>
            <Icon name="chevron-right" size={13} />
          </span>
          <span className={styles.crumbItem}>
            <Icon name={table.isView ? 'eye' : 'table'} size={13} />
            <span>{table.name}</span>
          </span>
          <span className={styles.crumbSeparator} aria-hidden>
            <Icon name="chevron-right" size={13} />
          </span>
          <span className={styles.crumbAction}>
            <Icon name={actionMeta.icon} size={11} />
            <span>{actionMeta.label}</span>
          </span>
        </div>

        <Reveal open={rolePolicyAnalysis.inheritedPolicyNames.length > 0} duration={500}>
          {rolePolicyAnalysis.inheritedPolicyNames.length > 0 ? (
            <div className={styles.noticeWrap}>
              <Notice type="info" title="Union inheritance active">
                <p className={styles.noticeText}>
                  Also inherits access via{' '}
                  <strong>{rolePolicyAnalysis.inheritedPolicyNames.join(', ')}</strong>.
                </p>
              </Notice>
            </div>
          ) : null}
        </Reveal>

        <div className={styles.tabsContainer}>
          <Tabs
            key={`${role.id}:${table.name}:${action}`}
            tabs={stepTabs}
            variant="underline"
          />
        </div>

        <Reveal open={Boolean(serverError)} duration={500}>
          {serverError ? (
            <Notice type="danger" title="Could not save permission">
              <p className={styles.noticeText}>{serverError}</p>
            </Notice>
          ) : null}
        </Reveal>
      </div>

      <div className={styles.footer}>
        <div className={styles.footerLeft}>
          <Button
            type="button"
            kind="info"
            outlined
            small
            disabled={busy}
            onClick={() => void handleGrantAllAccess()}
          >
            All
          </Button>
          <Button
            type="button"
            kind="info"
            outlined
            small
            disabled={busy}
            onClick={() => void handleSetNoAccess()}
          >
            None
          </Button>
        </div>

        <div className={styles.footerRight}>
          <Button
            type="button"
            kind="primary"
            small
            disabled={busy || hasValidationError}
            onClick={() => void handleSaveCustom()}
          >
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </div>
    </div>
  );
}
