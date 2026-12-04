import { useState } from "react";
import { Icon } from "../primitives/Icon";
import { DropdownMenu, DropdownItem } from "../primitives/DropdownMenu";
import styles from "./ConnectButton.module.css";

export type ConnectDisplayState =
  | "connect"
  | "following"
  | "following_muted"
  | "requested"
  | "respond"
  | "friends"
  | "friends_muted"
  | "blocked"
  | "hidden";

export interface ConnectButtonProps {
  profileId?: string;
  targetKind?: "human" | "ai";
  compact?: boolean;
  state?: ConnectDisplayState;
  onStateChange?: (next: ConnectDisplayState) => void;
}

function triggerTone(state: ConnectDisplayState): string {
  switch (state) {
    case "connect":
      return styles.toneConnect;
    case "following":
    case "following_muted":
      return styles.toneFollowing;
    case "requested":
      return styles.toneRequested;
    case "respond":
      return styles.toneRespond;
    case "friends":
    case "friends_muted":
      return styles.toneFriends;
    case "blocked":
      return styles.toneBlocked;
    default:
      return "";
  }
}

function stateLabel(state: ConnectDisplayState): string {
  switch (state) {
    case "connect":
      return "Connect";
    case "following":
    case "following_muted":
      return "Following";
    case "requested":
      return "Requested";
    case "respond":
      return "Respond";
    case "friends":
    case "friends_muted":
      return "Friends";
    case "blocked":
      return "Blocked";
    default:
      return "";
  }
}

export function ConnectButton({
  targetKind = "human",
  compact = false,
  state: stateProp,
  onStateChange,
}: ConnectButtonProps) {
  const [internalState, setInternalState] = useState<ConnectDisplayState>("connect");
  const displayState = stateProp ?? internalState;

  if (targetKind === "ai" || displayState === "hidden") return null;

  const setState = (next: ConnectDisplayState) => {
    if (stateProp === undefined) setInternalState(next);
    onStateChange?.(next);
  };

  const label = stateLabel(displayState);
  const tone = triggerTone(displayState);
  const triggerCls = [
    styles.trigger,
    tone,
    compact && styles.compact,
  ]
    .filter(Boolean)
    .join(" ");

  const trigger = (
    <span className={triggerCls}>
      {label}
      <Icon name="chevron-down" size={compact ? 10 : 12} />
    </span>
  );

  return (
    <div className={styles.root}>
      <DropdownMenu trigger={trigger}>
        {renderMenuItems(displayState, setState)}
      </DropdownMenu>
    </div>
  );
}

function renderMenuItems(
  state: ConnectDisplayState,
  setState: (next: ConnectDisplayState) => void,
) {
  switch (state) {
    case "connect":
      return (
        <>
          <DropdownItem onClick={() => setState("following")}>
            <Icon name="user-plus" size={14} /> Follow
          </DropdownItem>
          <DropdownItem onClick={() => setState("requested")}>
            <Icon name="users" size={14} /> Add Friend
          </DropdownItem>
          <div className={styles.divider} />
          <DropdownItem onClick={() => setState("blocked")} danger>
            <Icon name="lock" size={14} /> Block
          </DropdownItem>
        </>
      );

    case "following":
      return (
        <>
          <DropdownItem onClick={() => setState("requested")}>
            <Icon name="users" size={14} /> Add Friend
          </DropdownItem>
          <DropdownItem onClick={() => setState("following_muted")}>
            <Icon name="volume-x" size={14} /> Mute
          </DropdownItem>
          <div className={styles.divider} />
          <DropdownItem onClick={() => setState("connect")} danger>
            <Icon name="x" size={14} /> Unfollow
          </DropdownItem>
          <DropdownItem onClick={() => setState("blocked")} danger>
            <Icon name="lock" size={14} /> Block
          </DropdownItem>
        </>
      );

    case "following_muted":
      return (
        <>
          <DropdownItem onClick={() => setState("following")}>
            <Icon name="volume-2" size={14} /> Unmute
          </DropdownItem>
          <DropdownItem onClick={() => setState("requested")}>
            <Icon name="users" size={14} /> Add Friend
          </DropdownItem>
          <div className={styles.divider} />
          <DropdownItem onClick={() => setState("connect")} danger>
            <Icon name="x" size={14} /> Unfollow
          </DropdownItem>
          <DropdownItem onClick={() => setState("blocked")} danger>
            <Icon name="lock" size={14} /> Block
          </DropdownItem>
        </>
      );

    case "requested":
      return (
        <DropdownItem onClick={() => setState("connect")} danger>
          <Icon name="x" size={14} /> Cancel Request
        </DropdownItem>
      );

    case "respond":
      return (
        <>
          <DropdownItem onClick={() => setState("friends")}>
            <Icon name="check" size={14} /> Accept
          </DropdownItem>
          <div className={styles.divider} />
          <DropdownItem onClick={() => setState("connect")} danger>
            <Icon name="x" size={14} /> Decline
          </DropdownItem>
        </>
      );

    case "friends":
      return (
        <>
          <DropdownItem onClick={() => setState("friends_muted")}>
            <Icon name="volume-x" size={14} /> Mute
          </DropdownItem>
          <div className={styles.divider} />
          <DropdownItem onClick={() => setState("connect")} danger>
            <Icon name="x" size={14} /> Unfriend
          </DropdownItem>
          <DropdownItem onClick={() => setState("blocked")} danger>
            <Icon name="lock" size={14} /> Block
          </DropdownItem>
        </>
      );

    case "friends_muted":
      return (
        <>
          <DropdownItem onClick={() => setState("friends")}>
            <Icon name="volume-2" size={14} /> Unmute
          </DropdownItem>
          <div className={styles.divider} />
          <DropdownItem onClick={() => setState("connect")} danger>
            <Icon name="x" size={14} /> Unfriend
          </DropdownItem>
          <DropdownItem onClick={() => setState("blocked")} danger>
            <Icon name="lock" size={14} /> Block
          </DropdownItem>
        </>
      );

    case "blocked":
      return (
        <DropdownItem onClick={() => setState("connect")}>
          <Icon name="x" size={14} /> Unblock
        </DropdownItem>
      );

    default:
      return null;
  }
}
