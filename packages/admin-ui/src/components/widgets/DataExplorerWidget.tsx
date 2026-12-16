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
import { DropZone } from '@ds/components/primitives/DropZone';
import { DropdownItem } from '@ds/components/primitives/DropdownMenu';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Popover } from '@ds/components/primitives/Popover';
import { Reveal } from '@ds/components/primitives/Reveal';
import { Spinner } from '@ds/components/primitives/Spinner';
import { Text } from '@ds/components/primitives/Text';
import { Tooltip } from '@ds/components/primitives/Tooltip';
import { ModuleWorkspace } from '@ds/components/widgets/ModuleWorkspace';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type DragEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchFileContentBlob, uploadFile } from '../../api/files';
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
  SystemFileRecord,
  SystemUserRecord,
  TableUiConfig,
} from '../../api/types';
import { useAuthStore } from '../../state/auth-store';
import { useNotificationsStore } from '../../state/notifications-store';
import { DataCellValue, formatScalarValue } from '../displays/DataCellValue';
import { FileThumbnail } from '../displays/FileQuickPreview';
import { UserAvatar } from '../displays/UserAvatar';
import { DataCellMenu } from '../inputs/DataCellMenu';
import { InlineCellEditor } from '../inputs/InlineCellEditor';
import { SchemaRelationshipModal } from '../inputs/SchemaRelationshipModal';
import { ErdTableEditorModal } from './ErdTableEditorModal';
import { isColumnWritableInForm, isHiddenColumn } from './DataRowFormDrawer';
import styles from './DataExplorerWidget.module.css';

export interface DataExplorerPickMode {
  selectedValue: string | null;
  targetColumn: string;
  onPick: (value: string, row: Record<string, unknown>) => void;
}

export interface DataExplorerWidgetProps {
  table: ManagedTableMetadata;
  allTables: ManagedTableMetadata[];
  filter?: string;
  onChangeFilter: (nextFilter: string | undefined) => void;
  onNavigateTable: (targetTable: string, targetFilter?: string) => void;
  onOpenCreateRow: () => void;
  onOpenEditRow: (row: Record<string, unknown>) => void;
  onOpenPreviewFile?: (file: SystemFileRecord) => void;
  onCloseRowInspector?: () => void;
  onRequestRenameTable?: (tableName: string) => void;
  onRequestDeleteTable?: (tableName: string) => void;
  pickMode?: DataExplorerPickMode;
}

const PAGE_LIMIT = 50;

const EXTENSIBLE_SYSTEM_TABLES = new Set([
  'system_users',
  'system_files',
  'system_roles',
]);

