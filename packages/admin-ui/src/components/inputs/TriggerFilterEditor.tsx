import {
  FilterBuilder,
  type FilterGroupValue,
} from '@ds/components/inputs/FilterBuilder';
import {
  ViewModeToggle,
  type ViewModeOption,
} from '@ds/components/inputs/ViewModeToggle';
import { Textarea } from '@ds/components/primitives/Textarea';
import { useEffect, useMemo, useState } from 'react';
import type { ManagedTableMetadata } from '../../api/types';
import {
  columnsToFilterFields,
  createEmptyFilterGroup,
  filterNodeToFreebase,
  freebaseJsonToFilterGroup,
} from '../../utils/freebase-filter';
import styles from './TriggerFilterEditor.module.css';

type FilterEditorMode = 'visual' | 'json';

const MODE_OPTIONS: readonly ViewModeOption<FilterEditorMode>[] = [
  { value: 'visual', label: 'Visual', icon: 'sliders' },
  { value: 'json', label: 'Raw JSON', icon: 'code' },
];

export interface TriggerFilterEditorProps {
  table: ManagedTableMetadata | undefined;
  valueJson: string;
  onChangeJson: (nextJson: string) => void;
  readOnly?: boolean;
  disabled?: boolean;
  error?: string;
}

function parseJsonObject(raw: string): {
  parsed: Record<string, unknown> | null;
  parseError: boolean;
} {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { parsed: null, parseError: false };
  }
  try {
    const val: unknown = JSON.parse(trimmed);
    if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
      return { parsed: val as Record<string, unknown>, parseError: false };
    }
    return { parsed: null, parseError: true };
  } catch {
    return { parsed: null, parseError: true };
  }
}

export function TriggerFilterEditor({
  table,
  valueJson,
  onChangeJson,
  readOnly = false,
  disabled = false,
  error,
}: TriggerFilterEditorProps) {
  const [mode, setMode] = useState<FilterEditorMode>('visual');

  const fields = useMemo(
    () => (table ? columnsToFilterFields(table.columns) : []),
    [table],
  );

  const columnMap = useMemo(
    () => new Map((table?.columns ?? []).map((col) => [col.name, col])),
    [table],
  );

  const parsedState = useMemo(() => {
    const { parsed, parseError } = parseJsonObject(valueJson);
    if (parseError) {
      return {
        group: createEmptyFilterGroup(),
        hasUnsupportedClauses: false,
        parseError: true,
      };
    }
    const { group, hasUnsupportedClauses } = freebaseJsonToFilterGroup(parsed);
    return { group, hasUnsupportedClauses, parseError: false };
  }, [valueJson]);

  // Keep a local group draft so users can add incomplete rules in visual mode
  // before choosing an operator/value without having them immediately disappear.
  const [visualDraft, setVisualDraft] = useState<FilterGroupValue>(parsedState.group);

  useEffect(() => {
    if (mode === 'json') {
      return;
    }
    // Sync external valueJson changes (e.g. switching triggers or discarding edits)
    // when the serialized representation differs from the current visual draft.
    const draftSerialized = filterNodeToFreebase(visualDraft, columnMap);
    const draftJson = draftSerialized ? JSON.stringify(draftSerialized, null, 2) : '';
    const incomingNormalized = parsedState.parseError
      ? valueJson.trim()
      : (() => {
          const { parsed } = parseJsonObject(valueJson);
          return parsed ? JSON.stringify(parsed, null, 2) : '';
        })();
    if (draftJson !== incomingNormalized) {
      setVisualDraft(parsedState.group);
    }
  }, [valueJson, mode, columnMap, parsedState.group, parsedState.parseError]);

  const handleModeChange = (nextMode: FilterEditorMode) => {
    if (nextMode === 'visual' && !parsedState.parseError) {
      setVisualDraft(parsedState.group);
    }
    setMode(nextMode);
  };

  const handleVisualChange = (nextGroup: FilterGroupValue) => {
    setVisualDraft(nextGroup);
    const fb = filterNodeToFreebase(nextGroup, columnMap);
    onChangeJson(fb ? JSON.stringify(fb, null, 2) : '');
  };

  const handleClearAll = () => {
    const empty = createEmptyFilterGroup();
    setVisualDraft(empty);
    onChangeJson('');
  };

  if (readOnly) {
    const trimmed = valueJson.trim();
    if (trimmed.length === 0) {
      return <div className={styles.emptyReadOnly}>No filter (matches all rows)</div>;
    }
    return <pre className={styles.readOnlyPre}>{trimmed}</pre>;
  }

  const canUseVisual = fields.length > 0 && !parsedState.parseError;

  return (
    <div className={styles.root}>
      <div className={styles.header}>
        <span className={styles.hint}>
          {table
            ? `Filter rows on "${table.name}" before firing this trigger.`
            : 'Select a table to build visual filters.'}
        </span>
        <ViewModeToggle
          options={MODE_OPTIONS}
          value={mode}
          ariaLabel="Filter editor mode"
          onChange={handleModeChange}
        />
      </div>

      {mode === 'visual' && canUseVisual ? (
        <>
          {parsedState.hasUnsupportedClauses ? (
            <span className={styles.warningHint}>
              Some advanced filter clauses are not shown in Visual mode. Switch to Raw
              JSON to edit them without losing data.
            </span>
          ) : null}
          <div className={styles.builderWrap}>
            <FilterBuilder
              value={visualDraft}
              fields={fields}
              onChange={handleVisualChange}
              onClearAll={handleClearAll}
            />
          </div>
        </>
      ) : (
        <>
          {mode === 'visual' && parsedState.parseError ? (
            <span className={styles.warningHint}>
              Fix the JSON syntax below to switch back to Visual mode.
            </span>
          ) : null}
          <Textarea
            value={valueJson}
            rows={5}
            spellCheck={false}
            disabled={disabled}
            placeholder='{"status": {"_equals": "paid"}}'
            onChange={(e) => onChangeJson(e.target.value)}
          />
        </>
      )}

      {error ? (
        <span className={styles.errorText} role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}
