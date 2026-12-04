import { type ReactNode, useState, useCallback, useRef } from "react";
import { Icon } from "../primitives/Icon";
import { LearningPointCard, type LearningPointData } from "../displays/LearningPointCard";
import { AnnotatedText } from "../displays/AnnotatedText";
import { LessonComplete } from "./LessonComplete";
import { VideoPlayer, type VideoTranscriptSegment } from "./VideoPlayer";
import styles from "./LessonPlayer.module.css";

export interface LessonSessionItem {
  id: string;
  type: "bite" | "article" | "video" | "checkpoint";
  title?: string;
  description?: string;
  body?: string;
  lpData?: LearningPointData;
  estimatedMinutes?: number;
  youtubeVideoId?: string;
  segments?: VideoTranscriptSegment[];
  translations?: string[];
  content?: ReactNode;
}

export interface LessonPlayerProps {
  lessonId?: string;
  sessionData?: {
    lesson: {
      _id: string;
      title: string;
      description?: string;
      estimatedMinutes?: number;
      courseId: string;
    };
    items: LessonSessionItem[];
  } | null;
}

const DEFAULT_SESSION_DATA: NonNullable<LessonPlayerProps["sessionData"]> = {
  lesson: {
    _id: "lesson-1",
    title: "Greetings & Cafe Etiquette",
    courseId: "course-1",
  },
  items: [
    {
      id: "step-1",
      type: "article",
      title: "Entering a Neighborhood Cafe",
      description: "A quick look at how locals greet the barista.",
      body: "In Spain and Latin America, a warm greeting sets the tone for the entire interaction.",
    },
    {
      id: "step-2",
      type: "bite",
      title: "serendipity",
    },
  ],
};

export function LessonPlayer({
  sessionData = DEFAULT_SESSION_DATA,
}: LessonPlayerProps) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [completed, setCompleted] = useState(false);
  const completedRef = useRef(false);

  const items = sessionData?.items ?? [];
  const total = items.length;

  const handleContinue = useCallback(() => {
    const next = currentIndex + 1;
    if (next >= total) {
      if (completedRef.current) return;
      completedRef.current = true;
      setCompleted(true);
    } else {
      setCurrentIndex(next);
    }
  }, [currentIndex, total]);

  const handleRetry = useCallback(() => {
    completedRef.current = false;
    setCompleted(false);
    setCurrentIndex(0);
  }, []);

  if (!sessionData) {
    return (
      <div className={styles.loading}>
        <Icon name="loader" size={32} />
        <p className={styles.loadingText}>Preparing lesson…</p>
      </div>
    );
  }

  if (total === 0) {
    return (
      <div className={styles.empty}>
        <p className={styles.emptyEmoji}>📚</p>
        <h1 className={styles.emptyTitle}>No content yet</h1>
        <p className={styles.emptyDesc}>This lesson doesn&apos;t have any content items yet.</p>
      </div>
    );
  }

  if (completed) {
    return (
      <LessonComplete
        lessonTitle={sessionData.lesson.title}
        nextLessonId={null}
        courseComplete={false}
        courseId={sessionData.lesson.courseId}
        journeyId={null}
        onRetry={handleRetry}
      />
    );
  }

  const currentItem = items[currentIndex];
  if (!currentItem) return null;

  const isLast = currentIndex >= total - 1;

  return (
    <div className={styles.root}>
      <div className={styles.contentArea}>
        <div className={styles.contentInner}>
          <div key={currentIndex} className={styles.itemFade}>
            {currentItem.content ? (
              currentItem.content
            ) : currentItem.type === "bite" ? (
              <LearningPointCard data={currentItem.lpData} term={currentItem.title} />
            ) : currentItem.type === "video" ? (
              currentItem.youtubeVideoId ? (
                <VideoPlayer
                  videoId={currentItem.youtubeVideoId}
                  segments={currentItem.segments}
                  translations={currentItem.translations}
                  compact
                />
              ) : (
                <div className={styles.fallbackCard}>
                  <Icon name="film" size={24} />
                  <p className={styles.fallbackTitle}>{currentItem.title ?? "Video"}</p>
                  <p className={styles.fallbackDesc}>Video unavailable</p>
                </div>
              )
            ) : (
              <article className={styles.articleRoot}>
                <header className={styles.articleHeader}>
                  <span className={styles.articleBadge}>
                    <Icon name="file-text" size={12} />
                    Article
                  </span>
                  <h2 className={styles.articleTitle}>{currentItem.title ?? "Article"}</h2>
                  {currentItem.description && (
                    <p className={styles.articleDesc}>{currentItem.description}</p>
                  )}
                  {currentItem.estimatedMinutes ? (
                    <span className={styles.articleMeta}>
                      <Icon name="clock" size={12} />
                      {currentItem.estimatedMinutes} min read
                    </span>
                  ) : null}
                </header>
                {currentItem.body ? (
                  <div className={styles.articleBody}>
                    {currentItem.body.split("\n\n").map((paragraph, i) => (
                      <AnnotatedText key={i} text={paragraph} parentLabel="article" />
                    ))}
                  </div>
                ) : (
                  <div className={styles.fallbackCard}>
                    <Icon name="file-text" size={24} />
                    <p className={styles.fallbackTitle}>{currentItem.title ?? "Article"}</p>
                    <p className={styles.fallbackDesc}>Article content not yet available</p>
                  </div>
                )}
              </article>
            )}
            <div className={styles.continueRow}>
              <button
                type="button"
                className={styles.continueBtn}
                onClick={handleContinue}
              >
                {isLast ? "Finish" : "Continue"}
                <Icon name={isLast ? "check" : "arrow-right"} size={16} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
