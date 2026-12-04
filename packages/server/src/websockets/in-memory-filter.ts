import {
  resolveFilterValue,
  type ComparisonOperator,
  type FieldComparisonNode,
  type FilterNode,
} from '@freebase-fun/filters';
import {
  isWriteOnlyColumn,
  type AccessDecision,
  type NormalizedPolicyRule,
} from '../access/access-gate.js';
import type { RequestActor } from '../auth/request-actor.js';
import type { ColumnSchema, TableSchema } from '../schema/schema-types.js';

const NON_IN_MEMORY_UDTS: ReadonlySet<string> = new Set([
  'point',
  'line',
  'lseg',
  'box',
  'path',
  'polygon',
  'circle',
  'cidr',
  'inet',
  'macaddr',
  'macaddr8',
  'interval',
  'bytea',
  'tsvector',
  'tsquery',
  'xml',
  'bit',
  'varbit',
  'money',
  'timetz',
  'time',
  'pg_lsn',
  'txid_snapshot',
  'geometry',
  'geography',
]);

const DECIMAL_PATTERN = /^([+-])?(\d+)(?:\.(\d+))?$/;

export function filterContainsRelation(filter: FilterNode | null | undefined): boolean {
  if (!filter) {
    return false;
  }

  switch (filter.kind) {
    case 'relation':
      return true;
    case 'not':
      return filterContainsRelation(filter.child);
    case 'logical':
      return filter.children.some((child) => filterContainsRelation(child));
    case 'comparison':
      return false;
  }
}

export function canEvaluateFilterInMemory(
  filter: FilterNode | null | undefined,
  table: TableSchema,
): boolean {
  if (!filter) {
    return true;
  }

  switch (filter.kind) {
    case 'relation':
      return false;
    case 'not':
      return canEvaluateFilterInMemory(filter.child, table);
    case 'logical':
      return filter.children.every((child) => canEvaluateFilterInMemory(child, table));
    case 'comparison': {
      const col = table.columns.get(filter.field);
      if (!col) {
        return true;
      }
      if (NON_IN_MEMORY_UDTS.has(col.udtName.toLowerCase())) {
        return false;
      }
      return true;
    }
  }
}

export function canEvaluateSubscriptionInMemory(
  table: TableSchema,
  accessDecision: AccessDecision,
  subFilter: FilterNode | null,
): boolean {
  if (!canEvaluateFilterInMemory(subFilter, table)) {
    return false;
  }

  if (
    accessDecision.rowFilter &&
    !canEvaluateFilterInMemory(accessDecision.rowFilter, table)
  ) {
    return false;
  }

  if (accessDecision.rules) {
    for (const rule of accessDecision.rules) {
      if (rule.rowFilter && !canEvaluateFilterInMemory(rule.rowFilter, table)) {
        return false;
      }
    }
  }

  return true;
}

export interface EvaluateRowInMemoryParams {
  table: TableSchema;
  record: Record<string, unknown>;
  action: 'create' | 'update' | 'delete';
  actor: RequestActor;
  accessDecision: AccessDecision;
  selectedColumns: readonly ColumnSchema[];
  subFilter: FilterNode | null;
  now?: Date;
}

