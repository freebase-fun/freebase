import styles from "./IconFile.module.css";

export interface IconFileProps {
  extension: string;
  color?: string;
}

const DEFAULT_COLORS: Record<string, string> = {
  pdf: "var(--color-red)",
  doc: "var(--color-blue)",
  img: "var(--color-green)",
  vid: "var(--color-purple)",
  xls: "var(--tint-success-fg)",
  zip: "var(--color-cyan)",
};

export function IconFile({ extension, color }: IconFileProps) {
  const bg = color ?? DEFAULT_COLORS[extension.toLowerCase()] ?? "var(--fg-subdued)";

  return (
    <div
      className={styles.file}
      style={{ backgroundColor: bg }}
      role="img"
      aria-label={`${extension} file`}
    >
      <div className={styles.fold} aria-hidden />
      <span className={styles.ext}>{extension.toUpperCase()}</span>
    </div>
  );
}
