import {
  CollectionControls,
  type CollectionSortField,
} from "../../inputs/CollectionControls";
import type { FilterFieldDefinition } from "../../inputs/FilterBuilder";
import { useCollectionQuery } from "../../inputs/collectionQuery";
import styles from "./LayoutKanban.module.css";

export interface KanbanCard {
  id: string;
  title: string;
  tag?: string;
  tagColor?: string;
  tagBg?: string;
  assignee?: string;
  /** Extra values that filters and sorts can read by field id. */
  fields?: Record<string, string | number | string[]>;
}

export interface KanbanColumn {
  id: string;
  title: string;
  cards: KanbanCard[];
}

export interface LayoutKanbanProps {
  columns: KanbanColumn[];
  showControls?: boolean;
  searchPlaceholder?: string;
  filterFields?: readonly FilterFieldDefinition[];
  sortFields?: readonly CollectionSortField[];
}

const DEFAULT_SORT_FIELDS: CollectionSortField[] = [
  { id: "title", label: "Title", kind: "alpha" },
];

function kanbanValue(card: KanbanCard, fieldId: string): unknown {
  return card.fields?.[fieldId] ?? card[fieldId as keyof KanbanCard];
}

export function LayoutKanban({
  columns,
  showControls = true,
  searchPlaceholder = "Search cards…",
  filterFields,
  sortFields = DEFAULT_SORT_FIELDS,
}: LayoutKanbanProps) {
  const query = useCollectionQuery<KanbanCard>({
    searchText: (card) => [
      card.title,
      card.tag,
      card.assignee,
      ...Object.values(card.fields ?? {}),
    ],
    searchPlaceholder,
    filterFields,
    sortFields,
    sortLabel: "Sort cards",
    getValue: kanbanValue,
  });

  return (
    <div className={styles.wrapper}>
      {showControls ? (
        <div className={styles.toolbar}>
          <CollectionControls {...query.controls} />
        </div>
      ) : null}
      <div className={styles.root}>
        {columns.map((col) => {
          const cards = showControls ? query.apply(col.cards) : col.cards;
          return (
            <div key={col.id} className={styles.column}>
              <div className={styles.columnHeader}>
                <span className={styles.columnTitle}>{col.title}</span>
                <span className={styles.columnCount}>{cards.length}</span>
              </div>
              <div className={styles.columnBody}>
                {cards.map((card) => (
                  <div key={card.id} className={styles.card}>
                    <p className={styles.cardTitle}>{card.title}</p>
                    <div className={styles.cardMeta}>
                      {card.tag ? (
                        <span
                          className={styles.cardTag}
                          style={{ color: card.tagColor, background: card.tagBg }}
                        >
                          {card.tag}
                        </span>
                      ) : <span />}
                      {card.assignee && (
                        <span className={styles.cardAvatar}>{card.assignee}</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