export function evaluateRowForSubscriptionInMemory(
  params: EvaluateRowInMemoryParams,
): Record<string, unknown> | null {
  if (!params.accessDecision.allowed) {
    return null;
  }

  const now = params.now ?? new Date();
  const rules = params.accessDecision.rules;

  let ruleMatches: boolean[] | null = null;

  if (params.actor.isAdmin || !rules || rules.length === 0) {
    if (
      params.accessDecision.rowFilter !== null &&
      !evaluateScalarFilterNode(
        params.accessDecision.rowFilter,
        params.table,
        (field) => params.record[field],
        () => false,
        params.actor,
        now,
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
            params.table,
            (field) => params.record[field],
            () => false,
            params.actor,
            now,
          ),
    );

    if (!ruleMatches.some(Boolean)) {
      return null;
    }
  }

  const isColumnUnmaskedOnRow = (colName: string): boolean => {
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

  if (params.subFilter !== null) {
    const matchedSubFilter = evaluateScalarFilterNode(
      params.subFilter,
      params.table,
      (field) => (isColumnUnmaskedOnRow(field) ? params.record[field] : null),
      isColumnPotentiallyMasked,
      params.actor,
      now,
    );
    if (!matchedSubFilter) {
      return null;
    }
  }

  if (params.action === 'delete') {
    const pkPayload: Record<string, unknown> = {};
    for (const pkCol of params.table.primaryKey) {
      setSafeObjectProperty(pkPayload, pkCol, params.record[pkCol] ?? null);
    }
    return pkPayload;
  }

  const dataPayload: Record<string, unknown> = {};
  for (const col of params.selectedColumns) {
    const rawVal = isColumnUnmaskedOnRow(col.name) ? params.record[col.name] : null;
    setSafeObjectProperty(dataPayload, col.name, rawVal === undefined ? null : rawVal);
  }
  return dataPayload;
}

export function evaluateScalarFilterNode(
  node: FilterNode,
  table: TableSchema,
  getFieldValue: (fieldName: string) => unknown,
  isFieldMasked: (fieldName: string) => boolean,
  actor: RequestActor,
  now: Date = new Date(),
): boolean {
  switch (node.kind) {
    case 'logical': {
      if (node.children.length === 0) {
        return node.operator === '_and';
      }
      if (node.operator === '_and') {
        return node.children.every((child) =>
          evaluateScalarFilterNode(
            child,
            table,
            getFieldValue,
            isFieldMasked,
            actor,
            now,
          ),
        );
      }
      return node.children.some((child) =>
        evaluateScalarFilterNode(child, table, getFieldValue, isFieldMasked, actor, now),
      );
    }

    case 'not':
      return !evaluateScalarFilterNode(
        node.child,
        table,
        getFieldValue,
        isFieldMasked,
        actor,
        now,
      );

    case 'relation':
      return false;

    case 'comparison':
      return evaluateComparisonNode(
        node,
        table,
        getFieldValue,
        isFieldMasked,
        actor,
        now,
      );
  }
}

function evaluateComparisonNode(
  node: FieldComparisonNode,
  table: TableSchema,
  getFieldValue: (fieldName: string) => unknown,
  isFieldMasked: (fieldName: string) => boolean,
  actor: RequestActor,
  now: Date,
): boolean {
  const col = table.columns.get(node.field);
  if (!col || isWriteOnlyColumn(table.name, col.name)) {
    return false;
  }

  let rawOperand = node.value;
  if (actor.userId === null) {
    if (rawOperand === '$USER_ID') {
      if (
        node.operator !== '_in' &&
        node.operator !== '_notIn' &&
        node.operator !== '_isNull' &&
        node.operator !== '_isNotNull'
      ) {
        return false;
      }
    } else if (Array.isArray(rawOperand)) {
      rawOperand = rawOperand.filter((item) => item !== '$USER_ID');
    }
  }

  const resolvedVal = resolveFilterValue(rawOperand, {
    currentUserId: actor.userId,
    now,
  });

  const rawColVal = getFieldValue(col.name);
  const colVal = rawColVal === undefined ? null : rawColVal;
  const effectiveNullable = col.isNullable || isFieldMasked(col.name);

  return applyComparisonOperator(
    colVal,
    col,
    node.operator,
    resolvedVal,
    effectiveNullable,
  );
}

function applyComparisonOperator(
  colVal: unknown,
  col: ColumnSchema,
  operator: ComparisonOperator,
  value: unknown,
  effectiveNullable: boolean,
): boolean {
  switch (operator) {
    case '_isNull':
      return typeof value === 'boolean'
        ? value
          ? colVal === null
          : colVal !== null
        : false;

    case '_isNotNull':
      return typeof value === 'boolean'
        ? value
          ? colVal !== null
          : colVal === null
        : false;

    case '_equals': {
      if (value === undefined) {
        return false;
      }
      if (value === null) {
        return colVal === null;
      }
      if (colVal === null) {
        return false;
      }
      return valuesEqualForColumn(colVal, value, col);
    }

    case '_notEquals': {
      if (value === undefined) {
        return false;
      }
      if (value === null) {
        return colVal !== null;
      }
      if (colVal === null) {
        return effectiveNullable;
      }
      return !valuesEqualForColumn(colVal, value, col);
    }

    case '_lessThan': {
      if (colVal === null || value === null || value === undefined) {
        return false;
      }
      const cmp = compareOrderedForColumn(colVal, value, col);
      return cmp !== null && cmp < 0;
    }

    case '_lessThanOrEquals': {
      if (colVal === null || value === null || value === undefined) {
        return false;
      }
      const cmp = compareOrderedForColumn(colVal, value, col);
      return cmp !== null && cmp <= 0;
    }

    case '_greaterThan': {
      if (colVal === null || value === null || value === undefined) {
        return false;
      }
      const cmp = compareOrderedForColumn(colVal, value, col);
      return cmp !== null && cmp > 0;
    }

    case '_greaterThanOrEquals': {
      if (colVal === null || value === null || value === undefined) {
        return false;
      }
      const cmp = compareOrderedForColumn(colVal, value, col);
      return cmp !== null && cmp >= 0;
    }

    case '_in': {
      if (!Array.isArray(value) || value.length === 0) {
        return false;
      }
      let hasNull = false;
      const nonNullItems: unknown[] = [];
      for (const item of value) {
        if (item === null) {
          hasNull = true;
        } else {
          nonNullItems.push(item);
        }
      }
      if (colVal === null) {
        return hasNull;
      }
      return nonNullItems.some((item) => valuesEqualForColumn(colVal, item, col));
    }

    case '_notIn': {
      if (!Array.isArray(value)) {
        return false;
      }
      if (value.length === 0) {
        return true;
      }
      let hasNull = false;
      const nonNullItems: unknown[] = [];
      for (const item of value) {
        if (item === null) {
          hasNull = true;
        } else {
          nonNullItems.push(item);
        }
      }
      if (nonNullItems.length === 0) {
        return colVal !== null;
      }
      if (colVal === null) {
        return hasNull ? false : effectiveNullable;
      }
      return !nonNullItems.some((item) => valuesEqualForColumn(colVal, item, col));
    }

    case '_contains': {
      if (colVal === null || typeof value !== 'string') {
        return false;
      }
      return formatColumnAsText(colVal).includes(value);
    }

    case '_notContains': {
      if (colVal === null || typeof value !== 'string') {
        return false;
      }
      return !formatColumnAsText(colVal).includes(value);
    }

    case '_containsInsensitive': {
      if (colVal === null || typeof value !== 'string') {
        return false;
      }
      return formatColumnAsText(colVal).toLowerCase().includes(value.toLowerCase());
    }

    case '_startsWith': {
      if (colVal === null || typeof value !== 'string') {
        return false;
      }
      return formatColumnAsText(colVal).startsWith(value);
    }

    case '_endsWith': {
      if (colVal === null || typeof value !== 'string') {
        return false;
      }
      return formatColumnAsText(colVal).endsWith(value);
    }
  }
}

function valuesEqualForColumn(a: unknown, b: unknown, col: ColumnSchema): boolean {
  const udt = col.udtName.toLowerCase();
  const dt = col.dataType.toLowerCase();

  if (udt === 'bool' || dt === 'boolean') {
    const boolA = coerceBoolean(a);
    const boolB = coerceBoolean(b);
    return boolA !== null && boolB !== null && boolA === boolB;
  }

  if (udt === 'uuid' || dt === 'uuid') {
    return formatColumnAsText(a).toLowerCase() === formatColumnAsText(b).toLowerCase();
  }

  if (
    col.isLargeInteger ||
    udt === 'int8' ||
    udt === 'int4' ||
    udt === 'int2' ||
    udt === 'numeric' ||
    udt === 'float4' ||
    udt === 'float8' ||
    col.jsonType === 'integer' ||
    col.jsonType === 'number'
  ) {
    const cmp = compareNumericValues(a, b);
    return cmp === 0;
  }

  if (
    udt === 'timestamptz' ||
    udt === 'timestamp' ||
    udt === 'date' ||
    dt.startsWith('timestamp') ||
    dt === 'date'
  ) {
    const msA = parseTemporalMs(a);
    const msB = parseTemporalMs(b);
    if (msA !== null && msB !== null) {
      return msA === msB;
    }
    return formatColumnAsText(a) === formatColumnAsText(b);
  }

  if (udt === 'json' || udt === 'jsonb') {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  return formatColumnAsText(a) === formatColumnAsText(b);
}

function compareOrderedForColumn(
  a: unknown,
  b: unknown,
  col: ColumnSchema,
): number | null {
  const udt = col.udtName.toLowerCase();
  const dt = col.dataType.toLowerCase();

  if (
    col.isLargeInteger ||
    udt === 'int8' ||
    udt === 'int4' ||
    udt === 'int2' ||
    udt === 'numeric' ||
    udt === 'float4' ||
    udt === 'float8' ||
    col.jsonType === 'integer' ||
    col.jsonType === 'number'
  ) {
    return compareNumericValues(a, b);
  }

  if (
    udt === 'timestamptz' ||
    udt === 'timestamp' ||
    udt === 'date' ||
    dt.startsWith('timestamp') ||
    dt === 'date'
  ) {
    const msA = parseTemporalMs(a);
    const msB = parseTemporalMs(b);
    if (msA === null || msB === null) {
      return null;
    }
    return msA < msB ? -1 : msA > msB ? 1 : 0;
  }

  if (udt === 'bool' || dt === 'boolean') {
    const boolA = coerceBoolean(a);
    const boolB = coerceBoolean(b);
    if (boolA === null || boolB === null) {
      return null;
    }
    if (boolA === boolB) {
      return 0;
    }
    return boolA ? 1 : -1;
  }

  if (udt === 'uuid' || dt === 'uuid') {
    const strA = formatColumnAsText(a).toLowerCase();
    const strB = formatColumnAsText(b).toLowerCase();
    return strA < strB ? -1 : strA > strB ? 1 : 0;
  }

  const strA = formatColumnAsText(a);
  const strB = formatColumnAsText(b);
  return strA < strB ? -1 : strA > strB ? 1 : 0;
}

function compareNumericValues(a: unknown, b: unknown): number | null {
  const strA = toNumericString(a);
  const strB = toNumericString(b);
  if (strA === null || strB === null) {
    return null;
  }

  const exactCmp = compareExactDecimalStrings(strA, strB);
  if (exactCmp !== null) {
    return exactCmp;
  }

  const numA = Number(strA);
  const numB = Number(strB);
  if (!Number.isFinite(numA) || !Number.isFinite(numB)) {
    return null;
  }
  return numA < numB ? -1 : numA > numB ? 1 : 0;
}

function toNumericString(value: unknown): string | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : null;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

function compareExactDecimalStrings(rawA: string, rawB: string): number | null {
  const parsedA = parseExactDecimal(rawA);
  const parsedB = parseExactDecimal(rawB);
  if (!parsedA || !parsedB) {
    return null;
  }

  if (parsedA.neg !== parsedB.neg) {
    return parsedA.neg ? -1 : 1;
  }

  let magCmp = 0;
  if (parsedA.intPart.length !== parsedB.intPart.length) {
    magCmp = parsedA.intPart.length < parsedB.intPart.length ? -1 : 1;
  } else if (parsedA.intPart !== parsedB.intPart) {
    magCmp = parsedA.intPart < parsedB.intPart ? -1 : 1;
  } else {
    const maxFrac = Math.max(parsedA.fracPart.length, parsedB.fracPart.length);
    const fracA = parsedA.fracPart.padEnd(maxFrac, '0');
    const fracB = parsedB.fracPart.padEnd(maxFrac, '0');
    if (fracA !== fracB) {
      magCmp = fracA < fracB ? -1 : 1;
    }
  }

  if (magCmp === 0) {
    return 0;
  }
  return parsedA.neg ? -magCmp : magCmp;
}

function parseExactDecimal(
  raw: string,
): { neg: boolean; intPart: string; fracPart: string } | null {
  const match = DECIMAL_PATTERN.exec(raw);
  if (!match) {
    return null;
  }
  const sign = match[1];
  const rawInt = match[2] ?? '0';
  const rawFrac = match[3] ?? '';

  const intPart = rawInt.replace(/^0+(?=\d)/, '');
  const fracPart = rawFrac.replace(/0+$/, '');
  const isZero = intPart === '0' && fracPart === '';

  return {
    neg: !isZero && sign === '-',
    intPart,
    fracPart,
  };
}

function parseTemporalMs(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function coerceBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true') {
      return true;
    }
    if (lower === 'false') {
      return false;
    }
  }
  return null;
}

function formatColumnAsText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return JSON.stringify(value);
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