const NO_DIRECT_INSERT_TABLES = new Set([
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
  onOpenPreviewFile,
  onCloseRowInspector,
  onRequestRenameTable,
  onRequestDeleteTable,
  pickMode,
}: DataExplorerWidgetProps) {
  const isPickMode = Boolean(pickMode);
  const queryClient = useQueryClient();
  const signedInUserId = useAuthStore((s) => s.user?.id);
  const dragDepthRef = useRef(0);

  const isFilesTable = table.name === 'system_files';
  const isUsersTable = table.name === 'system_users';

  const [searchQuery, setSearchQuery] = useState('');
  const [sort, setSort] = useState<string | undefined>(undefined);
  const [offset, setOffset] = useState(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [actionError, setActionError] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  const [columnModalState, setColumnModalState] = useState<
    { mode: 'create' } | { mode: 'edit'; column: ManagedColumnMetadata } | null
  >(null);
  const [relationshipModalOpen, setRelationshipModalOpen] = useState(false);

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
    setRelationshipModalOpen(false);
    setPendingFieldDelete(null);
    setBulkDeleteOpen(false);
    setTableMenuOpen(false);
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
  }, [table.name]);

  const uploadMutation = useMutation({
    mutationFn: async (incomingFiles: File[]) => {
      const uploaded: SystemFileRecord[] = [];
      for (const item of incomingFiles) {
        uploaded.push(await uploadFile({ file: item }));
      }
      return uploaded;
    },
    onSuccess: async (uploaded) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['table-rows', table.routePath] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.files() }),
      ]);
      const latest = uploaded.at(-1);
      if (latest) {
        if (pickMode) {
          const pickedVal = formatScalarValue(latest[pickMode.targetColumn]);
          if (pickedVal) {
            pickMode.onPick(pickedVal, latest);
          }
        } else {
          onOpenEditRow(latest);
        }
      }
      useNotificationsStore.getState().pushNotification({
        id: 'files-upload',
        variant: 'info',
        message:
          uploaded.length === 1 && latest
            ? `Uploaded ${latest.original_filename}.`
            : `Uploaded ${uploaded.length} files.`,
      });
    },
    onError: (err: unknown) => {
      useNotificationsStore.getState().pushNotification({
        id: 'files-upload',
        variant: 'warning',
        message:
          err instanceof Error ? `Upload failed: ${err.message}` : 'File upload failed.',
      });
    },
  });

  const handleDownloadFile = useCallback(async (file: SystemFileRecord) => {
    try {
      const blob = await fetchFileContentBlob(file.id, true);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.original_filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err: unknown) {
      useNotificationsStore.getState().pushNotification({
        id: 'file-download-error',
        variant: 'warning',
        message:
          err instanceof Error ? `Download failed: ${err.message}` : 'Download failed.',
      });
    }
  }, []);

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!isFilesTable || !e.dataTransfer.types.includes('Files')) {
      return;
    }
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!isFilesTable || !e.dataTransfer.types.includes('Files')) {
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!isFilesTable || !e.dataTransfer.types.includes('Files')) {
      return;
    }
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!isFilesTable) {
      return;
    }
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length > 0 && !uploadMutation.isPending) {
      uploadMutation.mutate(dropped);
    }
  };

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
    !isPickMode &&
    !table.isView &&
    (!table.isSystem || EXTENSIBLE_SYSTEM_TABLES.has(table.name));

  const canCreateRow =
    !isPickMode && !table.isView && !NO_DIRECT_INSERT_TABLES.has(table.name);

  const singlePkCol = table.primaryKey.length === 1 ? table.primaryKey[0] : undefined;

  const canUpdateRow =
    !isPickMode &&
    !table.isView &&
    !NO_ROW_UPDATE_TABLES.has(table.name) &&
    (singlePkCol !== undefined || table.name === 'system_settings');

  const canDeleteRow =
    !isPickMode &&
    !table.isView &&
    !NO_ROW_DELETE_TABLES.has(table.name) &&
    singlePkCol !== undefined;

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

  const deletableSelectedIds = useMemo(() => {
    const ids = Array.from(selectedIds);
    if (isUsersTable && signedInUserId) {
      return ids.filter((id) => id !== signedInUserId);
    }
    return ids;
  }, [isUsersTable, selectedIds, signedInUserId]);

  const invalidateAfterMutation = async () => {
    const invalidations: Promise<void>[] = [
      queryClient.invalidateQueries({
        queryKey: ['table-rows', table.routePath],
      }),
    ];
    if (isUsersTable) {
      invalidations.push(queryClient.invalidateQueries({ queryKey: queryKeys.users() }));
    }
    if (isFilesTable) {
      invalidations.push(queryClient.invalidateQueries({ queryKey: queryKeys.files() }));
    }
    await Promise.all(invalidations);
  };

  const handleConfirmBulkDelete = async () => {
    if (!singlePkCol || deletableSelectedIds.length === 0) {
      return;
    }
    setActionError(null);
    const ids = deletableSelectedIds;
    try {
      if (ids.length === 1 && ids[0]) {
        await deleteRecord(table.routePath, ids[0]);
      } else {
        await deleteRecordsByFilter(table.routePath, {
          [singlePkCol]: { _in: ids },
        });
      }
      setSelectedIds(new Set());
      await invalidateAfterMutation();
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

  const leadingColumns: DataColumn[] = isFilesTable
    ? [
        {
          key: '__preview',
          label: 'Preview',
          width: '56px',
          render: (row) => (
            <FileThumbnail
              file={row as unknown as SystemFileRecord}
              size="sm"
              fit="cover"
            />
          ),
        },
      ]
    : isUsersTable
      ? [
          {
            key: '__avatar',
            label: 'Avatar',
            width: '56px',
            render: (row) => (
              <UserAvatar user={row as unknown as SystemUserRecord} size="sm" />
            ),
          },
        ]
      : [];

  const tableColumns: DataColumn[] = [
    ...leadingColumns,
    ...visibleColumns.map<DataColumn>((col) => {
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
          const isSelfProtectedField =
            isUsersTable &&
            rowPkId === signedInUserId &&
            (col.name === 'is_admin' || col.name === 'status');
          const cellWritable =
            canUpdateRow &&
            !isLocked &&
            !isSelfProtectedField &&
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
        cellMenu: isPickMode
          ? undefined
          : (row) => {
          const cellVal = row[col.name];
          const rowPkId = singlePkCol ? formatScalarValue(row[singlePkCol]) : '';
          const rowKey = getRowKey(row);
          const isSelfProtectedField =
            isUsersTable &&
            rowPkId === signedInUserId &&
            (col.name === 'is_admin' || col.name === 'status');
          const cellWritable =
            canUpdateRow &&
            !isLocked &&
            !isSelfProtectedField &&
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
              canDeleteRow={
                canDeleteRow &&
                Boolean(rowPkId) &&
                !(isUsersTable && rowPkId === signedInUserId)
              }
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
                await invalidateAfterMutation();
              }}
            />
          );
        },
      };
    }),
  ];

  const headerBadges =
    table.isView || table.isSystem ? (
      <>
        {table.isView ? (
          <Chip label="View · read-only" tone="neutral" outlined small />
        ) : null}
        {table.isSystem ? <Chip label="System" tone="neutral" outlined small /> : null}
      </>
    ) : undefined;

  const selectedRows = rows.filter((row) => selectedIds.has(getRowKey(row)));
  const singleSelectedRow = selectedRows.length === 1 ? selectedRows[0] : undefined;

  const handleBulkDownload = async () => {
    for (const row of selectedRows) {
      await handleDownloadFile(row as unknown as SystemFileRecord);
    }
  };

  const canDeleteSelected = canDeleteRow && deletableSelectedIds.length > 0;
  const createRowTooltip = isFilesTable
    ? 'Upload file'
    : isUsersTable
      ? 'New user or AI agent'
      : 'Add row';

  const handlePickModeUpload = () => {
    if (!isFilesTable || uploadMutation.isPending) {
      return;
    }
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.onchange = () => {
      const picked = picker.files?.item(0);
      if (picked) {
        uploadMutation.mutate([picked]);
      }
    };
    picker.click();
  };

  const pickSelectedKeys = useMemo(() => {
    if (!pickMode?.selectedValue) {
      return new Set<string>();
    }
    const matched = rows.find(
      (row) => formatScalarValue(row[pickMode.targetColumn]) === pickMode.selectedValue,
    );
    return matched ? new Set<string>([getRowKey(matched)]) : new Set<string>();
  }, [pickMode?.selectedValue, pickMode?.targetColumn, rows]);

  const headerActions = isPickMode ? (
    <>
      {isFilesTable ? (
        <Tooltip side="bottom" content="Upload new file">
          <IconButton
            icon={uploadMutation.isPending ? 'loader' : 'upload'}
            size="sm"
            variant="default"
            label="Upload new file"
            disabled={uploadMutation.isPending}
            onClick={handlePickModeUpload}
          />
        </Tooltip>
      ) : null}

      <Tooltip side="bottom" content="Refresh rows">
        <IconButton
          icon="rotate-cw"
          size="sm"
          variant="ghost"
          label="Refresh rows"
          onClick={() => void handleRefresh()}
        />
      </Tooltip>
    </>
  ) : (
    <>
      {isFilesTable ? (
        <>
          <Tooltip
            side="bottom"
            content={singleSelectedRow ? 'Preview file' : 'Select a file to preview'}
          >
            <IconButton
              icon="eye"
              size="sm"
              variant="ghost"
              label={singleSelectedRow ? 'Preview file' : 'Select a file to preview'}
              disabled={!singleSelectedRow}
              onClick={() => {
                if (singleSelectedRow) {
                  onOpenPreviewFile?.(singleSelectedRow as unknown as SystemFileRecord);
                }
              }}
            />
          </Tooltip>

          <Tooltip
            side="bottom"
            content={
              selectedRows.length > 0
                ? `Download ${selectedRows.length} selected ${selectedRows.length === 1 ? 'file' : 'files'}`
                : 'Select files to download'
            }
          >
            <IconButton
              icon="download"
              size="sm"
              variant="ghost"
              label={
                selectedRows.length > 0
                  ? `Download ${selectedRows.length} selected ${selectedRows.length === 1 ? 'file' : 'files'}`
                  : 'Select files to download'
              }
              disabled={selectedRows.length === 0}
              onClick={() => {
                void handleBulkDownload();
              }}
            />
          </Tooltip>
        </>
      ) : null}

      <Tooltip
        side="bottom"
        content={
          !canDeleteRow
            ? 'Rows cannot be deleted in this table'
            : isUsersTable && selectedIds.size > 0 && deletableSelectedIds.length === 0
              ? 'Cannot delete your own active admin session'
              : deletableSelectedIds.length === 0
                ? 'Select rows to delete'
                : `Delete ${deletableSelectedIds.length} selected ${deletableSelectedIds.length === 1 ? 'row' : 'rows'}`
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
            ? 'Edit table'
            : table.isView
              ? 'Views are read-only'
              : 'This system table cannot be edited'
        }
      >
        <IconButton
          icon="columns-3"
          size="sm"
          variant="ghost"
          label="Edit table"
          disabled={!canManageColumns}
          onClick={() => setColumnModalState({ mode: 'create' })}
        />
      </Tooltip>

      <Tooltip
        side="bottom"
        content={
          canManageColumns
            ? 'Link tables'
            : table.isView
              ? 'Views cannot be linked'
              : 'This system table cannot be linked'
        }
      >
        <IconButton
          icon="link-2"
          size="sm"
          variant="ghost"
          label="Link tables"
          disabled={!canManageColumns}
          onClick={() => setRelationshipModalOpen(true)}
        />
      </Tooltip>

      <Tooltip
        side="bottom"
        content={
          canCreateRow
            ? createRowTooltip
            : table.isView
              ? 'Views are read-only'
              : 'Rows cannot be inserted directly into this system table'
        }
      >
        <IconButton
          icon="plus"
          size="sm"
          variant="default"
          label={createRowTooltip}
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
    <div
      className={styles.workspace}
      onDragEnter={isFilesTable ? handleDragEnter : undefined}
      onDragOver={isFilesTable ? handleDragOver : undefined}
      onDragLeave={isFilesTable ? handleDragLeave : undefined}
      onDrop={isFilesTable ? handleDrop : undefined}
    >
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
            selectable={!isPickMode}
            selectedKeys={isPickMode ? pickSelectedKeys : selectedIds}
            onRowClick={
              pickMode
                ? (row) => {
                    const pickedVal = formatScalarValue(row[pickMode.targetColumn]);
                    if (pickedVal) {
                      pickMode.onPick(pickedVal, row);
                    }
                  }
                : undefined
            }
            onSelectChange={
              isPickMode
                ? undefined
                : (nextSelected) => {
                    setSelectedIds(nextSelected);
                    if (nextSelected.size === 1) {
                      const matched = rows.find((row) =>
                        nextSelected.has(getRowKey(row)),
                      );
                      if (matched) {
                        onOpenEditRow(matched);
                      }
                    } else {
                      onCloseRowInspector?.();
                    }
                  }
            }
            onRowDoubleClick={
              isPickMode
                ? undefined
                : isFilesTable && onOpenPreviewFile
                  ? (row) => onOpenPreviewFile(row as unknown as SystemFileRecord)
                  : onOpenEditRow
            }
            sortColumn={sortRule?.fieldId}
            sortDirection={sortRule?.direction}
            onSort={handleHeaderSortClick}
            columns={tableColumns}
            rows={rows}
            rowKey={getRowKey}
            emptyState={
              isFilesTable && !hasActiveFilterOrSearch ? (
                <div className={styles.emptyDropWrap}>
                  <DropZone
                    multiple
                    disabled={uploadMutation.isPending}
                    label={
                      uploadMutation.isPending
                        ? 'Adding to storage…'
                        : 'Drop files here or click to add'
                    }
                    hint="Images, audio, video, PDFs, or any document"
                    onFiles={(selected) => uploadMutation.mutate(selected)}
                  />
                </div>
              ) : (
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
              )
            }
          />
        )}
      </ModuleWorkspace>

      {isFilesTable && isDraggingFiles ? (
        <div className={styles.dragOverlay} aria-live="polite">
          <div className={styles.dragOverlayCard}>
            <span className={styles.dragOverlayIcon} aria-hidden>
              <Icon name="upload-cloud" size={28} />
            </span>
            <Text preset="heading-lg">Drop files to add</Text>
            <Text preset="body-sm" color="muted">
              Release to add to Freebase storage
            </Text>
          </div>
        </div>
      ) : null}

      {columnModalState ? (
        <ErdTableEditorModal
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

      <SchemaRelationshipModal
        open={relationshipModalOpen}
        onOpenChange={setRelationshipModalOpen}
        tables={allTables}
        defaultSourceTable={table.name}
        onCreated={async () => {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: queryKeys.schema }),
            queryClient.invalidateQueries({ queryKey: ['table-rows', table.routePath] }),
          ]);
        }}
      />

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
          title={`Delete ${deletableSelectedIds.length} selected ${deletableSelectedIds.length === 1 ? 'row' : 'rows'}?`}
          description={
            selectedIds.size > deletableSelectedIds.length
              ? `Your own active admin session will be skipped. This will permanently delete ${deletableSelectedIds.length} ${deletableSelectedIds.length === 1 ? 'record' : 'records'} from "${table.name}".`
              : `This will permanently delete ${deletableSelectedIds.length} ${deletableSelectedIds.length === 1 ? 'record' : 'records'} from "${table.name}".`
          }
          confirmLabel={`Delete ${deletableSelectedIds.length} ${deletableSelectedIds.length === 1 ? 'row' : 'rows'}`}
          variant="destructive"
          onConfirm={handleConfirmBulkDelete}
        />
      ) : null}
    </div>
  );
}
