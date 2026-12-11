import { Icon } from "./Icon";
import styles from "./ImagePlaceholder.module.css";

export type ImagePlaceholderSize = "sm" | "md" | "lg" | "fill";
export type ImagePlaceholderShape = "round" | "default" | "tile";

export interface ImagePlaceholderProps {
  /** Preset square size or `fill` to occupy the parent frame. */
  size?: ImagePlaceholderSize;
  /** Corner style: `round` for avatars, `default` for thumbnails/cards, `tile` for edge-to-edge frames. */
  shape?: ImagePlaceholderShape;
  /** Optional muted caption displayed below the icon (best used with `size="fill"`). */
  label?: string;
  /** Omit the outer border when rendered inside an already-bordered frame. */
  borderless?: boolean;
  className?: string;
}

const ICON_SIZES: Record<ImagePlaceholderSize, number> = {
  sm: 14,
  md: 16,
  lg: 20,
  fill: 22,
};

/**
 * Canonical "no image" placeholder across Freebase interfaces.
 * Renders a muted `image` icon on a subtle surface so empty avatars,
 * table thumbnails, cards, and image pickers share one consistent look.
 */
export function ImagePlaceholder({
  size = "md",
  shape = "default",
  label,
  borderless = false,
  className,
}: ImagePlaceholderProps) {
  const cls = [
    styles.root,
    styles[size],
    styles[shape],
    borderless && styles.borderless,
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span className={cls} aria-hidden={!label ? true : undefined}>
      <Icon name="image" size={ICON_SIZES[size]} color="var(--fg-subdued)" />
      {label ? <span className={styles.label}>{label}</span> : null}
    </span>
  );
}
