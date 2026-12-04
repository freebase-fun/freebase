import { parseFilterInput } from '@freebase-fun/filters';
import { Pagination } from '@ds/components/inputs/Pagination';
import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { Icon } from '@ds/components/primitives/Icon';
import { Input } from '@ds/components/primitives/Input';
import { Reveal } from '@ds/components/primitives/Reveal';
import { Select } from '@ds/components/primitives/Select';
import { useEffect, useState } from 'react';
import type { ManagedColumnMetadata } from '../../api/types';
import styles from './DataFilterBar.module.css';

export type SupportedFilterOperator =
  | '_equals'
  | '_notEquals'
  | '_containsInsensitive'
  | '_greaterThan'
  | '_lessThan'
  | '_isNull'
  | '_isNotNull';

export interface FilterDraftRule {
  id: string;
  column: string;
  operator: SupportedFilterOperator;
  value: string;
}

export interface DataFilterBarProps {
  columns: ManagedColumnMetadata[];
  filterJson?: string;
  onChangeFilter: (nextFilterJson: string | undefined) => void;
  sort?: string;
  onChangeSort: (nextSort: string | undefined) => void;
  limit: number;
  offset: number;
  totalCount: number;
  onChangeOffset: (nextOffset: number) => void;
}

const OPERATOR_OPTIONS: Array<{ label: string; value: SupportedFilterOperator }> = [
  { label: 'equals (=)', value: '_equals' },
  { label: 'not equals (≠)', value: '_notEquals' },
  { label: 'contains (text)', value: '_containsInsensitive' },
  { label: 'greater than (>)', value: '_greaterThan' },
  { label: 'less than (<)', value: '_lessThan' },
  { label: 'is unset (null)', value: '_isNull' },
  { label: 'is set (not null)', value: '_isNotNull' },
];

const OPERATOR_SHORT_LABELS: Record<SupportedFilterOperator, string> = {
  _equals: '=',
  _notEquals: '≠',
  _containsInsensitive: 'contains',
  _greaterThan: '>',
  _lessThan: '<',
  _isNull: 'is unset',
  _isNotNull: 'is set',
};

function isNullaryOperator(op: SupportedFilterOperator): boolean {
  return op === '_isNull' || op === '_isNotNull';
}

function isSupportedOperator(value: string): value is SupportedFilterOperator {
  return (
    value === '_equals' ||
    value === '_notEquals' ||
    value === '_containsInsensitive' ||
    value === '_greaterThan' ||
    value === '_lessThan' ||
    value === '_isNull' ||
    value === '_isNotNull'
  );
}

