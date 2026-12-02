import { ExploreContentCard, type ExploreContentType } from "../displays/ExploreContentCard";
import styles from "./ExploreContentListPage.module.css";

export interface ExploreContentListItem {
  id: string;
  href: string;
  title: string;
  description?: string;
  coverImageUrl?: string;
  meta?: string;
  tags?: string[];
}

export interface ExploreContentListPageProps {
  title: string;
  type: Extract<ExploreContentType, "course" | "article" | "video">;
  items: ExploreContentListItem[];
  emptyMessage: string;
}

/** Grid page for one Explore content type (/explore/articles, /courses, /videos). */
export function ExploreContentListPage({ title, type, items, emptyMessage }: ExploreContentListPageProps) {
  return (
    <div className={styles.root}>
      <h1 className={styles.title}>{title}</h1>
      <div className={styles.grid}>
        {items.map((item) => (
          <a key={item.id} href={item.href} className={styles.link}>
            <ExploreContentCard
              type={type}
              title={item.title}
              description={item.description}
              coverImageUrl={item.coverImageUrl}
              meta={item.meta}
              tags={item.tags}
            />
          </a>
        ))}
      </div>
      {items.length === 0 && <p className={styles.empty}>{emptyMessage}</p>}
    </div>
  );
}
