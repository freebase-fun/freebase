import { defaults } from "./tokens";

export type ThemeId = "light" | "dark" | "grayscale" | "freetalk" | "neutral";

export type ThemeValues = Record<keyof typeof defaults, string>;

export const light: ThemeValues = { ...defaults };

export const dark: ThemeValues = {
  ...defaults,

  "color-purple": "#8B7CF6",
  "color-pink": "#C9A0BC",
  "color-blue": "#6EA1F7",
  "color-cyan": "#56D0D0",
  "color-green": "#4ADE80",
  "color-red": "#F87171",
  "color-white": "#E8E8ED",
  "color-black": "#0E0F14",

  "semantic-primary": "#8B7CF6",
  "semantic-primary-accent": "#A194F8",
  "semantic-info": "#6EA1F7",
  "semantic-success": "#4ADE80",
  "semantic-warning": "#D4A574",
  "semantic-danger": "#F87171",

  "fg-default": "#D1D1DA",
  "fg-accent": "#EDEDF0",
  "fg-subdued": "#7F7F8E",
  "fg-muted": "#5C5C6B",
  "fg-inverted": "#131419",

  "bg-page": "#131419",
  "bg-normal": "#1A1B23",
  "bg-secondary": "#1A1B23",
  "bg-accent": "#23242E",
  "bg-accent-hover": "#2D2E39",
  "bg-tertiary": "#23242E",
  "bg-highlight": "#1E1F28",
  "bg-input": "#1A1B23",
  "bg-inverted": "#EDEDF0",
  "bg-sidebar": "#17181F",
  "bg-surface": "#1A1B23",
  "bg-hover": "#23242E",
  "bg-subtle": "rgba(255, 255, 255, 0.04)",

  "tint-info": "#1E2A40",
  "tint-info-fg": "#6EA1F7",
  "tint-cyan": "#11302E",
  "tint-cyan-fg": "#56D0D0",
  "tint-danger-fg": "#F87171",
  "tint-primary": "#1E1A30",
  "tint-success": "#122218",
  "tint-success-fg": "#4ADE80",
  "tint-warning": "#2A2318",
  "tint-warning-fg": "#D4A574",
  "tint-danger": "#2A1518",

  "interactive-bg": "#23242E",
  "interactive-fg": "#D1D1DA",
  "interactive-border": "#383846",
  "interactive-focus": "#8B7CF6",
  "interactive-solid": "#7F7F8E",

  "border-default": "#2A2B36",
  "border-subtle": "#1F2029",

  "shadow-sm": "0 1px 4px rgba(0, 0, 0, 0.32)",
  "shadow-md": "0 4px 12px rgba(0, 0, 0, 0.40)",
  "shadow-lg": "0 4px 16px rgba(0, 0, 0, 0.48)",
  "shadow-xl": "0 8px 32px rgba(0, 0, 0, 0.60)",
  "shadow-ring": "0 0 0 1px rgba(255, 255, 255, 0.06)",
  "shadow-card": "0 2px 8px rgba(0, 0, 0, 0.32)",
  "shadow-card-hover": "0 4px 16px rgba(0, 0, 0, 0.48)",
  "shadow-popover": "0 4px 12px rgba(0, 0, 0, 0.40)",
  "shadow-menu": "0 8px 24px rgba(0, 0, 0, 0.48)",
  "shadow-menu-ringed": "0 8px 24px rgba(0, 0, 0, 0.48), 0 0 0 1px rgba(255, 255, 255, 0.06)",
  "shadow-tooltip": "0 4px 12px rgba(0, 0, 0, 0.48)",
  "shadow-tooltip-strong": "0 6px 20px rgba(0, 0, 0, 0.55)",
  "shadow-container": "0 2px 10px rgba(0, 0, 0, 0.36), 0 0 0 1px rgba(255, 255, 255, 0.06)",
  "shadow-row": "0 1px 3px rgba(0, 0, 0, 0.32)",
  "shadow-row-md": "0 1px 3px rgba(0, 0, 0, 0.40)",
  "shadow-row-strong": "0 1px 3px rgba(0, 0, 0, 0.55)",
  "shadow-pressed": "0 2px 8px rgba(0, 0, 0, 0.40)",
  "shadow-auth-card": "0 4px 6px -1px rgba(0, 0, 0, 0.40), 0 2px 4px -2px rgba(0, 0, 0, 0.40)",
};

