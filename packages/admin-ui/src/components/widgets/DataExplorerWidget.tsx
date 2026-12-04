import { parseFilterInput } from '@freebase-fun/filters';
import { AlertBanner } from '@ds/components/primitives/AlertBanner';
import { Button } from '@ds/components/primitives/Button';
import { Checkbox } from '@ds/components/primitives/Checkbox';
import { Chip } from '@ds/components/primitives/Chip';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { DropdownItem, DropdownMenu } from '@ds/components/primitives/DropdownMenu';
import { Icon } from '@ds/components/primitives/Icon';
import { Reveal } from '@ds/components/primitives/Reveal';
import { Spinner } from '@ds/components/primitives/Spinner';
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
import { fetchSettings, updateSettings } from '../../api/settings';
import type {
  ListResponse,
  ManagedColumnMetadata,
  ManagedTableMetadata,
} from '../../api/types';
import { DataCellValue, formatScalarValue } from '../displays/DataCellValue';
import { DataCellMenu } from '../inputs/DataCellMenu';
import { DataColumnModal } from '../inputs/DataColumnModal';
import { DataFilterBar } from '../inputs/DataFilterBar';
import { isColumnWritableInForm, isHiddenColumn } from '../inputs/DataRowFormDrawer';
import styles from './DataExplorerWidget.module.css';

export interface DataExplorerWidgetProps {
  table: ManagedTableMetadata;
  allTables: ManagedTableMetadata[];
  filter?: string;
  onChangeFilter: (nextFilter: string | undefined) => void;
  onNavigateTable: (targetTable: string, targetFilter?: string) => void;
  onOpenCreateRow: () => void;
  onOpenEditRow: (row: Record<string, unknown>) => void;
  onRequestRenameTable: (tableName: string) => void;
  onRequestDeleteTable: (tableName: string) => void;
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

  const [sort, setSort] = useState<string | undefined>(undefined);
  const [offset, setOffset] = useState(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [actionError, setActionError] = useState<string | null>(null);

  const [columnModalState, setColumnModalState] = useState<
    { mode: 'create' } | { mode: 'edit'; column: ManagedColumnMetadata } | null
  >(null);

  const [pendingFieldDelete, setPendingFieldDelete] = useState<string | null>(null);

  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);

  useEffect(() => {
    setSort(undefined);
    setOffset(0);
    setSelectedIds(new Set());
    setActionError(null);
    setColumnModalState(null);
    setPendingFieldDelete(null);
    setBulkDeleteOpen(false);
  }, [table.name]);

  useEffect(() => {
    setOffset(0);
    setSelectedIds(new Set());
  }, [filter]);

  const visibleColumns = useMemo(
    () => table.columns.filter((col) => !isHiddenColumn(table.name, col.name)),
    [table.columns, table.name],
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

  const rowsQuery = useQuery<ListResponse<Record<string, unknown>>>({
    queryKey: queryKeys.tableRows(table.routePath, {
      filter: filter ?? null,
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
        filter: parsedFilterObject,
        sort,
        limit: PAGE_LIMIT,
        offset,
        count: true,
      });
    },
  });

  const rows = rowsQuery.data?.data ?? [];
  const rowsErrorMessage = rowsQuery.error
    ? rowsQuery.error instanceof Error
      ? rowsQuery.error.message
      : 'Failed to load table rows.'
    : null;

  const [lastActionError, setLastActionError] = useState('');
  const [lastFilterParseError, setLastFilterParseError] = useState('');
  const [lastRowsError, setLastRowsError] = useState('');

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

  const pageRowIds = useMemo(() => {
    if (!singlePkCol || !canDeleteRow) {
      return [];
    }
    const ids: string[] = [];
    for (const row of rows) {
      const idStr = formatScalarValue(row[singlePkCol]);
      if (idStr) {
        ids.push(idStr);
      }
    }
    return ids;
  }, [rows, singlePkCol, canDeleteRow]);

  const allOnPageSelected =
    pageRowIds.length > 0 && pageRowIds.every((id) => selectedIds.has(id));
  const someOnPageSelected = pageRowIds.some((id) => selectedIds.has(id));

