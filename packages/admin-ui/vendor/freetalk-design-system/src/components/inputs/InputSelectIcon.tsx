import { useState, useMemo } from "react";
import { Icon, iconNames } from "../primitives/Icon";
import styles from "./InputSelectIcon.module.css";

export interface InputSelectIconProps {
  value?: string;
}

export function InputSelectIcon({ value: initialValue }: InputSelectIconProps) {
  const [selected, setSelected] = useState(initialValue ?? "");
  const [search, setSearch] = useState("");

  const filtered = useMemo(
    () =>
      search
        ? iconNames.filter((n) => n.toLowerCase().includes(search.toLowerCase()))
        : iconNames,
    [search],
  );

  return (
    <div className={styles.wrapper}>
      <div className={styles.searchRow}>
        <Icon name="search" size={18} />
        <input
          className={styles.searchInput}
          placeholder="Search icons…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <div className={styles.grid}>
        {filtered.map((name) => (
          <button
            key={name}
            type="button"
            className={`${styles.iconBtn} ${name === selected ? styles.iconBtnActive : ""}`}
            onClick={() => setSelected(name)}
            title={name}
          >
            <Icon name={name} size={20} />
          </button>
        ))}
      </div>
      {selected && (
        <div className={styles.selectedRow}>
          <Icon name={selected} size={18} />
          <span className={styles.selectedLabel}>{selected}</span>
        </div>
      )}
    </div>
  );
}
