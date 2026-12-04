import { useEffect, useRef, useState } from "react";
import { Checkbox } from "../primitives/Checkbox";
import { Icon } from "../primitives/Icon";
import { IconButton } from "../primitives/IconButton";
import { Input } from "../primitives/Input";
import { Popover } from "../primitives/Popover";
import { Select } from "../primitives/Select";
import styles from "./FilterBuilder.module.css";

export type FilterFieldType = "text" | "number" | "boolean" | "date" | "enum";

export type FilterOperator =
  | "_eq"
  | "_neq"
  | "_in"
  | "_nin"
  | "_lt"
  | "_lte"
  | "_gt"
  | "_gte"
  | "_contains"
  | "_icontains"
  | "_starts_with"
  | "_ends_with"
  | "_between"
  | "_nbetween"
  | "_null"
  | "_nnull"
  | "_empty"
  | "_nempty";

export type FilterScalarValue = string | number | boolean;
export type FilterValue =
  | FilterScalarValue
  | readonly FilterScalarValue[]
  | { readonly from: string | number; readonly to: string | number };

export interface FilterChoice {
  label: string;
  value: FilterScalarValue;
}

export interface FilterFieldDefinition {
  id: string;
  label: string;
  type: FilterFieldType;
  operators: readonly FilterOperator[];
  choices?: readonly FilterChoice[];
}

export interface FilterRuleValue {
  kind: "condition";
  id: string;
  fieldId: string;
  operator: FilterOperator;
  value?: FilterValue;
}

export interface FilterGroupValue {
  kind: "group";
  id: string;
  logic: "and" | "or";
  children: readonly FilterNodeValue[];
}

export type FilterNodeValue = FilterRuleValue | FilterGroupValue;

export interface FilterBuilderProps {
  value: FilterGroupValue;
  fields: readonly FilterFieldDefinition[];
  onChange: (value: FilterGroupValue) => void;
  loading?: boolean;
  error?: string;
  maxDepth?: number;
  onClearAll?: () => void;
}

const NO_VALUE_OPERATORS = new Set<FilterOperator>([
  "_null",
  "_nnull",
  "_empty",
  "_nempty",
]);
const MULTI_VALUE_OPERATORS = new Set<FilterOperator>(["_in", "_nin"]);
const RANGE_OPERATORS = new Set<FilterOperator>(["_between", "_nbetween"]);

const OPERATOR_LABELS: Record<FilterOperator, string> = {
  _eq: "is",
  _neq: "is not",
  _in: "is any of",
  _nin: "is none of",
  _lt: "is before",
  _lte: "is on or before",
  _gt: "is after",
  _gte: "is on or after",
  _contains: "contains",
  _icontains: "contains",
  _starts_with: "starts with",
  _ends_with: "ends with",
  _between: "is between",
  _nbetween: "is not between",
  _null: "is missing",
  _nnull: "is set",
  _empty: "is empty",
  _nempty: "is not empty",
};

let nextNodeNumber = 0;

function nextNodeId(prefix: "condition" | "group"): string {
  nextNodeNumber += 1;
  return `${prefix}-${Date.now()}-${nextNodeNumber}`;
}

function defaultValue(
  field: FilterFieldDefinition,
  operator: FilterOperator,
): FilterValue | undefined {
  if (NO_VALUE_OPERATORS.has(operator)) return undefined;
  if (MULTI_VALUE_OPERATORS.has(operator)) return [];
  if (RANGE_OPERATORS.has(operator)) return { from: "", to: "" };
  if (field.type === "boolean") return true;
  return field.choices?.[0]?.value ?? "";
}

function makeRule(field: FilterFieldDefinition): FilterRuleValue {
  const operator = field.operators[0] ?? "_eq";
  return {
    kind: "condition",
    id: nextNodeId("condition"),
    fieldId: field.id,
    operator,
    value: defaultValue(field, operator),
  };
}

function makeGroup(field: FilterFieldDefinition): FilterGroupValue {
  return {
    kind: "group",
    id: nextNodeId("group"),
    logic: "or",
    children: [makeRule(field)],
  };
}

function updateGroup(
  group: FilterGroupValue,
  id: string,
  update: (group: FilterGroupValue) => FilterGroupValue,
): FilterGroupValue {
  if (group.id === id) return update(group);
  return {
    ...group,
    children: group.children.map((child) =>
      child.kind === "group" ? updateGroup(child, id, update) : child,
    ),
  };
}

function updateRule(
  group: FilterGroupValue,
  id: string,
  update: (rule: FilterRuleValue) => FilterRuleValue,
): FilterGroupValue {
  return {
    ...group,
    children: group.children.map((child) => {
      if (child.kind === "condition") {
        return child.id === id ? update(child) : child;
      }
      return updateRule(child, id, update);
    }),
  };
}

