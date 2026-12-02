import {
  type ElementType,
  type ReactNode,
  type CSSProperties,
  createElement,
  forwardRef,
} from "react";
import { SkeletonLoader } from "./SkeletonLoader";
import styles from "./Text.module.css";

export type TextSize = "xs" | "sm" | "md" | "base" | "lg" | "xl" | "2xl" | "3xl";
export type TextWeight = "normal" | "medium" | "semibold" | "bold";
export type TextColor = "default" | "accent" | "subdued" | "muted" | "inverted";

const PRESETS = {
  "heading-3xl": { size: "3xl", weight: "bold", as: "h1", leading: "tight" },
  "heading-2xl": { size: "2xl", weight: "bold", as: "h2", leading: "tight" },
  "heading-xl":  { size: "xl", weight: "semibold", as: "h3", leading: "tight" },
  "heading-lg":  { size: "lg", weight: "semibold", as: "h4", leading: "tight" },
  "body-lg":     { size: "lg", weight: "normal", as: "p", leading: "normal" },
  "body-base":   { size: "base", weight: "normal", as: "p", leading: "normal" },
  "body-md":     { size: "md", weight: "normal", as: "p", leading: "normal" },
  "body-sm":     { size: "sm", weight: "normal", as: "p", leading: "relaxed" },
  "label-lg":    { size: "base", weight: "medium", as: "span", leading: "normal" },
  "label-base":  { size: "sm", weight: "medium", as: "span", leading: "normal" },
  "label-sm":    { size: "xs", weight: "medium", as: "span", leading: "normal" },
  "caption":     { size: "xs", weight: "normal", as: "span", leading: "relaxed" },
} as const;

export type TextPreset = keyof typeof PRESETS;
export type TextLeading = "tight" | "normal" | "relaxed";
export type TruncateMode = boolean | "ellipsis";

export interface TextProps {
  children?: ReactNode;
  /** Polymorphic render element. Overrides what preset provides. */
  as?: ElementType;
  size?: TextSize;
  weight?: TextWeight;
  color?: TextColor;
  leading?: TextLeading;
  /** Use a blessed preset — individual props override preset values. */
  preset?: TextPreset;
  /** Line clamp (CSS -webkit-line-clamp). 1 = single-line truncation. */
  clamp?: number;
  /** Single-line truncation (shorthand for clamp=1). */
  truncate?: TruncateMode;
  /** Alignment */
  align?: "start" | "center" | "end";
  loading?: boolean;
  skeletonLines?: number;
  className?: string;
  style?: CSSProperties;
  id?: string;
  role?: string;
  "aria-live"?: "off" | "assertive" | "polite";
  "aria-labelledby"?: string;
  [key: `data-${string}`]: string | undefined;
}

export const Text = forwardRef<HTMLElement, TextProps>(function Text(
  {
    children,
    as,
    size,
    weight,
    color,
    leading,
    preset,
    clamp,
    truncate,
    align,
    loading,
    skeletonLines = 1,
    className,
    style,
    id,
    ...rest
  },
  ref,
) {
  const base = preset ? PRESETS[preset] : undefined;

  const resolvedSize = size ?? base?.size ?? "base";
  const resolvedWeight = weight ?? base?.weight ?? "normal";
  const resolvedColor = color ?? "default";
  const resolvedLeading = leading ?? base?.leading ?? "normal";
  const resolvedAs = as ?? base?.as ?? "span";
  const resolvedClamp = clamp ?? (truncate ? 1 : undefined);

  const classNames = [
    styles.text,
    styles[`size-${resolvedSize}`],
    styles[`weight-${resolvedWeight}`],
    styles[`color-${resolvedColor}`],
    styles[`leading-${resolvedLeading}`],
    resolvedClamp ? styles.clamp : undefined,
    align ? styles[`align-${align}`] : undefined,
    className,
  ]
    .filter(Boolean)
    .join(" ");

  const mergedStyle: CSSProperties = {
    ...style,
    ...(resolvedClamp ? { WebkitLineClamp: resolvedClamp } : undefined),
  };

  if (loading) {
    const lines = [];
    for (let i = 0; i < skeletonLines; i++) {
      const isLast = i === skeletonLines - 1;
      const width = skeletonLines > 1 && isLast ? "70%" : "100%";
      lines.push(
        <SkeletonLoader
          key={i}
          variant="text"
          animation="shimmer"
          width={width}
        />,
      );
    }
    return createElement(
      resolvedAs,
      {
        ref,
        className: classNames,
        style: Object.keys(mergedStyle).length > 0 ? mergedStyle : undefined,
        id,
        ...rest,
      },
      <span style={{ display: "flex", flexDirection: "column", gap: "0.4em", width: "100%" }}>
        {lines}
      </span>,
    );
  }

  return createElement(
    resolvedAs,
    {
      ref,
      className: classNames,
      style: Object.keys(mergedStyle).length > 0 ? mergedStyle : undefined,
      id,
      ...rest,
    },
    children,
  );
});
