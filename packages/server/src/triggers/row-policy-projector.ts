import type { FilterNode } from '@freebase-fun/filters';
import { sql, type Expression, type SqlBool } from 'kysely';
import {
  isWriteOnlyColumn,
  type AccessDecision,
  type AccessGate,
  type NormalizedPolicyRule,
} from '../access/access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import type { DatabaseClient, KyselyExecutor } from '../db/database-types.js';
import {
  buildJsonObjectSql,
  buildRuleMaskedColumnSql,
  columnRequiresRuleMasking,
  compileFilterToSql,
  formatColumnForJsonb,
} from '../query-engine/index.js';
import type {
  ColumnSchema,
  SchemaRegistry,
  TableSchema,
} from '../schema/schema-types.js';
import {
  canEvaluateFilterInMemory,
  canEvaluateSubscriptionInMemory,
  evaluateScalarFilterNode,
} from '../websockets/in-memory-filter.js';
import type { TriggerRunAsMode } from './trigger-types.js';

const DEFAULT_MAX_NESTING_DEPTH = 5;

const UNRESTRICTED_NONE_DECISION: AccessDecision = {
  allowed: true,
  allowedFields: '*',
  rowFilter: null,
  checkFilter: null,
  rules: [{ columns: '*', rowFilter: null, checkFilter: null }],
};

const NONE_FILTER_ACTOR: RequestActor = {
  userId: null,
  isAdmin: true,
  roleIds: [],
  userKind: null,
};

let nextSavepointSeq = 0;

export function isConcealedTriggerColumn(tableName: string, columnName: string): boolean {
  const lowerTable = tableName.toLowerCase();
  const lowerCol = columnName.toLowerCase();

  if (isWriteOnlyColumn(lowerTable, lowerCol)) {
    return true;
  }
  if (lowerTable === 'system_settings' && lowerCol === 'id') {
    return true;
  }
  if (
    lowerTable === 'system_triggers' &&
    (lowerCol === 'signing_secret' ||
      lowerCol === 'webhook_secret_hash' ||
      lowerCol === 'webhook_secret_env' ||
      lowerCol === 'webhook_secret')
  ) {
    return true;
  }
  if (lowerCol === 'password' || lowerCol === 'webhook_secret') {
    return true;
  }
  return false;
}

export async function projectRowForTrigger(
  params: ProjectRowForTriggerParams,
): Promise<Record<string, unknown> | null> {
  const now = params.now ?? new Date();
  const sanitizedInput = sanitizeInputRow(params.tableSchema, params.row);

  if (params.runAs === 'none') {
    const selectedColumns = getReadableScalarColumns(params.tableSchema, '*');
    const projected = buildUnmaskedScalarProjection(
      params.tableSchema,
      selectedColumns,
      sanitizedInput,
    );

    if (params.triggerFilter === null) {
      return projected;
    }

    if (canEvaluateFilterInMemory(params.triggerFilter, params.tableSchema)) {
      const matches = evaluateScalarFilterNode(
        params.triggerFilter,
        params.tableSchema,
        (field) => projected[field],
        () => false,
        NONE_FILTER_ACTOR,
        now,
      );
      return matches ? projected : null;
    }

    return evaluateRowViaSql({
      tableSchema: params.tableSchema,
      sanitizedRow: sanitizedInput,
      selectedColumns,
      accessDecision: UNRESTRICTED_NONE_DECISION,
      actor: NONE_FILTER_ACTOR,
      triggerFilter: params.triggerFilter,
      enforceFilterFieldVisibility: false,
      useSnapshot: params.useSnapshot,
      accessGate: params.accessGate,
      schemaRegistry: params.schemaRegistry,
      dbClient: params.dbClient,
      executor: params.executor,
      maxNestingDepth: params.maxNestingDepth ?? DEFAULT_MAX_NESTING_DEPTH,
      now,
    });
  }

  const decision = await params.accessGate.authorizeTableAction(
    params.targetActor,
    params.tableSchema.name,
    'read',
    params.executor,
  );

  if (!decision.allowed) {
    return null;
  }

  const selectedColumns = getReadableScalarColumns(
    params.tableSchema,
    decision.allowedFields,
  );
  if (selectedColumns.length === 0 && params.tableSchema.columns.size > 0) {
    return null;
  }

  if (
    canEvaluateSubscriptionInMemory(params.tableSchema, decision, params.triggerFilter)
  ) {
    return evaluateRowInMemoryWithPolicy({
      tableSchema: params.tableSchema,
      sanitizedRow: sanitizedInput,
      selectedColumns,
      accessDecision: decision,
      actor: params.targetActor,
      triggerFilter: params.triggerFilter,
      now,
    });
  }

  return evaluateRowViaSql({
    tableSchema: params.tableSchema,
    sanitizedRow: sanitizedInput,
    selectedColumns,
    accessDecision: decision,
    actor: params.targetActor,
    triggerFilter: params.triggerFilter,
    enforceFilterFieldVisibility: true,
    useSnapshot: params.useSnapshot,
    accessGate: params.accessGate,
    schemaRegistry: params.schemaRegistry,
    dbClient: params.dbClient,
    executor: params.executor,
    maxNestingDepth: params.maxNestingDepth ?? DEFAULT_MAX_NESTING_DEPTH,
    now,
  });
}

