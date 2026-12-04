import { useEffect, useState } from "react";
import { Button } from "../primitives/Button";
import { Input } from "../primitives/Input";
import styles from "./RuleEditor.module.css";

export interface RuleEditorProps {
  initialRule?: unknown;
  initialFields?: ReadonlyArray<string>;
  onSave?: (args: { rule: unknown; fields: ReadonlyArray<string> }) => void;
  onCancel?: () => void;
  onDelete?: () => void;
  serverError?: string | null;
}

const DEFAULT_WILDCARD = "{}";

export function RuleEditor({
  initialRule,
  initialFields,
  onSave,
  onCancel,
  onDelete,
  serverError,
}: RuleEditorProps) {
  const [text, setText] = useState<string>(
    initialRule != null ? JSON.stringify(initialRule, null, 2) : DEFAULT_WILDCARD,
  );
  const [fields, setFields] = useState<string>(
    (initialFields ?? []).join(", "),
  );
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsed, setParsed] = useState<unknown>(initialRule ?? {});

  useEffect(() => {
    try {
      const obj = JSON.parse(text);
      setParsed(obj);
      setParseError(null);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : String(err));
    }
  }, [text]);

  function isWildcard() {
    return (
      parsed !== null &&
      typeof parsed === "object" &&
      Object.keys(parsed as Record<string, unknown>).length === 0
    );
  }

  function handleSave() {
    if (parseError) return;
    const fieldList = fields
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    onSave?.({ rule: parsed, fields: fieldList });
  }

  return (
    <div className={styles.root}>
      <div className={styles.label}>
        {isWildcard() ? "Unconditional (wildcard)" : "Custom FilterRule AST"}
      </div>
      <textarea
        className={styles.textarea}
        rows={12}
        spellCheck={false}
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-label="Rule JSON editor"
      />
      <div className={styles.fieldsRow}>
        <label className={styles.fieldsLabel}>
          Allowed fields (comma-separated, empty for all)
        </label>
        <Input
          value={fields}
          onChange={(e) => setFields(e.target.value)}
          placeholder="title, body"
        />
      </div>
      {parseError ? <div className={styles.error}>{parseError}</div> : null}
      {serverError ? <div className={styles.error}>{serverError}</div> : null}
      <div className={styles.actions}>
        {onDelete ? (
          <Button kind="danger" outlined onClick={onDelete}>
            Delete permission
          </Button>
        ) : (
          <span />
        )}
        <div className={styles.actionsRight}>
          <Button kind="info" outlined onClick={onCancel}>
            Cancel
          </Button>
          <Button
            kind="primary"
            onClick={handleSave}
            disabled={Boolean(parseError)}
          >
            Save permission
          </Button>
        </div>
      </div>
    </div>
  );
}
