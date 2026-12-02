import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Text } from "../primitives/Text";
import { Input } from "../primitives/Input";
import { Button } from "../primitives/Button";
import { IconButton } from "../primitives/IconButton";
import { Icon } from "../primitives/Icon";
import { GroupAccordion } from "../primitives/GroupAccordion";
import { ErdFieldRow, normalizeErdType, type ErdColumnDef } from "../displays/ErdFieldRow";
import { ErdFieldEditor } from "../inputs/ErdFieldEditor";
import {
  ErdIndexRow,
  formatIndexFields,
  parseIndexFields,
  type ErdIndexDef,
} from "../displays/ErdIndexRow";
import { ErdIndexEditor } from "../inputs/ErdIndexEditor";
import type { ErdField } from "../displays/ErdTable";

export type { ErdColumnDef, ErdIndexDef };

export const DEFAULT_ERD_COLUMNS: ErdColumnDef[] = [
  { id: "c1", name: "_id", type: "id", keyKind: "pk", optional: false, indexed: true },
  { id: "c2", name: "parentId", type: "id", keyKind: "fk", fkTarget: "nodes", optional: true, indexed: true },
  { id: "c3", name: "authorId", type: "id", keyKind: "fk", fkTarget: "users", optional: true, indexed: true },
  { id: "c4", name: "type", type: "enum", keyKind: "none", optional: false, indexed: true },
  { id: "c5", name: "title", type: "string", keyKind: "none", optional: false, indexed: false },
  { id: "c6", name: "updatedAt", type: "timestamp", keyKind: "none", optional: false, indexed: true },
];

export const DEFAULT_ERD_INDEXES: ErdIndexDef[] = [
  { id: "idx-1", name: "by_parent", fields: "[parentId]" },
  { id: "idx-2", name: "by_author_type", fields: "[authorId, type]" },
  { id: "idx-3", name: "by_title", fields: "[title]" },
];

export function inferTableNameFromFields(fields?: ErdField[], fallback = "nodes"): string {
  if (!fields?.length) return fallback;
  const pkField = fields.find((f) => f.badge === "pk" || f.name === "_id");
  const match = pkField?.type.match(/Id<"([^"]+)">/);
  return match?.[1] ?? fallback;
}

export function convertErdFieldsToColumns(fields: ErdField[]): ErdColumnDef[] {
  return fields.map((f, idx) => {
    const raw = f.type.trim();
    const isOptional = raw.endsWith("?") || f.badge === "opt";
    const stripped = raw.replace(/\?$/, "");

    const idMatch = stripped.match(/^Id<"([^"]+)">$/);
    const isPk = f.badge === "pk" || f.name === "_id";
    const isFk = !isPk && (f.badge === "fk" || Boolean(idMatch && idMatch[1] !== "_storage"));
    const fkTarget = isFk ? idMatch?.[1] : undefined;

    let normalizedType = "string";
    if (idMatch || stripped === "id" || stripped === "v.id()") {
      normalizedType = "id";
    } else if (stripped.startsWith("union(") || stripped === "enum" || stripped === "v.union()") {
      normalizedType = "enum";
    } else if (stripped.endsWith("[]") || stripped === "array" || stripped === "v.array()") {
      normalizedType = "array";
    } else if (
      stripped.startsWith("{") ||
      stripped === "any" ||
      stripped === "json" ||
      stripped === "v.object()"
    ) {
      normalizedType = "json";
    } else if (
      stripped === "number" ||
      stripped === "float64" ||
      stripped === "v.number()"
    ) {
      normalizedType =
        f.name.endsWith("At") ? "timestamp" : "number";
    } else if (stripped === "boolean" || stripped === "v.boolean()") {
      normalizedType = "boolean";
    } else if (stripped === "timestamp") {
      normalizedType = "timestamp";
    } else if (stripped === "uuid") {
      normalizedType = "uuid";
    } else {
      normalizedType = normalizeErdType(stripped);
    }

    return {
      id: `col-${idx}-${f.name}`,
      name: f.name,
      type: normalizedType,
      keyKind: isPk ? "pk" : isFk ? "fk" : "none",
      fkTarget,
      optional: isOptional,
      indexed: isPk || isFk,
    };
  });
}

