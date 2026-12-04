import { type CSSProperties, type ReactNode } from "react";
import styles from "./Avatar.module.css";

export type AvatarSize = "xs" | "sm" | "md" | "lg" | "xl";
export type AvatarShape = "round" | "tile" | "default";

export interface AvatarProps {
  size?: AvatarSize;
  shape?: AvatarShape;
  color?: string;
  children: ReactNode;
  style?: CSSProperties;
}

export function Avatar({
  size = "md",
  shape = "default",
  color,
  children,
  style,
}: AvatarProps) {
  const cls = [styles.avatar, styles[size], styles[shape]].join(" ");

  const inlineStyle: CSSProperties | undefined =
    color || style
      ? { ...style, ...(color ? { backgroundColor: color, borderColor: "transparent" } : {}) }
      : undefined;

  return (
    <span className={cls} style={inlineStyle}>
      {children}
    </span>
  );
}
