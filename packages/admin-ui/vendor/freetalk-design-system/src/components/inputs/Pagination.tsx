import { useState, useEffect } from "react";
import styles from "./Pagination.module.css";

export interface PaginationProps {
  currentPage: number;
  totalPages: number;
  onChange?: (page: number) => void;
}

export function Pagination({ currentPage: controlledPage, totalPages, onChange }: PaginationProps) {
  const [internalPage, setInternalPage] = useState(controlledPage);

  useEffect(() => {
    setInternalPage(controlledPage);
  }, [controlledPage]);

  const currentPage = internalPage;
  const pages = Array.from({ length: totalPages }, (_, i) => i + 1);
  const isFirst = currentPage <= 1;
  const isLast = currentPage >= totalPages;

  function go(page: number) {
    if (page < 1 || page > totalPages || page === currentPage) return;
    setInternalPage(page);
    onChange?.(page);
  }

  return (
    <nav className={styles.wrapper} aria-label={`Page ${currentPage} of ${totalPages}`}>
      <button
        type="button"
        className={styles.button}
        disabled={isFirst}
        aria-label="First page"
        onClick={() => go(1)}
      >
        «
      </button>
      <button
        type="button"
        className={styles.button}
        disabled={isFirst}
        aria-label="Previous page"
        onClick={() => go(currentPage - 1)}
      >
        ‹
      </button>

      {pages.map((p) => (
        <button
          key={p}
          type="button"
          className={[styles.button, p === currentPage && styles.active]
            .filter(Boolean)
            .join(" ")}
          aria-current={p === currentPage ? "page" : undefined}
          onClick={() => go(p)}
        >
          {p}
        </button>
      ))}

      <button
        type="button"
        className={styles.button}
        disabled={isLast}
        aria-label="Next page"
        onClick={() => go(currentPage + 1)}
      >
        ›
      </button>
      <button
        type="button"
        className={styles.button}
        disabled={isLast}
        aria-label="Last page"
        onClick={() => go(totalPages)}
      >
        »
      </button>
    </nav>
  );
}
