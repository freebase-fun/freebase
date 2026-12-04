import { type CSSProperties } from "react";

// ── Color Palette ──
// Aligned with the Freebase brand system.
// Purple primary, blue/cyan secondary, muted accent colors.
// No yellow or orange — warm tones are handled by a soft amber warning only.

export const defaults = {
  "color-purple": "#6644FF",
  "color-pink": "#D4A5C7",
  "color-blue": "#2E7CF6",
  "color-cyan": "#3DD8D8",
  "color-green": "#2ECDA7",
  "color-red": "#D9536B",
  "color-white": "#fff",
  "color-black": "#0e1219",

  "semantic-primary": "#6644FF",
  "semantic-primary-accent": "#7c5cff",
  "semantic-info": "#2E7CF6",
  "semantic-success": "#2ECDA7",
  "semantic-warning": "#C4956A",
  "semantic-danger": "#D9536B",

  "fg-default": "#172940",
  "fg-accent": "#0e1726",
  "fg-subdued": "#8196b1",
  "fg-muted": "#60778a",
  "fg-inverted": "#fff",

  "bg-page": "#fff",
  "bg-normal": "#f0f4f9",
  "bg-secondary": "#f0f4f9",
  "bg-accent": "#e4eaf1",
  "bg-accent-hover": "#d6deea",
  "bg-tertiary": "#e4eaf1",
  "bg-highlight": "#f7f9fd",
  "bg-input": "#fff",
  "bg-inverted": "#263238",
  "bg-sidebar": "#f8fafc",
  "bg-surface": "#fff",
  "bg-hover": "#f0f4f9",
  "bg-subtle": "rgba(0, 0, 0, 0.04)",
  "bg-video": "#0f0f0f",
  "bg-video-strong": "#000",

  "bg-scrim-soft": "rgba(0, 0, 0, 0.30)",
  "bg-scrim": "rgba(0, 0, 0, 0.45)",
  "bg-scrim-strong": "rgba(0, 0, 0, 0.55)",
  "bg-scrim-darker": "rgba(0, 0, 0, 0.75)",
  "bg-scrim-image": "rgba(0, 0, 0, 0.40)",
  "bg-translucent-light": "rgba(255, 255, 255, 0.92)",
  "bg-translucent-light-soft": "rgba(255, 255, 255, 0.28)",
  "bg-translucent-icon-bg": "rgba(255, 255, 255, 0.12)",
  "bg-translucent-icon-bg-hover": "rgba(255, 255, 255, 0.22)",
  "border-translucent-light": "rgba(255, 255, 255, 0.35)",

  "tint-primary": "#f0ecff",
  "tint-success": "#d6f5eb",
  "tint-success-fg": "#0d7c54",
  "tint-warning": "#f5efe6",
  "tint-warning-fg": "#7a6040",
  "tint-danger": "#fde8ec",
  "tint-danger-fg": "#b03a4f",
  "tint-info": "#dbeafe",
  "tint-info-fg": "#2563eb",
  "tint-cyan": "#ccfbf1",
  "tint-cyan-fg": "#0d9488",
  "tint-error-fg": "#ef4444",
  "tint-purple-scrim": "rgba(102, 68, 255, 0.05)",
  "tint-purple-border": "rgba(102, 68, 255, 0.20)",
  "tint-purple-border-hover": "rgba(102, 68, 255, 0.40)",
  "tint-purple-soft": "#ede9fe",

  "interactive-bg": "#e4eaf1",
  "interactive-fg": "#172940",
  "interactive-border": "#8196b1",
  "interactive-focus": "#8196b1",
  "interactive-solid": "#60778a",

  "on-primary": "#fff",
  "on-success": "#fff",
  "on-danger": "#fff",
  "on-warning": "#fff",

  "border-default": "#e4e9f0",
  "border-subtle": "#f0f4f9",
  "border-accent": "#8196b1",
  "border-muted": "#cbd5e1",

  "shadow-sm": "0 1px 4px rgba(0, 0, 0, 0.06)",
  "shadow-md": "0 4px 12px rgba(0, 0, 0, 0.08)",
  "shadow-lg": "0 4px 16px rgba(0, 0, 0, 0.12)",
  "shadow-xl": "0 8px 32px rgba(0, 0, 0, 0.18)",
  "shadow-overlay": "0 4px 12px rgba(0, 0, 0, 0.10)",
  "shadow-ring": "0 0 0 1px rgba(0, 0, 0, 0.04)",
  "shadow-card": "0 2px 8px rgba(0, 0, 0, 0.06)",
  "shadow-card-hover": "0 4px 16px rgba(0, 0, 0, 0.12)",
  "shadow-popover": "0 4px 12px rgba(0, 0, 0, 0.08)",
  "shadow-menu": "0 8px 24px rgba(0, 0, 0, 0.12)",
  "shadow-menu-ringed": "0 8px 24px rgba(0, 0, 0, 0.12), 0 0 0 1px rgba(0, 0, 0, 0.04)",
  "shadow-tooltip": "0 4px 12px rgba(0, 0, 0, 0.12)",
  "shadow-tooltip-strong": "0 6px 20px rgba(0, 0, 0, 0.14)",
  "shadow-container": "0 2px 10px rgba(0, 0, 0, 0.07), 0 0 0 1px rgba(0, 0, 0, 0.04)",
  "shadow-row": "0 1px 3px rgba(0, 0, 0, 0.06)",
  "shadow-row-md": "0 1px 3px rgba(0, 0, 0, 0.10)",
  "shadow-row-strong": "0 1px 3px rgba(0, 0, 0, 0.15)",
  "shadow-pressed": "0 2px 8px rgba(0, 0, 0, 0.08)",
  "shadow-pressed-strong": "0 2px 8px rgba(0, 0, 0, 0.12)",
  "shadow-top-elevation": "0 -4px 24px rgba(0, 0, 0, 0.12)",
  "shadow-auth-card": "0 4px 6px -1px rgba(0, 0, 0, 0.10), 0 2px 4px -2px rgba(0, 0, 0, 0.10)",

  "radius-sm": "4px",
  "radius-md": "6px",
  "radius-lg": "8px",
  "radius-xl": "10px",
  "radius-pill": "22px",
  "radius-full": "9999px",

  "space-2xs": "2px",
  "space-xs": "4px",
  "space-sm": "8px",
  "space-md": "12px",
  "space-lg": "16px",
  "space-xl": "24px",
  "space-2xl": "32px",
  "space-3xl": "48px",

  "input-height": "44px",
  "input-border-width": "2px",

  "transition-fast": "125ms cubic-bezier(0.4, 0, 0.2, 1)",
  "transition-medium": "200ms cubic-bezier(0.4, 0, 0.2, 1)",
  "transition-slow": "300ms cubic-bezier(0.4, 0, 0.2, 1)",
  "transition-toggle": "500ms cubic-bezier(0.4, 0, 0.2, 1)",
  "reveal-duration": "500ms",

  "font-sans": 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  "font-mono": 'Fira Mono, ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace',
  "font-serif": 'Merriweather, Georgia, "Times New Roman", serif',
  "font-brand": 'Inter, system-ui, sans-serif',

  "font-size-xs": "11px",
  "font-size-sm": "12px",
  "font-size-md": "13px",
  "font-size-base": "14px",
  "font-size-lg": "16px",
  "font-size-xl": "18px",
  "font-size-2xl": "24px",
  "font-size-3xl": "32px",

  "font-weight-normal": "400",
  "font-weight-medium": "500",
  "font-weight-semibold": "600",
  "font-weight-bold": "700",

  "line-height-tight": "1.2143",
  "line-height-normal": "1.4286",
  "line-height-relaxed": "1.5385",
} as const;

