import { type ReactNode, useState } from "react";
import { CategoryItem } from "../displays/CategoryItem";
import styles from "./SettingsCategories.module.css";

export interface SettingsCategorySection {
  label: string;
  icon?: ReactNode;
  active?: boolean;
}

export interface SettingsCategoriesProps {
  sections: SettingsCategorySection[];
  onSelect?: (index: number) => void;
}

export function SettingsCategories({ sections, onSelect }: SettingsCategoriesProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(() => {
    const initial = sections.findIndex((s) => s.active);
    return initial >= 0 ? initial : null;
  });

  return (
    <nav className={styles.root} aria-label="Settings sections">
      <div className={styles.list}>
        {sections.map((section, index) => {
          const active = activeIndex === index;
          return (
            <button
              key={`${section.label}-${index}`}
              type="button"
              className={styles.itemButton}
              onClick={() => {
                setActiveIndex(index);
                onSelect?.(index);
              }}
            >
              <CategoryItem
                label={section.label}
                icon={section.icon}
                active={active}
              />
            </button>
          );
        })}
      </div>
    </nav>
  );
}