function getDefaultRuleValue(
  colMeta: ManagedColumnMetadata | undefined,
  operator: SupportedFilterOperator,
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringifyRuleOperand(value: unknown): string {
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

interface ParsedUrlFilter {
  rules: FilterDraftRule[];
  isCustomJson: boolean;
}

function parseUrlFilterToRules(filterJson: string | undefined): ParsedUrlFilter {
  if (!filterJson || filterJson.trim().length === 0) {
    return { rules: [], isCustomJson: false };
  }

  let parsedRaw: unknown;
  try {
    parseFilterInput(filterJson);
    parsedRaw = JSON.parse(filterJson);
  } catch {
    return { rules: [], isCustomJson: true };
  }

  if (!isPlainRecord(parsedRaw)) {
    return { rules: [], isCustomJson: true };
  }

  const extracted: FilterDraftRule[] = [];
  let seq = 0;

  const extractFromClause = (clause: Record<string, unknown>): boolean => {
    for (const [key, val] of Object.entries(clause)) {
      if (key === '_and') {
        if (!Array.isArray(val)) {
          return false;
        }
        for (const child of val) {
          if (!isPlainRecord(child) || !extractFromClause(child)) {
            return false;
          }
        }
        continue;
      }

      if (key.startsWith('_') || !isPlainRecord(val)) {
        return false;
      }

      const opEntries = Object.entries(val);
      if (opEntries.length === 0) {
        return false;
      }

      for (const [opKey, opVal] of opEntries) {
        if (!isSupportedOperator(opKey)) {
          return false;
        }
        if (isNullaryOperator(opKey) && opVal !== true) {
          return false;
        }
        seq += 1;
        extracted.push({
          id: `rule-${seq}`,
          column: key,
          operator: opKey,
          value: isNullaryOperator(opKey) ? 'true' : stringifyRuleOperand(opVal),
        });
      }
    }
    return true;
  };

  const ok = extractFromClause(parsedRaw);
  if (!ok) {
    return { rules: [], isCustomJson: true };
  }

  return { rules: extracted, isCustomJson: false };
}

function coerceRuleValue(
  raw: string,
  operator: SupportedFilterOperator,
  columnMeta: ManagedColumnMetadata | undefined,
): unknown {
  if (isNullaryOperator(operator)) {
    return true;
  }
  if (operator === '_containsInsensitive') {
    return raw;
  }
  if (!columnMeta) {
    return raw;
  }
  if (columnMeta.jsonType === 'boolean') {
    const lower = raw.trim().toLowerCase();
    if (lower === 'true' || lower === '1') {
      return true;
    }
    if (lower === 'false' || lower === '0') {
      return false;
    }
    return raw;
  }
  if (
    (columnMeta.jsonType === 'integer' || columnMeta.jsonType === 'number') &&
    !columnMeta.isLargeInteger
  ) {
    const trimmed = raw.trim();
    if (trimmed.length > 0) {
      const num = Number(trimmed);
      if (!Number.isNaN(num) && Number.isFinite(num)) {
        return num;
      }
    }
  }
  return raw;
}

function buildFilterObjectFromRules(
  rules: FilterDraftRule[],
  columns: ManagedColumnMetadata[],
): Record<string, unknown> | null {
  const validClauses: Array<Record<string, unknown>> = [];

  for (const rule of rules) {
    if (!rule.column) {
      continue;
    }
    if (!isNullaryOperator(rule.operator) && rule.value.trim().length === 0) {
      continue;
    }
    const colMeta = columns.find((c) => c.name === rule.column);
    const coerced = coerceRuleValue(rule.value, rule.operator, colMeta);
    validClauses.push({
      [rule.column]: {
        [rule.operator]: coerced,
      },
    });
  }

  if (validClauses.length === 0) {
    return null;
  }
  if (validClauses.length === 1 && validClauses[0]) {
    return validClauses[0];
  }
  return { _and: validClauses };
}

export function DataFilterBar({
  columns,
  filterJson,
  onChangeFilter,
  sort,
  onChangeSort,
  limit,
  offset,
  totalCount,
  onChangeOffset,
}: DataFilterBarProps) {
  const [builderOpen, setBuilderOpen] = useState(false);
  const [draftRules, setDraftRules] = useState<FilterDraftRule[]>([]);
  const [isCustomJson, setIsCustomJson] = useState(false);
  const [filterError, setFilterError] = useState<string | null>(null);
  const [lastFilterError, setLastFilterError] = useState('');

  useEffect(() => {
    if (filterError) {
      setLastFilterError(filterError);
    }
  }, [filterError]);

  useEffect(() => {
    const parsed = parseUrlFilterToRules(filterJson);
    setDraftRules(parsed.rules);
    setIsCustomJson(parsed.isCustomJson);
    setFilterError(null);
  }, [filterJson]);

  const parsedCurrent = parseUrlFilterToRules(filterJson);
  const hasActiveFilter = Boolean(filterJson && filterJson.trim().length > 0);

  const sortDesc = Boolean(sort?.startsWith('-'));
  const sortColumn = sort ? (sortDesc ? sort.slice(1) : sort) : '';

  const totalPages = Math.max(1, Math.ceil(totalCount / limit));
  const currentPage = Math.min(totalPages, Math.floor(offset / limit) + 1);

  const handleAddDraftRule = () => {
    const firstCol = columns.at(0);
    const defaultCol = firstCol ? firstCol.name : '';
    const defaultOp: SupportedFilterOperator = '_equals';
    const nextRule: FilterDraftRule = {
      id: `draft-${Date.now()}-${draftRules.length}`,
      column: defaultCol,
      operator: defaultOp,
      value: getDefaultRuleValue(firstCol, defaultOp),
    };
    setDraftRules((prev) => [...prev, nextRule]);
    setBuilderOpen(true);
  };

  const handleUpdateDraftRule = (id: string, patch: Partial<FilterDraftRule>) => {
    setDraftRules((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const handleRemoveRuleAndApply = (id: string) => {
    setFilterError(null);
    const remaining = draftRules.filter((r) => r.id !== id);
    setDraftRules(remaining);
    const built = buildFilterObjectFromRules(remaining, columns);
    if (!built) {
      onChangeFilter(undefined);
      return;
    }
    try {
      const jsonStr = JSON.stringify(built);
      parseFilterInput(jsonStr);
      onChangeFilter(jsonStr);
    } catch (err) {
      setFilterError(err instanceof Error ? err.message : 'Invalid filter');
    }
  };

  const handleApplyRules = () => {
    setFilterError(null);
    const built = buildFilterObjectFromRules(draftRules, columns);
    if (!built) {
      onChangeFilter(undefined);
      setBuilderOpen(false);
      return;
    }
    try {
      const jsonStr = JSON.stringify(built);
      parseFilterInput(jsonStr);
      onChangeFilter(jsonStr);
      setBuilderOpen(false);
    } catch (err) {
      setFilterError(err instanceof Error ? err.message : 'Invalid filter');
    }
  };

  const handleClearAllFilters = () => {
    setDraftRules([]);
    setIsCustomJson(false);
    setFilterError(null);
    setBuilderOpen(false);
    onChangeFilter(undefined);
  };

  const sortSelectOptions = [
    { label: 'Default order', value: '__none__' },
    ...columns.map((col) => ({
      label: col.name,
      value: col.name,
    })),
  ];

  const handleSortColumnSelect = (val: string) => {
    if (val === '__none__') {
      onChangeSort(undefined);
      return;
    }
    onChangeSort(sortDesc ? `-${val}` : val);
  };

  const handleToggleSortDir = () => {
    if (!sortColumn) {
      return;
    }
    onChangeSort(sortDesc ? sortColumn : `-${sortColumn}`);
  };

  const effectiveOffset =
    totalCount > 0 && offset >= totalCount
      ? Math.max(0, (Math.ceil(totalCount / limit) - 1) * limit)
      : Math.max(0, offset);
  const rangeStart = totalCount === 0 ? 0 : Math.min(totalCount, effectiveOffset + 1);
  const rangeEnd =
    totalCount === 0
      ? 0
      : Math.min(totalCount, Math.max(rangeStart, effectiveOffset + limit));

  return (
    <div className={styles.container}>
      <div className={styles.topRow}>
        <div className={styles.leftControls}>
          <button
            type="button"
            className={builderOpen ? styles.filterBtnActive : styles.filterBtn}
            disabled={columns.length === 0}
            onClick={() => {
              if (!builderOpen && draftRules.length === 0) {
                handleAddDraftRule();
              } else {
                setBuilderOpen((prev) => !prev);
              }
            }}
          >
            <Icon name="filter" size={13} />
            <span>{hasActiveFilter ? 'Edit filters' : 'Add filter'}</span>
          </button>

          {parsedCurrent.rules.map((rule) => {
            const summary = isNullaryOperator(rule.operator)
              ? `${rule.column} ${OPERATOR_SHORT_LABELS[rule.operator]}`
              : `${rule.column} ${OPERATOR_SHORT_LABELS[rule.operator]} ${rule.value}`;
            return (
              <Chip
                key={rule.id}
                label={summary}
                tone="neutral"
                small
                onClick={() => setBuilderOpen(true)}
                onClose={() => handleRemoveRuleAndApply(rule.id)}
              />
            );
          })}

          {isCustomJson && filterJson ? (
            <Chip
              label={`Filter: ${filterJson.length > 42 ? `${filterJson.slice(0, 42)}…` : filterJson}`}
              tone="neutral"
              small
              onClose={handleClearAllFilters}
            />
          ) : null}

          {hasActiveFilter ? (
            <Chip
              label="Clear filter"
              tone="info"
              outlined
              small
              onClick={handleClearAllFilters}
            />
          ) : null}
        </div>

        <div className={styles.rightControls}>
          <div className={styles.sortControl}>
            <Icon name="sort-none" size={13} />
            <Select
              small
              value={sortColumn || '__none__'}
              options={sortSelectOptions}
              onChange={handleSortColumnSelect}
              ariaLabel="Sort column"
            />
            {sortColumn ? (
              <button
                type="button"
                className={styles.sortDirBtn}
                onClick={handleToggleSortDir}
                title={
                  sortDesc
                    ? 'Descending (click for ascending)'
                    : 'Ascending (click for descending)'
                }
              >
                {sortDesc ? 'DESC ↓' : 'ASC ↑'}
              </button>
            ) : null}
          </div>

          <span className={styles.countSummary}>
            {totalCount > 0 ? `${rangeStart}–${rangeEnd} of ${totalCount}` : '0 rows'}
          </span>

          {totalPages > 1 ? (
            <Pagination
              currentPage={currentPage}
              totalPages={totalPages}
              onChange={(page) => onChangeOffset((page - 1) * limit)}
            />
          ) : null}
        </div>
      </div>

      <Reveal open={builderOpen}>
        <div className={styles.builderPanel}>
          <div className={styles.rulesBlock}>
            <div className={styles.rulesList}>
              {draftRules.map((rule) => {
                const colMeta = columns.find((c) => c.name === rule.column);
                return (
                  <div key={rule.id} className={styles.ruleRow}>
                    <Select
                      small
                      value={rule.column}
                      options={columns.map((c) => ({ label: c.name, value: c.name }))}
                      onChange={(nextCol) => {
                        const nextColMeta = columns.find((c) => c.name === nextCol);
                        handleUpdateDraftRule(rule.id, {
                          column: nextCol,
                          value: getDefaultRuleValue(nextColMeta, rule.operator),
                        });
                      }}
                      ariaLabel="Filter column"
                    />
                    <Select
                      small
                      value={rule.operator}
                      options={OPERATOR_OPTIONS}
                      onChange={(nextOp) => {
                        if (isSupportedOperator(nextOp)) {
                          const nextVal = isNullaryOperator(nextOp)
                            ? 'true'
                            : isNullaryOperator(rule.operator) ||
                                ((nextOp === '_equals' || nextOp === '_notEquals') &&
                                  rule.value.trim().length === 0)
                              ? getDefaultRuleValue(colMeta, nextOp)
                              : rule.value;
                          handleUpdateDraftRule(rule.id, {
                            operator: nextOp,
                            value: nextVal,
                          });
                        }
                      }}
                      ariaLabel="Filter operator"
                    />
                    {!isNullaryOperator(rule.operator) ? (
                      colMeta?.jsonType === 'boolean' &&
                      (rule.operator === '_equals' || rule.operator === '_notEquals') ? (
                        <Select
                          small
                          value={rule.value || 'true'}
                          options={[
                            { label: 'true', value: 'true' },
                            { label: 'false', value: 'false' },
                          ]}
                          onChange={(val) =>
                            handleUpdateDraftRule(rule.id, { value: val })
                          }
                          ariaLabel="Boolean value"
                        />
                      ) : colMeta?.isEnum &&
                        colMeta.enumValues &&
                        colMeta.enumValues.length > 0 &&
                        (rule.operator === '_equals' ||
                          rule.operator === '_notEquals') ? (
                        <Select
                          small
                          value={rule.value || (colMeta.enumValues[0] ?? '')}
                          options={colMeta.enumValues.map((ev) => ({
                            label: ev,
                            value: ev,
                          }))}
                          onChange={(val) =>
                            handleUpdateDraftRule(rule.id, { value: val })
                          }
                          ariaLabel="Enum value"
                        />
                      ) : (
                        <div className={styles.valueInputWrap}>
                          <Input
                            small
                            value={rule.value}
                            placeholder="Value…"
                            aria-label="Filter value"
                            onChange={(e) =>
                              handleUpdateDraftRule(rule.id, { value: e.target.value })
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleApplyRules();
                              }
                            }}
                          />
                        </div>
                      )
                    ) : (
                      <span className={styles.isNullHint}>
                        {rule.operator === '_isNull'
                          ? 'matches null / unset cells'
                          : 'matches non-null / set cells'}
                      </span>
                    )}

                    <button
                      type="button"
                      className={styles.removeRuleBtn}
                      aria-label="Remove condition"
                      onClick={() =>
                        setDraftRules((prev) => prev.filter((r) => r.id !== rule.id))
                      }
                    >
                      <Icon name="x" size={14} />
                    </button>
                  </div>
                );
              })}
            </div>

            <Reveal open={Boolean(filterError)} spaced="xs">
              <p className={styles.errorText}>{filterError ?? lastFilterError}</p>
            </Reveal>
          </div>

          <div className={styles.builderFooter}>
            <button
              type="button"
              className={styles.addConditionBtn}
              onClick={handleAddDraftRule}
            >
              <Icon name="plus" size={13} />
              <span>Add condition</span>
            </button>

            <div className={styles.builderActions}>
              {hasActiveFilter ? (
                <Button kind="info" outlined small onClick={handleClearAllFilters}>
                  Clear all
                </Button>
              ) : null}
              <Button kind="info" outlined small onClick={() => setBuilderOpen(false)}>
                Close
              </Button>
              <Button kind="primary" small onClick={handleApplyRules}>
                Apply filter
              </Button>
            </div>
          </div>
        </div>
      </Reveal>
    </div>
  );
}
