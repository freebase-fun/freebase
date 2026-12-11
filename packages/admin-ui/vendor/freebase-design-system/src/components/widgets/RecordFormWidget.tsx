import { useState, type FormEvent, type ReactNode } from "react";
import { InputBoolean } from "../inputs/InputBoolean";
import { Button } from "../primitives/Button";
import { Chip } from "../primitives/Chip";
import { Icon } from "../primitives/Icon";
import { Input } from "../primitives/Input";
import { Select, type SelectOption } from "../primitives/Select";
import { Text } from "../primitives/Text";
import { Textarea } from "../primitives/Textarea";
import styles from "./RecordFormWidget.module.css";

export type RecordFieldType =
  | "text"
  | "email"
  | "password"
  | "number"
  | "textarea"
  | "json"
  | "boolean"
  | "select"
  | "badge"
  | "custom";

export interface RecordFieldDef {
  name: string;
  label: string;
  type: RecordFieldType;
  value: unknown;
  onChange?: (value: unknown) => void;
  readOnly?: boolean;
  placeholder?: string;
  hint?: string;
  error?: string;
  mono?: boolean;
  copyable?: boolean;
  width?: "full" | "half";
  options?: SelectOption[];
  badgeTone?: "neutral" | "info" | "success" | "warning" | "danger";
  booleanLabel?: string;
  rows?: number;
  render?: (readOnly?: boolean) => ReactNode;
}

export interface RecordFormWidgetProps {
  fields: readonly RecordFieldDef[];
  readOnly?: boolean;
  disabled?: boolean;
  isDirty?: boolean;
  isSaving?: boolean;
  onSubmit?: () => void;
  onReset?: () => void;
  submitLabel?: string;
  resetLabel?: string;
  footerExtra?: ReactNode;
  className?: string;
}

function CopyFieldButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* ignore clipboard errors */
    }
  };

  return (
    <button
      type="button"
      className={styles.copyBtn}
      aria-label={`Copy ${label}`}
      title={copied ? "Copied" : `Copy ${label}`}
      onClick={() => {
        void handleCopy();
      }}
    >
      <Icon name={copied ? "check" : "copy"} size={12} />
    </button>
  );
}

