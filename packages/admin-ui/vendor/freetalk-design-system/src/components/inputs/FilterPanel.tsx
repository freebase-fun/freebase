import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chip } from "../primitives/Chip";
import styles from "./FilterPanel.module.css";

export interface FilterItem {
  id: string;
  label: string;
  active?: boolean;
}

export interface FilterPanelProps {
  filters: FilterItem[];
  onToggle?: (id: string) => void;
  ariaLabel?: string;
}

function initialActive(filters: FilterItem[]): Set<string> {
  return new Set(filters.filter((f) => f.active).map((f) => f.id));
}

export function FilterPanel({ filters, onToggle, ariaLabel = "Filters" }: FilterPanelProps) {
  const [activeIds, setActiveIds] = useState(() => initialActive(filters));
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  const controlledKey = useMemo(
    () =>
      filters
        .map((f) => `${f.id}:${f.active === undefined ? "u" : f.active ? "1" : "0"}`)
        .join("|"),
    [filters],
  );

  useEffect(() => {
    const list = filtersRef.current;
    if (list.some((f) => f.active !== undefined)) {
      setActiveIds(initialActive(list));
    }
  }, [controlledKey]);

  const handleChipClick = useCallback(
    (id: string) => {
      setActiveIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      onToggle?.(id);
    },
    [onToggle],
  );

  return (
    <div className={styles.bar} role="toolbar" aria-label={ariaLabel}>
      {filters.map((f) => (
        <Chip
          key={f.id}
          label={f.label}
          outlined
          active={activeIds.has(f.id)}
          onClick={() => handleChipClick(f.id)}
        />
      ))}
    </div>
  );
}