  const handleToggleSelectAll = (checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) {
        for (const id of pageRowIds) {
          next.add(id);
        }
      } else {
        for (const id of pageRowIds) {
          next.delete(id);
        }
      }
      return next;
    });
  };

  const handleToggleRowSelect = (rowId: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) {
        next.add(rowId);
      } else {
        next.delete(rowId);
      }
      return next;
    });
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

  return (
    <div className={styles.root}>
      <header className={styles.header}>
        <div className={styles.titleArea}>
          <h1 className={styles.tableTitle}>{table.name}</h1>
          {table.isView ? (
            <Chip label="View · read-only" tone="neutral" outlined small />
          ) : null}
          {table.isSystem ? <Chip label="System" tone="neutral" outlined small /> : null}
          <span className={styles.docCount}>
            {totalCount} {totalCount === 1 ? 'row' : 'rows'}
          </span>
        </div>

        <div className={styles.headerActions}>
          {selectedIds.size > 0 && canDeleteRow ? (
            <Button kind="danger" small onClick={() => setBulkDeleteOpen(true)}>
              <span className={styles.btnContent}>
                <Icon name="trash-2" size={14} />
                <span>Delete selected ({selectedIds.size})</span>
              </span>
            </Button>
          ) : null}

          {canManageColumns ? (
            <Button
              kind="info"
              outlined
              small
              onClick={() => setColumnModalState({ mode: 'create' })}
            >
              <span className={styles.btnContent}>
                <Icon name="plus" size={14} />
                <span>Column</span>
              </span>
            </Button>
          ) : null}

          {canCreateRow ? (
            <Button kind="primary" small onClick={onOpenCreateRow}>
              <span className={styles.btnContent}>
                <Icon name="plus" size={14} />
                <span>Row</span>
              </span>
            </Button>
          ) : null}

          <DropdownMenu
            trigger={
              <span className={styles.moreMenuBtn} title="Table actions">
                <Icon name="more-vertical" size={15} />
              </span>
            }
          >
            <DropdownItem onClick={() => void handleRefresh()}>
              <Icon name="rotate-cw" size={14} />
              <span>Refresh rows</span>
            </DropdownItem>
            {isUserTable ? (
              <>
                <DropdownItem onClick={() => onRequestRenameTable(table.name)}>
                  <Icon name="edit-2" size={14} />
                  <span>Rename table</span>
                </DropdownItem>
                <DropdownItem danger onClick={() => onRequestDeleteTable(table.name)}>
                  <Icon name="trash-2" size={14} />
                  <span>Delete table</span>
                </DropdownItem>
              </>
            ) : null}
          </DropdownMenu>
        </div>
      </header>

      {table.name !== 'system_settings' ? (
        <DataFilterBar
          columns={visibleColumns}
          filterJson={filter}
          onChangeFilter={onChangeFilter}
          sort={sort}
          onChangeSort={(nextSort) => {
            setOffset(0);
            setSort(nextSort);
          }}
          limit={PAGE_LIMIT}
          offset={offset}
          totalCount={totalCount}
          onChangeOffset={setOffset}
        />
      ) : null}

      <Reveal open={Boolean(actionError)}>
        <div className={styles.bannerWrap}>
          <AlertBanner variant="warning" onDismiss={() => setActionError(null)}>
            {actionError ?? lastActionError}
          </AlertBanner>
        </div>
      </Reveal>

      <Reveal open={Boolean(filterParseError)}>
        <div className={styles.bannerWrap}>
          <AlertBanner
            variant="warning"
            action={{
              label: 'Clear invalid filter',
              onClick: () => onChangeFilter(undefined),
            }}
          >
            Invalid filter in URL: {filterParseError ?? lastFilterParseError}
          </AlertBanner>
        </div>
      </Reveal>

      <Reveal open={Boolean(rowsErrorMessage)}>
        <div className={styles.bannerWrap}>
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
        </div>
      </Reveal>

      <div className={styles.gridViewport}>
        {rowsQuery.isLoading ? (
          <div className={styles.centerState}>
            <Spinner size={24} label="Loading rows" />
          </div>
        ) : visibleColumns.length === 0 ? (
          <div className={styles.centerState}>
            <p className={styles.emptyTitle}>No columns to display</p>
          </div>
        ) : (
          <>
            <table className={styles.table}>
              <thead className={styles.thead}>
                <tr>
                  {canDeleteRow ? (
                    <th className={styles.checkboxTh}>
                      <Checkbox
                        checked={allOnPageSelected}
                        indeterminate={someOnPageSelected && !allOnPageSelected}
                        disabled={pageRowIds.length === 0}
                        onChange={handleToggleSelectAll}
                      />
                    </th>
                  ) : null}
                  {visibleColumns.map((col) => {
                    const fk = table.foreignKeys.find(
                      (f) => f.columns.length === 1 && f.columns[0] === col.name,
                    );
                    const isSortedAsc = sort === col.name;
                    const isSortedDesc = sort === `-${col.name}`;
                    const canEditThisCol =
                      canManageColumns && !col.isPrimaryKey && !col.isSystem;

                    return (
                      <th key={col.name} className={styles.th}>
                        <div className={styles.thInner}>
                          <button
                            type="button"
                            className={styles.thSortBtn}
                            onClick={() => handleHeaderSortClick(col.name)}
                            title={`Sort by ${col.name}`}
                          >
                            <span className={styles.colName}>{col.name}</span>
                            {col.isPrimaryKey ? (
                              <span className={styles.colRoleBadge}>PK</span>
                            ) : fk ? (
                              <span className={styles.colRoleBadge}>FK</span>
                            ) : null}
                            <span className={styles.colTypeTag}>
                              {compactTypeLabel(col)}
                            </span>
                            {isSortedAsc ? (
                              <span className={styles.sortIndicator}>↑</span>
                            ) : isSortedDesc ? (
                              <span className={styles.sortIndicator}>↓</span>
                            ) : null}
                          </button>

                          {canEditThisCol ? (
                            <div className={styles.colMenuWrap}>
                              <DropdownMenu
                                trigger={
                                  <span
                                    className={styles.colMenuTrigger}
                                    title={`Manage column ${col.name}`}
                                  >
                                    <Icon name="more-horizontal" size={13} />
                                  </span>
                                }
                              >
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
                              </DropdownMenu>
                            </div>
                          ) : null}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>

              {rows.length > 0 ? (
                <tbody className={styles.tbody}>
                  {rows.map((row, rowIndex) => {
                    const rowPkId = singlePkCol
                      ? formatScalarValue(row[singlePkCol])
                      : '';
                    const rowKey = rowPkId || `row-${offset + rowIndex}`;
                    const isRowSelected = Boolean(rowPkId && selectedIds.has(rowPkId));

                    return (
                      <tr
                        key={rowKey}
                        className={isRowSelected ? styles.trSelected : styles.tr}
                      >
                        {canDeleteRow ? (
                          <td className={styles.checkboxTd}>
                            {rowPkId ? (
                              <Checkbox
                                checked={isRowSelected}
                                onChange={(checked) =>
                                  handleToggleRowSelect(rowPkId, checked)
                                }
                              />
                            ) : null}
                          </td>
                        ) : null}

                        {visibleColumns.map((col) => {
                          const cellVal = row[col.name];
                          const fk = table.foreignKeys.find(
                            (f) => f.columns.length === 1 && f.columns[0] === col.name,
                          );
                          const cellWritable =
                            canUpdateRow &&
                            isColumnWritableInForm(table, col, 'edit') &&
                            (Boolean(rowPkId) || table.name === 'system_settings');

                          return (
                            <td key={col.name} className={styles.td}>
                              <div className={styles.cellContent}>
                                <div className={styles.cellValueArea}>
                                  <DataCellValue
                                    value={cellVal}
                                    column={col}
                                    foreignKey={fk}
                                  />
                                </div>

                                <div className={styles.cellMenuSlot}>
                                  <DataCellMenu
                                    column={col}
                                    value={cellVal}
                                    row={row}
                                    foreignKey={fk}
                                    canEditCell={cellWritable}
                                    canEditRow={
                                      canUpdateRow &&
                                      (Boolean(rowPkId) ||
                                        table.name === 'system_settings')
                                    }
                                    canDeleteRow={canDeleteRow && Boolean(rowPkId)}
                                    onSaveCellValue={async (nextVal) => {
                                      if (table.name === 'system_settings') {
                                        await updateSettings({
                                          [col.name]: nextVal,
                                        });
                                        await Promise.all([
                                          queryClient.invalidateQueries({
                                            queryKey: ['table-rows', table.routePath],
                                          }),
                                          queryClient.invalidateQueries({
                                            queryKey: queryKeys.settings,
                                          }),
                                        ]);
                                        return;
                                      }
                                      await updateRecord(table.routePath, rowPkId, {
                                        [col.name]: nextVal,
                                      });
                                      await queryClient.invalidateQueries({
                                        queryKey: ['table-rows', table.routePath],
                                      });
                                    }}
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
                                </div>
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              ) : null}
            </table>
            {rows.length === 0 ? (
              <div className={styles.emptyStateWrap}>
                <div className={styles.emptyState}>
                  <p className={styles.emptyTitle}>
                    {filter ? 'No matching rows' : 'No rows yet'}
                  </p>
                  <p className={styles.emptyDesc}>
                    {filter
                      ? 'No rows matched the active filter criteria.'
                      : canCreateRow
                        ? 'Click "+ Row" to insert the first row.'
                        : 'This table currently has zero rows.'}
                  </p>
                  {filter ? (
                    <Button
                      kind="info"
                      outlined
                      small
                      onClick={() => onChangeFilter(undefined)}
                    >
                      Clear filter
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>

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
    </div>
  );
}
