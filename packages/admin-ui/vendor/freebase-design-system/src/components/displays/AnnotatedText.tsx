import { useCallback, useMemo } from "react";
import { Text } from "../primitives/Text";
import { WordTooltip, type WordTooltipData } from "./WordTooltip";
import styles from "./AnnotatedText.module.css";

export interface Annotation {
  word: string;
  meaning?: string;
  ipa?: string;
}

export interface AnnotatedTextProps {
  text?: string;
  emphasisWord?: string;
  annotations?: Annotation[];
  parentLabel?: string;
  disableDrilldown?: boolean;
  loading?: boolean;
  skeletonLines?: number;
  onWordClick?: (word: string, parentLabel?: string) => void;
  tooltipData?: Record<string, WordTooltipData>;
}

function strip(token: string): string {
  return token.replace(/[.,;:!?"'()[\]{}]/g, "");
}

export function AnnotatedText({
  text = "",
  emphasisWord,
  annotations,
  parentLabel = "content",
  disableDrilldown = false,
  loading,
  skeletonLines,
  onWordClick,
  tooltipData,
}: AnnotatedTextProps) {
  const interactive = !disableDrilldown && (!!onWordClick || !!annotations?.length || !!tooltipData);

  const handleClick = useCallback(
    (word: string) => {
      if (!interactive) return;
      onWordClick?.(word, parentLabel);
    },
    [interactive, onWordClick, parentLabel],
  );

  const annotationMap = useMemo(() => {
    if (!annotations || annotations.length === 0) return null;
    const m = new Map<string, Annotation>();
    for (const a of annotations) {
      if (a.word) m.set(a.word.toLowerCase(), a);
    }
    return m;
  }, [annotations]);

  const tokens = useMemo(() => (text ? text.split(/(\s+)/) : []), [text]);

  if (loading) {
    return <Text loading skeletonLines={skeletonLines} />;
  }

  if (!text) return null;

  return (
    <p className={styles.root}>
      {tokens.map((token, i) => {
        if (/^\s+$/.test(token)) return token;

        const stripped = strip(token);
        const lower = stripped.toLowerCase();
        const isEmphasis = emphasisWord != null && lower === emphasisWord.toLowerCase();
        const annotation = annotationMap?.get(lower);

        const cls =
          [
            interactive && styles.word,
            isEmphasis && styles.emphasis,
            annotation && styles.annotated,
          ]
            .filter(Boolean)
            .join(" ") || undefined;

        const wordSpan = (
          <span
            key={i}
            className={cls}
            role={interactive ? "button" : undefined}
            tabIndex={interactive ? 0 : undefined}
            onClick={interactive ? () => handleClick(stripped) : undefined}
            onKeyDown={
              interactive
                ? (e) => {
                    if (e.key === "Enter") handleClick(stripped);
                  }
                : undefined
            }
          >
            {token}
          </span>
        );

        const tip: WordTooltipData | undefined =
          tooltipData?.[lower] ??
          (annotation?.meaning
            ? { shortGloss: annotation.meaning, pos: annotation.ipa }
            : undefined);

        if (tip) {
          return (
            <WordTooltip key={i} word={stripped} {...tip}>
              {wordSpan}
            </WordTooltip>
          );
        }

        return wordSpan;
      })}
    </p>
  );
}
