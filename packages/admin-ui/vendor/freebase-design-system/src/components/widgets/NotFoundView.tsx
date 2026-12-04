import { Icon } from "../primitives/Icon";
import styles from "./NotFoundView.module.css";

export interface NotFoundFeaturedWord {
  term: string;
  preview: string;
}

export interface NotFoundViewProps {
  featuredWord?: NotFoundFeaturedWord;
  homeHref?: string;
}

/** 404 page with discovery cards. */
export function NotFoundView({
  featuredWord = { term: "serendipity", preview: "Finding something good by chance" },
  homeHref = "/",
}: NotFoundViewProps) {
  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.fourOhFour}>404</h1>
        <h2 className={styles.title}>Page not found</h2>
        <p className={styles.description}>
          We couldn&apos;t find that page, but here&apos;s some cool stuff you might like.
        </p>
      </div>

      <div className={styles.ctaSection}>
        <p className={styles.ctaLabel}>Discover more</p>

        <div className={styles.grid}>
          <a href={`/dictionary/${featuredWord.term}`} className={styles.cardFeatured}>
            <div className={styles.cardIconRow}>
              <Icon name="sparkles" size={20} color="var(--semantic-primary)" />
              <span className={`${styles.cardLabel} ${styles.labelPrimary}`}>Word of the Day</span>
            </div>
            <p className={`${styles.cardTitle} ${styles.cardTitleDefault} ${styles.cardTitleCap}`}>
              {featuredWord.term}
            </p>
            <p className={styles.cardDesc}>{featuredWord.preview}</p>
          </a>

          <a href="/dictionary" className={styles.cardDefault}>
            <div className={styles.cardIconRow}>
              <Icon name="book-open" size={20} color="var(--fg-muted)" />
              <span className={`${styles.cardLabel} ${styles.labelMuted}`}>Dictionary</span>
            </div>
            <p className={`${styles.cardTitle} ${styles.cardTitleDefault}`}>Browse Words</p>
            <p className={styles.cardDesc}>10,000+ words with simple explanations</p>
          </a>

          <a href="/blog" className={styles.cardDefault}>
            <div className={styles.cardIconRow}>
              <Icon name="file-text" size={20} color="var(--fg-muted)" />
              <span className={`${styles.cardLabel} ${styles.labelMuted}`}>Blog</span>
            </div>
            <p className={`${styles.cardTitle} ${styles.cardTitleDefault}`}>Learning Tips</p>
            <p className={styles.cardDesc}>Articles to boost your English</p>
          </a>

          <a href="/signup" className={styles.cardDark}>
            <div className={styles.cardIconRow}>
              <Icon name="user-plus" size={20} color="var(--fg-subdued)" />
              <span className={`${styles.cardLabel} ${styles.labelMuted}`}>Free Account</span>
            </div>
            <p className={styles.cardTitle} style={{ fontWeight: 600 }}>
              Start Learning
            </p>
            <p className={styles.cardDescDark}>Save words &amp; track progress</p>
          </a>
        </div>
      </div>

      <div className={styles.homeLink}>
        <a href={homeHref} className={styles.homeLink}>
          ← Back to homepage
        </a>
      </div>
    </div>
  );
}
