import { useMemo, useCallback } from "react";
import styles from "./InteractiveSubtitleLine.module.css";

export type WordHoverHandler = (word: string | null, el?: HTMLElement) => void;

export interface SubtitleAnnotation {
  text: string;
  type: "word" | "phrase" | "idiom" | "grammar";
  startInSegment: number;
  endInSegment: number;
}

export interface InteractiveSubtitleLineProps {
  text?: string;
  annotations?: SubtitleAnnotation[];
  translation?: string;
  showL2?: boolean;
  showTranslation?: boolean;
  translationUnavailableHint?: string;
  onWordHover?: WordHoverHandler;
  onWordClick?: (word: string) => void;
}

interface Span {
  text: string;
  annotation?: SubtitleAnnotation;
}

function autoAnnotateWords(text: string): SubtitleAnnotation[] {
  const annotations: SubtitleAnnotation[] = [];
  const regex = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[0];
    const stripped = raw.replace(/[.,;:!?"'()[\]{}]/g, "");
    if (stripped.length === 0) continue;
    annotations.push({
      text: raw,
      type: "word",
      startInSegment: match.index,
      endInSegment: match.index + raw.length,
    });
  }
  return annotations;
}

function buildSpans(text: string, annotations: SubtitleAnnotation[]): Span[] {
  const effective = annotations.length > 0 ? annotations : autoAnnotateWords(text);
  const sorted = [...effective].sort((a, b) => a.startInSegment - b.startInSegment);

  const spans: Span[] = [];
  let cursor = 0;

  for (const ann of sorted) {
    if (ann.startInSegment < cursor) continue;
    if (ann.startInSegment > cursor) {
      spans.push({ text: text.slice(cursor, ann.startInSegment) });
    }
    spans.push({ text: text.slice(ann.startInSegment, ann.endInSegment), annotation: ann });
    cursor = ann.endInSegment;
  }

  if (cursor < text.length) {
    spans.push({ text: text.slice(cursor) });
  }

  return spans;
}

function stripPunctuation(s: string): string {
  return s.replace(/^[.,;:!?"'()[\]{}]+|[.,;:!?"'()[\]{}]+$/g, "");
}

function AnnotatedSpan({
  span,
  onHover,
  onClick,
}: {
  span: Span;
  onHover?: WordHoverHandler;
  onClick?: (word: string) => void;
}) {
  const ann = span.annotation!;
  const isMultiWord = ann.text.split(/\s+/).length > 1;
  const cleanText = stripPunctuation(ann.text);

  const handleEnter = useCallback(
    (e: React.MouseEvent<HTMLSpanElement>) => {
      onHover?.(cleanText, e.currentTarget);
    },
    [onHover, cleanText],
  );

  const handleFocus = useCallback(
    (e: React.FocusEvent<HTMLSpanElement>) => {
      onHover?.(cleanText, e.currentTarget);
    },
    [onHover, cleanText],
  );

  const handleLeave = useCallback(() => {
    onHover?.(null);
  }, [onHover]);

  const handleClick = useCallback(() => {
    onClick?.(cleanText);
  }, [onClick, cleanText]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") onClick?.(cleanText);
    },
    [onClick, cleanText],
  );

  const cls = isMultiWord ? styles.phrase : styles.word;

  return (
    <span
      className={cls}
      role="button"
      tabIndex={0}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      onFocus={handleFocus}
      onBlur={handleLeave}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      {span.text}
    </span>
  );
}

function PlainText({ text }: { text: string }) {
  const trimmed = text.replace(/[.,;:!?"'()[\]{}]/g, "");
  if (trimmed.length === 0 && text.trim().length > 0) {
    return <span className={styles.punctuation}>{text}</span>;
  }
  return <span>{text}</span>;
}

export function InteractiveSubtitleLine({
  text = "",
  annotations = [],
  translation,
  showL2 = true,
  showTranslation = true,
  translationUnavailableHint,
  onWordHover,
  onWordClick,
}: InteractiveSubtitleLineProps) {
  const spans = useMemo(() => buildSpans(text, annotations), [text, annotations]);

  if (!showL2 && !showTranslation) return null;
  if (!text) return null;

  return (
    <div className={styles.root}>
      {showL2 && (
        <p className={styles.l2Line}>
          {spans.map((span, i) => {
            if (!span.annotation) return <PlainText key={i} text={span.text} />;
            return (
              <AnnotatedSpan
                key={i}
                span={span}
                onHover={onWordHover}
                onClick={onWordClick}
              />
            );
          })}
        </p>
      )}
      {showTranslation && translation && (
        <p className={styles.l1Line}>{translation}</p>
      )}
      {showTranslation && !translation && translationUnavailableHint && (
        <p className={styles.l1Hint}>{translationUnavailableHint}</p>
      )}
    </div>
  );
}