function v(name: string): string {
  return `var(--${name})`;
}

// ── Colors ──

export const color = {
  purple: v("color-purple"),
  pink: v("color-pink"),
  blue: v("color-blue"),
  cyan: v("color-cyan"),
  green: v("color-green"),
  red: v("color-red"),
  white: v("color-white"),
  black: v("color-black"),
} as const;

export const semantic = {
  primary: v("semantic-primary"),
  primaryAccent: v("semantic-primary-accent"),
  info: v("semantic-info"),
  success: v("semantic-success"),
  warning: v("semantic-warning"),
  danger: v("semantic-danger"),
} as const;

export const fg = {
  default: v("fg-default"),
  accent: v("fg-accent"),
  subdued: v("fg-subdued"),
  muted: v("fg-muted"),
  inverted: v("fg-inverted"),
} as const;

export const bg = {
  page: v("bg-page"),
  normal: v("bg-normal"),
  accent: v("bg-accent"),
  highlight: v("bg-highlight"),
  input: v("bg-input"),
  inverted: v("bg-inverted"),
  sidebar: v("bg-sidebar"),
} as const;

export const tint = {
  primary: v("tint-primary"),
  success: v("tint-success"),
  successFg: v("tint-success-fg"),
  warning: v("tint-warning"),
  warningFg: v("tint-warning-fg"),
  danger: v("tint-danger"),
  dangerFg: v("tint-danger-fg"),
  info: v("tint-info"),
  infoFg: v("tint-info-fg"),
  cyan: v("tint-cyan"),
  cyanFg: v("tint-cyan-fg"),
  errorFg: v("tint-error-fg"),
  purpleScrim: v("tint-purple-scrim"),
  purpleBorder: v("tint-purple-border"),
  purpleBorderHover: v("tint-purple-border-hover"),
  purpleSoft: v("tint-purple-soft"),
} as const;

