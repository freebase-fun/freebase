import { useState, useCallback } from "react";
import { Avatar } from "../primitives/Avatar";
import { SafeImage } from "../primitives/SafeImage";
import { Button } from "../primitives/Button";
import { Icon } from "../primitives/Icon";
import { Text } from "../primitives/Text";
import styles from "./NotificationChip.module.css";

export interface NotificationChipProps {
  type?: "friend-request";
  profileId?: string;
  connectionId?: string;
  name?: string;
  username?: string;
  avatarUrl?: string;
  createdAt?: number;
  message?: string;
  acceptLabel?: string;
  declineLabel?: string;
  acceptedLabel?: string;
  declinedLabel?: string;
  dismissLabel?: string;
  onAccept?: (connectionId?: string) => void | Promise<void>;
  onDecline?: (connectionId?: string) => void | Promise<void>;
  onDismiss?: (connectionId?: string) => void;
  onNavigate?: (username?: string, profileId?: string) => void;
}

type ChipState = "idle" | "accepted" | "declined" | "dismissed";

export function NotificationChip({
  type = "friend-request",
  profileId,
  connectionId,
  name = "Alex Rivera",
  username = "alex",
  avatarUrl,
  createdAt,
  message = "sent a friend request",
  acceptLabel = "Accept",
  declineLabel = "Decline",
  acceptedLabel = "Accepted",
  declinedLabel = "Declined",
  dismissLabel = "Dismiss",
  onAccept,
  onDecline,
  onDismiss,
  onNavigate,
}: NotificationChipProps) {
  const [state, setState] = useState<ChipState>("idle");

  const handleAccept = useCallback(async () => {
    setState("accepted");
    try {
      await onAccept?.(connectionId);
    } catch {
      setState("idle");
    }
  }, [onAccept, connectionId]);

  const handleDecline = useCallback(async () => {
    setState("declined");
    try {
      await onDecline?.(connectionId);
    } catch {
      setState("idle");
    }
  }, [onDecline, connectionId]);

  const handleDismiss = useCallback(() => {
    setState("dismissed");
    onDismiss?.(connectionId);
  }, [onDismiss, connectionId]);

  const handleNavigate = useCallback(() => {
    onNavigate?.(username, profileId);
  }, [onNavigate, username, profileId]);

  if (state === "dismissed") return null;

  const acted = state === "accepted" || state === "declined";

  const elapsed = createdAt != null ? Math.max(0, Date.now() - createdAt) : 1_800_000;
  const hours = Math.floor(elapsed / 3_600_000);
  const timeLabel =
    hours < 1 ? "<1h" : hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;

  return (
    <div
      className={[
        styles.chip,
        styles[type],
        acted ? styles.acted : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <button
        type="button"
        className={styles.avatarBtn}
        onClick={handleNavigate}
        aria-label={name}
      >
        <Avatar size="xs" shape="round">
          <SafeImage
            src={avatarUrl}
            alt=""
            className={styles.avatarImg}
            fallback={
              <span className={styles.avatarFallback}>
                {(name || "?")[0].toUpperCase()}
              </span>
            }
          />
        </Avatar>
      </button>

      <div className={styles.body}>
        <Text preset="caption" truncate>
          <button
            type="button"
            className={styles.nameBtn}
            onClick={handleNavigate}
          >
            {name}
          </button>{" "}
          <span className={styles.msg}>{message}</span>
        </Text>
        <Text preset="caption" color="muted">
          {timeLabel}
        </Text>
      </div>

      {acted ? (
        <Text preset="caption" color={state === "accepted" ? "accent" : "muted"}>
          {state === "accepted" ? acceptedLabel : declinedLabel}
        </Text>
      ) : (
        <div className={styles.actions}>
          <Button small kind="primary" onClick={handleAccept}>
            {acceptLabel}
          </Button>
          <Button small secondary onClick={handleDecline}>
            {declineLabel}
          </Button>
        </div>
      )}

      {!acted && (
        <button
          type="button"
          className={styles.dismiss}
          onClick={handleDismiss}
          aria-label={dismissLabel}
        >
          <Icon name="close" size={12} />
        </button>
      )}
    </div>
  );
}
