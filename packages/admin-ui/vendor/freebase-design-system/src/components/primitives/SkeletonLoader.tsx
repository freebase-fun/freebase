import styles from "./SkeletonLoader.module.css";

export interface SkeletonLoaderProps {
  variant?: "text" | "circular" | "rectangular" | "pill" | "image";
  animation?: "pulse" | "shimmer";
  width?: number | string;
  height?: number | string;
  aspectRatio?: string;
  className?: string;
}

export function SkeletonLoader({
  variant = "text",
  animation = "pulse",
  width,
  height,
  aspectRatio,
  className,
}: SkeletonLoaderProps) {
  const cls = [
    styles.skeleton,
    styles[variant],
    styles[animation],
    className
  ].filter(Boolean).join(" ");
  
  return <span className={cls} style={{ width, height, aspectRatio }} />;
}
