import { useState, type ImgHTMLAttributes, type ReactNode } from "react";
import { SkeletonLoader } from "./SkeletonLoader";

export interface SafeImageProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "loading"> {
  src?: string | null;
  fallback?: ReactNode;
  loading?: boolean | "lazy" | "eager";
}

/**
 * Drop-in `<img>` replacement that handles broken/missing sources.
 * Renders `fallback` (or nothing) when `src` is falsy or the image fails to load.
 */
export function SafeImage({ fallback, src, loading, onError, className, ...rest }: SafeImageProps) {
  const [broken, setBroken] = useState(false);

  if (loading === true) {
    return <SkeletonLoader variant="image" animation="shimmer" aspectRatio="3/2" className={className} />;
  }

  if (!src || broken) {
    return fallback ?? null;
  }

  return (
    <img
      src={src}
      className={className}
      loading={loading === "lazy" || loading === "eager" ? loading : undefined}
      onError={(e) => {
        setBroken(true);
        onError?.(e);
      }}
      {...rest}
    />
  );
}
