import { Button } from '@ds/components/primitives/Button';
import { Dialog } from '@ds/components/primitives/Dialog';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Input } from '@ds/components/primitives/Input';
import { Spinner } from '@ds/components/primitives/Spinner';
import { Text } from '@ds/components/primitives/Text';
import { Tooltip } from '@ds/components/primitives/Tooltip';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { uploadFile } from '../../api/files';
import { queryKeys } from '../../api/query-keys';
import { listRecords } from '../../api/records';
import type {
  ManagedColumnMetadata,
  ManagedTableMetadata,
  SystemFileRecord,
} from '../../api/types';
import { formatScalarValue } from '../displays/DataCellValue';
import { FileThumbnail, formatHumanBytes } from '../displays/FileQuickPreview';
import styles from './RelationPickerField.module.css';

export interface RelationPickerRequest {
  fieldLabel: string;
  referencedTable: ManagedTableMetadata;
  referencedColumn: string;
  currentValue: string | null;
  nullable: boolean;
  onSelect: (nextValue: string | null) => void;
}

export interface RelationPickerFieldProps {
  /** Currently selected FK value (stringified), or null when unset. */
  value: string | null;
  onChange: (nextValue: string | null) => void;
  fieldLabel?: string;
  referencedTable: ManagedTableMetadata;
  referencedColumn: string;
  nullable: boolean;
  readOnly?: boolean;
  disabled?: boolean;
  permanentlyLocked?: boolean;
  onNavigateTable?: (targetTable: string, targetFilter?: string) => void;
  /** Optional external picker host (e.g. FocusPointOverlay). Falls back to modal when omitted. */
  onRequestOpenPicker?: (request: RelationPickerRequest) => void;
}

const PREFERRED_DISPLAY_COLUMNS = [
  'title',
  'name',
  'label',
  'display_name',
  'full_name',
  'email',
  'username',
  'slug',
  'original_filename',
  'filename',
  'code',
  'key',
] as const;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const INTEGER_REGEX = /^-?\d+$/;

function isUuidColumn(col: ManagedColumnMetadata | undefined): boolean {
  return Boolean(col && (col.udtName === 'uuid' || col.type === 'uuid'));
}

function isSmallIntColumn(col: ManagedColumnMetadata | undefined): boolean {
  if (!col) return false;
  const udt = col.udtName.toLowerCase();
  return (
    !col.isLargeInteger &&
    (udt === 'int2' || udt === 'int4' || col.jsonType === 'integer')
  );
}

function isBigIntColumn(col: ManagedColumnMetadata | undefined): boolean {
  if (!col) return false;
  return col.isLargeInteger || col.udtName.toLowerCase() === 'int8';
}

function coerceFilterValue(
  raw: string,
  col: ManagedColumnMetadata | undefined,
): string | number {
  if (isSmallIntColumn(col) && INTEGER_REGEX.test(raw)) {
    return Number.parseInt(raw, 10);
  }
  return raw;
}

function formatShortId(rawId: string): string {
  if (UUID_REGEX.test(rawId)) {
    return rawId.slice(0, 8);
  }
  return rawId;
}

function pickDisplayColumn(
  table: ManagedTableMetadata,
  targetCol: string,
): string | null {
  const colNames = new Set(table.columns.map((c) => c.name));
  for (const candidate of PREFERRED_DISPLAY_COLUMNS) {
    if (candidate !== targetCol && colNames.has(candidate)) {
      return candidate;
    }
  }
  const fallback = table.columns.find(
    (c) =>
      c.name !== targetCol &&
      !c.isPrimaryKey &&
      c.jsonType === 'string' &&
      !isUuidColumn(c) &&
      c.udtName !== 'timestamptz' &&
      c.udtName !== 'timestamp' &&
      c.udtName !== 'date',
  );
  return fallback?.name ?? null;
}

function getRecordLabel(
  row: Record<string, unknown>,
  table: ManagedTableMetadata,
  targetCol: string,
  displayCol: string | null,
): string {
  const rawId = formatScalarValue(row[targetCol]);
  if (table.name === 'system_files') {
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    const filename =
      typeof row.original_filename === 'string' ? row.original_filename.trim() : '';
    return title || filename || rawId;
  }
  if (table.name === 'system_users') {
    const email = typeof row.email === 'string' ? row.email.trim() : '';
    return email || rawId;
  }
  if (displayCol) {
    const val = formatScalarValue(row[displayCol]).trim();
    if (val) {
      return val;
    }
  }
  return rawId;
}