function removeNode(group: FilterGroupValue, id: string): FilterGroupValue {
  return {
    ...group,
    children: group.children
      .filter((child) => child.id !== id)
      .map((child) =>
        child.kind === "group" ? removeNode(child, id) : child,
      ),
  };
}

function isRangeValue(
  value: FilterValue | undefined,
): value is { readonly from: string | number; readonly to: string | number } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "from" in value &&
    "to" in value
  );
}

function conditionError(
  rule: FilterRuleValue,
  fields: readonly FilterFieldDefinition[],
): string | null {
  const field = fields.find((item) => item.id === rule.fieldId);
  if (!field) return "Choose a field.";
  if (!field.operators.includes(rule.operator)) return "Choose an operator.";
  if (NO_VALUE_OPERATORS.has(rule.operator)) return null;
  if (MULTI_VALUE_OPERATORS.has(rule.operator)) {
    return Array.isArray(rule.value) && rule.value.length > 0
      ? null
      : "Choose at least one value.";
  }
  if (RANGE_OPERATORS.has(rule.operator)) {
    return isRangeValue(rule.value) &&
      rule.value.from !== "" &&
      rule.value.to !== ""
      ? null
      : "Enter both ends of the range.";
  }
  return rule.value === undefined || rule.value === ""
    ? "Enter a value."
    : null;
}

export function isFilterTreeValid(
  group: FilterGroupValue,
  fields: readonly FilterFieldDefinition[],
): boolean {
  if (group.children.length === 0) return true;
  return group.children.every((child) =>
    child.kind === "condition"
      ? conditionError(child, fields) === null
      : isFilterTreeValid(child, fields),
  );
}

function FieldPicker({
  field,
  fields,
  onChange,
}: {
  field?: FilterFieldDefinition;
  fields: readonly FilterFieldDefinition[];
  onChange: (field: FilterFieldDefinition) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const matches = fields.filter((item) =>
    item.label.toLowerCase().includes(query.trim().toLowerCase()),
  );

  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      minWidth={220}
      maxHeight={260}
      panelClassName={styles.fieldPanel}
      role="listbox"
      ariaLabel="Filter fields"
      trigger={
        <button
          ref={triggerRef}
          type="button"
          className={styles.fieldTrigger}
          aria-label="Choose filter field"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
        >
          <span>{field?.label ?? "Choose field"}</span>
          <span aria-hidden>▾</span>
        </button>
      }
    >
      <label className={styles.fieldSearch}>
        <Icon name="search" size={14} />
        <input
          ref={searchRef}
          type="search"
          value={query}
          placeholder="Find a field…"
          aria-label="Find a field"
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <div className={styles.fieldOptions}>
        {matches.length > 0 ? (
          matches.map((item) => (
            <button
              key={item.id}
              type="button"
              className={styles.fieldOption}
              role="option"
              aria-selected={item.id === field?.id}
              onClick={() => {
                onChange(item);
                setOpen(false);
                setQuery("");
                window.requestAnimationFrame(() =>
                  triggerRef.current?.focus(),
                );
              }}
            >
              <span>{item.label}</span>
              {item.id === field?.id ? <Icon name="check" size={14} /> : null}
            </button>
          ))
        ) : (
          <span className={styles.fieldEmpty}>No matching fields</span>
        )}
      </div>
    </Popover>
  );
}

function MultiValueInput({
  field,
  value,
  onChange,
}: {
  field: FilterFieldDefinition;
  value: FilterValue | undefined;
  onChange: (value: FilterValue) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = Array.isArray(value) ? value : [];

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      minWidth={220}
      maxHeight={260}
      panelClassName={styles.multiPanel}
      trigger={
        <button
          type="button"
          className={styles.multiTrigger}
          aria-label={`Choose ${field.label} values`}
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
        >
          <span>
            {selected.length === 0
              ? "Choose values"
              : `${selected.length} selected`}
          </span>
          <span aria-hidden>▾</span>
        </button>
      }
    >
      {(field.choices ?? []).map((choice) => {
        const checked = selected.includes(choice.value);
        return (
          <Checkbox
            key={String(choice.value)}
            checked={checked}
            label={choice.label}
            onChange={() =>
              onChange(
                checked
                  ? selected.filter((item) => item !== choice.value)
                  : [...selected, choice.value],
              )
            }
          />
        );
      })}
    </Popover>
  );
}

