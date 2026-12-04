import { useState } from "react";
import { Icon } from "../primitives/Icon";
import { SafeImage } from "../primitives/SafeImage";
import { MediaPlaybackControls } from "../inputs/MediaPlaybackControls";
import { TranslatableArticleBody } from "../displays/TranslatableArticleBody";
import { ArticleSurface } from "../displays/ArticleSurface";
import styles from "./ArticleReaderView.module.css";

export interface ArticleReaderData {
  _id?: string;
  slug?: string;
  title?: string;
  description?: string;
  coverImageUrl?: string;
  body?: string;
  translations?: string[];
  locale?: string;
}

export interface ArticleReaderViewProps {
  slug?: string;
  article?: ArticleReaderData | null;
  loading?: boolean;
  backOverride?: { href: string; label: string };
  onBack?: () => void;
  onWordClick?: (word: string, parentLabel?: string) => void;
}

const DEFAULT_ARTICLE: ArticleReaderData = {
  _id: "art-1",
  slug: "spaced-repetition-in-context",
  title: "The Science of Spaced Repetition in Real Contexts",
  description: "Why encountering words inside meaningful stories accelerates long-term fluency.",
  body: "Language acquisition thrives on context. When you read a word inside a story, your brain links the sound and spelling to a vivid scene rather than an isolated definition.\n\nCombining contextual reading with spaced repetition gives you the best of both worlds: natural comprehension and targeted review right before you forget.",
  translations: [
    "La adquisición del lenguaje prospera en el contexto. Cuando lees una palabra dentro de una historia, tu cerebro vincula el sonido y la ortografía con una escena vívida en lugar de una definición aislada.",
    "Combinar la lectura contextual con la repetición espaciada te ofrece lo mejor de ambos mundos: comprensión natural y repaso específico justo antes de olvidar.",
  ],
};

export function ArticleReaderView({
  article = DEFAULT_ARTICLE,
  loading = false,
  backOverride,
  onBack,
  onWordClick,
}: ArticleReaderViewProps) {
  const [showL2, setShowL2] = useState(true);
  const [showTranslation, setShowTranslation] = useState(false);
  const [playing, setPlaying] = useState(false);

  const back = backOverride ?? { href: "/explore", label: "Back to Explore" };

  if (loading) {
    return (
      <div className={styles.container}>
        <div className={styles.skeleton}>
          <div className={`${styles.skeletonBar} ${styles.skeletonHalf}`} />
          <div className={`${styles.skeletonBar} ${styles.skeletonFull}`} />
          <div className={`${styles.skeletonBar} ${styles.skeletonThreeQ}`} />
          <div className={`${styles.skeletonBar} ${styles.skeletonTall}`} />
        </div>
      </div>
    );
  }

  if (!article) {
    return (
      <div className={`${styles.container} ${styles.notFound}`}>
        <p className={styles.notFoundText}>Article not found</p>
        <button type="button" className={styles.linkBack} onClick={onBack}>
          {back.label}
        </button>
      </div>
    );
  }

  const containerCls = `${styles.container} ${showTranslation ? styles.containerWide : ""}`;

  return (
    <div className={containerCls}>
      <button
        type="button"
        onClick={onBack}
        className={styles.backButton}
      >
        <Icon name="chevron-left" size={16} />
        {back.label}
      </button>

      <ArticleSurface
        cover={
          <SafeImage
            src={article.coverImageUrl}
            alt={article.title ?? ""}
            className={styles.coverImage}
            fallback={
              <div className={styles.coverPlaceholder}>
                <Icon name="file-text" size={56} />
              </div>
            }
          />
        }
        title={
          <div className={styles.headerBody}>
            <h1 className={styles.title}>{article.title ?? ""}</h1>
            {article.description && (
              <p className={styles.description}>{article.description}</p>
            )}
          </div>
        }
        body={
          <>
            <div className={styles.transportWrap}>
              <MediaPlaybackControls
                playing={playing}
                onTogglePlay={() => setPlaying((v) => !v)}
                currentTime="00:00"
                duration="02:15"
                progressPercent={0}
                captions={{
                  showL2,
                  l2Label: "English",
                  onToggleL2: () => setShowL2((v) => !v),
                  showTranslation,
                  l1Label: "Translation",
                  onToggleL1: () => setShowTranslation((v) => !v),
                }}
                compact
                muted
              />
            </div>

            <div className={styles.bodyCard}>
              <div className={styles.bodyContent}>
                <TranslatableArticleBody
                  text={article.body ?? article.description ?? ""}
                  showL2={showL2}
                  showTranslation={showTranslation}
                  translations={article.translations}
                  onWordClick={onWordClick}
                />
              </div>
            </div>
          </>
        }
      />
    </div>
  );
}