export function RecordFormWidget({
  fields,
  readOnly: formReadOnly = false,
  disabled = false,
  isDirty = false,
  isSaving = false,
  onSubmit,
  onReset,
  submitLabel = "Save",
  resetLabel = "Reset",
  footerExtra,
  className,
}: RecordFormWidgetProps) {
  const hasWritableFields =
    !formReadOnly && fields.some((field) => !field.readOnly);

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!hasWritableFields || disabled || isSaving || !isDirty) {
      return;
    }
    onSubmit?.();
  };

  const renderControl = (
    field: RecordFieldDef,
    isFieldReadOnly: boolean,
    isPermanentlyLocked: boolean,
  ) => {
    const fieldId = `rf-${field.name}`;
    const strValue =
      field.value === null || field.value === undefined
        ? ""
        : String(field.value);
    const isDisabled = disabled || isSaving;
    const readOnlyInputCls = isPermanentlyLocked
      ? styles.inertInput
      : styles.displayInput;
    const readOnlyBoxCls = isPermanentlyLocked
      ? styles.inertBox
      : styles.displayBox;

    if (field.type === "custom" && field.render) {
      return field.render(isFieldReadOnly);
    }

    if (field.type === "badge") {
      return (
        <div className={readOnlyBoxCls} aria-readonly="true">
          <Chip
            label={strValue || "—"}
            tone={field.badgeTone ?? "neutral"}
            small
            outlined
          />
          {field.copyable && strValue ? (
            <CopyFieldButton text={strValue} label={field.label} />
          ) : null}
        </div>
      );
    }

    if (field.type === "boolean") {
      return (
        <div className={isFieldReadOnly ? readOnlyBoxCls : styles.boolBox}>
          <InputBoolean
            checked={Boolean(field.value)}
            disabled={isFieldReadOnly || isDisabled}
            label={field.booleanLabel ?? (field.value ? "Enabled" : "Disabled")}
            onChange={(next) => field.onChange?.(next)}
          />
        </div>
      );
    }

    if (field.type === "select") {
      if (isFieldReadOnly || isDisabled) {
        const matched = field.options?.find((opt) => opt.value === strValue);
        return (
          <Input
            id={fieldId}
            small
            className={readOnlyInputCls}
            value={matched?.label ?? strValue}
            placeholder="—"
            readOnly
          />
        );
      }
      return (
        <Select
          small
          value={strValue}
          options={field.options ?? []}
          ariaLabel={field.label}
          onChange={(next) => field.onChange?.(next)}
        />
      );
    }

    if (field.type === "textarea" || field.type === "json") {
      const textareaCls = [
        styles.textarea,
        (field.mono || field.type === "json") && styles.mono,
        isFieldReadOnly && readOnlyInputCls,
      ]
        .filter(Boolean)
        .join(" ");

      return (
        <Textarea
          id={fieldId}
          className={textareaCls}
          value={strValue}
          placeholder={isFieldReadOnly ? "—" : field.placeholder}
          readOnly={isFieldReadOnly}
          disabled={!isFieldReadOnly && isDisabled}
          spellCheck={field.type === "json" ? false : undefined}
          rows={field.rows ?? 4}
          onChange={(e) => {
            if (!isFieldReadOnly) {
              field.onChange?.(e.target.value);
            }
          }}
        />
      );
    }

    const inputCls = [
      field.mono && styles.mono,
      isFieldReadOnly && readOnlyInputCls,
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <Input
        id={fieldId}
        small
        type={field.type}
        className={inputCls || undefined}
        value={strValue}
        placeholder={isFieldReadOnly ? "—" : field.placeholder}
        readOnly={isFieldReadOnly}
        disabled={!isFieldReadOnly && isDisabled}
        title={strValue || undefined}
        suffix={
          field.copyable && strValue ? (
            <CopyFieldButton text={strValue} label={field.label} />
          ) : undefined
        }
        onChange={(e) => {
          if (!isFieldReadOnly) {
            field.onChange?.(e.target.value);
          }
        }}
      />
    );
  };

  const rootCls = [styles.form, className].filter(Boolean).join(" ");

  return (
    <form className={rootCls} onSubmit={handleFormSubmit}>
      <div className={styles.grid}>
        {fields.map((field) => {
          const isFieldReadOnly = formReadOnly || Boolean(field.readOnly);
          const isPermanentlyLocked = !formReadOnly && Boolean(field.readOnly);
          const fieldCls =
            field.width === "half" ? styles.fieldHalf : styles.fieldFull;

          return (
            <div key={field.name} className={fieldCls}>
              <div className={styles.labelRow}>
                <label htmlFor={`rf-${field.name}`} className={styles.label}>
                  <Text preset="label-sm" color="muted">
                    {field.label}
                  </Text>
                </label>
                {isPermanentlyLocked ? (
                  <span
                    className={styles.lockBadge}
                    title="Read-only"
                    aria-label="Read-only"
                  >
                    <Icon name="lock" size={11} />
                  </span>
                ) : null}
              </div>

              {renderControl(field, isFieldReadOnly, isPermanentlyLocked)}

              {field.error ? (
                <span className={styles.errorText}>{field.error}</span>
              ) : field.hint ? (
                <span className={styles.hintText}>{field.hint}</span>
              ) : null}
            </div>
          );
        })}
      </div>

      {hasWritableFields && onSubmit ? (
        <div className={styles.footer}>
          {footerExtra ? (
            <div className={styles.footerExtra}>{footerExtra}</div>
          ) : null}
          <div className={styles.footerActions}>
            {onReset ? (
              <Button
                type="button"
                outlined
                small
                disabled={!isDirty || disabled || isSaving}
                onClick={onReset}
              >
                {resetLabel}
              </Button>
            ) : null}
            <Button
              type="submit"
              small
              disabled={!isDirty || disabled || isSaving}
            >
              {isSaving ? "Saving…" : submitLabel}
            </Button>
          </div>
        </div>
      ) : null}
    </form>
  );
}