function sanitizeIndexesForColumns(
  rawIndexes: ErdIndexDef[] | undefined,
  cols: ErdColumnDef[],
  isDefaultColumns: boolean,
): ErdIndexDef[] {
  const validFieldSet = new Set(cols.map((c) => c.name.trim()).filter(Boolean));
  const source =
    rawIndexes ??
    (isDefaultColumns
      ? DEFAULT_ERD_INDEXES
      : cols
          .filter((c) => c.indexed && c.keyKind !== "pk")
          .map((c, i) => ({
            id: `idx-${i}-${c.name}`,
            name: `by_${c.name}`,
            fields: `[${c.name}]`,
          })));

  const result: ErdIndexDef[] = [];
  source.forEach((idx, i) => {
    const parsed = parseIndexFields(idx.fields);
    const validFields = parsed.filter((f) => validFieldSet.has(f));
    if (parsed.length > 0 && validFields.length === 0) {
      return;
    }
    result.push({
      id: idx.id ?? `idx-${i}-${idx.name}`,
      name: idx.name,
      fields: formatIndexFields(validFields),
    });
  });
  return result;
}

export interface ErdTableWidgetProps {
  name?: string;
  initialName?: string;
  initialStatus?: "new" | "updated" | "stays";
  status?: "new" | "updated" | "stays" | "deleted";
  initialColumns?: ErdColumnDef[];
  fields?: ErdField[];
  indexes?: ErdIndexDef[];
  searchIndex?: string;
  readOnly?: boolean;
  selected?: boolean;
  headerActions?: ReactNode;
  renderRowHandles?: (column: ErdColumnDef, index: number) => ReactNode;
  onNameChange?: (name: string) => void;
  onColumnsChange?: (columns: ErdColumnDef[]) => void;
  onIndexesChange?: (indexes: ErdIndexDef[]) => void;
}

/**
 * L3 Widget: Supabase-style Interactive ERD Table Schema Editor.
 * Composed strictly from L4 Parts (`ErdFieldRow`, `ErdFieldEditor`, `ErdIndexRow`, `ErdIndexEditor`)
 * and L5 Primitives (`Input`, `Button`, `IconButton`, `Icon`, `Text`, `GroupAccordion`).
 */
