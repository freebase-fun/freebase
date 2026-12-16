import type {
  FilterFieldDefinition,
  FilterGroupValue,
  FilterNodeValue,
  FilterOperator,
  FilterScalarValue,
} from '@ds/components/inputs/FilterBuilder';
import type { ManagedColumnMetadata } from '../api/types';

const TEXT_UDTS = new Set(['text', 'varchar', 'bpchar', 'citext', 'name']);
const DATE_UDTS = new Set(['date', 'timestamp', 'timestamptz']);

const DS_OP_TO_FREEBASE: Partial<Record<FilterOperator, string>> = {
  _eq: '_equals',
  _neq: '_notEquals',
  _in: '_in',
  _nin: '_notIn',
  _lt: '_lessThan',
  _lte: '_lessThanOrEquals',
  _gt: '_greaterThan',
  _gte: '_greaterThanOrEquals',
  _contains: '_contains',
  _icontains: '_containsInsensitive',
  _starts_with: '_startsWith',
  _ends_with: '_endsWith',
};

const FREEBASE_OP_TO_DS: Partial<Record<string, FilterOperator>> = {
  _equals: '_eq',
  _notEquals: '_neq',
  _in: '_in',
  _nin: '_nin',
  _notIn: '_nin',
  _lessThan: '_lt',
  _lessThanOrEquals: '_lte',
  _greaterThan: '_gt',
  _greaterThanOrEquals: '_gte',
  _contains: '_contains',
  _containsInsensitive: '_icontains',
  _startsWith: '_starts_with',
  _endsWith: '_ends_with',
  _isNull: '_null',
  _isNotNull: '_nnull',
};

function isTextSearchableColumn(col: ManagedColumnMetadata): boolean {
  if (col.isEnum) return false;
  return TEXT_UDTS.has(col.udtName.toLowerCase());
}

function isDateColumn(col: ManagedColumnMetadata): boolean {
  return DATE_UDTS.has(col.udtName.toLowerCase());
}

export function columnToFilterField(col: ManagedColumnMetadata): FilterFieldDefinition {
  if (col.isEnum && col.enumValues && col.enumValues.length > 0) {
    return {
      id: col.name,
      label: col.name,
      type: 'enum',
      operators: ['_eq', '_neq', '_in', '_nin', '_null', '_nnull'],
      choices: col.enumValues.map((v) => ({ label: v, value: v })),
    };
  }
  if (col.jsonType === 'boolean') {
    return {
      id: col.name,
      label: col.name,
      type: 'boolean',
      operators: ['_eq', '_neq', '_null', '_nnull'],
    };
  }
  if (col.jsonType === 'number' || col.jsonType === 'integer') {
    return {
      id: col.name,
      label: col.name,
      type: 'number',
      operators: ['_eq', '_neq', '_gt', '_gte', '_lt', '_lte', '_null', '_nnull'],
    };
  }
  if (isDateColumn(col)) {
    return {
      id: col.name,
      label: col.name,
      type: 'date',
      operators: ['_eq', '_neq', '_gt', '_gte', '_lt', '_lte', '_null', '_nnull'],
    };
  }
  if (isTextSearchableColumn(col)) {
    return {
      id: col.name,
      label: col.name,
      type: 'text',
      operators: [
        '_icontains',
        '_contains',
        '_starts_with',
        '_ends_with',
        '_eq',
        '_neq',
        '_null',
        '_nnull',
      ],
    };
  }
  return {
    id: col.name,
    label: col.name,
    type: 'text',
    operators: ['_eq', '_neq', '_null', '_nnull'],
  };
}

export function columnsToFilterFields(
  columns: readonly ManagedColumnMetadata[],
): FilterFieldDefinition[] {
  return columns.map(columnToFilterField);
}

export function createEmptyFilterGroup(): FilterGroupValue {
  return {
    kind: 'group',
    id: 'root',
    logic: 'and',
    children: [],
  };
}

function coerceFilterScalar(
  col: ManagedColumnMetadata | undefined,
  raw: unknown,
): unknown {
  if (col?.jsonType === 'boolean') {
    if (typeof raw === 'boolean') return raw;
    return String(raw).toLowerCase() === 'true';
  }
  if (col?.jsonType === 'number' || col?.jsonType === 'integer') {
    if (typeof raw === 'number') return raw;
    const n = Number(raw);
    return Number.isNaN(n) ? raw : n;
  }
  return raw;
}

