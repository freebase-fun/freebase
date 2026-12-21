import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Input } from '@ds/components/primitives/Input';
import { Textarea } from '@ds/components/primitives/Textarea';
import { useMemo, useRef } from 'react';
import type { ManagedTableMetadata, TriggerKind } from '../../api/types';
import styles from './DirectWebhookEditor.module.css';

export interface HeaderEntry {
  id: string;
  key: string;
  value: string;
}

let nextHeaderRowId = 1;

export function createHeaderEntry(key = '', value = ''): HeaderEntry {
  return {
    id: `hdr-${nextHeaderRowId++}`,
    key,
    value,
  };
}

export function headersRecordToEntries(
  headers: Record<string, string> | null | undefined,
): HeaderEntry[] {
  if (!headers) {
    return [];
  }
  return Object.entries(headers).map(([key, value]) => createHeaderEntry(key, value));
}

export function headerEntriesToRecord(
  entries: readonly HeaderEntry[],
): Record<string, string> | null {
  const record: Record<string, string> = {};
  for (const entry of entries) {
    const trimmedKey = entry.key.trim();
    if (trimmedKey.length === 0) {
      continue;
    }
    record[trimmedKey] = entry.value;
  }
  return Object.keys(record).length > 0 ? record : null;
}

export function isReservedHeaderName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  if (lower.length === 0) {
    return false;
  }
  return (
    lower === 'content-type' ||
    lower === 'host' ||
    lower === 'content-length' ||
    lower.startsWith('x-freebase-')
  );
}

export function validateHeaderEntries(entries: readonly HeaderEntry[]): string | null {
  const seen = new Set<string>();
  for (const entry of entries) {
    const trimmedKey = entry.key.trim();
    const trimmedValue = entry.value.trim();
    if (trimmedKey.length === 0 && trimmedValue.length === 0) {
      continue;
    }
    if (trimmedKey.length === 0) {
      return 'Each custom header requires a header name.';
    }
    if (isReservedHeaderName(trimmedKey)) {
      return `Header "${trimmedKey}" is reserved (Content-Type, X-Freebase-*, Host, Content-Length cannot be overridden).`;
    }
    const lower = trimmedKey.toLowerCase();
    if (seen.has(lower)) {
      return `Duplicate custom header "${trimmedKey}".`;
    }
    seen.add(lower);
  }
  return null;
}

export function validateCustomHeadersRecord(
  headers: Record<string, unknown>,
): string | null {
  const seen = new Set<string>();
  for (const [key, value] of Object.entries(headers)) {
    const trimmedKey = key.trim();
    if (trimmedKey.length === 0) {
      return '"custom_headers" keys must be non-empty strings.';
    }
    if (typeof value !== 'string') {
      return `"custom_headers.${trimmedKey}" must be a string.`;
    }
    if (isReservedHeaderName(trimmedKey)) {
      return `"custom_headers.${trimmedKey}" is a reserved header and cannot be overridden.`;
    }
    const lower = trimmedKey.toLowerCase();
    if (seen.has(lower)) {
      return `Duplicate custom header "${trimmedKey}".`;
    }
    seen.add(lower);
  }
  return null;
}

export function sameHeadersRecord(
  a: Record<string, string> | null | undefined,
  b: Record<string, string> | null | undefined,
): boolean {
  const entriesA = a ? Object.entries(a) : [];
  const entriesB = b ? Object.entries(b) : [];
  if (entriesA.length !== entriesB.length) {
    return false;
  }
  const mapB = new Map(entriesB);
  return entriesA.every(([k, v]) => mapB.get(k) === v);
}

export function formatPayloadTemplateJson(
  template: Record<string, unknown> | null | undefined,
): string {
  if (!template) {
    return '';
  }
  try {
    return JSON.stringify(template, null, 2);
  } catch {
    return '';
  }
}

export function validatePayloadTemplateJson(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return 'Payload template must be a JSON object.';
    }
    return null;
  } catch {
    return 'Payload template must be valid JSON.';
  }
}

export function parsePayloadTemplateJson(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return JSON.parse(trimmed) as Record<string, unknown>;
}

