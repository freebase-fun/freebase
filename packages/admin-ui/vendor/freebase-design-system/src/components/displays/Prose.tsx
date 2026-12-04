import { memo, type ComponentPropsWithoutRef } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import styles from "./Prose.module.css";

export type ProseVariant = "default" | "compact";

export interface ProseProps {
  children?: string;
  variant?: ProseVariant;
  className?: string;
}

function sanitizeHref(href: string | undefined): string | undefined {
  if (!href) return undefined;
  const trimmed = href.trim().toLowerCase();
  if (
    trimmed.startsWith("javascript:") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("vbscript:")
  ) {
    return undefined;
  }
  return href;
}

const components: ComponentPropsWithoutRef<typeof ReactMarkdown>["components"] = {
  h1: ({ children }) => <h1 className={styles.h1}>{children}</h1>,
  h2: ({ children }) => <h2 className={styles.h2}>{children}</h2>,
  h3: ({ children }) => <h3 className={styles.h3}>{children}</h3>,
  p: ({ children }) => <p className={styles.p}>{children}</p>,
  a: ({ href, children }) => {
    const safe = sanitizeHref(href);
    if (!safe) return <span>{children}</span>;
    return (
      <a className={styles.a} href={safe} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  },
  ul: ({ children }) => <ul className={styles.ul}>{children}</ul>,
  ol: ({ children }) => <ol className={styles.ol}>{children}</ol>,
  li: ({ children }) => <li className={styles.li}>{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className={styles.blockquote}>{children}</blockquote>
  ),
  code: ({ className, children }) => {
    const isBlock = className?.includes("language-");
    if (isBlock) {
      return (
        <code className={[styles.code, styles.codeBlock].join(" ")}>
          {children}
        </code>
      );
    }
    return (
      <code className={styles.code}>
        {children}
      </code>
    );
  },
  pre: ({ children }) => <pre className={styles.pre}>{children}</pre>,
  table: ({ children }) => <table className={styles.table}>{children}</table>,
  th: ({ children }) => <th className={styles.th}>{children}</th>,
  td: ({ children }) => <td className={styles.td}>{children}</td>,
  hr: () => <hr className={styles.hr} />,
  strong: ({ children }) => <strong className={styles.strong}>{children}</strong>,
  em: ({ children }) => <em className={styles.em}>{children}</em>,
};

export const Prose = memo(function Prose({
  children = "",
  variant = "default",
  className,
}: ProseProps) {
  const rootCls = [
    styles.root,
    variant === "compact" ? styles.compact : styles.default,
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={rootCls}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {children}
      </ReactMarkdown>
    </div>
  );
});