function getReadableScalarColumns(
  tableSchema: TableSchema,
  allowedFields: ReadonlySet<string> | '*',
): ColumnSchema[] {
  const columns: ColumnSchema[] = [];
  for (const col of tableSchema.columns.values()) {
    if (isConcealedTriggerColumn(tableSchema.name, col.name)) {
      continue;
    }
    if (allowedFields !== '*' && !allowedFields.has(col.name)) {
      continue;
    }
    columns.push(col);
  }
  return columns;
}

function sanitizeInputRow(
  tableSchema: TableSchema,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (isConcealedTriggerColumn(tableSchema.name, key)) {
      continue;
    }
    const col = tableSchema.columns.get(key);
    setSafeObjectProperty(result, key, normalizeTriggerScalarValue(value, col));
  }
  return result;
}

function normalizeTriggerScalarValue(
  value: unknown,
  col: ColumnSchema | undefined,
): unknown {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (col?.isLargeInteger) {
    if (Array.isArray(value)) {
      return (value as unknown[]).map((item) => {
        if (item === null || item === undefined) {
          return null;
        }
        if (
          typeof item === 'string' ||
          typeof item === 'number' ||
          typeof item === 'bigint' ||
          typeof item === 'boolean'
        ) {
          return String(item);
        }
        return JSON.stringify(item);
      });
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }
  }
  if (Array.isArray(value)) {
    return (value as unknown[]).map((item) =>
      normalizeTriggerScalarValue(item, undefined),
    );
  }
  return value;
}

function buildUnmaskedScalarProjection(
  tableSchema: TableSchema,
  selectedColumns: readonly ColumnSchema[],
  sanitizedRow: Record<string, unknown>,
): Record<string, unknown> {
  if (tableSchema.columns.size === 0) {
    const fallback: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(sanitizedRow)) {
      setSafeObjectProperty(fallback, key, value === undefined ? null : value);
    }
    return fallback;
  }

  const output: Record<string, unknown> = {};
  for (const col of selectedColumns) {
    const rawVal = sanitizedRow[col.name];
    setSafeObjectProperty(output, col.name, rawVal === undefined ? null : rawVal);
  }
  return output;
}

interface EvaluateInMemoryWithPolicyParams {
  tableSchema: TableSchema;
  sanitizedRow: Record<string, unknown>;
  selectedColumns: readonly ColumnSchema[];
  accessDecision: AccessDecision;
  actor: RequestActor;
  triggerFilter: FilterNode | null;
  now: Date;
}

