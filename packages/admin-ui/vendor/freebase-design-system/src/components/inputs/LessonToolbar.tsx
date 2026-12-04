import { type ReactNode } from "react";
import { Breadcrumb, type BreadcrumbItem } from "../primitives/Breadcrumb";
import { IconButton } from "../primitives/IconButton";
import styles from "./LessonToolbar.module.css";

export interface LessonToolbarProps {
  onExit?: () => void;
  breadcrumbs?: BreadcrumbItem[];
  current?: number;
  total?: number;
  brainZoneOpen?: boolean;
  onToggleBrainZone?: () => void;
  trailing?: ReactNode;
}

export function LessonToolbar({
  onExit,
  breadcrumbs = [{ label: "Course" }, { label: "Lesson 1" }],
  current,
  total,
  brainZoneOpen,
  onToggleBrainZone,
  trailing,
}: LessonToolbarProps) {
  return (
    <div className={styles.root}>
      <IconButton
        icon="chevron-left"
        size="sm"
        variant="ghost"
        label="Exit lesson"
        onClick={onExit}
      />

      <Breadcrumb items={breadcrumbs} />

      <div className={styles.spacer} />

      {total != null && total > 0 && current != null && (
        <span className={styles.counter}>
          {current} / {total}
        </span>
      )}

      {onToggleBrainZone && (
        <IconButton
          icon="message-square"
          size="sm"
          variant="default"
          active={brainZoneOpen}
          label={brainZoneOpen ? "Close Brain Zone" : "Open Brain Zone"}
          onClick={onToggleBrainZone}
        />
      )}

      {trailing}
    </div>
  );
}
