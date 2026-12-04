import {
  CollectionControls,
  type CollectionSortField,
} from "../../inputs/CollectionControls";
import type { FilterFieldDefinition } from "../../inputs/FilterBuilder";
import { useCollectionQuery } from "../../inputs/collectionQuery";
import styles from "./LayoutCards.module.css";

export interface CardItem {
  id: string;
  title: string;
  subtitle?: string;
  imageUrl?: string;
  tags?: string[];
  /** Extra values that filters and sorts can read by field id. */
  fields?: Record<string, string | number | string[]>;
}

export interface LayoutCardsProps {
  items: CardItem[];
  onItemClick?: (item: CardItem) => void;
  showControls?: boolean;
  searchPlaceholder?: string;
  filterFields?: readonly FilterFieldDefinition[];
  sortFields?: readonly CollectionSortField[];
}

const DEFAULT_SORT_FIELDS: CollectionSortField[] = [
  { id: "title", label: "Title", kind: "alpha" },
];

function cardValue(item: CardItem, fieldId: string): unknown {
  return item.fields?.[fieldId] ?? item[fieldId as keyof CardItem];
}

export function LayoutCards({
  items,
  onItemClick,
  showControls = true,
  searchPlaceholder = "Search…",
  filterFields,
  sortFields = DEFAULT_SORT_FIELDS,
}: LayoutCardsProps) {
  const query = useCollectionQuery<CardItem>({
    searchText: (item) => [
      item.title,
      item.subtitle,
      item.tags,
      ...Object.values(item.fields ?? {}),
    ],
    searchPlaceholder,
    filterFields,
    sortFields,
    sortLabel: "Sort cards",
    getValue: cardValue,
  });
  const visible = showControls ? query.apply(items) : items;

  return (
    <div className={styles.wrapper}>
      {showControls ? (
        <div className={styles.toolbar}>
          <CollectionControls {...query.controls} />
        </div>
      ) : null}
      <div className={styles.root}>
        {visible.map((item) => (
          <div
            key={item.id}
            className={styles.card}
            tabIndex={0}
            onClick={() => onItemClick?.(item)}
            onKeyDown={(e) => e.key === "Enter" && onItemClick?.(item)}
            role="button"
          >
            <div className={styles.imagePlaceholder}>
              {item.imageUrl ? (
                <img src={item.imageUrl} alt={item.title} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
              ) : (
                <svg width={32} height={32} viewBox="0 0 24 24" fill="currentColor" opacity={0.4}>
                  <path d="M21 19V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z" />
                </svg>
              )}
            </div>
            <div className={styles.body}>
              <h3 className={styles.title}>{item.title}</h3>
              {item.subtitle && <p className={styles.subtitle}>{item.subtitle}</p>}
            </div>
            {item.tags && item.tags.length > 0 && (
              <div className={styles.tags}>
                {item.tags.map((tag) => (
                  <span key={tag} className={styles.tag}>{tag}</span>
                ))}
              </div>
            )}
          </div>
        ))}
        {visible.length === 0 ? (
          <p className={styles.empty}>No matching items</p>
        ) : null}
      </div>
    </div>
  );
}
