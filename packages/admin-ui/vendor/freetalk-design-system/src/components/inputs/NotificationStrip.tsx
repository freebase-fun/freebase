import { type ReactNode, useRef, useState, useEffect, useCallback } from "react";
import { NotificationChip, type NotificationChipProps } from "../displays/NotificationChip";
import styles from "./NotificationStrip.module.css";

export interface NotificationStripItem extends NotificationChipProps {
  id?: string;
}

export interface NotificationStripProps {
  banner?: ReactNode;
  requests?: NotificationStripItem[];
  onAcceptRequest?: (connectionId?: string) => void | Promise<void>;
  onDeclineRequest?: (connectionId?: string) => void | Promise<void>;
  onDismissRequest?: (connectionId?: string) => void;
  onNavigateUser?: (username?: string, profileId?: string) => void;
}

export function NotificationStrip({
  banner,
  requests = [],
  onAcceptRequest,
  onDeclineRequest,
  onDismissRequest,
  onNavigateUser,
}: NotificationStripProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateArrows = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 4);
    setCanScrollRight(el.scrollLeft < el.scrollWidth - el.clientWidth - 4);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    updateArrows();
    el.addEventListener("scroll", updateArrows, { passive: true });
    const ro = new ResizeObserver(updateArrows);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", updateArrows);
      ro.disconnect();
    };
  }, [updateArrows, requests]);

  const scroll = useCallback((delta: number) => {
    scrollRef.current?.scrollBy({ left: delta, behavior: "smooth" });
  }, []);

  const hasChips = requests.length > 0 || banner != null;
  if (!hasChips) return null;

  return (
    <div className={styles.root}>
      {canScrollLeft && (
        <button
          type="button"
          className={`${styles.arrow} ${styles.arrowLeft}`}
          onClick={() => scroll(-200)}
          aria-label="Scroll left"
        >
          ‹
        </button>
      )}

      <div className={styles.scroll} ref={scrollRef}>
        {banner != null && <div className={styles.bannerWrap}>{banner}</div>}
        {requests.map((req, idx) => (
          <NotificationChip
            key={req.connectionId ?? req.id ?? idx}
            type={req.type ?? "friend-request"}
            profileId={req.profileId}
            connectionId={req.connectionId ?? req.id}
            name={req.name}
            username={req.username}
            avatarUrl={req.avatarUrl}
            createdAt={req.createdAt}
            message={req.message}
            onAccept={req.onAccept ?? onAcceptRequest}
            onDecline={req.onDecline ?? onDeclineRequest}
            onDismiss={req.onDismiss ?? onDismissRequest}
            onNavigate={req.onNavigate ?? onNavigateUser}
          />
        ))}
      </div>

      {canScrollRight && (
        <button
          type="button"
          className={`${styles.arrow} ${styles.arrowRight}`}
          onClick={() => scroll(200)}
          aria-label="Scroll right"
        >
          ›
        </button>
      )}
    </div>
  );
}