export const border = {
  default: v("border-default"),
  subtle: v("border-subtle"),
  accent: v("border-accent"),
  muted: v("border-muted"),
} as const;

export const shadow = {
  sm: v("shadow-sm"),
  md: v("shadow-md"),
  lg: v("shadow-lg"),
  overlay: v("shadow-overlay"),
} as const;

// ── Typography ──

export const font = {
  sans: v("font-sans"),
  mono: v("font-mono"),
  serif: v("font-serif"),
  brand: v("font-brand"),
} as const;

export const fontSize = {
  xs: v("font-size-xs"),
  sm: v("font-size-sm"),
  md: v("font-size-md"),
  base: v("font-size-base"),
  lg: v("font-size-lg"),
  xl: v("font-size-xl"),
  "2xl": v("font-size-2xl"),
  "3xl": v("font-size-3xl"),
} as const;

export const fontWeight = {
  normal: v("font-weight-normal"),
  medium: v("font-weight-medium"),
  semibold: v("font-weight-semibold"),
  bold: v("font-weight-bold"),
} as const;

export const lineHeight = {
  tight: v("line-height-tight"),
  normal: v("line-height-normal"),
  relaxed: v("line-height-relaxed"),
} as const;

// ── Spacing ──

export const space = {
  0: 0,
  1: 4,
  2: 6,
  3: 8,
  4: 10,
  5: 12,
  6: 14,
  7: 16,
  8: 20,
  9: 24,
  10: 32,
} as const;

// ── Layout ──

export const radius = {
  sm: v("radius-sm"),
  md: v("radius-md"),
  lg: v("radius-lg"),
  xl: v("radius-xl"),
  pill: 22,
  full: "50%",
} as const;

// ── Timing ──

export const transition = {
  fast: "125ms cubic-bezier(0.4, 0, 0.2, 1)",
  medium: "200ms cubic-bezier(0.4, 0, 0.2, 1)",
  slow: "300ms cubic-bezier(0.4, 0, 0.2, 1)",
  toggle: "500ms cubic-bezier(0.4, 0, 0.2, 1)",
} as const;

// ── Input dimensions ──

export const input = {
  height: 44,
  borderWidth: 2,
} as const;

// ── Type style presets ──

export const typeTitle: CSSProperties = {
  color: fg.accent,
  fontSize: fontSize.lg,
  fontWeight: fontWeight.bold,
  fontFamily: font.sans,
  lineHeight: lineHeight.tight,
};

export const typeLabel: CSSProperties = {
  color: fg.accent,
  fontSize: fontSize.md,
  fontWeight: fontWeight.semibold,
  fontFamily: font.sans,
  lineHeight: lineHeight.tight,
};

export const typeText: CSSProperties = {
  color: fg.default,
  fontSize: fontSize.md,
  fontWeight: fontWeight.medium,
  fontFamily: font.sans,
  lineHeight: lineHeight.relaxed,
};

export const typeNote: CSSProperties = {
  color: fg.subdued,
  fontSize: fontSize.sm,
  fontWeight: fontWeight.medium,
  fontFamily: font.sans,
  fontStyle: "italic",
  lineHeight: 1.3333,
};

export const typeColumnHeader: CSSProperties = {
  textAlign: "left" as const,
  fontSize: fontSize.sm,
  fontWeight: fontWeight.semibold,
  color: fg.subdued,
  textTransform: "uppercase" as const,
  letterSpacing: "0.04em",
};

export const typeSectionHeader: CSSProperties = {
  fontSize: fontSize.xs,
  fontWeight: fontWeight.bold,
  color: fg.subdued,
  textTransform: "uppercase" as const,
  letterSpacing: "0.06em",
};
