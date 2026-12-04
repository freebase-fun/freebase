import { Input } from "../primitives/Input";
import { IconButton } from "../primitives/IconButton";
import { InputSelectMultipleDropdown } from "./InputSelectMultipleDropdown";
import {
  formatIndexFields,
  parseIndexFields,
  type ErdIndexDef,
} from "../displays/ErdIndexRow";

export interface ErdIndexEditorProps {
  index: ErdIndexDef;
  availableFields?: string[];
  autoFocusName?: boolean;
  onChange: (patch: Partial<ErdIndexDef>) => void;
  onDelete?: () => void;
}

/**
 * L4 Input: Editable ERD schema index row composed from L4 `InputSelectMultipleDropdown`
 * and L5 Primitives (`Input`, `IconButton`). Presents only the table's actual fields.
 */
export function ErdIndexEditor({
  index,
  availableFields = [],
  autoFocusName = false,
  onChange,
  onDelete,
}: ErdIndexEditorProps) {
  const rawSelected = parseIndexFields(index.fields);
  const selectedFields =
    availableFields.length > 0
      ? rawSelected.filter((f) => availableFields.includes(f))
      : rawSelected;

  const options = availableFields.map((f) => ({ label: f, value: f }));

  const handleSelectField = (field: string) => {
    if (selectedFields.includes(field)) return;
    const next = [...selectedFields, field];
    onChange({ fields: formatIndexFields(next) });
  };

  const handleRemoveField = (field: string) => {
    const next = selectedFields.filter((f) => f !== field);
    onChange({ fields: formatIndexFields(next) });
  };

  return (
    <div
      className="nodrag"
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(120px, 1fr) minmax(160px, 1.4fr) 28px",
        alignItems: "center",
        columnGap: 10,
        padding: "6px 4px",
      }}
    >
      <Input
        small
        value={index.name}
        autoFocus={autoFocusName}
        placeholder="index_name"
        aria-label="Index name"
        onChange={(e) => onChange({ name: e.target.value })}
      />
      <InputSelectMultipleDropdown
        small
        value={selectedFields}
        options={options}
        placeholder="Select fields…"
        onSelect={handleSelectField}
        onRemove={handleRemoveField}
      />
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        {onDelete && (
          <IconButton
            icon="trash-2"
            size="sm"
            variant="ghost"
            label={`Delete index ${index.name}`}
            onClick={onDelete}
          />
        )}
      </div>
    </div>
  );
}