function RangeInput({
  field,
  value,
  onChange,
}: {
  field: FilterFieldDefinition;
  value: FilterValue | undefined;
  onChange: (value: FilterValue) => void;
}) {
  const range = isRangeValue(value) ? value : { from: "", to: "" };
  const type = field.type === "number" ? "number" : "date";
  const convert = (raw: string): string | number =>
    field.type === "number" && raw !== "" ? Number(raw) : raw;

  return (
    <div className={styles.range}>
      <Input
        small
        type={type}
        value={range.from}
        aria-label={`${field.label} range start`}
        onChange={(event) =>
          onChange({ ...range, from: convert(event.target.value) })
        }
      />
      <span>to</span>
      <Input
        small
        type={type}
        value={range.to}
        aria-label={`${field.label} range end`}
        onChange={(event) =>
          onChange({ ...range, to: convert(event.target.value) })
        }
      />
    </div>
  );
}

function ValueInput({
  field,
  rule,
  onChange,
}: {
  field: FilterFieldDefinition;
  rule: FilterRuleValue;
  onChange: (value: FilterValue | undefined) => void;
}) {
  if (NO_VALUE_OPERATORS.has(rule.operator)) {
    return <span className={styles.emptyValue}>No value needed</span>;
  }
  if (MULTI_VALUE_OPERATORS.has(rule.operator)) {
    return (
      <MultiValueInput
        field={field}
        value={rule.value}
        onChange={onChange}
      />
    );
  }
  if (RANGE_OPERATORS.has(rule.operator)) {
    return (
      <RangeInput field={field} value={rule.value} onChange={onChange} />
    );
  }
  if (field.type === "enum") {
    return (
      <Select
        small
        ariaLabel={`${field.label} value`}
        value={String(rule.value ?? "")}
        options={(field.choices ?? []).map((choice) => ({
          label: choice.label,
          value: String(choice.value),
        }))}
        onChange={(value) => onChange(value)}
      />
    );
  }
  if (field.type === "boolean") {
    return (
      <Select
        small
        ariaLabel={`${field.label} value`}
        value={String(rule.value ?? true)}
        options={[
          { label: "Yes", value: "true" },
          { label: "No", value: "false" },
        ]}
        onChange={(value) => onChange(value === "true")}
      />
    );
  }

  return (
    <Input
      small
      type={
        field.type === "number"
          ? "number"
          : field.type === "date"
            ? "date"
            : "text"
      }
      value={String(rule.value ?? "")}
      aria-label={`${field.label} value`}
      onChange={(event) =>
        onChange(
          field.type === "number" && event.target.value !== ""
            ? Number(event.target.value)
            : event.target.value,
        )
      }
    />
  );
}

function RuleEditor({
  rule,
  root,
  fields,
  onChange,
}: {
  rule: FilterRuleValue;
  root: FilterGroupValue;
  fields: readonly FilterFieldDefinition[];
  onChange: (value: FilterGroupValue) => void;
}) {
  const ruleRef = useRef<HTMLDivElement>(null);
  const field = fields.find((item) => item.id === rule.fieldId);
  const error = conditionError(rule, fields);

  const removeRule = () => {
    const builder = ruleRef.current?.closest<HTMLElement>(
      "[data-filter-builder]",
    );
    const removeButtons = Array.from(
      builder?.querySelectorAll<HTMLButtonElement>(
        'button[aria-label="Remove filter"]',
      ) ?? [],
    );
    const currentIndex = removeButtons.findIndex((button) =>
      ruleRef.current?.contains(button),
    );
    onChange(removeNode(root, rule.id));
    window.requestAnimationFrame(() => {
      const remainingButtons = Array.from(
        builder?.querySelectorAll<HTMLButtonElement>(
          'button[aria-label="Remove filter"]',
        ) ?? [],
      );
      const nextButton =
        remainingButtons[Math.min(currentIndex, remainingButtons.length - 1)];
      const addButton = builder?.querySelector<HTMLButtonElement>(
        'button[data-add-filter="true"]',
      );
      (nextButton ?? addButton)?.focus();
    });
  };

  return (
    <div ref={ruleRef} className={styles.ruleWrap}>
      <div className={styles.rule}>
        <FieldPicker
          field={field}
          fields={fields}
          onChange={(nextField) => {
            const operator = nextField.operators[0] ?? "_eq";
            onChange(
              updateRule(root, rule.id, (current) => ({
                ...current,
                fieldId: nextField.id,
                operator,
                value: defaultValue(nextField, operator),
              })),
            );
          }}
        />
        <Select
          small
          ariaLabel={`Operator for ${field?.label ?? "filter"}`}
          value={rule.operator}
          options={(field?.operators ?? []).map((operator) => ({
            label: OPERATOR_LABELS[operator],
            value: operator,
          }))}
          onChange={(value) => {
            if (!field) return;
            const operator = value as FilterOperator;
            onChange(
              updateRule(root, rule.id, (current) => ({
                ...current,
                operator,
                value: defaultValue(field, operator),
              })),
            );
          }}
        />
        {field ? (
          <ValueInput
            field={field}
            rule={rule}
            onChange={(value) =>
              onChange(
                updateRule(root, rule.id, (current) => ({
                  ...current,
                  value,
                })),
              )
            }
          />
        ) : (
          <span className={styles.emptyValue}>Choose a field</span>
        )}
        <div className={styles.ruleActions}>
          <IconButton
            icon="x"
            size="sm"
            variant="ghost"
            label="Remove filter"
            onClick={removeRule}
          />
        </div>
      </div>
      {error ? <span className={styles.ruleError}>{error}</span> : null}
    </div>
  );
}

