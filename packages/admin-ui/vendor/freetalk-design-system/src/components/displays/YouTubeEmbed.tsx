import type { RefObject } from "react";
import styles from "./YouTubeEmbed.module.css";

export interface YouTubeEmbedProps {
  containerRef?: RefObject<HTMLDivElement | null>;
  videoId?: string;
  onClick?: () => void;
}

export function YouTubeEmbed({ containerRef, videoId, onClick }: YouTubeEmbedProps) {
  return (
    <div className={styles.root}>
      <div ref={containerRef} className={styles.container}>
        {videoId && !containerRef && (
          <iframe
            src={`https://www.youtube.com/embed/${videoId}`}
            title="YouTube video"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        )}
      </div>
      <div className={styles.clickShield} onClick={onClick} />
    </div>
  );
}
