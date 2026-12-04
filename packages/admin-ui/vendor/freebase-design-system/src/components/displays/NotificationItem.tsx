import { Icon } from "../primitives/Icon";
import { StatusIndicator } from "../primitives/StatusIndicator";
import styles from "./NotificationItem.module.css";

export interface NotificationItemProps {
  iconName: string;
  message: string;
  timestamp: string;
  read?: boolean;
}

export function NotificationItem({
  iconName,
  message,
  timestamp,
  read = false,
}: NotificationItemProps) {
  const rowCls = [styles.row, read && styles.read].filter(Boolean).join(" ");
  const messageCls = [
    styles.message,
    read ? styles.messageRead : styles.messageUnread,
  ].join(" ");

  return (
    <div className={rowCls} data-read={read || undefined}>
      <span className={styles.iconSlot} aria-hidden>
        <Icon name={iconName} size={20} />
      </span>
      <div className={styles.body}>
        <div className={styles.top}>
          {!read ? <StatusIndicator variant="active" size="sm" label="Unread" /> : null}
          <span className={messageCls}>{message}</span>
        </div>
        <span className={styles.timestamp}>{timestamp}</span>
      </div>
    </div>
  );
}
