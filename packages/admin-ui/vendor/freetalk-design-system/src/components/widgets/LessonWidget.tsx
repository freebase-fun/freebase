import { Icon } from "../primitives/Icon";
import styles from "./LessonWidget.module.css";

export interface LessonStep {
  label: string;
  type?: "video" | "article" | "exercise" | "vocab" | "intro" | "summary";
  completed?: boolean;
  active?: boolean;
}

export interface LessonEntry {
  id?: string;
  title: string;
  steps?: LessonStep[];
  completed?: boolean;
  active?: boolean;
}

export interface LessonWidgetProps {
  courseTitle: string;
  journeyTitle?: string;
  lessons: LessonEntry[];
  onStepClick?: (stepIndex: number) => void;
  onLessonClick?: (lessonId: string) => void;
}

const STEP_ICONS: Record<string, string> = {
  video: "film",
  article: "file-text",
  exercise: "list-checks",
  vocab: "book-open",
  intro: "sparkles",
  summary: "graduation-cap",
};

export function LessonWidget({ courseTitle, journeyTitle, lessons, onStepClick, onLessonClick }: LessonWidgetProps) {
  return (
    <section className={styles.root} aria-label={courseTitle}>
      <header className={styles.header}>
        {journeyTitle && (
          <span className={styles.journeyLabel}>
            <Icon name="route" size={12} />
            {journeyTitle}
          </span>
        )}
        <h2 className={styles.courseTitle}>{courseTitle}</h2>
      </header>

      <div className={styles.lessonList}>
        {lessons.map((lesson, li) => {
          const isActive = !!lesson.active;
          const canClick = !isActive && !!lesson.id && !!onLessonClick;

          return (
            <div key={lesson.id ?? li} className={styles.lessonGroup}>
              <div
                className={[
                  styles.lessonRow,
                  isActive && styles.lessonRowActive,
                  canClick && styles.lessonRowClickable,
                ]
                  .filter(Boolean)
                  .join(" ")}
                role={canClick ? "button" : undefined}
                tabIndex={canClick ? 0 : undefined}
                onClick={canClick ? () => onLessonClick(lesson.id!) : undefined}
                onKeyDown={
                  canClick
                    ? (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onLessonClick(lesson.id!);
                        }
                      }
                    : undefined
                }
              >
                <span className={styles.lessonIndicator}>
                  {isActive ? (
                    <Icon name="chevron-down" size={14} />
                  ) : (
                    <Icon name="chevron-right" size={14} />
                  )}
                </span>
                <span className={styles.lessonIndex}>{li + 1}</span>
                <span className={styles.lessonTitle}>{lesson.title}</span>
              </div>

              {isActive && lesson.steps && lesson.steps.length > 0 && (
                <ol className={styles.stepList}>
                  {lesson.steps.map((step, si) => {
                    const stepActive = !!step.active;
                    const iconName = step.type ? STEP_ICONS[step.type] : undefined;

                    return (
                      <li
                        key={si}
                        className={[
                          styles.stepRow,
                          stepActive && styles.stepRowActive,
                          onStepClick && styles.stepRowClickable,
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        aria-current={stepActive ? "step" : undefined}
                        onClick={onStepClick ? () => onStepClick(si) : undefined}
                        role={onStepClick ? "button" : undefined}
                        tabIndex={onStepClick ? 0 : undefined}
                        onKeyDown={
                          onStepClick
                            ? (e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  onStepClick(si);
                                }
                              }
                            : undefined
                        }
                      >
                        {iconName && (
                          <span className={styles.stepTypeIcon}>
                            <Icon name={iconName} size={14} />
                          </span>
                        )}
                        <span className={styles.stepLabel}>{step.label}</span>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
