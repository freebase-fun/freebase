import { useState } from "react";
import type {
  CollectionControlsProps,
  CollectionSortField,
  CollectionSortRule,
} from "./CollectionControls";
import type {
  FilterFieldDefinition,
  FilterGroupValue,
  FilterRuleValue,
  FilterScalarValue,
} from "./FilterBuilder";

export type CollectionValueGetter<T> = (item: T, fieldId: string) => unknown;

const defaultGetter = <T,>(item: T, fieldId: string) =>
  (item as Record<string, unknown>)[fieldId];

function toList(value: unknown): string[] {
  if (value == null) return [];
  if (Array.isArray(value)) return value.map((entry) => String(entry));
  return [String(value)];
}

function matchesCondition(actualRaw: unknown, rule: FilterRuleValue): boolean {
  const actual = toList(actualRaw);
  const expected = rule.value;
  const expectedList = Array.isArray(expected)
    ? (expected as readonly FilterScalarValue[]).map(String)
    : expected == null || typeof expected === "object"
      ? []
      : [String(expected)];
  const text = actual.join(" ").toLocaleLowerCase();
  const needle = (expectedList[0] ?? "").toLocaleLowerCase();
  const numeric = Number(actual[0]);
  const target = Number(expectedList[0]);
  const range =
    expected &&
    typeof expected === "object" &&
    "from" in expected &&
    "to" in expected
      ? expected
      : null;
  const compare = (left: unknown, right: unknown) => {
    const leftNumber = Number(left);
    const rightNumber = Number(right);
    return Number.isFinite(leftNumber) && Number.isFinite(rightNumber)
      ? leftNumber - rightNumber
      : String(left ?? "").localeCompare(String(right ?? ""), undefined, {
          numeric: true,
        });
  };

  switch (rule.operator) {
    case "_eq":
      return actual.includes(expectedList[0] ?? "");
    case "_neq":
      return !actual.includes(expectedList[0] ?? "");
    case "_in":
      return expectedList.some((value) => actual.includes(value));
    case "_nin":
      return !expectedList.some((value) => actual.includes(value));
    case "_contains":
    case "_icontains":
      return text.includes(needle);
    case "_starts_with":
      return text.startsWith(needle);
    case "_ends_with":
      return text.endsWith(needle);
    case "_lt":
      return numeric < target;
    case "_lte":
      return numeric <= target;
    case "_gt":
      return numeric > target;
    case "_gte":
      return numeric >= target;
    case "_between":
      return (
        range !== null &&
        compare(actual[0], range.from) >= 0 &&
        compare(actual[0], range.to) <= 0
      );
    case "_nbetween":
      return (
        range !== null &&
        (compare(actual[0], range.from) < 0 ||
          compare(actual[0], range.to) > 0)
      );
    case "_null":
      return actualRaw == null;
    case "_nnull":
      return actualRaw != null;
    case "_empty":
      return actual.length === 0 || text.length === 0;
    case "_nempty":
      return actual.length > 0 && text.length > 0;
    default:
      return true;
  }
}

export function matchesCollectionFilter<T>(
  item: T,
  group: FilterGroupValue | null,
  getValue: CollectionValueGetter<T> = defaultGetter,
): boolean {
  if (!group || group.children.length === 0) return true;
  const results = group.children.map((child) =>
    child.kind === "group"
      ? matchesCollectionFilter(item, child, getValue)
      : matchesCondition(getValue(item, child.fieldId), child),
  );
  return group.logic === "and"
    ? results.every(Boolean)
    : results.some(Boolean);
}

export function matchesCollectionSearch(
  query: string,
  ...values: unknown[]
): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return values
    .flatMap(toList)
    .some((value) => value.toLocaleLowerCase().includes(needle));
}

export function sortCollection<T>(
  items: readonly T[],
  sort: CollectionSortRule | null,
  getValue: CollectionValueGetter<T> = defaultGetter,
): T[] {
  if (!sort) return [...items];
  return [...items].sort((left, right) => {
    const a = getValue(left, sort.fieldId);
    const b = getValue(right, sort.fieldId);
    const comparison =
      typeof a === "number" && typeof b === "number"
        ? a - b
        : String(a ?? "").localeCompare(String(b ?? ""), undefined, {
            numeric: true,
          });
    return sort.direction === "asc" ? comparison : -comparison;
  });
}

export interface CollectionQueryOptions<T> {
  searchText: (item: T) => unknown[];
  searchPlaceholder?: string;
  filterFields?: readonly FilterFieldDefinition[];
  sortFields?: readonly CollectionSortField[];
  sortLabel?: string;
  getValue?: CollectionValueGetter<T>;
}

/** Local search, filter, and sort state for a browse layout. */
export function useCollectionQuery<T>({
  searchText,
  searchPlaceholder = "Search…",
  filterFields = [],
  sortFields = [],
  sortLabel,
  getValue = defaultGetter,
}: CollectionQueryOptions<T>) {
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<FilterGroupValue | null>(null);
  const [sort, setSort] = useState<CollectionSortRule | null>(null);

  const controls: CollectionControlsProps = {
    search: { value: search, onChange: setSearch, placeholder: searchPlaceholder },
    filter:
      filterFields.length > 0
        ? { value: filters, fields: filterFields, onChange: setFilters }
        : undefined,
    sort:
      sortFields.length > 0
        ? { value: sort, fields: sortFields, onChange: setSort, label: sortLabel }
        : undefined,
  };

  const matches = (item: T) =>
    matchesCollectionSearch(search, ...searchText(item)) &&
    matchesCollectionFilter(item, filters, getValue);

  const apply = (items: readonly T[]) =>
    sortCollection(items.filter(matches), sort, getValue);

  return { controls, matches, apply, active: !!search.trim() || !!filters };
}