function getRecordSecondaryMeta(
  row: Record<string, unknown>,
  table: ManagedTableMetadata,
  targetCol: string,
  displayCol: string | null,
): string {
  if (table.name === 'system_files') {
    const parts: string[] = [];
    if (typeof row.size_bytes === 'string' || typeof row.size_bytes === 'number') {
      parts.push(formatHumanBytes(row.size_bytes));
    }
    if (typeof row.mime_type === 'string' && row.mime_type) {
      parts.push(row.mime_type);
    }
    return parts.join(' · ');
  }
  if (table.name === 'system_users') {
    const parts: string[] = [];
    if (row.kind === 'ai') {
      parts.push('AI Agent');
    } else if (row.kind === 'human') {
      parts.push('Human');
    }
    if (typeof row.status === 'string' && row.status) {
      parts.push(row.status);
    }
    return parts.join(' · ');
  }

  const parts: string[] = [];
  for (const col of table.columns) {
    if (parts.length >= 2) break;
    if (
      col.name === targetCol ||
      col.name === displayCol ||
      col.isPrimaryKey ||
      col.jsonType === 'object' ||
      col.jsonType === 'array' ||
      col.name === 'created_at' ||
      col.name === 'updated_at'
    ) {
      continue;
    }
    const val = row[col.name];
    if (val === null || val === undefined || val === '') {
      continue;
    }
    const formatted = formatScalarValue(val).trim();
    if (formatted) {
      parts.push(
        formatted.length > 48 ? `${formatted.slice(0, 48)}…` : formatted,
      );
    }
  }
  return parts.join(' · ');
}

function buildSearchFilter(
  query: string,
  table: ManagedTableMetadata,
  targetCol: string,
  targetColMeta: ManagedColumnMetadata | undefined,
): Record<string, unknown> | undefined {
  const q = query.trim();
  if (!q) {
    return undefined;
  }

  const orClauses: Array<Record<string, unknown>> = [];
  const searchableStringCols = table.columns
    .filter(
      (c) =>
        c.jsonType === 'string' &&
        !isUuidColumn(c) &&
        !c.isEnum &&
        c.udtName !== 'timestamptz' &&
        c.udtName !== 'timestamp' &&
        c.udtName !== 'date' &&
        !c.name.endsWith('_hash') &&
        c.name !== 'signing_secret',
    )
    .slice(0, 5);

  for (const col of searchableStringCols) {
    orClauses.push({ [col.name]: { _containsInsensitive: q } });
  }

  const targetAlreadyIncluded = searchableStringCols.some(
    (c) => c.name === targetCol,
  );
  if (!targetAlreadyIncluded) {
    if (isUuidColumn(targetColMeta) && UUID_REGEX.test(q)) {
      orClauses.push({ [targetCol]: { _equals: q } });
    } else if (isSmallIntColumn(targetColMeta) && INTEGER_REGEX.test(q)) {
      orClauses.push({ [targetCol]: { _equals: Number.parseInt(q, 10) } });
    } else if (isBigIntColumn(targetColMeta) && INTEGER_REGEX.test(q)) {
      orClauses.push({ [targetCol]: { _equals: q } });
    }
  }

  if (orClauses.length === 0) {
    return undefined;
  }
  if (orClauses.length === 1) {
    return orClauses[0];
  }
  return { _or: orClauses };
}

