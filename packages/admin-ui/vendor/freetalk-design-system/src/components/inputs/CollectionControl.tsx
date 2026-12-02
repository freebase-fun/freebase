import { DropdownItem, DropdownMenu } from "../primitives/DropdownMenu";
import { Icon } from "../primitives/Icon";
import { IconButton } from "../primitives/IconButton";
import styles from "./CollectionControl.module.css";

export interface CollectionControlOption {
  value: string;
  label: string;
}

export interface CollectionControlProps {
  kind: "sort" | "group";
  value?: string;
  options: CollectionControlOption[];
  onChange?: (value: string | undefined) => void;
  emptyLabel?: string;
}

export function CollectionControl({
  kind,
  value,
  options,
  onChange,
  emptyLabel = kind === "sort" ? "Sort" : "Group",
}: CollectionControlProps) {
  const selected = options.find((option) => option.value === value);
  const icon = kind === "sort" ? "sort-asc" : "layers";
  const triggerClass = [
    styles.trigger,
    selected && styles.triggerActive,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <DropdownMenu
      trigger={
        <span className={triggerClass}>
          <Icon name={icon} size={15} />
          <span className={styles.label}>
            {selected ? `${emptyLabel}: ${selected.label}` : emptyLabel}
          </span>
          <span className={styles.chevron} aria-hidden>▾</span>
        </span>
      }
    >
      {options.map((option) => (
        <DropdownItem key={option.value} onClick={() => onChange?.(option.value)}>
          <span className={styles.option}>
            <span>{option.label}</span>
            {option.value === value ? <Icon name="check" size={14} /> : null}
          </span>
        </DropdownItem>
      ))}
      {value != null ? (
        <DropdownItem onClick={() => onChange?.(undefined)}>
          Clear {emptyLabel.toLowerCase()}
        </DropdownItem>
      ) : null}
    </DropdownMenu>
  );
}

export interface SortControlProps
  extends Omit<CollectionControlProps, "kind" | "emptyLabel"> {
  emptyLabel?: string;
}

export function SortControl({
  emptyLabel = "Sort",
  ...props
}: SortControlProps) {
  return <CollectionControl kind="sort" emptyLabel={emptyLabel} {...props} />;
}

export interface GroupControlProps
  extends Omit<CollectionControlProps, "kind" | "emptyLabel"> {
  emptyLabel?: string;
}

export function GroupControl({
  emptyLabel = "Group",
  ...props
}: GroupControlProps) {
  return <CollectionControl kind="group" emptyLabel={emptyLabel} {...props} />;
}

export interface CardSortControlProps {
  field: string;
  direction: "asc" | "desc";
  fields: CollectionControlOption[];
  onFieldChange?: (field: string) => void;
  onDirectionChange?: (direction: "asc" | "desc") => void;
}

export function CardSortControl({
  field,
  direction,
  fields,
  onFieldChange,
  onDirectionChange,
}: CardSortControlProps) {
  const selected = fields.find((option) => option.value === field);
  return (
    <div className={styles.cardSort}>
      <DropdownMenu
        trigger={
          <span className={styles.sortField}>
            <span className={styles.label}>{selected?.label ?? field}</span>
            <span className={styles.chevron} aria-hidden>▾</span>
          </span>
        }
      >
        {fields.map((option) => (
          <DropdownItem key={option.value} onClick={() => onFieldChange?.(option.value)}>
            <span className={styles.option}>
              <span>{option.label}</span>
              {option.value === field ? <Icon name="check" size={14} /> : null}
            </span>
          </DropdownItem>
        ))}
      </DropdownMenu>
      <IconButton
        icon={direction === "asc" ? "sort-asc" : "sort-desc"}
        size="sm"
        variant="ghost"
        label={direction === "asc" ? "Sort descending" : "Sort ascending"}
        onClick={() => onDirectionChange?.(direction === "asc" ? "desc" : "asc")}
      />
    </div>
  );
}
