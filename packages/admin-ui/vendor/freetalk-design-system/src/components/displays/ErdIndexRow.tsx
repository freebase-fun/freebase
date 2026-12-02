import { Chip } from "../primitives/Chip";
import { Text } from "../primitives/Text";

export interface ErdIndexDef {
  id?: string;
  name: string;
  fields: string | string[];
}

export function parseIndexFields(fields: string | string[]): string[] {
  if (Array.isArray(fields)) return fields.filter(Boolean);
  const cleaned = fields
    .replace(/^search\(/, "")
    .replace(/\)$/, "")
    .replace(/^\[/, "")
    .replace(/\]$/, "");
  return cleaned
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function formatIndexFields(fields: string[]): string {
  return `[${fields.join(", ")}]`;
}

export interface ErdIndexRowProps {
  index: ErdIndexDef;
}

/**
 * L4 Display: Read-only ERD schema index row composed strictly from L5 Primitives (`Chip`, `Text`).
 */
export function ErdIndexRow({ index }: ErdIndexRowProps) {
  const fieldNames = parseIndexFields(index.fields);

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        padding: "6px 8px",
        fontFamily: "var(--font-mono)",
      }}
    >
      <Text size="xs" weight="semibold" truncate="ellipsis">
        {index.name}
      </Text>

      <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", justifyContent: "flex-end" }}>
        {fieldNames.map((f) => (
          <Chip key={f} small label={f} tone="neutral" outlined />
        ))}
      </div>
    </div>
  );
}
