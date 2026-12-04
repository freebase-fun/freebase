import { type ReactNode } from "react";
import { Divider } from "../primitives/Divider";
import styles from "./ArticleSurface.module.css";

export interface ArticleSurfaceProps {
  cover?: ReactNode;
  title?: ReactNode;
  body?: ReactNode;
  className?: string;
}

export function ArticleSurface({
  cover,
  title = "Article Title",
  body = "Article content goes here.",
  className,
}: ArticleSurfaceProps) {
  return (
    <div className={`${styles.surface}${className ? ` ${className}` : ""}`}>
      {cover && <div className={styles.cover}>{cover}</div>}
      <div className={styles.header}>{title}</div>
      <Divider />
      <div className={styles.body}>{body}</div>
    </div>
  );
}
