import { StatCard } from "../displays/StatCard";
import styles from "./Dashboard.module.css";

export type CourseStatus = "not_started" | "in_progress" | "complete";

export interface CourseItem {
  id: string;
  title: string;
  status: CourseStatus;
  estimatedMinutes?: number;
  onAction?: () => void;
}

export type SrsState = "due" | "active" | "not_started" | "mastered" | "shelved";

export interface LearningPoint {
  id: string;
  term: string;
  type: "vocab" | "phrase" | "grammar";
  srs: SrsState;
  isSaved?: boolean;
  source?: string;
  addedAgo?: string;
}

export interface DashboardStat {
  value: string | number;
  label: string;
}

export interface DashboardProps {
  displayName?: string;
  stats?: DashboardStat[];
  dueCount?: number;
  onStartSession?: () => void;
  courses?: CourseItem[];
  learningPoints?: LearningPoint[];
  onLpClick?: (lp: LearningPoint) => void;
}

const STATUS_CONFIG: Record<CourseStatus, { label: string; cta: string; iconClass: string }> = {
  not_started: { label: "Not started", cta: "Start", iconClass: styles.iconNotStarted },
  in_progress: { label: "In progress", cta: "Continue", iconClass: styles.iconInProgress },
  complete: { label: "Complete", cta: "Review", iconClass: styles.iconComplete },
};

const SRS_CONFIG: Record<SrsState, { label: string; className: string } | null> = {
  due: { label: "DUE", className: styles.srsDue },
  mastered: { label: "MASTERED", className: styles.srsMastered },
  shelved: { label: "SHELVED", className: styles.srsShelved },
  active: null,
  not_started: null,
};

export function Dashboard({
  displayName = "there",
  stats,
  dueCount,
  onStartSession,
  courses,
  learningPoints,
  onLpClick,
}: DashboardProps) {
  return (
    <div className={styles.root}>
      {/* ── Header ── */}
      <div className={styles.header}>
        <h1 className={styles.title}>Study</h1>
        <p className={styles.greeting}>Welcome back, {displayName}.</p>
      </div>

      {/* ── Stats ── */}
      {stats && stats.length > 0 && (
        <div className={styles.stats}>
          {stats.map((s) => (
            <StatCard key={s.label} value={s.value} label={s.label} />
          ))}
        </div>
      )}

      {/* ── Continue Learning ── */}
      {courses && courses.length > 0 && (
        <div className={styles.section}>
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionLabel}>Continue learning</h2>
            <button className={styles.sectionLink}>Explore more</button>
          </div>
          <div className={styles.courseList}>
            {courses.map((course) => {
              const cfg = STATUS_CONFIG[course.status];
              return (
                <div key={course.id} className={styles.courseCard}>
                  <div className={`${styles.courseIcon} ${cfg.iconClass}`}>
                    {course.status === "complete" ? (
                      <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
                    ) : course.status === "in_progress" ? (
                      <svg width={20} height={20} viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                    ) : (
                      <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>
                    )}
                  </div>
                  <div className={styles.courseMeta}>
                    <p className={styles.courseTitle}>{course.title}</p>
                    <p className={styles.courseStatus}>
                      {cfg.label}
                      {course.estimatedMinutes && course.status !== "complete" && (
                        <span className={styles.courseDuration}> · {course.estimatedMinutes} min</span>
                      )}
                    </p>
                  </div>
                  <button
                    className={`${styles.courseCta} ${course.status === "complete" ? styles.courseCtaOutline : ""}`}
                    onClick={course.onAction}
                  >
                    {cfg.cta}
                    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Session Banner ── */}
      <div className={styles.sessionBanner}>
        <div className={styles.sessionInfo}>
          <span className={styles.sessionCount}>{dueCount ?? "—"}</span>
          <span className={styles.sessionLabel}>items ready for review</span>
        </div>
        <button
          className={styles.sessionBtn}
          disabled={!dueCount || dueCount === 0}
          onClick={onStartSession}
        >
          <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><polygon points="10 8 16 12 10 16 10 8" fill="currentColor" stroke="none"/></svg>
          Start Session
        </button>
      </div>

      {/* ── Learning Points ── */}
      {learningPoints && learningPoints.length > 0 && (
        <div className={styles.lpPanel}>
          <div className={styles.lpHeader}>
            <h2 className={styles.lpTitle}>Learning Points</h2>
          </div>
          <div className={styles.lpList}>
            {learningPoints.map((lp) => {
              const badge = SRS_CONFIG[lp.srs];
              return (
                <div
                  key={lp.id}
                  className={styles.lpRow}
                  onClick={() => onLpClick?.(lp)}
                  role="button"
                  tabIndex={0}
                >
                  <div className={styles.lpBookmark}>
                    <svg width={16} height={16} viewBox="0 0 24 24" fill={lp.isSaved ? "var(--semantic-primary)" : "none"} stroke={lp.isSaved ? "var(--semantic-primary)" : "var(--fg-subdued)"} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
                  </div>
                  <div className={styles.lpContent}>
                    <div className={styles.lpTermRow}>
                      <span className={styles.lpTerm}>{lp.term}</span>
                      <span className={styles.lpType}>{lp.type}</span>
                      {badge && <span className={`${styles.lpBadge} ${badge.className}`}>{badge.label}</span>}
                    </div>
                    {lp.source && <p className={styles.lpSource}>{lp.source}</p>}
                  </div>
                  {lp.addedAgo && <span className={styles.lpTime}>{lp.addedAgo}</span>}
                  <div className={styles.bloomBars}>
                    {["R", "W", "L", "S"].map((m) => (
                      <div key={m} className={styles.bloomRow}>
                        <span className={styles.bloomLabel}>{m}</span>
                        <div className={styles.bloomSegments}>
                          {[1, 2, 3, 4, 5, 6].map((s) => (
                            <div key={s} className={styles.bloomSeg} />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          <div className={styles.lpFooter}>
            <span>Total: {learningPoints.length}</span>
            <span>Saved: {learningPoints.filter((l) => l.isSaved).length}</span>
            {dueCount !== undefined && <span>Due: {dueCount}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
