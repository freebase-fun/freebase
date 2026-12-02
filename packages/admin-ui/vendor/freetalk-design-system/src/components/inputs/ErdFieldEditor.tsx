import { Input } from "../primitives/Input";
import { Select } from "../primitives/Select";
import { Chip } from "../primitives/Chip";
import { IconButton } from "../primitives/IconButton";
import { normalizeErdType, type ErdColumnDef } from "../displays/ErdFieldRow";

export const ERD_TYPE_OPTIONS = [
  { label: "id", value: "id" },
  { label: "uuid", value: "uuid" },
  { label: "string", value: "string" },
  { label: "number", value: "number" },
  { label: "boolean", value: "boolean" },
  { label: "timestamp", value: "timestamp" },
  { label: "enum", value: "enum" },
  { label: "array", value: "array" },
  { label: "json", value: "json" },
];

export const ERD_KEY_OPTIONS = [
  { label: "Col", value: "none" },
  { label: "PK", value: "pk" },
  { label: "FK", value: "fk" },
];

export interface ErdFieldEditorProps {
  column: ErdColumnDef;
  tableName?: string;
  autoFocusName?: boolean;
  onChange: (patch: Partial<ErdColumnDef>) => void;
  onDelete?: () => void;
}

/**
 * L4 Input: Schema column row editor composed strictly from L5 Primitives
 * (`Select`, `Input`, `Chip`, `IconButton`).
 */
export function ErdFieldEditor({
  column,
  tableName = "nodes",
  autoFocusName = false,
  onChange,
  onDelete,
}: ErdFieldEditorProps) {
  const resolvedType = normalizeErdType(column.type);

  return (
    <div
      className="nodrag"
      style={{
        display: "grid",
        gridTemplateColumns: "68px minmax(110px, 1.3fr) minmax(104px, 1fr) 124px 28px",
        alignItems: "center",
        columnGap: 10,
        padding: "8px 18px",
        background: "var(--bg-page)",
      }}
    >
      {/* 1. Key Kind (L5 Select) */}
      <Select
        small
        value={column.keyKind}
        options={ERD_KEY_OPTIONS}
        onChange={(v) => {
          const next = v as ErdColumnDef["keyKind"];
          onChange({
            keyKind: next,
            fkTarget: next === "fk" ? column.fkTarget ?? tableName : undefined,
          });
        }}
      />

      {/* 2. Field Name (L5 Input) */}
      <Input
        small
        value={column.name}
        autoFocus={autoFocusName}
        placeholder="field_name"
        aria-label="Field name"
        onChange={(e) => onChange({ name: e.target.value })}
      />

      {/* 3. Universal Type (L5 Select) */}
      <Select
        small
        value={resolvedType}
        options={ERD_TYPE_OPTIONS}
        onChange={(v) => onChange({ type: v })}
      />

      {/* 4. Uniform Nullable & Indexed Toggles (L5 Chip) */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "50px 68px",
          alignItems: "center",
          gap: 6,
          justifyItems: "stretch",
        }}
      >
        <div style={{ display: "flex", justifyContent: "center" }}>
          <Chip
            small
            label="null?"
            tone={column.optional ? "primary" : "neutral"}
            outlined={!column.optional}
            active={column.optional}
            onClick={() => onChange({ optional: !column.optional })}
          />
        </div>
        <div style={{ display: "flex", justifyContent: "center" }}>
          <Chip
            small
            label="indexed"
            tone={column.indexed ? "primary" : "neutral"}
            outlined={!column.indexed}
            active={column.indexed}
            onClick={() => onChange({ indexed: !column.indexed })}
          />
        </div>
      </div>

      {/* 5. Delete Field (L5 IconButton) */}
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        {onDelete && (
          <IconButton
            icon="trash-2"
            size="sm"
            variant="ghost"
            label={`Delete ${column.name}`}
            onClick={onDelete}
          />
        )}
      </div>
    </div>
  );
}
