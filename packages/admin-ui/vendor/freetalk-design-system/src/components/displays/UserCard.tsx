import { Card } from "../primitives/Card";
import { Avatar } from "../primitives/Avatar";
import { SafeImage } from "../primitives/SafeImage";
import { Chip } from "../primitives/Chip";
import styles from "./UserCard.module.css";

export type UserKind = "human" | "ai" | "service_account";

export interface UserCardProps {
  avatarUrl?: string;
  name?: string;
  username?: string;
  kind?: UserKind;
  ownerUsername?: string;
  onClick?: () => void;
}

function getKindLabel(kind: UserKind): string {
  switch (kind) {
    case "ai":
      return "AI Agent";
    case "service_account":
      return "Service Account";
    default:
      return "Human";
  }
}

function getKindTone(kind: UserKind): "primary" | "info" | "neutral" {
  switch (kind) {
    case "ai":
      return "primary";
    case "service_account":
      return "info";
    default:
      return "neutral";
  }
}

export function UserCard({
  avatarUrl,
  name = "Alex Rivera",
  username = "alex",
  kind = "human",
  ownerUsername,
  onClick,
}: UserCardProps) {
  const clickable = !!username && !!onClick;

  return (
    <div
      className={clickable ? styles.wrapper : styles.wrapperInert}
      onClick={clickable ? onClick : undefined}
      onKeyDown={
        clickable
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onClick?.();
              }
            }
          : undefined
      }
      role={clickable ? "button" : undefined}
      tabIndex={clickable ? 0 : undefined}
    >
      <Card>
        <Card.Media>
          <div className={styles.avatarWrap}>
            <Avatar size="lg" shape="round">
              <SafeImage
                src={avatarUrl}
                alt=""
                className={styles.avatarImg}
                fallback={
                  <span className={styles.initials}>
                    {name.slice(0, 1).toUpperCase()}
                  </span>
                }
              />
            </Avatar>
          </div>
        </Card.Media>
        <div className={styles.body}>
          <Card.Title>{name}</Card.Title>
          {username ? <Card.Subtitle>@{username}</Card.Subtitle> : null}
          <div className={styles.meta}>
            <Chip
              label={getKindLabel(kind)}
              tone={getKindTone(kind)}
              small
            />
            {kind === "ai" && ownerUsername ? (
              <span className={styles.owner}>
                Owner: @{ownerUsername}
              </span>
            ) : null}
          </div>
        </div>
      </Card>
    </div>
  );
}
