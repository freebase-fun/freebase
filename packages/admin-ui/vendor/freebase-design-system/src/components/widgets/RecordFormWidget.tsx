import { useState, type FormEvent, type ReactNode } from "react";
import { FormField } from "../inputs/FormField";
import { InputBoolean } from "../inputs/InputBoolean";
import { InputDatetime } from "../inputs/InputDatetime";
import { Button } from "../primitives/Button";
import { Chip } from "../primitives/Chip";
import { FieldShell, type FieldShellState } from "../primitives/FieldShell";
import { IconButton } from "../primitives/IconButton";
import { Input } from "../primitives/Input";
import { Select, type SelectOption } from "../primitives/Select";
import { Textarea } from "../primitives/Textarea";
import { Tooltip } from "../primitives/Tooltip";
import styles from "./RecordFormWidget.module.css";

export type RecordFieldType =
  | "text"
  | "email"
  | "password"
  | "number"
  | "date"
  | "datetime"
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
  badge?: string;
  meta?: string;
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

function CopyFieldButton({
  text,
  label,
  disabled = false,
}: {
  text: string;
  label: string;
  disabled?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!text || disabled) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* ignore clipboard errors */
    }
  };

  return (
    <Tooltip content={copied ? "Copied" : `Copy ${label}`} side="top">
      <IconButton
        icon={copied ? "check" : "copy"}
        size="xs"
        variant="ghost"
        disabled={disabled || !text}
        label={`Copy ${label}`}
        onClick={() => {
          void handleCopy();
        }}
      />
    </Tooltip>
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
    const shellState: FieldShellState = isPermanentlyLocked
      ? "inert"
      : isFieldReadOnly
        ? "readOnly"
        : "editable";
    const readOnlyTextareaCls = isPermanentlyLocked
      ? styles.inertTextarea
      : styles.displayTextarea;

    if (field.type === "custom" && field.render) {
      return field.render(isFieldReadOnly);
    }

    if (field.type === "badge") {
      return (
        <FieldShell
          small
          state={isPermanentlyLocked ? "inert" : "readOnly"}
          ariaReadOnly
          actions={
            field.copyable ? (
              <CopyFieldButton text={strValue} label={field.label} />
            ) : undefined
          }
        >
          <span className={styles.shellInner}>
            <Chip
              label={strValue || "—"}
              tone={field.badgeTone ?? "neutral"}
              small
              outlined
            />
          </span>
        </FieldShell>
      );
    }

    if (field.type === "boolean") {
      if (isFieldReadOnly) {
        return (
          <FieldShell small state={shellState} ariaReadOnly>
            <span className={styles.shellInner}>
              <InputBoolean
                checked={Boolean(field.value)}
                disabled
                label={
                  field.booleanLabel ?? (field.value ? "Enabled" : "Disabled")
                }
                onChange={(next) => field.onChange?.(next)}
              />
            </span>
          </FieldShell>
        );
      }
      return (
        <div className={styles.boolBox}>
          <InputBoolean
            checked={Boolean(field.value)}
            disabled={isDisabled}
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
            state={shellState}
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

    if (field.type === "date" || field.type === "datetime") {
      return (
        <InputDatetime
          id={fieldId}
          small
          type={field.type}
          state={shellState}
          value={strValue}
          placeholder={isFieldReadOnly ? "—" : field.placeholder}
          readOnly={isFieldReadOnly}
          disabled={!isFieldReadOnly && isDisabled}
          invalid={Boolean(field.error)}
          onChange={(next) => {
            if (!isFieldReadOnly) {
              field.onChange?.(next);
            }
          }}
        />
      );
    }

    if (field.type === "textarea" || field.type === "json") {
      const textareaCls = [
        styles.textarea,
        (field.mono || field.type === "json") && styles.mono,
        isFieldReadOnly && readOnlyTextareaCls,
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

    return (
      <Input
        id={fieldId}
        small
        type={field.type}
        state={shellState}
        invalid={Boolean(field.error)}
        className={field.mono ? styles.mono : undefined}
        value={strValue}
        placeholder={isFieldReadOnly ? "—" : field.placeholder}
        readOnly={isFieldReadOnly}
        disabled={!isFieldReadOnly && isDisabled}
        title={strValue || undefined}
        actions={
          field.copyable ? (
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
            <FormField
              key={field.name}
              label={field.label}
              htmlFor={`rf-${field.name}`}
              badge={field.badge}
              meta={field.meta}
              locked={isPermanentlyLocked}
              hint={field.hint}
              error={field.error}
              className={fieldCls}
            >
              {renderControl(field, isFieldReadOnly, isPermanentlyLocked)}
            </FormField>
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