export function RelationPickerField({
  value,
  onChange,
  fieldLabel,
  referencedTable,
  referencedColumn,
  nullable,
  readOnly = false,
  disabled = false,
  permanentlyLocked = false,
  onNavigateTable,
  onRequestOpenPicker,
}: RelationPickerFieldProps) {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [copied, setCopied] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const isFilesTable = referencedTable.name === 'system_files';
  const isUsersTable = referencedTable.name === 'system_users';
  const canInteract = !readOnly && !disabled && !permanentlyLocked;

  const targetColMeta = useMemo(
    () => referencedTable.columns.find((c) => c.name === referencedColumn),
    [referencedTable.columns, referencedColumn],
  );

  const displayCol = useMemo(
    () => pickDisplayColumn(referencedTable, referencedColumn),
    [referencedTable, referencedColumn],
  );

  const hasCreatedAt = useMemo(
    () => referencedTable.columns.some((c) => c.name === 'created_at'),
    [referencedTable.columns],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [search]);

  const serverFilter = useMemo(
    () =>
      buildSearchFilter(
        debouncedSearch,
        referencedTable,
        referencedColumn,
        targetColMeta,
      ),
    [debouncedSearch, referencedTable, referencedColumn, targetColMeta],
  );

  const listQuery = useQuery({
    queryKey: [
      'relation-picker',
      referencedTable.routePath,
      debouncedSearch.trim(),
    ],
    queryFn: () =>
      listRecords(referencedTable.routePath, {
        filter: serverFilter,
        sort: hasCreatedAt ? '-created_at' : undefined,
        limit: 50,
        count: true,
      }),
    enabled: pickerOpen,
    staleTime: 20_000,
  });

  const rows = useMemo(() => {
    const rawRows = listQuery.data?.data ?? [];
    // If server couldn't build a filter (e.g. table with only UUID/number columns), filter client-side.
    const q = search.trim().toLowerCase();
    if (!q || serverFilter) {
      return rawRows;
    }
    return rawRows.filter((row) =>
      Object.values(row).some((v) =>
        formatScalarValue(v).toLowerCase().includes(q),
      ),
    );
  }, [listQuery.data, search, serverFilter]);

  const matchedFromList = useMemo(() => {
    if (!value) return null;
    return (
      (listQuery.data?.data ?? []).find(
        (row) => formatScalarValue(row[referencedColumn]) === value,
      ) ?? null
    );
  }, [listQuery.data, referencedColumn, value]);

  const canLookupSelected = useMemo(() => {
    if (!value) return false;
    if (isUuidColumn(targetColMeta) && !UUID_REGEX.test(value)) {
      return false;
    }
    if (
      (isSmallIntColumn(targetColMeta) || isBigIntColumn(targetColMeta)) &&
      !INTEGER_REGEX.test(value)
    ) {
      return false;
    }
    return true;
  }, [value, targetColMeta]);

  const selectedLookupQuery = useQuery({
    queryKey: [
      'relation-record',
      referencedTable.routePath,
      referencedColumn,
      value,
    ],
    queryFn: () =>
      listRecords(referencedTable.routePath, {
        filter: {
          [referencedColumn]: {
            _equals: coerceFilterValue(value ?? '', targetColMeta),
          },
        },
        limit: 1,
      }),
    enabled: Boolean(value) && !matchedFromList && canLookupSelected,
    staleTime: 30_000,
    retry: false,
  });

  const selectedRow =
    matchedFromList ?? selectedLookupQuery.data?.data[0] ?? null;

  const selectedLabel = useMemo(() => {
    if (!value) return '';
    if (selectedRow) {
      return getRecordLabel(
        selectedRow,
        referencedTable,
        referencedColumn,
        displayCol,
      );
    }
    return value;
  }, [value, selectedRow, referencedTable, referencedColumn, displayCol]);

  const showRawIdPill = Boolean(value && selectedLabel !== value);

  const handleOpenPicker = () => {
    if (!canInteract) return;
    if (onRequestOpenPicker) {
      onRequestOpenPicker({
        fieldLabel: fieldLabel ?? referencedTable.name,
        referencedTable,
        referencedColumn,
        currentValue: value,
        nullable,
        onSelect: onChange,
      });
      return;
    }
    setUploadError(null);
    setPickerOpen(true);
  };

  const handleSelectRow = (row: Record<string, unknown>) => {
    const nextId = formatScalarValue(row[referencedColumn]);
    if (nextId) {
      onChange(nextId);
    }
    setPickerOpen(false);
    setSearch('');
  };

  const handleCopyId = async () => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* ignore clipboard errors */
    }
  };

  const handleJumpToRecord = () => {
    if (!value || !onNavigateTable) return;
    onNavigateTable(
      referencedTable.name,
      JSON.stringify({
        [referencedColumn]: {
          _equals: coerceFilterValue(value, targetColMeta),
        },
      }),
    );
  };

  const handleUploadFile = async (file: File) => {
    if (!isFilesTable || uploading || disabled) return;
    setUploading(true);
    setUploadError(null);
    try {
      const created = await uploadFile({ file });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.files() }),
        queryClient.invalidateQueries({
          queryKey: ['relation-picker', referencedTable.routePath],
        }),
        queryClient.invalidateQueries({
          queryKey: ['table-rows', referencedTable.routePath],
        }),
      ]);
      onChange(created.id);
      setPickerOpen(false);
      setSearch('');
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Failed to upload file.',
      );
    } finally {
      setUploading(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (!isFilesTable || uploading || disabled) return;
    const dropped = e.dataTransfer.files.item(0);
    if (dropped) {
      void handleUploadFile(dropped);
    }
  };

  const trimmedSearch = search.trim();
  const totalCount =
    listQuery.data?.meta?.total_count !== undefined
      ? Number(listQuery.data.meta.total_count)
      : undefined;

  const fieldBarCls = [
    styles.fieldBar,
    permanentlyLocked
      ? styles.fieldBarInert
      : canInteract
        ? styles.fieldBarEditable
        : styles.fieldBarReadOnly,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <div className={fieldBarCls}>
        <div
          className={[
            styles.triggerArea,
            canInteract && styles.triggerAreaInteractive,
          ]
            .filter(Boolean)
            .join(' ')}
          role={canInteract ? 'button' : undefined}
          tabIndex={canInteract ? 0 : undefined}
          aria-label={
            canInteract
              ? `Select ${referencedTable.name} record`
              : undefined
          }
          onClick={handleOpenPicker}
          onKeyDown={(e) => {
            if (canInteract && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              handleOpenPicker();
            }
          }}
        >
          {isFilesTable && selectedRow ? (
            <span className={styles.inlineThumb}>
              <FileThumbnail
                file={selectedRow as unknown as SystemFileRecord}
                size="sm"
                fit="cover"
              />
            </span>
          ) : isUsersTable && value ? (
            <span className={styles.inlineThumb}>
              <Icon name="user" size={12} />
            </span>
          ) : null}

          {value ? (
            <>
              <span className={styles.primaryLabel} title={selectedLabel}>
                {selectedLabel}
              </span>
              {showRawIdPill ? (
                <span className={styles.rawIdPill} title={value}>
                  {formatShortId(value)}
                </span>
              ) : null}
            </>
          ) : (
            <span className={styles.placeholderLabel}>
              {canInteract
                ? isFilesTable
                  ? 'Select or upload file…'
                  : `Select ${referencedTable.name}…`
                : '—'}
            </span>
          )}
        </div>

        <div className={styles.actions}>
          <Tooltip content={`Browse ${referencedTable.name}`} side="top">
            <IconButton
              icon="search"
              size="sm"
              variant="ghost"
              disabled={!canInteract}
              label={`Select ${referencedTable.name}`}
              onClick={handleOpenPicker}
            />
          </Tooltip>

          <Tooltip
            content={
              value
                ? `Open in ${referencedTable.name}`
                : `No ${referencedTable.name} linked`
            }
            side="top"
          >
            <IconButton
              icon="arrow-up-right"
              size="sm"
              variant="ghost"
              disabled={!value || !onNavigateTable}
              label={`Open related ${referencedTable.name} record`}
              onClick={handleJumpToRecord}
            />
          </Tooltip>

          <Tooltip content={copied ? 'Copied ID' : 'Copy raw ID'} side="top">
            <IconButton
              icon={copied ? 'check' : 'copy'}
              size="sm"
              variant="ghost"
              disabled={!value}
              label="Copy raw ID"
              onClick={() => void handleCopyId()}
            />
          </Tooltip>

          <Tooltip
            content={
              nullable
                ? 'Clear relation'
                : 'Required field (cannot be cleared)'
            }
            side="top"
          >
            <IconButton
              icon="x"
              size="sm"
              variant="ghost"
              disabled={!canInteract || !nullable || !value}
              label="Clear relation"
              onClick={() => onChange(null)}
            />
          </Tooltip>
        </div>
      </div>

      <Dialog
        open={pickerOpen}
        onOpenChange={(open) => {
          if (!uploading) {
            setPickerOpen(open);
            if (!open) {
              setSearch('');
              setUploadError(null);
              setDragActive(false);
            }
          }
        }}
        title={
          isFilesTable
            ? 'Select or upload file'
            : `Select ${referencedTable.name}`
        }
        maxWidth="560px"
        portal
      >
        <div
          className={[
            styles.modalBody,
            dragActive && styles.modalBodyDragActive,
          ]
            .filter(Boolean)
            .join(' ')}
          onDragOver={(e) => {
            if (!isFilesTable || uploading) return;
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
        >
          {isFilesTable ? (
            <input
              ref={fileInputRef}
              type="file"
              className={styles.hiddenInput}
              onChange={(e) => {
                const picked = e.target.files?.[0];
                if (picked) {
                  void handleUploadFile(picked);
                }
                e.target.value = '';
              }}
            />
          ) : null}

          <div className={styles.modalToolbar}>
            <div className={styles.searchWrap}>
              <Input
                small
                autoFocus
                value={search}
                placeholder={
                  isFilesTable
                    ? 'Search files or paste a file ID…'
                    : `Search ${referencedTable.name} or paste ${referencedColumn}…`
                }
                prefix={<Icon name="search" size={14} />}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            {isFilesTable ? (
              <Button
                type="button"
                small
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                <span className={styles.btnInline}>
                  <Icon name={uploading ? 'loader' : 'upload'} size={14} />
                  <span>{uploading ? 'Uploading…' : 'Upload new'}</span>
                </span>
              </Button>
            ) : null}
          </div>

          {uploadError ? (
            <span className={styles.errorText} role="alert">
              {uploadError}
            </span>
          ) : null}

          {listQuery.isLoading ? (
            <div className={styles.modalEmpty}>
              <Spinner size={20} label={`Loading ${referencedTable.name}`} />
              <Text preset="body-sm" color="muted">
                Loading {referencedTable.name}…
              </Text>
            </div>
          ) : listQuery.isError ? (
            <div className={styles.modalEmpty}>
              <Text preset="body-sm" color="muted">
                {listQuery.error instanceof Error
                  ? listQuery.error.message
                  : `Failed to load ${referencedTable.name}.`}
              </Text>
              <Button
                type="button"
                small
                onClick={() => void listQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          ) : rows.length === 0 ? (
            <div className={styles.modalEmpty}>
              <Text preset="body-sm" color="muted">
                {trimmedSearch
                  ? `No ${referencedTable.name} records match "${trimmedSearch}".`
                  : isFilesTable
                    ? 'No files uploaded yet — click Upload new or drop a file here.'
                    : `No records in ${referencedTable.name} yet.`}
              </Text>
            </div>
          ) : (
            <div className={styles.recordList} role="listbox">
              {rows.map((row) => {
                const rowId = formatScalarValue(row[referencedColumn]);
                const isSelected = Boolean(value && rowId === value);
                const label = getRecordLabel(
                  row,
                  referencedTable,
                  referencedColumn,
                  displayCol,
                );
                const meta = getRecordSecondaryMeta(
                  row,
                  referencedTable,
                  referencedColumn,
                  displayCol,
                );

                return (
                  <div
                    key={rowId}
                    role="option"
                    aria-selected={isSelected}
                    tabIndex={0}
                    className={
                      isSelected ? styles.recordRowSelected : styles.recordRow
                    }
                    onClick={() => handleSelectRow(row)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleSelectRow(row);
                      }
                    }}
                  >
                    <div className={styles.rowLeft}>
                      {isFilesTable ? (
                        <span className={styles.rowThumb}>
                          <FileThumbnail
                            file={row as unknown as SystemFileRecord}
                            size="sm"
                            fit="cover"
                          />
                        </span>
                      ) : isUsersTable ? (
                        <span className={styles.rowThumb}>
                          <Icon
                            name={row.kind === 'ai' ? 'bot' : 'user'}
                            size={14}
                          />
                        </span>
                      ) : null}

                      <div className={styles.rowText}>
                        <span className={styles.rowTitle} title={label}>
                          {label}
                        </span>
                        {meta ? (
                          <span className={styles.rowMeta} title={meta}>
                            {meta}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className={styles.rowRight}>
                      <span className={styles.rowId} title={rowId}>
                        {formatShortId(rowId)}
                      </span>
                      {isSelected ? (
                        <span className={styles.checkIcon} aria-hidden>
                          <Icon name="check" size={14} />
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className={styles.modalFooter}>
            <span className={styles.footerMeta}>
              {listQuery.isLoading
                ? 'Loading…'
                : totalCount !== undefined && totalCount > rows.length
                  ? `Showing ${rows.length} of ${totalCount} records`
                  : `${rows.length} ${rows.length === 1 ? 'record' : 'records'}`}
            </span>

            <div className={styles.footerActions}>
              {trimmedSearch ? (
                <Button
                  type="button"
                  small
                  secondary
                  onClick={() => {
                    onChange(trimmedSearch);
                    setPickerOpen(false);
                    setSearch('');
                  }}
                >
                  Use raw ID
                </Button>
              ) : null}

              {nullable && value ? (
                <Button
                  type="button"
                  small
                  secondary
                  onClick={() => {
                    onChange(null);
                    setPickerOpen(false);
                    setSearch('');
                  }}
                >
                  Clear
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      </Dialog>
    </>
  );
}
