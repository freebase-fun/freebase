import {
  combineFiltersWithOr,
  parseFilterInput,
  type FilterNode,
} from '@freebase-fun/filters';
import type { RequestActor } from '../auth/request-actor.js';
import type { KyselyExecutor } from '../db/database-types.js';

export const INTERNAL_SYSTEM_TABLES = new Set([
  'system_sessions',
  'system_password_resets',
  'system_relations',
  'system_identities',
  'system_auth_codes',
]);

/**
 * Columns that are strictly write-only credentials and must NEVER be projected,
 * filtered, sorted, grouped, aggregated, or returned in HTTP/plugin/OpenAPI outputs.
 */
export const WRITE_ONLY_TABLE_COLUMNS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  [
    ['system_users', new Set(['password_hash'])],
    ['system_sessions', new Set(['refresh_token_hash'])],
    ['system_password_resets', new Set(['token_hash'])],
    ['system_auth_codes', new Set(['token_hash'])],
    ['system_api_tokens', new Set(['token_hash'])],
    [
      'system_triggers',
      new Set(['signing_secret', 'webhook_secret_hash', 'webhook_secret_env']),
    ],
    [
      'system_emails',
      new Set(['text_body', 'html_body', 'template_data', 'request_hash']),
    ],
  ],
);

export function isWriteOnlyColumn(tableName: string, columnName: string): boolean {
  return (
    WRITE_ONLY_TABLE_COLUMNS.get(tableName.toLowerCase())?.has(
      columnName.toLowerCase(),
    ) === true
  );
}

export function createAccessGate(options: AccessGateOptions): AccessGate {
  return {
    async authorizeTableAction(
      actor: RequestActor,
      tableName: string,
      action: TableAction,
      executor?: KyselyExecutor,
    ): Promise<AccessDecision> {
      if (INTERNAL_SYSTEM_TABLES.has(tableName.toLowerCase())) {
        return DENY_DECISION;
      }

      if (actor.isAdmin) {
        return ALLOW_ALL_DECISION;
      }

      if (options.bootstrapOpenAccess) {
        if (tableName.toLowerCase().startsWith('system_')) {
          if (options.policyProvider) {
            const rules = await options.policyProvider.getRulesForActor(
              actor,
              tableName,
              action,
              executor,
            );
            return mergePolicyRules(rules);
          }
          return DENY_DECISION;
        }
        return ALLOW_ALL_DECISION;
      }

      if (options.policyProvider) {
        const rules = await options.policyProvider.getRulesForActor(
          actor,
          tableName,
          action,
          executor,
        );
        return mergePolicyRules(rules);
      }

      return DENY_DECISION;
    },

    async authorizeSystemAction(
      actor: RequestActor,
      action: SystemAction,
      executor?: KyselyExecutor,
    ): Promise<boolean> {
      if (action === 'health') {
        return true;
      }

      if (actor.isAdmin) {
        return true;
      }

      if (options.bootstrapOpenAccess) {
        if (
          options.policyProvider &&
          (action === 'schema:refresh' || action === 'schema:manage')
        ) {
          if (options.policyProvider.canPerformSystemAction) {
            return options.policyProvider.canPerformSystemAction(actor, action, executor);
          }
          return false;
        }
        return true;
      }

      if (options.policyProvider) {
        if (options.policyProvider.canPerformSystemAction) {
          return options.policyProvider.canPerformSystemAction(actor, action, executor);
        }
        return action === 'openapi';
      }

      return false;
    },
  };
}