export function samePayloadTemplate(
  rawJson: string,
  existing: Record<string, unknown> | null | undefined,
): boolean {
  return rawJson.trim() === formatPayloadTemplateJson(existing).trim();
}

export interface DirectWebhookEditorProps {
  headers: HeaderEntry[];
  onChangeHeaders: (next: HeaderEntry[]) => void;
  payloadTemplateJson: string;
  onChangePayloadTemplateJson: (next: string) => void;
  kind: TriggerKind;
  table?: ManagedTableMetadata;
  readOnly?: boolean;
  disabled?: boolean;
  headersError?: string | null;
  payloadTemplateError?: string | null;
  sectionMode?: 'both' | 'headers' | 'payload';
}

const MAX_COLUMN_CHIPS = 12;

export function DirectWebhookEditor({
  headers,
  onChangeHeaders,
  payloadTemplateJson,
  onChangePayloadTemplateJson,
  kind,
  table,
  readOnly = false,
  disabled = false,
  headersError,
  payloadTemplateError,
  sectionMode = 'both',
}: DirectWebhookEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const placeholderChips = useMemo<string[]>(() => {
    if (kind !== 'data') {
      return [];
    }
    const base = ['{{event}}', '{{data.table}}', '{{data.action}}'];
    if (!table || table.columns.length === 0) {
      return [...base, '{{data.record.id}}'];
    }
    const orderedCols = [...table.columns].sort((a, b) => {
      if (a.name === 'id') return -1;
      if (b.name === 'id') return 1;
      if (a.isPrimaryKey && !b.isPrimaryKey) return -1;
      if (!a.isPrimaryKey && b.isPrimaryKey) return 1;
      return 0;
    });
    const colTokens = orderedCols
      .slice(0, MAX_COLUMN_CHIPS)
      .map((col) => `{{data.record.${col.name}}}`);
    return [...base, ...colTokens];
  }, [kind, table]);

  const handleAddHeader = () => {
    onChangeHeaders([...headers, createHeaderEntry()]);
  };

  const handleUpdateHeader = (id: string, field: 'key' | 'value', nextVal: string) => {
    onChangeHeaders(
      headers.map((row) => (row.id === id ? { ...row, [field]: nextVal } : row)),
    );
  };

  const handleRemoveHeader = (id: string) => {
    onChangeHeaders(headers.filter((row) => row.id !== id));
  };

  const handleInsertPlaceholder = (token: string) => {
    if (disabled || readOnly) {
      return;
    }
    const el = textareaRef.current;
    if (!el) {
      onChangePayloadTemplateJson(
        payloadTemplateJson.length > 0 ? `${payloadTemplateJson}${token}` : token,
      );
      return;
    }
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const next =
      payloadTemplateJson.slice(0, start) + token + payloadTemplateJson.slice(end);
    onChangePayloadTemplateJson(next);
    const caret = start + token.length;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  const showHeaders = sectionMode === 'both' || sectionMode === 'headers';
  const showPayload = sectionMode === 'both' || sectionMode === 'payload';

  const nonEmptyHeaders = headers.filter((h) => h.key.trim().length > 0);
  const hasReservedRow = headers.some((row) => isReservedHeaderName(row.key));
  const showBottomHeadersError =
    Boolean(headersError) && !(hasReservedRow && headersError?.includes('is reserved'));

  return (
    <div className={styles.root}>
      {showHeaders ? (
        <div className={styles.block}>
          {sectionMode === 'both' ? (
            <div className={styles.blockHeader}>
              <span className={styles.blockTitle}>Custom Headers (optional)</span>
            </div>
          ) : null}

          <span className={styles.hint}>
            Extra HTTP headers sent on every delivery. Supports $ENV.VAR_NAME references.
          </span>

          {readOnly ? (
            nonEmptyHeaders.length === 0 ? (
              <div className={styles.emptyReadOnly}>No custom headers configured</div>
            ) : (
              <div className={styles.readOnlyList}>
                {nonEmptyHeaders.map((row) => (
                  <div key={row.id} className={styles.readOnlyRow}>
                    <span className={styles.readOnlyKey}>{row.key.trim()}</span>
                    <span className={styles.readOnlyValue}>{row.value}</span>
                  </div>
                ))}
              </div>
            )
          ) : (
            <>
              {headers.length > 0 ? (
                <div className={styles.headerRows}>
                  {headers.map((row) => {
                    const reserved = isReservedHeaderName(row.key);
                    return (
                      <div key={row.id} className={styles.headerRowWrap}>
                        <div className={styles.headerRow}>
                          <div className={styles.headerInput}>
                            <Input
                              value={row.key}
                              placeholder="Authorization"
                              aria-label="Header name"
                              spellCheck={false}
                              disabled={disabled}
                              onChange={(e) =>
                                handleUpdateHeader(row.id, 'key', e.target.value)
                              }
                            />
                          </div>
                          <div className={styles.headerInput}>
                            <Input
                              value={row.value}
                              placeholder="Bearer $ENV.PARTNER_API_KEY"
                              aria-label="Header value"
                              spellCheck={false}
                              disabled={disabled}
                              onChange={(e) =>
                                handleUpdateHeader(row.id, 'value', e.target.value)
                              }
                            />
                          </div>
                          <IconButton
                            icon="trash-2"
                            size="sm"
                            variant="ghost"
                            disabled={disabled}
                            label="Remove header"
                            onClick={() => handleRemoveHeader(row.id)}
                          />
                        </div>
                        {reserved ? (
                          <span className={styles.warningText} role="alert">
                            &ldquo;{row.key.trim()}&rdquo; is a reserved header
                            (Content-Type, X-Freebase-*, Host, Content-Length cannot be
                            overridden).
                          </span>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              <div className={styles.addRow}>
                <Button
                  type="button"
                  kind="info"
                  outlined
                  small
                  disabled={disabled}
                  onClick={handleAddHeader}
                >
                  + Add header
                </Button>
              </div>

              {showBottomHeadersError ? (
                <span className={styles.errorText} role="alert">
                  {headersError}
                </span>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {showPayload ? (
        <div className={styles.block}>
          <div className={styles.blockHeader}>
            {sectionMode === 'both' ? (
              <span className={styles.blockTitle}>Payload Template (JSON)</span>
            ) : (
              <span className={styles.hint}>
                Optional JSON object sent instead of the default Freebase envelope.
              </span>
            )}
            {!readOnly ? (
              <Button
                type="button"
                kind="info"
                outlined
                small
                disabled={disabled || payloadTemplateJson.trim().length === 0}
                onClick={() => onChangePayloadTemplateJson('')}
              >
                Clear / Use default envelope
              </Button>
            ) : null}
          </div>

          {sectionMode === 'both' ? (
            <span className={styles.hint}>
              Optional JSON object sent instead of the default Freebase envelope. Leave
              blank for the standard envelope.
            </span>
          ) : null}

          {readOnly ? (
            payloadTemplateJson.trim().length === 0 ? (
              <div className={styles.emptyReadOnly}>Using default Freebase envelope</div>
            ) : (
              <pre className={styles.readOnlyPre}>{payloadTemplateJson.trim()}</pre>
            )
          ) : (
            <>
              {placeholderChips.length > 0 ? (
                <div className={styles.chipsSection}>
                  <span className={styles.chipsLabel}>Insert variable:</span>
                  <div className={styles.chipsList}>
                    {placeholderChips.map((token) => (
                      <Chip
                        key={token}
                        label={token}
                        tone="neutral"
                        small
                        outlined
                        onClick={() => handleInsertPlaceholder(token)}
                      />
                    ))}
                  </div>
                </div>
              ) : null}

              <Textarea
                ref={textareaRef}
                className={styles.monoTextarea}
                value={payloadTemplateJson}
                rows={5}
                spellCheck={false}
                disabled={disabled}
                placeholder={
                  '{\n  "text": "New {{data.action}} on {{data.table}} (#{{data.record.id}})"\n}'
                }
                onChange={(e) => onChangePayloadTemplateJson(e.target.value)}
              />

              {payloadTemplateError ? (
                <span className={styles.errorText} role="alert">
                  {payloadTemplateError}
                </span>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
