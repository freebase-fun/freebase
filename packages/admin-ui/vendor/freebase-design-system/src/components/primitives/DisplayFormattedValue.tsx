import styles from "./DisplayFormattedValue.module.css";

const iconPaths: Record<string, string> = {
  check_circle: "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z",
  warning: "M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z",
  schedule: "M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67V7z",
};

export interface DisplayFormattedValueProps {
  value: string;
  prefix?: string;
  suffix?: string;
  bold?: boolean;
  italic?: boolean;
  color?: string;
  bgColor?: string;
  icon?: string;
  mono?: boolean;
}

export function DisplayFormattedValue({
  value,
  prefix,
  suffix,
  bold,
  italic,
  color,
  bgColor,
  icon,
  mono,
}: DisplayFormattedValueProps) {
  const hasPill = !!(bgColor || color);

  const cls = [
    styles.value,
    hasPill && styles.pill,
    bold && styles.bold,
    italic && styles.italic,
    mono && styles.mono,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span
      className={cls}
      style={{
        ...(color ? { color } : {}),
        ...(bgColor ? { background: bgColor } : {}),
      }}
    >
      {icon && (
        <svg width={16} height={16} viewBox="0 0 24 24" fill={color ?? "var(--fg-default)"} className={styles.icon}>
          <path d={iconPaths[icon] ?? iconPaths.check_circle} />
        </svg>
      )}
      {prefix}{value}{suffix}
    </span>
  );
}
