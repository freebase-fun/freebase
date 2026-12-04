import { type ReactNode, useState, useEffect } from "react";
import styles from "./FancySelect.module.css";

export interface FancySelectOption {
  icon: ReactNode;
  title: string;
  description: string;
}

export interface FancySelectProps {
  options: FancySelectOption[];
  selected?: number;
  onSelect?: (index: number) => void;
}

export function FancySelect({ options, selected: controlledSelected, onSelect }: FancySelectProps) {
  const [internalSelected, setInternalSelected] = useState(controlledSelected ?? 0);

  useEffect(() => {
    if (controlledSelected !== undefined) setInternalSelected(controlledSelected);
  }, [controlledSelected]);

  const active = internalSelected;

  return (
    <div className={styles.grid} role="listbox">
      {options.map((opt, i) => {
        const cls = [styles.option, i === active && styles.selected]
          .filter(Boolean)
          .join(" ");
        return (
          <div
            key={i}
            className={cls}
            role="option"
            aria-selected={i === active}
            onClick={() => { setInternalSelected(i); onSelect?.(i); }}
          >
            {opt.icon}
            <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
              <p className={styles.optionTitle}>{opt.title}</p>
              <p className={styles.optionDesc}>{opt.description}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}
