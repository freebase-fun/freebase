import { parseFilterInput } from '@freebase-fun/filters';
import { DataTable, type DataColumn } from '@ds/components/displays/DataTable';
import {
  CollectionControls,
  type CollectionSortField,
  type CollectionSortRule,
} from '@ds/components/inputs/CollectionControls';
import type {
  FilterFieldDefinition,
  FilterGroupValue,
  FilterNodeValue,
  FilterOperator,
  FilterScalarValue,
} from '@ds/components/inputs/FilterBuilder';
import { Pagination } from '@ds/components/inputs/Pagination';
import { AlertBanner } from '@ds/components/primitives/AlertBanner';
import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { DropdownItem } from '@ds/components/primitives/DropdownMenu';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Popover } from '@ds/components/primitives/Popover';
import { Reveal } from '@ds/components/primitives/Reveal';
import { Spinner } from '@ds/components/primitives/Spinner';
import { Tooltip } from '@ds/components/primitives/Tooltip';
import { ModuleWorkspace } from '@ds/components/widgets/ModuleWorkspace';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { queryKeys } from '../../api/query-keys';
import {
  deleteRecord,
  deleteRecordsByFilter,
  listRecords,
  updateRecord,
} from '../../api/records';
import { deleteField } from '../../api/schema';
import { fetchSettings, updateSettings, updateTableUiConfig } from '../../api/settings';
import type {
  ListResponse,
  ManagedColumnMetadata,
  ManagedTableMetadata,
  TableUiConfig,
} from '../../api/types';
import { DataCellValue, formatScalarValue } from '../displays/DataCellValue';
import { DataCellMenu } from '../inputs/DataCellMenu';
import { DataColumnModal } from '../inputs/DataColumnModal';
import { isColumnWritableInForm, isHiddenColumn } from './DataRowFormDrawer';
import { InlineCellEditor } from '../inputs/InlineCellEditor';
import styles from './DataExplorerWidget.module.css';

export interface DataExplorerWidgetProps {
  table: ManagedTableMetadata;
  allTables: ManagedTableMetadata[];
  filter?: string;
  onChangeFilter: (nextFilter: string | undefined) => void;
  onNavigateTable: (targetTable: string, targetFilter?: string) => void;
  onOpenCreateRow: () => void;
  onOpenEditRow: (row: Record<string, unknown>) => void;
  onRequestRenameTable?: (tableName: string) => void;
  onRequestDeleteTable?: (tableName: string) => void;
}

const PAGE_LIMIT = 50;

const EXTENSIBLE_SYSTEM_TABLES = new Set([
  'system_users',
  'system_files',
  'system_roles',
]);

const NO_DIRECT_INSERT_TABLES = new Set([
  'system_files',
  'system_api_tokens',
  'system_settings',
  'system_tables',
  'system_jobs',
  'system_emails',
]);

const NO_ROW_UPDATE_TABLES = new Set(['system_jobs', 'system_emails']);

const NO_ROW_DELETE_TABLES = new Set(['system_settings', 'system_tables']);

function compactTypeLabel(col: ManagedColumnMetadata): string {
  if (col.isEnum) {
    return 'enum';
  }
  const udt = col.udtName.toLowerCase();
  if (udt === 'int4') {
    return 'int';
  }
  if (udt === 'int8') {
    return 'bigint';
  }
  if (udt === 'bool') {
    return 'bool';
  }
  if (udt === 'timestamptz') {
    return 'timestamptz';
  }
  return udt || col.type;
}

const TEXT_UDTS = new Set(['text', 'varchar', 'bpchar', 'citext', 'name']);
const DATE_UDTS = new Set(['date', 'timestamp', 'timestamptz']);

function isTextSearchableColumn(col: ManagedColumnMetadata): boolean {
  if (col.isEnum) return false;
  return TEXT_UDTS.has(col.udtName.toLowerCase());
}

function isDateColumn(col: ManagedColumnMetadata): boolean {
  return DATE_UDTS.has(col.udtName.toLowerCase());
}

