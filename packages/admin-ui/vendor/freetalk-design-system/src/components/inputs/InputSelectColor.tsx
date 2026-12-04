import { useState } from "react";
import styles from "./InputSelectColor.module.css";

export interface InputSelectColorProps {
  value?: string;
  presets?: string[];
}

const defaultPresets = [
  "#6644FF", "#3399FF", "#2ECDA7", "#FFC23B",
  "#FF6F91", "#E35169", "#A855F7", "#F97316",
  "#64748B", "#1E293B", "#FFFFFF", "#000000",
];

export function InputSelectColor({
  value: initialValue,
  presets = defaultPresets,
}: InputSelectColorProps) {
  const [selected, setSelected] = useState(initialValue ?? presets[0] ?? "#6644FF");

  return (
    <div className={styles.wrapper}>
      <div className={styles.grid}>
        {presets.map((color) => (
          <button
            key={color}
            type="button"
            className={`${styles.swatch} ${color === selected ? styles.swatchActive : ""}`}
            style={{ backgroundColor: color }}
            onClick={() => setSelected(color)}
            aria-label={color}
          >
            {color === selected && (
              <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden>
                <path
                  d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"
                  fill={isLight(color) ? "#000" : "#fff"}
                />
              </svg>
            )}
          </button>
        ))}
      </div>
      <div className={styles.inputRow}>
        <span
          className={styles.preview}
          style={{ backgroundColor: selected }}
        />
        <input
          className={styles.hexInput}
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
          spellCheck={false}
        />
      </div>
    </div>
  );
}

function isLight(hex: string): boolean {
  const c = hex.replace("#", "");
  if (c.length < 6) return false;
  const r = parseInt(c.slice(0, 2), 16);
  const g = parseInt(c.slice(2, 4), 16);
  const b = parseInt(c.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 160;
}