export function filterNodeToFreebase(
  node: FilterNodeValue,
  columnMap: ReadonlyMap<string, ManagedColumnMetadata>,
): Record<string, unknown> | null {
  if (node.kind === 'group') {
    const clauses = node.children
      .map((child) => filterNodeToFreebase(child, columnMap))
      .filter((c): c is Record<string, unknown> => c !== null);
    if (clauses.length === 0) return null;
    if (clauses.length === 1) return clauses[0];
    return { [node.logic === 'or' ? '_or' : '_and']: clauses };
  }

  if (node.operator === '_null') {
    return { [node.fieldId]: { _isNull: true } };
  }
  if (node.operator === '_nnull') {
    return { [node.fieldId]: { _isNotNull: true } };
  }

  const fbOp = DS_OP_TO_FREEBASE[node.operator];
  if (!fbOp || node.value === undefined) {
    return null;
  }

  const col = columnMap.get(node.fieldId);
  if (Array.isArray(node.value)) {
    return {
      [node.fieldId]: {
        [fbOp]: node.value.map((item) => coerceFilterScalar(col, item)),
      },
    };
  }
  if (typeof node.value === 'object') {
    return null;
  }
  return {
    [node.fieldId]: {
      [fbOp]: coerceFilterScalar(col, node.value),
    },
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toFilterScalar(value: unknown): FilterScalarValue {
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  return JSON.stringify(value);
}

export interface ParsedFreebaseFilter {
  group: FilterGroupValue;
  hasUnsupportedClauses: boolean;
}

export function freebaseJsonToFilterGroup(
  obj: Record<string, unknown> | null,
): ParsedFreebaseFilter {
  if (!obj || Object.keys(obj).length === 0) {
    return { group: createEmptyFilterGroup(), hasUnsupportedClauses: false };
  }

  let seq = 0;
  let hasUnsupportedClauses = false;

  const convertClause = (clause: Record<string, unknown>): FilterNodeValue[] => {
    const nodes: FilterNodeValue[] = [];
    for (const [key, val] of Object.entries(clause)) {
      if ((key === '_and' || key === '_or') && Array.isArray(val)) {
        const groupChildren: FilterNodeValue[] = [];
        for (const item of val) {
          if (isPlainRecord(item)) {
            groupChildren.push(...convertClause(item));
          } else {
            hasUnsupportedClauses = true;
          }
        }
        if (groupChildren.length > 0) {
          seq += 1;
          nodes.push({
            kind: 'group',
            id: `fb-group-${seq}`,
            logic: key === '_or' ? 'or' : 'and',
            children: groupChildren,
          });
        }
        continue;
      }
      if (!isPlainRecord(val)) {
        hasUnsupportedClauses = true;
        continue;
      }
      for (const [fbOp, operand] of Object.entries(val)) {
        const dsOp = FREEBASE_OP_TO_DS[fbOp];
        if (!dsOp) {
          hasUnsupportedClauses = true;
          continue;
        }
        seq += 1;
        if (dsOp === '_null' || dsOp === '_nnull') {
          nodes.push({
            kind: 'condition',
            id: `fb-cond-${seq}`,
            fieldId: key,
            operator: dsOp,
          });
        } else if (Array.isArray(operand)) {
          nodes.push({
            kind: 'condition',
            id: `fb-cond-${seq}`,
            fieldId: key,
            operator: dsOp,
            value: operand.map(toFilterScalar),
          });
        } else {
          nodes.push({
            kind: 'condition',
            id: `fb-cond-${seq}`,
            fieldId: key,
            operator: dsOp,
            value: toFilterScalar(operand),
          });
        }
      }
    }
    return nodes;
  };

  const topNodes = convertClause(obj);
  if (topNodes.length === 0) {
    return { group: createEmptyFilterGroup(), hasUnsupportedClauses };
  }
  if (topNodes.length === 1 && topNodes[0].kind === 'group') {
    return { group: topNodes[0], hasUnsupportedClauses };
  }
  return {
    group: {
      kind: 'group',
      id: 'root',
      logic: 'and',
      children: topNodes,
    },
    hasUnsupportedClauses,
  };
}