function evaluateRowInMemoryWithPolicy(
  params: EvaluateInMemoryWithPolicyParams,
): Record<string, unknown> | null {
  const rules = params.accessDecision.rules;
  let ruleMatches: boolean[] | null = null;

  if (params.actor.isAdmin || !rules || rules.length === 0) {
    if (
      params.accessDecision.rowFilter !== null &&
      !evaluateScalarFilterNode(
        params.accessDecision.rowFilter,
        params.tableSchema,
        (field) => params.sanitizedRow[field],
        () => false,
        params.actor,
        params.now,
      )
    ) {
      return null;
    }
  } else {
    ruleMatches = rules.map((rule) =>
      rule.rowFilter === null
        ? true
        : evaluateScalarFilterNode(
            rule.rowFilter,
            params.tableSchema,
            (field) => params.sanitizedRow[field],
            () => false,
            params.actor,
            params.now,
          ),
    );

    if (!ruleMatches.some(Boolean)) {
      return null;
    }
  }

  const isColumnUnmaskedOnRow = (colName: string): boolean => {
    if (isConcealedTriggerColumn(params.tableSchema.name, colName)) {
      return false;
    }
    if (
      params.accessDecision.allowedFields !== '*' &&
      !params.accessDecision.allowedFields.has(colName)
    ) {
      return false;
    }
    if (params.actor.isAdmin || !rules || !ruleMatches || rules.length === 0) {
      return true;
    }
    for (let i = 0; i < rules.length; i += 1) {
      const rule: NormalizedPolicyRule | undefined = rules[i];
      if (
        rule &&
        ruleMatches[i] === true &&
        (rule.columns === '*' || rule.columns.has(colName))
      ) {
        return true;
      }
    }
    return false;
  };

  const isColumnPotentiallyMasked = (colName: string): boolean => {
    if (params.actor.isAdmin || !rules || rules.length <= 1) {
      return false;
    }
    let grantingCount = 0;
    for (const rule of rules) {
      if (rule.columns === '*' || rule.columns.has(colName)) {
        if (rule.rowFilter === null) {
          return false;
        }
        grantingCount += 1;
      }
    }
    return grantingCount < rules.length;
  };

  if (params.triggerFilter !== null) {
    if (
      filterReferencesConcealedField(params.triggerFilter, params.tableSchema.name) ||
      (params.accessDecision.allowedFields !== '*' &&
        filterReferencesDisallowedScalarField(
          params.triggerFilter,
          params.accessDecision.allowedFields,
        ))
    ) {
      return null;
    }

    const matchedTriggerFilter = evaluateScalarFilterNode(
      params.triggerFilter,
      params.tableSchema,
      (field) => (isColumnUnmaskedOnRow(field) ? params.sanitizedRow[field] : null),
      isColumnPotentiallyMasked,
      params.actor,
      params.now,
    );
    if (!matchedTriggerFilter) {
      return null;
    }
  }

  const projected: Record<string, unknown> = {};
  for (const col of params.selectedColumns) {
    const rawVal = isColumnUnmaskedOnRow(col.name) ? params.sanitizedRow[col.name] : null;
    setSafeObjectProperty(projected, col.name, rawVal === undefined ? null : rawVal);
  }
  return projected;
}

function filterReferencesConcealedField(node: FilterNode, tableName: string): boolean {
  switch (node.kind) {
    case 'comparison':
      return isConcealedTriggerColumn(tableName, node.field);
    case 'not':
      return filterReferencesConcealedField(node.child, tableName);
    case 'logical':
      return node.children.some((child) =>
        filterReferencesConcealedField(child, tableName),
      );
    case 'relation':
      return false;
  }
}

function filterReferencesDisallowedScalarField(
  node: FilterNode,
  allowedFields: ReadonlySet<string>,
): boolean {
  switch (node.kind) {
    case 'comparison':
      return !allowedFields.has(node.field);
    case 'not':
      return filterReferencesDisallowedScalarField(node.child, allowedFields);
    case 'logical':
      return node.children.some((child) =>
        filterReferencesDisallowedScalarField(child, allowedFields),
      );
    case 'relation':
      return false;
  }
}

interface EvaluateRowViaSqlParams {
  tableSchema: TableSchema;
  sanitizedRow: Record<string, unknown>;
  selectedColumns: readonly ColumnSchema[];
  accessDecision: AccessDecision;
  actor: RequestActor;
  triggerFilter: FilterNode | null;
  enforceFilterFieldVisibility: boolean;
  useSnapshot: boolean;
  accessGate: AccessGate;
  schemaRegistry: SchemaRegistry;
  dbClient?: DatabaseClient;
  executor?: KyselyExecutor;
  maxNestingDepth: number;
  now: Date;
}

