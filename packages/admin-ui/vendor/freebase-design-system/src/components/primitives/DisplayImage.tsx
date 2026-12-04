import { useState } from "react";
import { Icon } from "./Icon";
import styles from "./DisplayImage.module.css";

export interface DisplayImageProps {
  src?: string;
  alt?: string;
  aspect?: "1:1" | "16:9" | "3:2" | "4:3";
  fit?: "cover" | "contain";
  rounded?: boolean;
  fallbackIcon?: string;
}

const aspectMap: Record<string, string> = {
  "1:1": "1 / 1",
  "16:9": "16 / 9",
  "3:2": "3 / 2",
  "4:3": "4 / 3",
};

export function DisplayImage({
  src,
  alt = "",
  aspect = "16:9",
  fit = "cover",
  rounded = false,
  fallbackIcon = "image",
}: DisplayImageProps) {
  const [status, setStatus] = useState<"loading" | "loaded" | "error">(
    src ? "loading" : "error",
  );

  const cls = [
    styles.root,
    rounded && styles.rounded,
    status === "loading" && styles.shimmer,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={cls} style={{ aspectRatio: aspectMap[aspect] }}>
      {src && status !== "error" && (
        <img
          src={src}
          alt={alt}
          className={styles.img}
          style={{ objectFit: fit }}
          onLoad={() => setStatus("loaded")}
          onError={() => setStatus("error")}
        />
      )}
      {status === "error" && (
        <div className={styles.fallback}>
          <Icon name={fallbackIcon} size={28} color="var(--fg-muted)" />
        </div>
      )}
    </div>
  );
}