export const grayscale: ThemeValues = {
  ...defaults,

  "color-purple": "#374151",
  "color-pink": "#6b7280",
  "color-blue": "#374151",
  "color-cyan": "#4b5563",
  "color-green": "#374151",
  "color-red": "#1f2937",
  "color-white": "#ffffff",
  "color-black": "#111827",

  "semantic-primary": "#1f2937",
  "semantic-primary-accent": "#374151",
  "semantic-info": "#374151",
  "semantic-success": "#374151",
  "semantic-warning": "#4b5563",
  "semantic-danger": "#111827",

  "fg-default": "#1f2937",
  "fg-accent": "#111827",
  "fg-subdued": "#6b7280",
  "fg-muted": "#4b5563",
  "fg-inverted": "#ffffff",

  "bg-page": "#ffffff",
  "bg-normal": "#f3f4f6",
  "bg-secondary": "#f3f4f6",
  "bg-accent": "#e5e7eb",
  "bg-accent-hover": "#d1d5db",
  "bg-tertiary": "#e5e7eb",
  "bg-highlight": "#f9fafb",
  "bg-input": "#ffffff",
  "bg-inverted": "#1f2937",
  "bg-sidebar": "#f9fafb",
  "bg-surface": "#ffffff",
  "bg-hover": "#f3f4f6",
  "bg-subtle": "rgba(0, 0, 0, 0.04)",

  "tint-primary": "#f3f4f6",
  "tint-success": "#f3f4f6",
  "tint-success-fg": "#1f2937",
  "tint-warning": "#f3f4f6",
  "tint-warning-fg": "#374151",
  "tint-danger": "#f3f4f6",
  "tint-danger-fg": "#111827",
  "tint-info": "#f3f4f6",
  "tint-info-fg": "#374151",
  "tint-cyan": "#f3f4f6",
  "tint-cyan-fg": "#374151",
  "tint-error-fg": "#1f2937",
  "tint-purple-scrim": "rgba(0, 0, 0, 0.04)",
  "tint-purple-border": "rgba(0, 0, 0, 0.16)",
  "tint-purple-border-hover": "rgba(0, 0, 0, 0.30)",
  "tint-purple-soft": "#f3f4f6",

  "interactive-bg": "#e5e7eb",
  "interactive-fg": "#1f2937",
  "interactive-border": "#6b7280",
  "interactive-focus": "#374151",
  "interactive-solid": "#374151",

  "on-primary": "#ffffff",
  "on-success": "#ffffff",
  "on-danger": "#ffffff",
  "on-warning": "#ffffff",

  "border-default": "#d1d5db",
  "border-subtle": "#e5e7eb",
  "border-accent": "#6b7280",
  "border-muted": "#d1d5db",
};

export const freetalk: ThemeValues = {
  ...defaults,

  "color-purple": "#5500FF",
  "color-pink": "#D4A5C7",
  "color-blue": "#2E7CF6",
  "color-cyan": "#00FFFF",
  "color-green": "#70FF00",
  "color-red": "#DC2626",
  "color-white": "#fff",
  "color-black": "#1E1C22",

  "semantic-primary": "#5500FF",
  "semantic-primary-accent": "#955FFF",
  "semantic-info": "#2E7CF6",
  "semantic-success": "#70FF00",
  "semantic-warning": "#C4956A",
  "semantic-danger": "#DC2626",

  "fg-default": "#1E1C22",
  "fg-accent": "#1E1C22",
  "fg-subdued": "#4D4D4D",
  "fg-muted": "#4D4D4D",
  "fg-inverted": "#FFFFFF",

  "bg-page": "#FFFFFF",
  "bg-normal": "#F9F9F9",
  "bg-secondary": "#F9F9F9",
  "bg-accent": "#F5F5F5",
  "bg-accent-hover": "#EBEBEB",
  "bg-tertiary": "#F5F5F5",
  "bg-highlight": "#F9F9F9",
  "bg-input": "#FFFFFF",
  "bg-inverted": "#1E1C22",
  "bg-sidebar": "#F9F9F9",
  "bg-surface": "#FFFFFF",
  "bg-hover": "#F5F5F5",

  "tint-primary": "#F5F0FF",
  "tint-success": "#ECFFEC",
  "tint-success-fg": "#2D7A0F",
  "tint-warning": "#f5efe6",
  "tint-warning-fg": "#7a6040",
  "tint-danger": "#FDE8EC",

  "border-default": "#CFD6E8",
  "border-subtle": "#E5E7EB",

  "radius-sm": "6px",
  "radius-md": "8px",
  "radius-lg": "10px",
  "radius-xl": "12px",

  "font-sans": 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  "font-serif": "Sensei-Medium, system-ui, sans-serif",
  "font-brand": "Norwester, system-ui, sans-serif",
};

export const neutral: ThemeValues = {
  ...defaults,

  "color-purple": "#8B8FA8",
  "color-pink": "#C4A8B8",
  "color-blue": "#7E95AB",
  "color-cyan": "#7EABAB",
  "color-green": "#7EA892",
  "color-red": "#B8838A",
  "color-black": "#1A1D21",

  "semantic-primary": "#5A6577",
  "semantic-primary-accent": "#6E7B8F",
  "semantic-info": "#5B82A6",
  "semantic-success": "#5A9E7F",
  "semantic-warning": "#A08A6A",
  "semantic-danger": "#C0606C",

  "fg-default": "#2C3340",
  "fg-accent": "#1A1D21",
  "fg-subdued": "#8C95A3",
  "fg-muted": "#6B7585",
  "fg-inverted": "#FFFFFF",

  "bg-page": "#FAFAFA",
  "bg-normal": "#F2F3F5",
  "bg-secondary": "#F2F3F5",
  "bg-accent": "#E8EAED",
  "bg-accent-hover": "#DBDDE2",
  "bg-tertiary": "#E8EAED",
  "bg-highlight": "#F6F7F8",
  "bg-input": "#FFFFFF",
  "bg-inverted": "#2C3340",
  "bg-sidebar": "#F4F5F7",
  "bg-surface": "#FFFFFF",
  "bg-hover": "#F2F3F5",

  "tint-primary": "#F0F1F4",
  "tint-success": "#EFF5F2",
  "tint-success-fg": "#3D7A5A",
  "tint-warning": "#F3F0EB",
  "tint-warning-fg": "#7A6530",
  "tint-danger": "#F7F0F1",

  "interactive-bg": "#E8EAED",
  "interactive-fg": "#2C3340",
  "interactive-border": "#8C95A3",
  "interactive-focus": "#8C95A3",
  "interactive-solid": "#6B7585",

  "border-default": "#DCDFE4",
  "border-subtle": "#EBEDF0",
};

export const themes: Record<ThemeId, ThemeValues> = { light, dark, grayscale, freetalk, neutral };

export function applyTheme(themeId: ThemeId): void {
  const values = themes[themeId];
  const el = document.documentElement;

  for (const [key, val] of Object.entries(values)) {
    el.style.setProperty(`--${key}`, val);
  }
}
