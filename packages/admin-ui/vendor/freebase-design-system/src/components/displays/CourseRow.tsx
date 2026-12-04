import { type ReactNode } from "react";
import { Chip } from "../primitives/Chip";
import { Icon } from "../primitives/Icon";
import { SafeImage } from "../primitives/SafeImage";
import styles from "./CourseRow.module.css";

export interface CourseRowProps {
  title: string;
  status?: "draft" | "published" | "archived" | "review" | "scheduled";
  thumbnailUrl?: string;
  lessonCount?: number;
  onClick?: () => void;
  trailing?: ReactNode;
}

const STATUS_TONE: Record<string, "primary" | "success" | undefined> = {
  published: "success",
  review: "primary",
};

export function CourseRow({
  title,
  status,
  thumbnailUrl,
  lessonCount,
  onClick,
  trailing,
}: CourseRowProps) {
  return (
    <div
      className={styles.row}
      onClick={onClick}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? (e) => { if (e.key === "Enter") onClick(); } : undefined}
    >
      <div className={styles.thumb}>
        <SafeImage
          src={thumbnailUrl}
          alt=""
          fallback={<Icon name="book-open" size={20} color="var(--fg-subdued)" />}
        />
      </div>

      <div className={styles.body}>
        <div className={styles.title}>{title}</div>
        <div className={styles.meta}>
          {status && (
            <Chip
              label={status}
              small
              outlined={!STATUS_TONE[status]}
              tone={STATUS_TONE[status]}
            />
          )}
          {lessonCount != null && (
            <span className={styles.lessonCount}>
              {lessonCount} lesson{lessonCount !== 1 ? "s" : ""}
            </span>
          )}
        </div>
      </div>

      {trailing}
    </div>
  );
}
