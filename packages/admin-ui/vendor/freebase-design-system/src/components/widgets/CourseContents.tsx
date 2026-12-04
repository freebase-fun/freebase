import { type ReactNode } from "react";
import { LessonRow } from "../displays/LessonRow";
import styles from "./CourseContents.module.css";

export interface CourseLesson {
  title: string;
  type: "video" | "audio" | "article" | "exercise";
  duration: string;
  completed: boolean;
}

export interface CourseContentsProps {
  title: string;
  lessons: CourseLesson[];
  progress?: ReactNode;
}

export function CourseContents({ title, lessons, progress }: CourseContentsProps) {
  return (
    <section className={styles.root} aria-labelledby="course-contents-title">
      <header className={styles.header}>
        <h2 id="course-contents-title" className={styles.title}>
          {title}
        </h2>
        {progress ? <div className={styles.progressSlot}>{progress}</div> : null}
      </header>
      <div className={styles.list}>
        {lessons.map((lesson, i) => (
          <LessonRow
            key={`${lesson.title}-${i}`}
            title={lesson.title}
            type={lesson.type}
            duration={lesson.duration}
            completed={lesson.completed}
          />
        ))}
      </div>
    </section>
  );
}
