import { type ReactNode, useState } from "react";
import { Icon } from "../primitives/Icon";
import { Chip } from "../primitives/Chip";
import styles from "./ArticleViewer.module.css";

export interface AnnotatedSegment {
  text: string;
  annotated?: boolean;
}

export interface ArticleViewerProps {
  title: string;
  description?: string;
  readTime?: string;
  sourceLabel?: string;
  tags?: string[];
  level?: string;
  passages?: AnnotatedSegment[][];
  comprehensionQuestion?: string;
  onBack?: () => void;
  children?: ReactNode;
}

export function ArticleViewer({
  title,
  description,
  readTime,
  sourceLabel,
  tags,
  level,
  passages,
  comprehensionQuestion,
  children,
}: ArticleViewerProps) {
  const [activeTab, setActiveTab] = useState<"phrases" | "words">("phrases");

  return (
    <div className={styles.root}>
      {/* Back link */}
      <button type="button" className={styles.backLink}>
        <Icon name="arrow-left" size={14} />
        Back to Explore
      </button>

      {/* ── Section 1: Article metadata card ── */}
      <div className={styles.metaCard}>
        <div className={styles.heroBanner}>
          <Icon name="file-text" size={40} />
        </div>

        <div className={styles.metaBody}>
          <span className={styles.typeBadge}>ARTICLE</span>
          <h1 className={styles.title}>{title}</h1>
          {description && <p className={styles.description}>{description}</p>}

          <div className={styles.metaRow}>
            {readTime && (
              <span className={styles.metaItem}>
                <Icon name="clock" size={14} />
                {readTime}
              </span>
            )}
            {sourceLabel && (
              <span className={styles.metaItem}>
                <Icon name="external-link" size={14} />
                {sourceLabel}
              </span>
            )}
          </div>

          {tags && tags.length > 0 && (
            <div className={styles.tags}>
              {tags.map((tag) => (
                <Chip key={tag} label={tag} small outlined />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ── Section 2: AI Reading Passage ── */}
      {passages && passages.length > 0 && (
        <div className={styles.passageCard}>
          <div className={styles.passageHeader}>
            <Icon name="brain" size={14} />
            <span className={styles.passageLabel}>AI-GENERATED READING PASSAGE</span>
            <span className={styles.passageDot}>·</span>
            <span className={styles.passageLevel}>{level ?? "B1"} LEVEL</span>
          </div>

          <div className={styles.tabRow}>
            <button
              type="button"
              className={`${styles.tabPill} ${activeTab === "phrases" ? styles.tabPillActive : ""}`}
              onClick={() => setActiveTab("phrases")}
            >
              Phrases
            </button>
            <button
              type="button"
              className={`${styles.tabPill} ${activeTab === "words" ? styles.tabPillActive : ""}`}
              onClick={() => setActiveTab("words")}
            >
              Words
            </button>
          </div>

          <div className={styles.passageBody}>
            {passages.map((paragraph, pi) => (
              <p key={pi} className={styles.passageParagraph}>
                {paragraph.map((seg, si) =>
                  seg.annotated ? (
                    <span key={si} className={styles.annotated}>{seg.text}</span>
                  ) : (
                    <span key={si}>{seg.text}</span>
                  ),
                )}
              </p>
            ))}
          </div>

          {comprehensionQuestion && (
            <p className={styles.question}>
              <strong>Question:</strong> {comprehensionQuestion}
            </p>
          )}
        </div>
      )}

      {children}
    </div>
  );
}
