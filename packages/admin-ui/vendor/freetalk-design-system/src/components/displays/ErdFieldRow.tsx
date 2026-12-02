import { Chip } from "../primitives/Chip";
import { Text } from "../primitives/Text";

export interface ErdColumnDef {
  id: string;
  name: string;
  type: string;
  keyKind: "pk" | "fk" | "none";
  fkTarget?: string;
  optional: boolean;
  indexed: boolean;
}

export interface ErdFieldRowProps {
  column: ErdColumnDef;
  active?: boolean;
}

export function normalizeErdType(rawType: string): string {
  const cleaned = rawType
    .replace(/^v\./, "")
    .replace(/\(\)$/, "");
  return cleaned || "string";
}

/**
 * L4 Display: Read-only ERD schema column row composed strictly from L5 Primitives (`Chip`, `Text`).
 * Uses fixed column widths and renders both `null?` and `indexed` in every row so all columns align vertically.
 */
export function ErdFieldRow({
  column,
  active = false,
}: ErdFieldRowProps) {
  const displayType =
    column.keyKind === "fk" && column.fkTarget
      ? `ref → ${column.fkTarget}`
      : normalizeErdType(column.type);

  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "68px minmax(110px, 1.3fr) minmax(104px, 1fr) 124px",
        alignItems: "center",
        columnGap: 10,
        padding: "10px 18px",
        fontFamily: "var(--font-mono)",
        background: active ? "var(--tint-primary)" : "var(--bg-page)",
      }}
    >
      {/* 1. Key badge slot */}
      <div style={{ display: "flex", alignItems: "center" }}>
        {column.keyKind === "pk" && <Chip label="PK" tone="primary" small />}
        {column.keyKind === "fk" && <Chip label="FK" tone="warning" small />}
        {column.keyKind === "none" && <Chip label="Col" tone="neutral" outlined small />}
      </div>

      {/* 2. Field name */}
      <Text
        size="xs"
        weight={column.keyKind !== "none" ? "bold" : "medium"}
        truncate="ellipsis"
      >
        {column.name}
      </Text>

      {/* 3. Data type */}
      <Text size="xs" color="subdued" truncate="ellipsis">
        {displayType}
      </Text>

      {/* 4. Uniform Optional & Indexed chips on every row */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "50px 68px",
          alignItems: "center",
          gap: 6,
          justifyItems: "stretch",
        }}
      >
        <div style={{ opacity: column.optional ? 1 : 0.45, display: "flex", justifyContent: "center" }}>
          <Chip
            small
            label="null?"
            tone={column.optional ? "primary" : "neutral"}
            outlined={!column.optional}
          />
        </div>
        <div style={{ opacity: column.indexed ? 1 : 0.45, display: "flex", justifyContent: "center" }}>
          <Chip
            small
            label="indexed"
            tone={column.indexed ? "primary" : "neutral"}
            outlined={!column.indexed}
          />
        </div>
      </div>
    </div>
  );
}
