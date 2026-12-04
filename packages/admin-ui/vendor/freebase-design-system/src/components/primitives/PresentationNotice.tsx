import styles from "./PresentationNotice.module.css";
import { Icon } from "../primitives/Icon";

export interface PresentationNoticeProps {
  type?: "info" | "success" | "warning" | "danger";
  title?: string;
  message?: string;
}

const typeIcons: Record<string, string> = {
  info: "info",
  success: "check",
  warning: "warning",
  danger: "close",
};

export function PresentationNotice({
  type = "info",
  title,
  message,
}: PresentationNoticeProps) {
  const cls = [styles.notice, styles[type]].filter(Boolean).join(" ");

  return (
    <div className={cls}>
      <span className={styles.icon}>
        <Icon name={typeIcons[type]} size={20} />
      </span>
      <div className={styles.body}>
        {title && <p className={styles.title}>{title}</p>}
        {message && <p className={styles.message}>{message}</p>}
      </div>
    </div>
  );
}
