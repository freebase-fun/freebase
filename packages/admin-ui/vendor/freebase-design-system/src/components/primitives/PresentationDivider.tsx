import styles from "./PresentationDivider.module.css";
import { Icon } from "../primitives/Icon";

export interface PresentationDividerProps {
  title?: string;
  icon?: string;
  color?: string;
  type?: "solid" | "dashed" | "dotted";
}

export function PresentationDivider({
  title,
  icon,
  color,
  type = "solid",
}: PresentationDividerProps) {
  const lineCls = [styles.line, styles[type]].filter(Boolean).join(" ");
  const lineStyle = color ? { borderColor: color } : undefined;
  const hasCenter = title || icon;

  return (
    <div className={styles.divider}>
      <div className={lineCls} style={lineStyle} />
      {hasCenter && (
        <>
          <span className={styles.center} style={color ? { color } : undefined}>
            {icon && <Icon name={icon} size={18} color={color} />}
            {title && <span className={styles.title}>{title}</span>}
          </span>
          <div className={lineCls} style={lineStyle} />
        </>
      )}
    </div>
  );
}
