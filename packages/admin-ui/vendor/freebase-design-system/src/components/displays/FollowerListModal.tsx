import { useId } from "react";
import { Dialog } from "../primitives/Dialog";
import { Avatar } from "../primitives/Avatar";
import { SafeImage } from "../primitives/SafeImage";
import { Text } from "../primitives/Text";
import styles from "./FollowerListModal.module.css";

export interface FollowerItem {
  _id: string;
  name?: string;
  username?: string;
  avatarUrl?: string;
}

export interface FollowerListModalProps {
  profileId?: string;
  mode?: "followers" | "following" | null;
  onClose?: () => void;
  items?: FollowerItem[];
  loading?: boolean;
}

export function FollowerListModal({
  mode = null,
  onClose,
  items = [],
  loading = false,
}: FollowerListModalProps) {
  const headingId = useId();
  const open = mode !== null;
  const title = mode === "followers" ? "Followers" : "Following";

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) onClose?.();
      }}
      labelledBy={headingId}
      maxWidth="440px"
    >
      {open && (
        <div className={styles.content}>
          <Text preset="heading-xl" as="h2" id={headingId}>
            {title}
          </Text>

          {loading ? (
            <Text preset="body-sm" color="muted">
              Loading...
            </Text>
          ) : items.length === 0 ? (
            <Text preset="body-sm" color="muted">
              {mode === "followers" ? "0 followers" : "0 following"}
            </Text>
          ) : (
            <div className={styles.list}>
              {items.map((p) => (
                <a
                  key={p._id}
                  href={p.username ? `/users/${p.username}` : "#"}
                  className={styles.row}
                >
                  <Avatar size="sm" shape="round">
                    <SafeImage
                      src={p.avatarUrl}
                      alt=""
                      className={styles.rowAvatar}
                      fallback={
                        <span className={styles.rowFallback}>
                          {(p.name ?? "?")[0].toUpperCase()}
                        </span>
                      }
                    />
                  </Avatar>
                  <div className={styles.rowInfo}>
                    <Text preset="label-base">{p.name ?? "Unknown"}</Text>
                    {p.username && (
                      <Text preset="caption" color="muted">
                        @{p.username}
                      </Text>
                    )}
                  </div>
                </a>
              ))}
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
