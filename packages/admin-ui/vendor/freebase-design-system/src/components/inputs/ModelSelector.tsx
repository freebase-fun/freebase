import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../primitives/Icon";
import styles from "./ModelSelector.module.css";

export interface ModelOption {
  id: string;
  label: string;
  description?: string;
}

export interface ModelSelectorProps {
  models: ModelOption[];
  selected: string;
  onChange?: (id: string) => void;
}

export function ModelSelector({ models, selected, onChange }: ModelSelectorProps) {
  const [open, setOpen] = useState(false);
  const [currentId, setCurrentId] = useState(selected);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setCurrentId(selected);
  }, [selected]);

  useEffect(() => {
    if (!open) return;
    function close(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const current = models.find((m) => m.id === currentId);

  const select = useCallback(
    (id: string) => {
      setCurrentId(id);
      onChange?.(id);
      setOpen(false);
    },
    [onChange],
  );

  const triggerLabel = current?.label ?? "";

  return (
    <div className={styles.root} ref={rootRef}>
      <button
        type="button"
        className={styles.trigger}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Select model"
      >
        <span className={styles.triggerPrefix} aria-hidden>
          <Icon name="sparkles" size={14} />
        </span>
        <span className={styles.triggerLabel}>{triggerLabel}</span>
        <span className={styles.chevron} aria-hidden>
          <Icon name="chevron-down" size={16} />
        </span>
      </button>
      {open && (
        <div className={styles.dropdown} role="listbox">
          {models.map((m) => (
            <button
              key={m.id}
              type="button"
              role="option"
              aria-selected={m.id === currentId}
              className={[
                styles.option,
                m.id === currentId && styles.optionSelected,
              ]
                .filter(Boolean)
                .join(" ")}
              onClick={() => select(m.id)}
            >
              <span className={styles.optionName}>{m.label}</span>
              {m.description ? (
                <span className={styles.optionDesc}>{m.description}</span>
              ) : null}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