export function mergePolicyRules(rules: PolicyRule[]): AccessDecision {
  const normalizedRules: NormalizedPolicyRule[] = [];

  for (const rule of rules) {
    let ruleColumns: '*' | ReadonlySet<string>;
    if (rule.columns === '*' || rule.columns.includes('*')) {
      ruleColumns = '*';
    } else {
      const cleaned = rule.columns.filter(
        (c) =>
          c.length > 0 && (rule.action !== 'read' || !isWriteOnlyColumn(rule.table, c)),
      );
      if (cleaned.length === 0) {
        continue;
      }
      ruleColumns = new Set(cleaned);
    }

    const parsedRowFilter = parsePolicyRuleFilter(rule.rowFilter);
    if (parsedRowFilter === INVALID_FILTER_SENTINEL) {
      continue;
    }

    const parsedCheckFilter = parsePolicyRuleFilter(rule.checkFilter);
    if (parsedCheckFilter === INVALID_FILTER_SENTINEL) {
      continue;
    }

    normalizedRules.push({
      columns: ruleColumns,
      rowFilter: parsedRowFilter,
      checkFilter: parsedCheckFilter,
    });
  }

  if (normalizedRules.length === 0) {
    return DENY_DECISION;
  }

  let allowAllFields = false;
  const fieldSet = new Set<string>();
  let hasUnrestrictedRowRule = false;
  const rowFilters: FilterNode[] = [];
  let hasUnrestrictedCheckRule = false;
  const checkFilters: FilterNode[] = [];

  for (const nr of normalizedRules) {
    if (nr.columns === '*') {
      allowAllFields = true;
    } else {
      for (const col of nr.columns) {
        fieldSet.add(col);
      }
    }

    if (!nr.rowFilter) {
      hasUnrestrictedRowRule = true;
    } else {
      rowFilters.push(nr.rowFilter);
    }

    if (!nr.checkFilter) {
      hasUnrestrictedCheckRule = true;
    } else {
      checkFilters.push(nr.checkFilter);
    }
  }

  return {
    allowed: true,
    allowedFields: allowAllFields ? '*' : fieldSet,
    rowFilter: hasUnrestrictedRowRule ? null : combineFiltersWithOr(rowFilters),
    checkFilter: hasUnrestrictedCheckRule ? null : combineFiltersWithOr(checkFilters),
    rules: normalizedRules,
  };
}

const INVALID_FILTER_SENTINEL = Symbol('INVALID_FILTER');

function parsePolicyRuleFilter(
  raw: FilterNode | Record<string, unknown> | null | undefined,
): FilterNode | null | typeof INVALID_FILTER_SENTINEL {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (isFilterNode(raw)) {
    return raw;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return INVALID_FILTER_SENTINEL;
  }
  try {
    return parseFilterInput(raw);
  } catch {
    return INVALID_FILTER_SENTINEL;
  }
}

function isFilterNode(value: unknown): value is FilterNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    typeof (value as { kind?: unknown }).kind === 'string'
  );
}

const DENY_DECISION: AccessDecision = {
  allowed: false,
  allowedFields: new Set(),
  rowFilter: null,
  checkFilter: null,
  rules: [],
};

const ALLOW_ALL_DECISION: AccessDecision = {
  allowed: true,
  allowedFields: '*',
  rowFilter: null,
  checkFilter: null,
  rules: [{ columns: '*', rowFilter: null, checkFilter: null }],
};

export type TableAction = 'read' | 'create' | 'update' | 'delete';
export type SystemAction =
  'health' | 'openapi' | 'schema:refresh' | 'schema:manage' | 'batch';

export interface PolicyRule {
  table: string;
  action: TableAction;
  columns: '*' | string[];
  rowFilter?: FilterNode | Record<string, unknown> | null;
  checkFilter?: FilterNode | Record<string, unknown> | null;
}

export interface NormalizedPolicyRule {
  columns: '*' | ReadonlySet<string>;
  rowFilter: FilterNode | null;
  checkFilter: FilterNode | null;
}

export interface PolicyProvider {
  getRulesForActor(
    actor: RequestActor,
    table: string,
    action: TableAction,
    executor?: KyselyExecutor,
  ): Promise<PolicyRule[]> | PolicyRule[];
  canPerformSystemAction?(
    actor: RequestActor,
    action: SystemAction,
    executor?: KyselyExecutor,
  ): Promise<boolean> | boolean;
}

export interface AccessGateOptions {
  bootstrapOpenAccess: boolean;
  policyProvider?: PolicyProvider;
}

export interface AccessDecision {
  allowed: boolean;
  allowedFields: ReadonlySet<string> | '*';
  rowFilter: FilterNode | null;
  checkFilter: FilterNode | null;
  rules?: readonly NormalizedPolicyRule[];
}

export interface AccessGate {
  authorizeTableAction(
    actor: RequestActor,
    tableName: string,
    action: TableAction,
    executor?: KyselyExecutor,
  ): Promise<AccessDecision>;
  authorizeSystemAction(
    actor: RequestActor,
    action: SystemAction,
    executor?: KyselyExecutor,
  ): Promise<boolean>;
}
