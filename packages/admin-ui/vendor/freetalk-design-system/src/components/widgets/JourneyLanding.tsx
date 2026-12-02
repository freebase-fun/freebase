import { Button } from "../primitives/Button";
import { Breadcrumb } from "../primitives/Breadcrumb";
import { Chip } from "../primitives/Chip";
import { ChipGroup } from "../primitives/ChipGroup";
import { Icon } from "../primitives/Icon";
import { SafeImage } from "../primitives/SafeImage";
import { ProgressLinear } from "../primitives/ProgressLinear";
import { CourseRow } from "../displays/CourseRow";
import styles from "./JourneyLanding.module.css";

export interface JourneyCourseItem {
  id: string;
  title: string;
  estimatedMinutes?: number;
  lessonCount?: number;
  isComplete?: boolean;
  isCurrent?: boolean;
  status?: "draft" | "published";
}

export interface JourneyLandingProps {
  title: string;
  description?: string;
  coverImageUrl?: string;
  goalType?: string;
  targetLevel?: string;
  estimatedMinutes?: number;
  courses?: JourneyCourseItem[];
  isEnrolled?: boolean;
  isComplete?: boolean;
  progressPercent?: number;
  enrolling?: boolean;
  onStart?: () => void;
  onContinue?: () => void;
  onCourseClick?: (courseId: string) => void;
  breadcrumbBase?: string;
}

const GOAL_LABELS: Record<string, string> = {
  cefr: "CEFR",
  exam: "Exam prep",
  skill: "Skill",
  custom: "Custom",
};

export function JourneyLanding({
  title,
  description,
  coverImageUrl,
  goalType,
  targetLevel,
  estimatedMinutes,
  courses,
  isEnrolled,
  isComplete,
  progressPercent,
  enrolling,
  onStart,
  onContinue,
  onCourseClick,
  breadcrumbBase = "/explore",
}: JourneyLandingProps) {
  const courseCount = courses?.length ?? 0;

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
                <Icon name="route" size={40} />
              </div>
            }
          />
        </div>

        <div className={styles.heroBody}>
          <ChipGroup>
            <Chip label="Journey" small tone="primary" />
            {targetLevel && <Chip label={targetLevel} small outlined />}
            {goalType && <Chip label={GOAL_LABELS[goalType] ?? goalType} small outlined />}
          </ChipGroup>

          <h1 className={styles.title}>{title}</h1>

          {description && <p className={styles.description}>{description}</p>}

          <div className={styles.metaRow}>
            <span className={styles.metaItem}>
              <Icon name="book-open" size={14} />
              {courseCount === 1 ? "1 course" : `${courseCount} courses`}
            </span>
            {estimatedMinutes != null && (
              <span className={styles.metaItem}>
                <Icon name="clock" size={14} />
                {`~${estimatedMinutes} min`}
              </span>
            )}
          </div>

          <div className={styles.ctaRow}>
            {isEnrolled ? (
              <>
                {progressPercent != null && (
                  <div className={styles.progressWrap}>
                    <ProgressLinear
                      percent={progressPercent}
                      color={isComplete ? "success" : "primary"}
                    />
                    <span className={styles.progressLabel}>
                      {isComplete ? "Journey complete!" : `${progressPercent}% complete`}
                    </span>
                  </div>
                )}
                <Button kind="primary" onClick={onContinue}>
                  <span className={styles.btnInner}>
                    <Icon name="play" size={14} />
                    {isComplete ? "Review journey" : "Continue journey"}
                  </span>
                </Button>
              </>
            ) : (
              <Button kind="primary" onClick={onStart} disabled={enrolling}>
                {enrolling ? "Enrolling…" : "Start journey"}
              </Button>
            )}
          </div>
        </div>
      </div>

      {courses && courses.length > 0 && (
        <div className={styles.syllabusSection}>
          <h2 className={styles.syllabusTitle}>Courses in this Journey</h2>
          <div className={styles.courseList}>
            {courses.map((course) => (
              <CourseRow
                key={course.id}
                title={course.title}
                status={course.isComplete ? "published" : course.status}
                lessonCount={course.lessonCount}
                onClick={onCourseClick ? () => onCourseClick(course.id) : undefined}
              />
            ))}
          </div>
        </div>
      )}

      {!isEnrolled && courses && courses.length > 0 && (
        <div className={styles.bottomCta}>
          <h3 className={styles.bottomCtaTitle}>Follow this journey</h3>
          <p className={styles.bottomCtaText}>
            Track your progress, earn completion badges, and learn with AI-powered exercises.
          </p>
          <Button kind="primary" onClick={onStart} disabled={enrolling}>
            {enrolling ? "Enrolling…" : "Start journey"}
          </Button>
        </div>
      )}
    </div>
  );
}
