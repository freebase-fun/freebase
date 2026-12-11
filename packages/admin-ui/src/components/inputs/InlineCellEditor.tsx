import { Input } from '@ds/components/primitives/Input';
import { Select, type SelectOption } from '@ds/components/primitives/Select';
import { useEffect, useRef, useState } from 'react';
import type { ManagedColumnMetadata } from '../../api/types';
import { formatScalarValue } from '../displays/DataCellValue';
import styles from './InlineCellEditor.module.css';

export interface InlineCellEditorProps {
  column: ManagedColumnMetadata;
  value: unknown;
  onSave: (nextValue: unknown) => Promise<void>;
  onCancel: () => void;
  onError: (message: string) => void;
}

const NULL_SENTINEL = '__FREEBASE_NULL__';

function isJsonColumn(column: ManagedColumnMetadata): boolean {
  return (
    column.udtName === 'jsonb' ||
    column.udtName === 'json' ||
    column.dataType === 'jsonb' ||
    column.dataType === 'json' ||
    column.jsonType === 'object' ||
    column.jsonType === 'array'
  );
}

function initialDraftText(column: ManagedColumnMetadata, value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (isJsonColumn(column)) {
    return typeof value === 'string' ? value : JSON.stringify(value);
  }
  return formatScalarValue(value);
}

function parseDraft(
  column: ManagedColumnMetadata,
  draft: string,
  originalValue: unknown,
): unknown {
  if (
    draft === '' &&
    column.nullable &&
    (originalValue === null || column.jsonType !== 'string')
  ) {
    return null;
  }
  if (isJsonColumn(column)) {
    const trimmed = draft.trim();
    if (!trimmed) {
      if (column.nullable) {
        return null;
      }
      throw new Error('JSON value cannot be empty.');
    }
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      throw new Error('Must be valid JSON.');
    }
  }
  const udt = column.udtName.toLowerCase();
  if (
    udt === 'int2' ||
    udt === 'int4' ||
    (column.jsonType === 'integer' && !column.isLargeInteger)
  ) {
    const trimmed = draft.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new Error('Must be a valid integer.');
    }
    return Number.parseInt(trimmed, 10);
  }
  if (udt === 'int8' || column.isLargeInteger) {
    const trimmed = draft.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new Error('Must be a valid bigint integer.');
    }
    return trimmed;
  }
  if (
    udt === 'numeric' ||
    column.dataType === 'numeric' ||
    column.dataType === 'decimal'
  ) {
    const trimmed = draft.trim();
    if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      throw new Error('Must be a valid numeric value.');
    }
    return trimmed;
  }
  if (column.jsonType === 'number') {
    const trimmed = draft.trim();
    const num = Number(trimmed);
    if (!trimmed || Number.isNaN(num) || !Number.isFinite(num)) {
      throw new Error('Must be a valid number.');
    }
    return num;
  }
  return draft;
}

export function InlineCellEditor({
  column,
  value,
  onSave,
  onCancel,
  onError,
}: InlineCellEditorProps) {
  const initialText = initialDraftText(column, value);
  const [draft, setDraft] = useState(initialText);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const selectWrapRef = useRef<HTMLDivElement>(null);
  const finishedRef = useRef(false);

  const isBoolean = column.jsonType === 'boolean';
  const isEnum =
    column.isEnum && Boolean(column.enumValues && column.enumValues.length > 0);

  useEffect(() => {
    if (isBoolean || isEnum) {
      selectWrapRef.current?.querySelector<HTMLElement>('[role="combobox"]')?.focus();
      const handleOutsideMouseDown = (event: MouseEvent) => {
        if (finishedRef.current) {
          return;
        }
        const target = event.target instanceof Element ? event.target : null;
        if (
          selectWrapRef.current?.contains(event.target as Node) ||
          target?.closest('[data-ds-popover-panel="true"]')
        ) {
          return;
        }
        finishedRef.current = true;
        onCancel();
      };
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && !finishedRef.current) {
          event.preventDefault();
          finishedRef.current = true;
          onCancel();
        }
      };
      document.addEventListener('mousedown', handleOutsideMouseDown);
      document.addEventListener('keydown', handleKeyDown);
      return () => {
        document.removeEventListener('mousedown', handleOutsideMouseDown);
        document.removeEventListener('keydown', handleKeyDown);
      };
    }
    inputRef.current?.focus();
    inputRef.current?.select();
    return undefined;
  }, [isBoolean, isEnum, onCancel]);

  const commitValue = async (nextVal: unknown, unchanged: boolean) => {
    if (finishedRef.current || saving) {
      return;
    }
    if (unchanged) {
      finishedRef.current = true;
      onCancel();
      return;
    }
    finishedRef.current = true;
    setSaving(true);
    try {
      await onSave(nextVal);
      onCancel();
    } catch (err) {
      finishedRef.current = false;
      setSaving(false);
      onError(err instanceof Error ? err.message : 'Failed to update cell.');
    }
  };

  const commitTextDraft = () => {
    if (draft === initialText) {
      void commitValue(value, true);
      return;
    }
    try {
      const parsed = parseDraft(column, draft, value);
      void commitValue(parsed, false);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Invalid value.');
    }
  };

  if (isBoolean) {
    const selectValue =
      value === null || value === undefined
        ? NULL_SENTINEL
        : value === true
          ? 'true'
          : 'false';
    const options: SelectOption[] = [
      ...(column.nullable ? [{ label: 'null', value: NULL_SENTINEL }] : []),
      { label: 'true', value: 'true' },
      { label: 'false', value: 'false' },
    ];
    return (
      <div
        ref={selectWrapRef}
        className={saving ? styles.savingWrap : styles.selectWrap}
        inert={saving || undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <Select
          small
          open={!saving}
          value={selectValue}
          options={options}
          ariaLabel={`Edit ${column.name}`}
          onChange={(raw) => {
            const nextVal = raw === NULL_SENTINEL ? null : raw === 'true';
            void commitValue(nextVal, nextVal === value);
          }}
        />
      </div>
    );
  }

  if (isEnum && column.enumValues) {
    const selectValue =
      value === null || value === undefined ? NULL_SENTINEL : formatScalarValue(value);
    const options: SelectOption[] = [
      ...(column.nullable ? [{ label: 'null', value: NULL_SENTINEL }] : []),
      ...column.enumValues.map((enumVal) => ({ label: enumVal, value: enumVal })),
    ];
    return (
      <div
        ref={selectWrapRef}
        className={saving ? styles.savingWrap : styles.selectWrap}
        inert={saving || undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <Select
          small
          open={!saving}
          value={selectValue}
          options={options}
          ariaLabel={`Edit ${column.name}`}
          onChange={(raw) => {
            const nextVal = raw === NULL_SENTINEL ? null : raw;
            void commitValue(nextVal, nextVal === value);
          }}
        />
      </div>
    );
  }

  return (
    <Input
      ref={inputRef}
      small
      type="text"
      className={styles.inlineInput}
      aria-label={`Edit ${column.name}`}
      disabled={saving}
      value={draft}
      placeholder={column.nullable ? 'null' : ''}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commitTextDraft}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitTextDraft();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finishedRef.current = true;
          onCancel();
        }
      }}
    />
  );
}
