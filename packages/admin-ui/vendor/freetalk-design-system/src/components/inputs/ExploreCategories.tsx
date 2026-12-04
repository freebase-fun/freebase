import { type ReactNode, useState } from "react";
import { CategoryItem } from "../displays/CategoryItem";
import styles from "./ExploreCategories.module.css";

export interface ExploreCategoryItem {
  label: string;
  icon?: ReactNode;
  count?: number;
  active?: boolean;
}

export interface ExploreCategoriesProps {
  categories: ExploreCategoryItem[];
  onSelect?: (index: number) => void;
}

export function ExploreCategories({ categories, onSelect }: ExploreCategoriesProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(() => {
    const initial = categories.findIndex((c) => c.active);
    return initial >= 0 ? initial : null;
  });

  return (
    <nav className={styles.root} aria-label="Categories">
      <header className={styles.header}>
        <h2 className={styles.heading}>Categories</h2>
      </header>
      <div className={styles.list}>
        {categories.map((cat, index) => {
          const active = activeIndex === index;
          return (
            <button
              key={`${cat.label}-${index}`}
              type="button"
              className={styles.itemButton}
              onClick={() => {
                setActiveIndex(index);
                onSelect?.(index);
              }}
            >
              <CategoryItem
                label={cat.label}
                icon={cat.icon}
                count={cat.count}
                active={active}
              />
            </button>
          );
        })}
      </div>
    </nav>
  );
}