async function evaluateRowViaSql(
  params: EvaluateRowViaSqlParams,
): Promise<Record<string, unknown> | null> {
  const buildAndExecuteProjection = async (
    exec: KyselyExecutor,
  ): Promise<Record<string, unknown> | null> => {
    const rootAlias = '__root';
    const wherePredicates: Expression<SqlBool>[] = [];

    if (params.accessDecision.rowFilter !== null) {
      const policySql = await compileFilterToSql(
        params.accessDecision.rowFilter,
        params.tableSchema,
        {
          schemaRegistry: params.schemaRegistry,
          accessGate: params.accessGate,
          actor: params.actor,
          executor: exec,
          alias: rootAlias,
          depth: 0,
          maxDepth: params.maxNestingDepth,
          enforceFieldVisibility: false,
          now: params.now,
        },
      );
      wherePredicates.push(policySql);
    }

    if (params.triggerFilter !== null) {
      const triggerFilterSql = await compileFilterToSql(
        params.triggerFilter,
        params.tableSchema,
        {
          schemaRegistry: params.schemaRegistry,
          accessGate: params.accessGate,
          actor: params.actor,
          executor: exec,
          alias: rootAlias,
          depth: 0,
          maxDepth: params.maxNestingDepth,
          enforceFieldVisibility: params.enforceFilterFieldVisibility,
          now: params.now,
        },
      );
      wherePredicates.push(triggerFilterSql);
    }

    const projectionEntries: Array<[string, Expression<unknown>]> = [];
    for (const col of params.selectedColumns) {
      const rawRef = sql.id(rootAlias, col.name);
      const maskedOrRawExpr = columnRequiresRuleMasking(
        col.name,
        params.accessDecision,
        params.actor.isAdmin,
      )
        ? await buildRuleMaskedColumnSql(
            rawRef,
            col.name,
            params.tableSchema,
            params.accessDecision,
            {
              schemaRegistry: params.schemaRegistry,
              accessGate: params.accessGate,
              actor: params.actor,
              executor: exec,
              alias: rootAlias,
              depth: 0,
              maxDepth: params.maxNestingDepth,
              enforceFieldVisibility: false,
              now: params.now,
            },
          )
        : rawRef;
      projectionEntries.push([
        col.name,
        formatColumnForJsonb(rootAlias, col, maskedOrRawExpr),
      ]);
    }

    const rowJsonSql = buildJsonObjectSql(projectionEntries);

    const canQueryPhysicalRowByPk =
      !params.useSnapshot &&
      params.tableSchema.primaryKey.length > 0 &&
      params.tableSchema.primaryKey.every(
        (pk) => params.sanitizedRow[pk] !== undefined && params.sanitizedRow[pk] !== null,
      );

    if (canQueryPhysicalRowByPk) {
      const pkPredicates = params.tableSchema.primaryKey.map(
        (pk) => sql<SqlBool>`${sql.id(rootAlias, pk)} = ${params.sanitizedRow[pk]}`,
      );
      const allPreds = [...pkPredicates, ...wherePredicates];
      const res = await sql<{ __row: Record<string, unknown> | string }>`
        SELECT ${rowJsonSql} AS ${sql.id('__row')}
        FROM ${sql.id(params.tableSchema.schemaName, params.tableSchema.name)} AS ${sql.id(rootAlias)}
        WHERE ${sql.join(allPreds, sql` AND `)}
        LIMIT 1
      `.execute(exec);

      const first = res.rows[0];
      return first ? extractJsonObject(first.__row) : null;
    }

    const recordJson = JSON.stringify(params.sanitizedRow);
    const whereClause =
      wherePredicates.length > 0
        ? sql` WHERE ${sql.join(wherePredicates, sql` AND `)}`
        : sql``;

    const res = await sql<{ __row: Record<string, unknown> | string }>`
      SELECT ${rowJsonSql} AS ${sql.id('__row')}
      FROM jsonb_populate_record(
        NULL::${sql.id(params.tableSchema.schemaName, params.tableSchema.name)},
        ${recordJson}::jsonb
      ) AS ${sql.id(rootAlias)}${whereClause}
      LIMIT 1
    `.execute(exec);

    const first = res.rows[0];
    return first ? extractJsonObject(first.__row) : null;
  };

  const runInExecutor = async (
    exec: KyselyExecutor,
    useSavepoint: boolean,
  ): Promise<Record<string, unknown> | null> => {
    if (!useSavepoint) {
      return buildAndExecuteProjection(exec);
    }

    nextSavepointSeq = (nextSavepointSeq + 1) % 1_000_000;
    const spIdent = sql.id(`__freebase_trg_sp_${nextSavepointSeq}`);
    await sql`SAVEPOINT ${spIdent}`.execute(exec);
    try {
      const projected = await buildAndExecuteProjection(exec);
      await sql`RELEASE SAVEPOINT ${spIdent}`.execute(exec);
      return projected;
    } catch (err) {
      await sql`ROLLBACK TO SAVEPOINT ${spIdent}`.execute(exec);
      await sql`RELEASE SAVEPOINT ${spIdent}`.execute(exec);
      throw err;
    }
  };

  try {
    if (params.executor) {
      return await runInExecutor(params.executor, true);
    }
    if (params.dbClient) {
      return await params.dbClient.withTimeout((trx) => runInExecutor(trx, false));
    }
    return null;
  } catch {
    return null;
  }
}

function extractJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function setSafeObjectProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  } else {
    target[key] = value;
  }
}

export interface ProjectRowForTriggerParams {
  tableSchema: TableSchema;
  row: Record<string, unknown>;
  runAs: TriggerRunAsMode;
  targetActor: RequestActor;
  triggerFilter: FilterNode | null;
  useSnapshot: boolean;
  accessGate: AccessGate;
  schemaRegistry: SchemaRegistry;
  dbClient?: DatabaseClient;
  executor?: KyselyExecutor;
  maxNestingDepth?: number;
  now?: Date;
}