export function ErdTableWidget({
  name: nameProp,
  initialName,
  initialColumns,
  fields,
  indexes: initialIndexes,
  readOnly = false,
  selected = false,
  headerActions,
  renderRowHandles,
  onNameChange,
  onColumnsChange,
  onIndexesChange,
}: ErdTableWidgetProps) {
  const isDefaultColumns = initialColumns === undefined && fields === undefined;
  const resolvedName =
    nameProp ?? initialName ?? inferTableNameFromFields(fields, "nodes");

  const resolvedInitialColumns = useMemo<ErdColumnDef[]>(() => {
    if (initialColumns && initialColumns.length > 0) {
      return initialColumns.map((c) => ({ ...c, type: normalizeErdType(c.type) }));
    }
    if (fields && fields.length > 0) {
      return convertErdFieldsToColumns(fields);
    }
    return DEFAULT_ERD_COLUMNS;
  }, [initialColumns, fields]);

  const [name, setName] = useState(resolvedName);
  const [columns, setColumns] = useState<ErdColumnDef[]>(resolvedInitialColumns);
  const [indexes, setIndexes] = useState<ErdIndexDef[]>(() =>
    sanitizeIndexesForColumns(initialIndexes, resolvedInitialColumns, isDefaultColumns),
  );

  useEffect(() => {
    setName(resolvedName);
  }, [resolvedName]);

  useEffect(() => {
    setColumns(resolvedInitialColumns);
    setIndexes(
      sanitizeIndexesForColumns(initialIndexes, resolvedInitialColumns, isDefaultColumns),
    );
  }, [resolvedInitialColumns, initialIndexes, isDefaultColumns]);

  // Single table-level edit mode with snapshot for Cancel
  const [isEditing, setIsEditing] = useState(false);
  const [draftName, setDraftName] = useState(resolvedName);
  const [draftColumns, setDraftColumns] = useState<ErdColumnDef[]>(columns);
  const [draftIndexes, setDraftIndexes] = useState<ErdIndexDef[]>(indexes);
  const [newlyAddedId, setNewlyAddedId] = useState<string | null>(null);
  const [newlyAddedIndexId, setNewlyAddedIndexId] = useState<string | null>(null);
  const [indexesOpen, setIndexesOpen] = useState(false);

  const activeColumns = isEditing ? draftColumns : columns;
  const activeIndexes = isEditing ? draftIndexes : indexes;

  // Derive which fields are indexed from the single source of truth: `activeIndexes`
  const indexedFieldNames = useMemo(() => {
    const set = new Set<string>();
    for (const idx of activeIndexes) {
      for (const f of parseIndexFields(idx.fields)) {
        set.add(f);
      }
    }
    return set;
  }, [activeIndexes]);

  const availableFieldNames = useMemo(
    () => activeColumns.map((c) => c.name.trim()).filter(Boolean),
    [activeColumns],
  );

  const handleStartEditing = () => {
    setDraftName(name);
    setDraftColumns(columns);
    setDraftIndexes(indexes);
    setNewlyAddedId(null);
    setNewlyAddedIndexId(null);
    setIsEditing(true);
  };

  const handleCommitEditing = () => {
    const nextName = draftName.trim() || name;
    const validSet = new Set(draftColumns.map((c) => c.name.trim()).filter(Boolean));
    const cleanedIndexes = draftIndexes.map((idx) => ({
      ...idx,
      fields: formatIndexFields(
        parseIndexFields(idx.fields).filter((f) => validSet.has(f)),
      ),
    }));
    setName(nextName);
    setColumns(draftColumns);
    setIndexes(cleanedIndexes);
    setIsEditing(false);
    setNewlyAddedId(null);
    setNewlyAddedIndexId(null);
    onNameChange?.(nextName);
    onColumnsChange?.(draftColumns);
    onIndexesChange?.(cleanedIndexes);
  };

  const handleCancelEditing = () => {
    setDraftName(name);
    setDraftColumns(columns);
    setDraftIndexes(indexes);
    setIsEditing(false);
    setNewlyAddedId(null);
    setNewlyAddedIndexId(null);
  };

  const handleAddField = () => {
    const id = `col-${Date.now()}`;
    const newCol: ErdColumnDef = {
      id,
      name: `field_${(isEditing ? draftColumns : columns).length + 1}`,
      type: "string",
      keyKind: "none",
      optional: true,
      indexed: false,
    };

    if (isEditing) {
      setDraftColumns((prev) => [...prev, newCol]);
    } else {
      setDraftName(name);
      setDraftColumns([...columns, newCol]);
      setDraftIndexes(indexes);
      setIsEditing(true);
    }
    setNewlyAddedId(id);
  };

  const handleUpdateDraftCol = (id: string, patch: Partial<ErdColumnDef>) => {
    const prevCol = draftColumns.find((c) => c.id === id);
    const oldName = prevCol?.name;
    const newName = patch.name;

    setDraftColumns((prev) =>
      prev.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    );

    if (oldName && newName !== undefined && oldName !== newName) {
      setDraftIndexes((prev) =>
        prev.map((idx) => {
          const idxFields = parseIndexFields(idx.fields);
          if (!idxFields.includes(oldName)) return idx;
          const updated = idxFields.map((f) => (f === oldName ? newName : f)).filter(Boolean);
          return { ...idx, fields: formatIndexFields(updated) };
        }),
      );
    }

    if (patch.indexed !== undefined && prevCol) {
      const colName = (newName ?? prevCol.name).trim();
      if (!colName) return;
      if (patch.indexed) {
        setDraftIndexes((prev) => {
          const alreadyIndexed = prev.some((idx) =>
            parseIndexFields(idx.fields).includes(colName),
          );
          if (alreadyIndexed) return prev;
          return [
            ...prev,
            {
              id: `idx-${Date.now()}-${colName}`,
              name: `by_${colName}`,
              fields: formatIndexFields([colName]),
            },
          ];
        });
      } else {
        setDraftIndexes((prev) =>
          prev
            .map((idx) => {
              const remaining = parseIndexFields(idx.fields).filter((f) => f !== colName);
              return { ...idx, fields: formatIndexFields(remaining) };
            })
            .filter((idx) => parseIndexFields(idx.fields).length > 0),
        );
      }
    }
  };

  const handleDeleteDraftCol = (id: string) => {
    const deletedCol = draftColumns.find((c) => c.id === id);
    setDraftColumns((prev) => prev.filter((c) => c.id !== id));
    if (deletedCol) {
      setDraftIndexes((prev) =>
        prev.map((idx) => {
          const idxFields = parseIndexFields(idx.fields).filter((f) => f !== deletedCol.name);
          return { ...idx, fields: formatIndexFields(idxFields) };
        }),
      );
    }
    if (newlyAddedId === id) setNewlyAddedId(null);
  };

  const handleAddIndex = () => {
    const id = `idx-${Date.now()}`;
    const currentCols = isEditing ? draftColumns : columns;
    const defaultField =
      currentCols.find((c) => c.keyKind !== "pk")?.name ?? currentCols[0]?.name ?? "";
    const newIdx: ErdIndexDef = {
      id,
      name: defaultField ? `by_${defaultField}` : `idx_${(isEditing ? draftIndexes : indexes).length + 1}`,
      fields: defaultField ? `[${defaultField}]` : "[]",
    };

    setIndexesOpen(true);
    if (isEditing) {
      setDraftIndexes((prev) => [...prev, newIdx]);
    } else {
      setDraftName(name);
      setDraftColumns(columns);
      setDraftIndexes([...indexes, newIdx]);
      setIsEditing(true);
    }
    setNewlyAddedIndexId(id);
  };

  const handleUpdateDraftIndex = (id: string, patch: Partial<ErdIndexDef>) => {
    setDraftIndexes((prev) =>
      prev.map((idx) => (idx.id === id ? { ...idx, ...patch } : idx)),
    );
  };

  const handleDeleteDraftIndex = (id: string) => {
    setDraftIndexes((prev) => prev.filter((idx) => idx.id !== id));
    if (newlyAddedIndexId === id) setNewlyAddedIndexId(null);
  };

  const innerRadius = "calc(var(--radius-lg) - 1.5px)";

  return (
    <div
      style={{
        width: "100%",
        height: "auto",
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-page)",
        border: selected
          ? "2px solid var(--semantic-primary)"
          : "1.5px solid var(--border-default)",
        borderRadius: "var(--radius-lg)",
        boxShadow: selected
          ? "0 0 0 2px rgba(102, 68, 255, 0.15), var(--shadow-card)"
          : "var(--shadow-card)",
        fontFamily: "var(--font-sans)",
        color: "var(--fg-default)",
        boxSizing: "border-box",
        overflow: "visible",
      }}
    >
      {/* 1. Table Header: Table Name + Single Edit Pen (or Save/Cancel in Edit mode) */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          padding: "12px 18px",
          background: "var(--tint-primary)",
          borderBottom: "1px solid var(--border-default)",
          borderRadius: `${innerRadius} ${innerRadius} 0 0`,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, flex: 1, minWidth: 0 }}>
          <Icon name="table" size={16} color="var(--semantic-primary)" />
          {isEditing ? (
            <div
              className="nodrag"
              style={{ flex: 1, minWidth: 120 }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleCommitEditing();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  handleCancelEditing();
                }
              }}
            >
              <Input
                small
                value={draftName}
                aria-label="Table name"
                onChange={(e) => setDraftName(e.target.value)}
              />
            </div>
          ) : (
            <Text preset="label-base" weight="bold">
              {name}
            </Text>
          )}
        </div>

        <div className="nodrag" style={{ display: "flex", alignItems: "center", gap: 4 }}>
          {!readOnly && (
            isEditing ? (
              <>
                <IconButton
                  icon="check"
                  size="sm"
                  variant="ghost"
                  label="Save table changes"
                  onClick={handleCommitEditing}
                />
                <IconButton
                  icon="close"
                  size="sm"
                  variant="ghost"
                  label="Cancel editing"
                  onClick={handleCancelEditing}
                />
              </>
            ) : (
              <IconButton
                icon="edit-2"
                size="sm"
                variant="ghost"
                label={`Edit ${name}`}
                onClick={handleStartEditing}
              />
            )
          )}
          {headerActions}
        </div>
      </div>

      {/* 2. Field Rows (with optional per-row outside handles) */}
      <div style={{ display: "flex", flexDirection: "column", flex: 1 }}>
        {activeColumns.map((col, idx) => (
          <div
            key={col.id}
            style={{
              position: "relative",
              borderBottom: "1px solid var(--border-subtle)",
            }}
          >
            {renderRowHandles?.(col, idx)}
            {isEditing ? (
              <ErdFieldEditor
                column={{
                  ...col,
                  indexed: col.keyKind === "pk" || indexedFieldNames.has(col.name),
                }}
                tableName={draftName || name}
                autoFocusName={col.id === newlyAddedId}
                onChange={(patch) => handleUpdateDraftCol(col.id, patch)}
                onDelete={() => handleDeleteDraftCol(col.id)}
              />
            ) : (
              <ErdFieldRow
                column={{
                  ...col,
                  indexed: col.keyKind === "pk" || indexedFieldNames.has(col.name),
                }}
              />
            )}
          </div>
        ))}
      </div>

      {/* 3. Discrete + Add Field Row (above Indexes) */}
      {!readOnly && (
        <div
          className="nodrag"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "8px 18px",
            borderBottom: "1px solid var(--border-subtle)",
            background: "var(--bg-page)",
          }}
        >
          <Button kind="primary" secondary small onClick={handleAddField}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Icon name="plus" size={12} />
              <span>Add field</span>
            </span>
          </Button>
          <Text preset="caption" color="subdued">
            {activeColumns.length} {activeColumns.length === 1 ? "field" : "fields"}
          </Text>
        </div>
      )}

      {/* 4. Collapsible & Editable Indexes Section */}
      <div
        className="nodrag"
        style={{
          padding: "6px 14px",
          background: "var(--bg-normal)",
          borderRadius: `0 0 ${innerRadius} ${innerRadius}`,
        }}
      >
        <GroupAccordion
          sections={[
            {
              title: `Indexes (${activeIndexes.length})`,
              open: indexesOpen,
              content: (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {activeIndexes.map((idxItem) => {
                    const idxId = idxItem.id ?? idxItem.name;
                    return (
                      <div
                        key={idxId}
                        style={{ borderBottom: "1px solid var(--border-subtle)" }}
                      >
                        {isEditing ? (
                          <ErdIndexEditor
                            index={idxItem}
                            availableFields={availableFieldNames}
                            autoFocusName={idxId === newlyAddedIndexId}
                            onChange={(patch) => handleUpdateDraftIndex(idxId, patch)}
                            onDelete={() => handleDeleteDraftIndex(idxId)}
                          />
                        ) : (
                          <ErdIndexRow index={idxItem} />
                        )}
                      </div>
                    );
                  })}

                  {!readOnly && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        paddingTop: 6,
                      }}
                    >
                      <Button kind="primary" secondary small onClick={handleAddIndex}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <Icon name="plus" size={12} />
                          <span>Add index</span>
                        </span>
                      </Button>
                    </div>
                  )}
                </div>
              ),
            },
          ]}
          onToggle={() => setIndexesOpen((v) => !v)}
        />
      </div>
    </div>
  );
}
