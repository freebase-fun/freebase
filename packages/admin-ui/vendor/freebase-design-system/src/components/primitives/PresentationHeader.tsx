import styles from "./PresentationHeader.module.css";
import { Icon } from "../primitives/Icon";

export interface PresentationHeaderProps {
  title: string;
  subtitle?: string;
  icon?: string;
  color?: string;
}

export function PresentationHeader({
  title,
  subtitle,
  icon,
  color,
}: PresentationHeaderProps) {
  return (
    <div className={styles.header}>
      {icon && (
        <span className={styles.icon} style={color ? { color } : undefined}>
          <Icon name={icon} size={28} color={color} />
        </span>
      )}
      <div className={styles.text}>
        <h3 className={styles.title} style={color ? { color } : undefined}>
          {title}
        </h3>
        {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
      </div>
    </div>
  );
}
