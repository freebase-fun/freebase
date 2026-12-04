import { StatusMessage } from "../primitives/StatusMessage";
import styles from "./ContentFallbackPage.module.css";

export interface ContentFallbackPageProps {
  state: "missing" | "empty";
  title: string;
  message: string;
  description?: string;
}

/** Fallback for content that is missing or has no body. */
export function ContentFallbackPage({ state, title, message, description }: ContentFallbackPageProps) {
  if (state === "missing") {
    return <StatusMessage variant="info" title={title} message={message} />;
  }
  return (
    <article className={styles.root}>
      <header className={styles.header}>
        <h1 className={styles.title}>{title}</h1>
        {description && <p className={styles.description}>{description}</p>}
      </header>
      <StatusMessage variant="info" title={title} message={message} />
    </article>
  );
}
