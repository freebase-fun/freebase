import styles from "./InputRepeater.module.css";
import { Button } from "../primitives/Button";
import { Icon } from "../primitives/Icon";

export interface RepeaterField {
  key: string;
  value: string;
}

export interface RepeaterRow {
  id: string;
  fields: RepeaterField[];
}

export interface InputRepeaterProps {
  rows?: RepeaterRow[];
  addLabel?: string;
  onAdd?: () => void;
  onRemove?: (id: string) => void;
}

function DragHandle() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M11 18c0 1.1-.9 2-2 2s-2-.9-2-2 .9-2 2-2 2 .9 2 2zm-2-8c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0-6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm6 4c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z" />
    </svg>
  );
}

export function InputRepeater({
  rows = [],
  addLabel = "Add Row",
  onAdd,
  onRemove,
}: InputRepeaterProps) {
  return (
    <div className={styles.repeater}>
      {rows.map((row) => (
        <div key={row.id} className={styles.row}>
          <span className={styles.drag}>
            <DragHandle />
          </span>
          <div className={styles.fields}>
            {row.fields.map((field) => (
              <div key={field.key} className={styles.field}>
                <span className={styles.fieldKey}>{field.key}</span>
                <span className={styles.fieldValue}>{field.value}</span>
              </div>
            ))}
          </div>
          <button type="button" className={styles.deleteBtn} aria-label="Delete row" onClick={() => onRemove?.(row.id)}>
            <Icon name="delete" size={18} />
          </button>
        </div>
      ))}
      <div className={styles.addRow} onClick={onAdd}>
        <Button small secondary>
          {addLabel}
        </Button>
      </div>
    </div>
  );
}
