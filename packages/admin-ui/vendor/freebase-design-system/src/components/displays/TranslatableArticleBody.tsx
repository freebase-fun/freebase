import { ParallelParagraph } from "./ParallelParagraph";
import styles from "./TranslatableArticleBody.module.css";

export interface ArticleTranslationState {
  translations: Map<number, string>;
  loading: Set<number>;
}

export interface TranslatableArticleBodyProps {
  text?: string;
  showL2?: boolean;
  showTranslation?: boolean;
  translation?: ArticleTranslationState;
  translations?: Record<number, string> | string[];
  onWordClick?: (word: string, parentLabel?: string) => void;
}

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function TranslatableArticleBody({
  text = "",
  showL2 = true,
  showTranslation = false,
  translation,
  translations,
  onWordClick,
}: TranslatableArticleBodyProps) {
  const paragraphs = splitParagraphs(text);

  if (paragraphs.length === 0) return null;

  return (
    <div className={styles.root}>
      {paragraphs.map((p, i) => {
        const l1 =
          translation?.translations.get(i) ??
          (Array.isArray(translations) ? translations[i] : translations?.[i]);
        const isLoading = translation?.loading.has(i) ?? false;
        return (
          <ParallelParagraph
            key={i}
            l2Text={p}
            l1Text={l1}
            showL2={showL2}
            showTranslation={showTranslation}
            loading={isLoading}
            onWordClick={onWordClick}
          />
        );
      })}
    </div>
  );
}
