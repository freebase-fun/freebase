import { Breadcrumb } from "../primitives/Breadcrumb";
import { Button } from "../primitives/Button";
import { Chip } from "../primitives/Chip";
import { ChipGroup } from "../primitives/ChipGroup";
import { Icon } from "../primitives/Icon";
import { SafeImage } from "../primitives/SafeImage";
import { ProgressLinear } from "../primitives/ProgressLinear";
import { LP2DStackedBars, type LP2DStackedBarsData } from "../displays/LP2DStackedBars";
import { LessonRow } from "../displays/LessonRow";
import styles from "./CourseLanding.module.css";

export interface CourseLandingLesson {
  id: string;
  title: string;
  estimatedMinutes?: number;
  contentItemCount?: number;
  isComplete?: boolean;
  isCurrent?: boolean;
  isLocked?: boolean;
  wordProgress?: string;
}

export interface CourseLandingProps {
  title: string;
  description?: string;
  coverImageUrl?: string;
  tags?: string[];
  lessonCount?: number;
  estimatedMinutes?: number;
  lessons?: CourseLandingLesson[];
  isEnrolled?: boolean;
  isComplete?: boolean;
  progressPercent?: number;
  progressData?: LP2DStackedBarsData;
  onEnroll?: () => void;
  onContinue?: () => void;
  onLessonClick?: (lessonId: string) => void;
  enrolling?: boolean;
  breadcrumbBase?: string;
}

export function CourseLanding({
  title,
  description,
  coverImageUrl,
  tags,
  lessonCount,
  estimatedMinutes,
  lessons,
  isEnrolled,
  isComplete,
  progressPercent,
  progressData,
  onEnroll,
  onContinue,
  onLessonClick,
  enrolling,
  breadcrumbBase = "/explore",
}: CourseLandingProps) {
  return (
    <div className={styles.root}>
      <Breadcrumb items={[
        { label: "Explore", href: breadcrumbBase },
        { label: title },
      ]} />

      <div className={styles.heroCard}>
        <div className={styles.cover}>
          <SafeImage
            src={coverImageUrl}
            alt=""
            className={styles.coverImg}
            fallback={
              <div className={styles.coverFallback}>
                <Icon name="graduation-cap" size={40} />
              </div>
            }
          />
        </div>

        <div className={styles.heroBody}>
          <h1 className={styles.title}>{title}</h1>

          {description && (
            <p className={styles.description}>{description}</p>
          )}

          <div className={styles.metaRow}>
            {lessonCount != null && lessonCount > 0 && (
              <span className={styles.metaItem}>
                <Icon name="book-open" size={14} />
                {lessonCount === 1 ? "1 lesson" : `${lessonCount} lessons`}
              </span>
            )}
            {estimatedMinutes != null && (
              <span className={styles.metaItem}>
                <Icon name="clock" size={14} />
                {`~${estimatedMinutes} min`}
              </span>
            )}
          </div>

          {tags && tags.length > 0 && (
            <ChipGroup>
              {tags.map((tag) => (
                <Chip key={tag} label={tag} small outlined />
              ))}
            </ChipGroup>
          )}

          {progressData && isEnrolled && (
            <LP2DStackedBars data={progressData} variant="full" />
          )}

          <div className={styles.ctaRow}>
            {isEnrolled ? (
              <>
                {!isComplete && progressPercent != null && (
                  <div className={styles.progressWrap}>
                    <ProgressLinear percent={progressPercent} />
                    <span className={styles.progressLabel}>
                      {`${progressPercent}% complete`}
                    </span>
                  </div>
                )}
                <Button kind="primary" onClick={onContinue}>
                  <span className={styles.btnInner}>
                    <Icon name="play" size={14} />
                    {isComplete ? "Review course" : progressPercent && progressPercent > 0 ? "Continue learning" : "Start learning"}
                  </span>
                </Button>
              </>
            ) : (
              <Button kind="primary" onClick={onEnroll} disabled={enrolling}>
                {enrolling ? "Enrolling…" : "Enroll free"}
              </Button>
            )}
          </div>
        </div>
      </div>

      {lessons && lessons.length > 0 && (
        <div className={styles.syllabusSection}>
          <h2 className={styles.syllabusTitle}>Course Syllabus</h2>
          <div className={styles.lessonList}>
            {lessons.map((lesson, idx) => (
              <LessonRow
                key={lesson.id}
                index={idx + 1}
                title={lesson.title}
                duration={lesson.estimatedMinutes ? `~${lesson.estimatedMinutes} min` : ""}
                completed={lesson.isComplete}
                isCurrent={lesson.isCurrent}
                isLocked={lesson.isLocked}
                active={lesson.isCurrent}
                subtitle={lesson.wordProgress}
                onClick={onLessonClick && !lesson.isLocked ? () => onLessonClick(lesson.id) : undefined}
              />
            ))}
          </div>
        </div>
      )}

      {!isEnrolled && lessons && lessons.length > 0 && (
        <div className={styles.bottomCta}>
          <h3 className={styles.bottomCtaTitle}>Practice what you learn</h3>
          <p className={styles.bottomCtaText}>
            Interactive exercises, AI-powered practice, and progress tracking.
          </p>
          <Button kind="primary" onClick={onEnroll} disabled={enrolling}>
            {enrolling ? "Enrolling…" : "Enroll free"}
          </Button>
        </div>
      )}
    </div>
  );
}