function columnToFilterField(col: ManagedColumnMetadata): FilterFieldDefinition {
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

function columnToSortField(col: ManagedColumnMetadata): CollectionSortField {
  if (col.jsonType === 'number' || col.jsonType === 'integer') {
    return { id: col.name, label: col.name, kind: 'numeric' };
  }
  if (isDateColumn(col)) {
    return { id: col.name, label: col.name, kind: 'date' };
  }
  return { id: col.name, label: col.name, kind: 'alpha' };
}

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

function filterNodeToFreebase(
  node: FilterNodeValue,
  columnMap: Map<string, ManagedColumnMetadata>,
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

function freebaseJsonToFilterGroup(
  obj: Record<string, unknown> | null,
): FilterGroupValue | null {
  if (!obj) return null;
  let seq = 0;

  const convertClause = (clause: Record<string, unknown>): FilterNodeValue[] => {
    const nodes: FilterNodeValue[] = [];
    for (const [key, val] of Object.entries(clause)) {
      if ((key === '_and' || key === '_or') && Array.isArray(val)) {
        const groupChildren: FilterNodeValue[] = [];
        for (const item of val) {
          if (isPlainRecord(item)) {
            groupChildren.push(...convertClause(item));
          }
        }
        if (groupChildren.length > 0) {
          seq += 1;
          nodes.push({
            kind: 'group',
            id: `url-group-${seq}`,
            logic: key === '_or' ? 'or' : 'and',
            children: groupChildren,
          });
        }
        continue;
      }
      if (!isPlainRecord(val)) continue;
      for (const [fbOp, operand] of Object.entries(val)) {
        const dsOp = FREEBASE_OP_TO_DS[fbOp];
        if (!dsOp) continue;
        seq += 1;
        if (dsOp === '_null' || dsOp === '_nnull') {
          nodes.push({
            kind: 'condition',
            id: `url-cond-${seq}`,
            fieldId: key,
            operator: dsOp,
          });
        } else if (Array.isArray(operand)) {
          nodes.push({
            kind: 'condition',
            id: `url-cond-${seq}`,
            fieldId: key,
            operator: dsOp,
            value: operand.map(toFilterScalar),
          });
        } else {
          nodes.push({
            kind: 'condition',
            id: `url-cond-${seq}`,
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
  if (topNodes.length === 0) return null;
  if (topNodes.length === 1 && topNodes[0].kind === 'group') {
    return topNodes[0];
  }
  return {
    kind: 'group',
    id: 'root',
    logic: 'and',
    children: topNodes,
  };
}

export function DataExplorerWidget({
  table,
  allTables,
  filter,
  onChangeFilter,
  onNavigateTable,
  onOpenCreateRow,
  onOpenEditRow,
  onRequestRenameTable,
  onRequestDeleteTable,
}: DataExplorerWidgetProps) {
  const queryClient = useQueryClient();

  const [searchQuery, setSearchQuery] = useState('');
  const [sort, setSort] = useState<string | undefined>(undefined);
  const [offset, setOffset] = useState(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [actionError, setActionError] = useState<string | null>(null);

  const [columnModalState, setColumnModalState] = useState<
    { mode: 'create' } | { mode: 'edit'; column: ManagedColumnMetadata } | null
  >(null);

  const [pendingFieldDelete, setPendingFieldDelete] = useState<string | null>(null);

  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [tableMenuOpen, setTableMenuOpen] = useState(false);

  useEffect(() => {
    setSearchQuery('');
    setSort(undefined);
    setOffset(0);
    setSelectedIds(new Set());
    setActionError(null);
    setColumnModalState(null);
    setPendingFieldDelete(null);
    setBulkDeleteOpen(false);
    setTableMenuOpen(false);
  }, [table.name]);

  useEffect(() => {
    setOffset(0);
    setSelectedIds(new Set());
  }, [filter]);

  const visibleColumns = useMemo(
    () => table.columns.filter((col) => !isHiddenColumn(table.name, col.name)),
    [table.columns, table.name],
  );

  const columnMap = useMemo(
    () => new Map(visibleColumns.map((col) => [col.name, col])),
    [visibleColumns],
  );

  const filterFields = useMemo(
    () => visibleColumns.map(columnToFilterField),
    [visibleColumns],
  );

  const sortFields = useMemo(
    () => visibleColumns.map(columnToSortField),
    [visibleColumns],
  );

  const textSearchColumns = useMemo(
    () => visibleColumns.filter(isTextSearchableColumn),
    [visibleColumns],
  );

  const { parsedFilterObject, filterParseError } = useMemo(() => {
    if (!filter || filter.trim().length === 0) {
      return { parsedFilterObject: null, filterParseError: null };
    }
    try {
      parseFilterInput(filter);
      const parsed: unknown = JSON.parse(filter);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return {
          parsedFilterObject: parsed as Record<string, unknown>,
          filterParseError: null,
        };
      }
      return {
        parsedFilterObject: null,
        filterParseError: 'Filter must be a JSON object.',
      };
    } catch (err) {
      return {
        parsedFilterObject: null,
        filterParseError: err instanceof Error ? err.message : 'Invalid filter JSON.',
      };
    }
  }, [filter]);

  const filterGroupValue = useMemo(
    () => freebaseJsonToFilterGroup(parsedFilterObject),
    [parsedFilterObject],
  );

  const sortRule = useMemo<CollectionSortRule | null>(() => {
    if (!sort) return null;
    if (sort.startsWith('-')) {
      return { fieldId: sort.slice(1), direction: 'desc' };
    }
    return { fieldId: sort, direction: 'asc' };
  }, [sort]);

  const trimmedSearch = searchQuery.trim();
  const effectiveServerFilter = useMemo<Record<string, unknown> | null>(() => {
    const searchClause: Record<string, unknown> | null =
      trimmedSearch.length > 0 && textSearchColumns.length > 0
        ? textSearchColumns.length === 1
          ? { [textSearchColumns[0].name]: { _containsInsensitive: trimmedSearch } }
          : {
              _or: textSearchColumns.map((col) => ({
                [col.name]: { _containsInsensitive: trimmedSearch },
              })),
            }
        : null;

    if (parsedFilterObject && searchClause) {
      return { _and: [parsedFilterObject, searchClause] };
    }
    return parsedFilterObject ?? searchClause;
  }, [parsedFilterObject, textSearchColumns, trimmedSearch]);

  const effectiveFilterKey = useMemo(
    () => (effectiveServerFilter ? JSON.stringify(effectiveServerFilter) : null),
    [effectiveServerFilter],
  );

  const rowsQuery = useQuery<ListResponse<Record<string, unknown>>>({
    queryKey: queryKeys.tableRows(table.routePath, {
      filter: effectiveFilterKey,
      sort: sort ?? null,
      limit: PAGE_LIMIT,
      offset,
    }),
    enabled: filterParseError === null,
    queryFn: async () => {
      if (table.name === 'system_settings') {
        const settingsRow = await fetchSettings();
        return {
          data: [settingsRow as unknown as Record<string, unknown>],
          meta: { total_count: 1 },
        };
      }
      return listRecords(table.routePath, {
        filter: effectiveServerFilter,
        sort,
        limit: PAGE_LIMIT,
        offset,
        count: true,
      });
    },
  });

  const rows = useMemo(() => {
    const rawRows = rowsQuery.data?.data ?? [];
    if (trimmedSearch.length > 0 && textSearchColumns.length === 0) {
      const needle = trimmedSearch.toLowerCase();
      return rawRows.filter((row) =>
        visibleColumns.some((col) =>
          formatScalarValue(row[col.name]).toLowerCase().includes(needle),
        ),
      );
    }
    return rawRows;
  }, [rowsQuery.data?.data, textSearchColumns.length, trimmedSearch, visibleColumns]);
  const rowsErrorMessage = rowsQuery.error
    ? rowsQuery.error instanceof Error
      ? rowsQuery.error.message
      : 'Failed to load table rows.'
    : null;

  const [lastActionError, setLastActionError] = useState('');
  const [lastFilterParseError, setLastFilterParseError] = useState('');
  const [lastRowsError, setLastRowsError] = useState('');
  const [editingCell, setEditingCell] = useState<{
    rowKey: string;
    colName: string;
  } | null>(null);

  const lockedColumnSet = useMemo(
    () => new Set(table.uiConfig?.readonlyColumns ?? []),
    [table.uiConfig?.readonlyColumns],
  );

  useEffect(() => {
    setEditingCell(null);
  }, [table.name]);

  const handleToggleColumnLock = async (colName: string) => {
    if (!table.systemTableId) {
      return;
    }
    setActionError(null);
    const currentLocked = table.uiConfig?.readonlyColumns ?? [];
    const nextLocked = lockedColumnSet.has(colName)
      ? currentLocked.filter((c) => c !== colName)
      : [...currentLocked, colName];
    const nextUiConfig: TableUiConfig = { ...(table.uiConfig ?? {}) };
    if (nextLocked.length > 0) {
      nextUiConfig.readonlyColumns = nextLocked;
    } else {
      delete nextUiConfig.readonlyColumns;
    }
    try {
      await updateTableUiConfig(table.systemTableId, nextUiConfig);
      if (editingCell?.colName === colName && nextLocked.includes(colName)) {
        setEditingCell(null);
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.schema });
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to update column lock.',
      );
    }
  };

  const saveCellValue = async (rowPkId: string, colName: string, nextVal: unknown) => {
    setActionError(null);
    if (table.name === 'system_settings') {
      await updateSettings({ [colName]: nextVal });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['table-rows', table.routePath] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.settings }),
      ]);
      return;
    }
    await updateRecord(table.routePath, rowPkId, { [colName]: nextVal });
    await queryClient.invalidateQueries({ queryKey: ['table-rows', table.routePath] });
  };

  useEffect(() => {
    if (actionError) {
      setLastActionError(actionError);
    }
  }, [actionError]);

  useEffect(() => {
    if (filterParseError) {
      setLastFilterParseError(filterParseError);
    }
  }, [filterParseError]);

  useEffect(() => {
    if (rowsErrorMessage) {
      setLastRowsError(rowsErrorMessage);
    }
  }, [rowsErrorMessage]);
  const rawTotal = rowsQuery.data?.meta?.total_count;
  const totalCount =
    typeof rawTotal === 'number'
      ? rawTotal
      : typeof rawTotal === 'string'
        ? Number(rawTotal)
        : rows.length;

  useEffect(() => {
    if (!rowsQuery.isPending && totalCount > 0 && offset >= totalCount) {
      setOffset(Math.max(0, (Math.ceil(totalCount / PAGE_LIMIT) - 1) * PAGE_LIMIT));
    } else if (
      !rowsQuery.isPending &&
      !rowsQuery.isError &&
      totalCount === 0 &&
      offset > 0
    ) {
      setOffset(0);
    }
  }, [rowsQuery.isPending, rowsQuery.isError, totalCount, offset]);

  const canManageColumns =
    !table.isView && (!table.isSystem || EXTENSIBLE_SYSTEM_TABLES.has(table.name));

  const canCreateRow = !table.isView && !NO_DIRECT_INSERT_TABLES.has(table.name);

  const singlePkCol = table.primaryKey.length === 1 ? table.primaryKey[0] : undefined;

  const canUpdateRow =
    !table.isView &&
    !NO_ROW_UPDATE_TABLES.has(table.name) &&
    (singlePkCol !== undefined || table.name === 'system_settings');

  const canDeleteRow =
    !table.isView && !NO_ROW_DELETE_TABLES.has(table.name) && singlePkCol !== undefined;

  const isUserTable = !table.isSystem && !table.isView;

  const getRowKey = (row: Record<string, unknown>): string => {
    if (singlePkCol) {
      const pkVal = formatScalarValue(row[singlePkCol]);
      if (pkVal) {
        return pkVal;
      }
    }
    if (table.primaryKey.length > 0) {
      const composite = table.primaryKey
        .map((pk) => formatScalarValue(row[pk]))
        .filter(Boolean)
        .join(':');
      if (composite) {
        return composite;
      }
    }
    const idx = rows.indexOf(row);
    return `row-${offset + (idx >= 0 ? idx : 0)}`;
  };

  const handleHeaderSortClick = (colName: string) => {
    if (table.name === 'system_settings') {
      return;
    }
    setOffset(0);
    if (sort === colName) {
      setSort(`-${colName}`);
    } else if (sort === `-${colName}`) {
      setSort(undefined);
    } else {
      setSort(colName);
    }
  };

  const handleRefresh = async () => {
    setActionError(null);
    await Promise.all([
      rowsQuery.refetch(),
      queryClient.invalidateQueries({ queryKey: queryKeys.schema }),
    ]);
  };

  const handleDeleteColumnRequest = (colName: string) => {
    setActionError(null);
    setPendingFieldDelete(colName);
  };

  const handleConfirmDeleteColumn = async () => {
    if (!pendingFieldDelete) {
      return;
    }
    setActionError(null);
    try {
      await deleteField(table.name, pendingFieldDelete, {
        confirmDelete: true,
      });
      setPendingFieldDelete(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.schema }),
        queryClient.invalidateQueries({ queryKey: ['table-rows', table.routePath] }),
      ]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not delete column.');
      throw err;
    }
  };

  const handleConfirmBulkDelete = async () => {
    if (!singlePkCol || selectedIds.size === 0) {
      return;
    }
    setActionError(null);
    const ids = Array.from(selectedIds);
    try {
      if (ids.length === 1 && ids[0]) {
        await deleteRecord(table.routePath, ids[0]);
      } else {
        await deleteRecordsByFilter(table.routePath, {
          [singlePkCol]: { _in: ids },
        });
      }
      setSelectedIds(new Set());
      await queryClient.invalidateQueries({
        queryKey: ['table-rows', table.routePath],
      });
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to delete selected rows.',
      );
      throw err;
    }
  };

  const handleFilterByCell = (columnName: string, cellValue: unknown) => {
    if (cellValue !== null && typeof cellValue === 'object') {
      return;
    }
    const clause: Record<string, unknown> = {
      [columnName]:
        cellValue === null || cellValue === undefined
          ? { _isNull: true }
          : { _equals: cellValue },
    };
    onChangeFilter(JSON.stringify(clause));
  };

  const tableColumns: DataColumn[] = visibleColumns.map<DataColumn>((col) => {
    const fk = table.foreignKeys.find(
      (f) => f.columns.length === 1 && f.columns[0] === col.name,
    );
    const canEditThisCol = canManageColumns && !col.isPrimaryKey && !col.isSystem;
    const isLocked = lockedColumnSet.has(col.name);
    const canToggleLock = Boolean(
      table.systemTableId && !col.isPrimaryKey && canUpdateRow,
    );

    return {
      key: col.name,
      label: col.name,
      minWidth: '170px',
      maxWidth: '280px',
      sortable: true,
      badge: col.isPrimaryKey ? 'PK' : fk ? 'FK' : undefined,
      meta: compactTypeLabel(col),
      locked: isLocked,
      headerMenu:
        canEditThisCol || canToggleLock
          ? () => (
              <>
                {canToggleLock ? (
                  <DropdownItem onClick={() => void handleToggleColumnLock(col.name)}>
                    <Icon name={isLocked ? 'unlock' : 'lock'} size={14} />
                    <span>
                      {isLocked ? 'Unlock column in Studio' : 'Lock column in Studio'}
                    </span>
                  </DropdownItem>
                ) : null}
                {canEditThisCol ? (
                  <>
                    <DropdownItem
                      onClick={() =>
                        setColumnModalState({
                          mode: 'edit',
                          column: col,
                        })
                      }
                    >
                      <Icon name="edit-2" size={14} />
                      <span>Edit column</span>
                    </DropdownItem>
                    <DropdownItem
                      danger
                      onClick={() => handleDeleteColumnRequest(col.name)}
                    >
                      <Icon name="trash-2" size={14} />
                      <span>Delete column</span>
                    </DropdownItem>
                  </>
                ) : null}
              </>
            )
          : undefined,
      render: (row) => {
        const cellVal = row[col.name];
        const rowPkId = singlePkCol ? formatScalarValue(row[singlePkCol]) : '';
        const rowKey = getRowKey(row);
        const cellWritable =
          canUpdateRow &&
          !isLocked &&
          isColumnWritableInForm(table, col, 'edit') &&
          (Boolean(rowPkId) || table.name === 'system_settings');
        const isEditingThisCell =
          cellWritable &&
          editingCell !== null &&
          editingCell.rowKey === rowKey &&
          editingCell.colName === col.name;

        return (
          <div
            className={
              cellWritable && !isEditingThisCell ? styles.cellValueEditable : undefined
            }
            title={
              isLocked
                ? 'Column is locked in Studio'
                : cellWritable && !isEditingThisCell
                  ? 'Click to edit'
                  : undefined
            }
            onClick={() => {
              if (cellWritable && !isEditingThisCell) {
                setEditingCell({ rowKey, colName: col.name });
              }
            }}
          >
            {isEditingThisCell ? (
              <InlineCellEditor
                column={col}
                value={cellVal}
                onSave={(nextVal) => saveCellValue(rowPkId, col.name, nextVal)}
                onCancel={() => setEditingCell(null)}
                onError={(message) => setActionError(message)}
              />
            ) : (
              <DataCellValue value={cellVal} column={col} foreignKey={fk} />
            )}
          </div>
        );
      },
      cellMenu: (row) => {
        const cellVal = row[col.name];
        const rowPkId = singlePkCol ? formatScalarValue(row[singlePkCol]) : '';
        const rowKey = getRowKey(row);
        const cellWritable =
          canUpdateRow &&
          !isLocked &&
          isColumnWritableInForm(table, col, 'edit') &&
          (Boolean(rowPkId) || table.name === 'system_settings');
        const isEditingThisCell =
          cellWritable &&
          editingCell !== null &&
          editingCell.rowKey === rowKey &&
          editingCell.colName === col.name;

        if (isEditingThisCell) {
          return null;
        }

        return (
          <DataCellMenu
            column={col}
            value={cellVal}
            row={row}
            foreignKey={fk}
            canEditCell={cellWritable}
            canEditRow={
              canUpdateRow && (Boolean(rowPkId) || table.name === 'system_settings')
            }
            canDeleteRow={canDeleteRow && Boolean(rowPkId)}
            onStartInlineEdit={() => setEditingCell({ rowKey, colName: col.name })}
            onFilterByCell={handleFilterByCell}
            onNavigateForeignKey={
              fk
                ? (refTable, refCol, fkVal) => {
                    onNavigateTable(
                      refTable,
                      JSON.stringify({
                        [refCol]: { _equals: fkVal },
                      }),
                    );
                  }
                : undefined
            }
            onEditRow={() => onOpenEditRow(row)}
            onDeleteRow={async () => {
              await deleteRecord(table.routePath, rowPkId);
              setSelectedIds((prev) => {
                if (!prev.has(rowPkId)) {
                  return prev;
                }
                const next = new Set(prev);
                next.delete(rowPkId);
                return next;
              });
              await queryClient.invalidateQueries({
                queryKey: ['table-rows', table.routePath],
              });
            }}
          />
        );
      },
    };
  });

  const headerBadges =
    table.isView || table.isSystem ? (
      <>
        {table.isView ? (
          <Chip label="View · read-only" tone="neutral" outlined small />
        ) : null}
        {table.isSystem ? <Chip label="System" tone="neutral" outlined small /> : null}
      </>
    ) : undefined;

  const selectedRow =
    selectedIds.size === 1
      ? rows.find((row) => selectedIds.has(getRowKey(row)))
      : undefined;

  const canOpenSelectedRow = selectedRow !== undefined;
  const canDeleteSelected = canDeleteRow && selectedIds.size > 0;

  const headerActions = (
    <>
      <Tooltip
        side="bottom"
        content={canOpenSelectedRow ? 'Edit selected row' : 'Select 1 row to edit'}
      >
        <IconButton
          icon="panel-right"
          size="sm"
          variant="ghost"
          label="Edit selected row"
          disabled={!canOpenSelectedRow}
          onClick={() => {
            if (selectedRow) {
              onOpenEditRow(selectedRow);
            }
          }}
        />
      </Tooltip>

      <Tooltip
        side="bottom"
        content={
          !canDeleteRow
            ? 'Rows cannot be deleted in this table'
            : selectedIds.size === 0
              ? 'Select rows to delete'
              : `Delete ${selectedIds.size} selected ${selectedIds.size === 1 ? 'row' : 'rows'}`
        }
      >
        <IconButton
          icon="trash-2"
          size="sm"
          variant={canDeleteSelected ? 'danger' : 'ghost'}
          label="Delete selected rows"
          disabled={!canDeleteSelected}
          onClick={() => setBulkDeleteOpen(true)}
        />
      </Tooltip>

      <Tooltip
        side="bottom"
        content={
          canManageColumns
            ? 'Add column'
            : table.isView
              ? 'Views are read-only'
              : 'Columns cannot be added to this system table'
        }
      >
        <IconButton
          icon="columns-3"
          size="sm"
          variant="ghost"
          label="Add column"
          disabled={!canManageColumns}
          onClick={() => setColumnModalState({ mode: 'create' })}
        />
      </Tooltip>

      <Tooltip
        side="bottom"
        content={
          canCreateRow
            ? 'Add row'
            : table.isView
              ? 'Views are read-only'
              : 'Rows cannot be inserted directly into this system table'
        }
      >
        <IconButton
          icon="plus"
          size="sm"
          variant="default"
          label="Add row"
          disabled={!canCreateRow}
          onClick={onOpenCreateRow}
        />
      </Tooltip>

      <Popover
        open={tableMenuOpen}
        onOpenChange={setTableMenuOpen}
        align="end"
        minWidth={160}
        role="menu"
        panelClassName={styles.menuPanel}
        trigger={
          <Tooltip side="bottom" content="Table actions">
            <IconButton
              icon="more-vertical"
              size="sm"
              variant="ghost"
              label="Table actions"
              onClick={() => setTableMenuOpen((open) => !open)}
            />
          </Tooltip>
        }
      >
        <div className={styles.menuItems} onClick={() => setTableMenuOpen(false)}>
          <DropdownItem onClick={() => void handleRefresh()}>
            <Icon name="rotate-cw" size={14} />
            <span>Refresh rows</span>
          </DropdownItem>
          {isUserTable && onRequestRenameTable ? (
            <DropdownItem onClick={() => onRequestRenameTable(table.name)}>
              <Icon name="edit-2" size={14} />
              <span>Rename table</span>
            </DropdownItem>
          ) : null}
          {isUserTable && onRequestDeleteTable ? (
            <DropdownItem danger onClick={() => onRequestDeleteTable(table.name)}>
              <Icon name="trash-2" size={14} />
              <span>Delete table</span>
            </DropdownItem>
          ) : null}
        </div>
      </Popover>
    </>
  );

  const hasNotices = Boolean(actionError || filterParseError || rowsErrorMessage);

  const workspaceNotices = hasNotices ? (
    <>
      <Reveal open={Boolean(actionError)}>
        <AlertBanner variant="warning" onDismiss={() => setActionError(null)}>
          {actionError ?? lastActionError}
        </AlertBanner>
      </Reveal>

      <Reveal open={Boolean(filterParseError)}>
        <AlertBanner
          variant="warning"
          action={{
            label: 'Clear invalid filter',
            onClick: () => onChangeFilter(undefined),
          }}
        >
          Invalid filter in URL: {filterParseError ?? lastFilterParseError}
        </AlertBanner>
      </Reveal>

      <Reveal open={Boolean(rowsErrorMessage)}>
        <AlertBanner
          variant="warning"
          action={{
            label: 'Retry',
            onClick: () => {
              void rowsQuery.refetch();
            },
          }}
        >
          {rowsErrorMessage ?? lastRowsError}
        </AlertBanner>
      </Reveal>
    </>
  ) : undefined;

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_LIMIT));
  const currentPage = Math.min(totalPages, Math.floor(offset / PAGE_LIMIT) + 1);
  const rangeStart = totalCount === 0 ? 0 : offset + 1;
  const rangeEnd = Math.min(totalCount, offset + PAGE_LIMIT);
  const hasActiveFilterOrSearch = Boolean(filter || trimmedSearch.length > 0);

  return (
    <>
      <ModuleWorkspace
        title={table.name}
        badges={headerBadges}
        count={`${totalCount} ${totalCount === 1 ? 'row' : 'rows'}`}
        actions={headerActions}
        toolbar={
          table.name !== 'system_settings' ? (
            <div className={styles.toolbarControls}>
              <CollectionControls
                compact
                search={{
                  value: searchQuery,
                  onChange: (next) => {
                    setOffset(0);
                    setSearchQuery(next);
                  },
                  placeholder: `Search ${table.name}…`,
                  label: `Search ${table.name}`,
                }}
                filter={{
                  value: filterGroupValue,
                  fields: filterFields,
                  onChange: (nextGroup) => {
                    setOffset(0);
                    const fbFilter = nextGroup
                      ? filterNodeToFreebase(nextGroup, columnMap)
                      : null;
                    onChangeFilter(fbFilter ? JSON.stringify(fbFilter) : undefined);
                  },
                }}
                sort={{
                  value: sortRule,
                  fields: sortFields,
                  onChange: (nextSort) => {
                    setOffset(0);
                    setSort(
                      nextSort
                        ? nextSort.direction === 'desc'
                          ? `-${nextSort.fieldId}`
                          : nextSort.fieldId
                        : undefined,
                    );
                  },
                }}
              />
            </div>
          ) : undefined
        }
        toolbarEnd={
          table.name !== 'system_settings' ? (
            <div className={styles.paginationGroup}>
              <span className={styles.paginationSummary}>
                {totalCount === 0
                  ? '0 rows'
                  : `${rangeStart}–${rangeEnd} of ${totalCount}`}
              </span>
              {totalPages > 1 ? (
                <Pagination
                  currentPage={currentPage}
                  totalPages={totalPages}
                  onChange={(nextPage) => setOffset((nextPage - 1) * PAGE_LIMIT)}
                />
              ) : null}
            </div>
          ) : undefined
        }
        notices={workspaceNotices}
        layout="bleed"
      >
        {rowsQuery.isLoading ? (
          <div className={styles.centerState}>
            <Spinner size={24} label="Loading rows" />
          </div>
        ) : visibleColumns.length === 0 ? (
          <div className={styles.centerState}>
            <p className={styles.emptyTitle}>No columns to display</p>
          </div>
        ) : (
          <DataTable
            selectable
            selectedKeys={selectedIds}
            onSelectChange={setSelectedIds}
            onRowDoubleClick={onOpenEditRow}
            sortColumn={sortRule?.fieldId}
            sortDirection={sortRule?.direction}
            onSort={handleHeaderSortClick}
            columns={tableColumns}
            rows={rows}
            rowKey={getRowKey}
            emptyState={
              <div className={styles.emptyState}>
                <p className={styles.emptyTitle}>
                  {hasActiveFilterOrSearch ? 'No matching rows' : 'No rows yet'}
                </p>
                <p className={styles.emptyDesc}>
                  {hasActiveFilterOrSearch
                    ? 'No rows matched your search or filter criteria.'
                    : canCreateRow
                      ? 'Click "+ Row" to insert the first row.'
                      : 'This table currently has zero rows.'}
                </p>
                {hasActiveFilterOrSearch ? (
                  <Button
                    kind="info"
                    outlined
                    small
                    onClick={() => {
                      setSearchQuery('');
                      onChangeFilter(undefined);
                    }}
                  >
                    Clear search &amp; filter
                  </Button>
                ) : null}
              </div>
            }
          />
        )}
      </ModuleWorkspace>

      {columnModalState ? (
        <DataColumnModal
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              setColumnModalState(null);
            }
          }}
          table={table}
          allTables={allTables}
          mode={columnModalState.mode}
          column={columnModalState.mode === 'edit' ? columnModalState.column : undefined}
        />
      ) : null}

      {pendingFieldDelete !== null ? (
        <ConfirmDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              setPendingFieldDelete(null);
            }
          }}
          title={`Delete column "${pendingFieldDelete}"?`}
          description={`Dropping column "${pendingFieldDelete}" from "${table.name}" will permanently remove it and all of its values.`}
          confirmLabel="Delete column"
          variant="destructive"
          onConfirm={handleConfirmDeleteColumn}
        />
      ) : null}

      {bulkDeleteOpen ? (
        <ConfirmDialog
          open
          onOpenChange={setBulkDeleteOpen}
          title={`Delete ${selectedIds.size} selected ${selectedIds.size === 1 ? 'row' : 'rows'}?`}
          description={`This will permanently delete ${selectedIds.size} ${selectedIds.size === 1 ? 'record' : 'records'} from "${table.name}".`}
          confirmLabel={`Delete ${selectedIds.size} ${selectedIds.size === 1 ? 'row' : 'rows'}`}
          variant="destructive"
          onConfirm={handleConfirmBulkDelete}
        />
      ) : null}
    </>
  );
}
