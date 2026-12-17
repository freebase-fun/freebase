import type { ReactNode } from "react";
import { Icon } from "../primitives/Icon";
import { Text } from "../primitives/Text";
import styles from "./FormField.module.css";

export interface FormFieldProps {
  /** Field label text. */
  label: string;
  /** Associates the label with an input ID. */
  htmlFor?: string;
  /** Optional short type/constraint pill shown beside the label (e.g. UUID, FK). */
  badge?: string;
  /** Optional secondary metadata beside the label (e.g. target table or column type). */
  meta?: string;
  /** Shows a subtle lock icon indicating a permanently read-only field. */
  locked?: boolean;
  /** Optional helper text shown below the control when there is no error. */
  hint?: string;
  /** Optional validation error message shown below the control. */
  error?: string;
  /** The form control (Input, Select, Textarea, FieldShell, RelationPickerField, etc.). */
  children: ReactNode;
  className?: string;
}

/**
 * Composable form field wrapper that pairs a label row (optional type badge,
 * metadata, and lock indicator) with any input control and hint or error text.
 */
export function FormField({
  label,
  htmlFor,
  badge,
  meta,
  locked = false,
  hint,
  error,
  children,
  className,
}: FormFieldProps) {
  const rootCls = [styles.field, className].filter(Boolean).join(" ");

  return (
    <div className={rootCls}>
      <div className={styles.labelRow}>
        <label htmlFor={htmlFor} className={styles.label}>
          <Text preset="label-base" size="md" color="default" weight="semibold">
            {label}
          </Text>
        </label>
        {badge ? <span className={styles.fieldBadge}>{badge}</span> : null}
        {meta ? <span className={styles.fieldMeta}>{meta}</span> : null}
        {locked ? (
          <span
            className={styles.lockBadge}
            title="Read-only"
            aria-label="Read-only"
          >
            <Icon name="lock" size={11} />
          </span>
        ) : null}
      </div>

      {children}

      {error ? (
        <span className={styles.errorText}>{error}</span>
      ) : hint ? (
        <span className={styles.hintText}>{hint}</span>
      ) : null}
    </div>
  );
}