function GroupEditor({
  group,
  root,
  fields,
  onChange,
  depth = 1,
  maxDepth,
  onClearAll,
}: {
  group: FilterGroupValue;
  root: FilterGroupValue;
  fields: readonly FilterFieldDefinition[];
  onChange: (value: FilterGroupValue) => void;
  depth?: number;
  maxDepth: number;
  onClearAll?: () => void;
}) {
  const firstField = fields[0];
  const patch = (update: (current: FilterGroupValue) => FilterGroupValue) =>
    onChange(updateGroup(root, group.id, update));

  return (
    <div
      className={`${styles.group} ${depth > 1 ? styles.groupNested : ""}`}
      data-filter-group="true"
    >
      <div className={styles.groupHeader}>
        <div className={styles.logic}>
          <span>Match</span>
          <div className={styles.logicSelect}>
            <Select
              small
              ariaLabel="Match logic"
              value={group.logic}
              options={[
                { label: "all", value: "and" },
                { label: "any", value: "or" },
              ]}
              onChange={(logic) =>
                patch((current) => ({
                  ...current,
                  logic: logic === "or" ? "or" : "and",
                }))
              }
            />
          </div>
        </div>
        {depth > 1 ? (
          <IconButton
            icon="x"
            size="sm"
            variant="ghost"
            label="Remove group"
            onClick={() => onChange(removeNode(root, group.id))}
          />
        ) : null}
      </div>

      {group.children.map((child) =>
        child.kind === "condition" ? (
          <RuleEditor
            key={child.id}
            rule={child}
            root={root}
            fields={fields}
            onChange={onChange}
          />
        ) : (
          <GroupEditor
            key={child.id}
            group={child}
            root={root}
            fields={fields}
            onChange={onChange}
            depth={depth + 1}
            maxDepth={maxDepth}
          />
        ),
      )}

      <div className={styles.actions}>
        <button
          type="button"
          className={styles.addAction}
          data-add-filter="true"
          disabled={!firstField}
          onClick={() =>
            firstField &&
            patch((current) => ({
              ...current,
              children: [...current.children, makeRule(firstField)],
            }))
          }
        >
          <Icon name="plus" size={14} />
          Filter
        </button>
        <button
          type="button"
          className={styles.addAction}
          disabled={!firstField || depth >= maxDepth}
          onClick={() =>
            firstField &&
            patch((current) => ({
              ...current,
              children: [...current.children, makeGroup(firstField)],
            }))
          }
        >
          <Icon name="plus" size={14} />
          Group
        </button>
        {onClearAll ? (
          <button
            type="button"
            className={`${styles.addAction} ${styles.clearAction}`}
            disabled={group.children.length === 0}
            onClick={onClearAll}
          >
            <Icon name="x" size={14} />
            Clear all
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function FilterBuilder({
  value,
  fields,
  onChange,
  loading = false,
  error,
  maxDepth = 5,
  onClearAll,
}: FilterBuilderProps) {
  if (loading) {
    return (
      <div className={styles.state} role="status" aria-live="polite">
        <Icon name="loader" size={18} />
        <span>Loading filter fields…</span>
      </div>
    );
  }
  if (error) {
    return (
      <div className={styles.state} role="alert">
        <Icon name="warning" size={18} />
        <span>{error}</span>
      </div>
    );
  }
  if (fields.length === 0) {
    return (
      <div className={styles.state}>
        <Icon name="filter" size={18} />
        <span>No filters are available for this view.</span>
      </div>
    );
  }

  return (
    <div className={styles.root} data-filter-builder="true">
      <GroupEditor
        group={value}
        root={value}
        fields={fields}
        onChange={onChange}
        maxDepth={maxDepth}
        onClearAll={onClearAll}
      />
    </div>
  );
}

export function countFilterRules(
  group: FilterGroupValue | null,
  fields?: readonly FilterFieldDefinition[],
): number {
  if (!group) return 0;
  return group.children.reduce((count, child) => {
    if (child.kind === "group") {
      return count + countFilterRules(child, fields);
    }
    return count + (!fields || conditionError(child, fields) === null ? 1 : 0);
  }, 0);
}
