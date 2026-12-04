import { Icon } from "../primitives/Icon";
import styles from "./LessonComplete.module.css";

export interface LessonCompleteProps {
  lessonTitle?: string;
  nextLessonId?: string | null;
  courseComplete?: boolean;
  courseId?: string;
  journeyId?: string | null;
  onRetry?: () => void;
  onContinue?: () => void;
}

export function LessonComplete({
  lessonTitle = "Greetings & Introductions",
  nextLessonId = "lesson-2",
  courseComplete = false,
  courseId = "course-1",
  journeyId = null,
  onRetry,
  onContinue,
}: LessonCompleteProps) {
  const qp = new URLSearchParams();
  qp.set("courseId", courseId);
  if (journeyId) qp.set("journeyId", journeyId);

  const nextHref = nextLessonId
    ? `/dashboard/learn/${nextLessonId}?${qp.toString()}`
    : `/explore/courses/${courseId}${journeyId ? `?journeyId=${journeyId}` : ""}`;

  return (
    <div className={styles.root}>
      <div className={styles.iconWrap}>
        <Icon name="check" size={32} />
      </div>

      <div className={styles.copy}>
        <h1 className={styles.title}>
          {courseComplete ? "Course Complete!" : "Lesson Complete!"}
        </h1>
        <p className={styles.subtitle}>
          {courseComplete
            ? "You've finished all lessons in this course. Great work!"
            : `Great work finishing "${lessonTitle}".`}
        </p>
      </div>

      <div className={styles.actions}>
        {onRetry && (
          <button
            type="button"
            className={styles.actionBtnSecondary}
            onClick={onRetry}
          >
            <Icon name="rotate-ccw" size={16} />
            Review Again
          </button>
        )}

        <a
          href={nextHref}
          className={styles.actionBtnPrimary}
          onClick={(e) => {
            if (onContinue) {
              e.preventDefault();
              onContinue();
            }
          }}
        >
          {nextLessonId ? (
            <>
              Next Lesson
              <Icon name="chevron-right" size={16} />
            </>
          ) : courseComplete ? (
            "View Course"
          ) : (
            "Back to Course"
          )}
        </a>
      </div>
    </div>
  );
}
