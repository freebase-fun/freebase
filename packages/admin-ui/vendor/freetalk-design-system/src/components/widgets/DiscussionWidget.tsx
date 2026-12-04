import {
  ChatWidget,
  type ChatMessage,
  type ChatWidgetProps,
} from "./ChatWidget";
import { DiscussionSwitcher, type DiscussionNavigationModel } from "./DiscussionSwitcher";
import styles from "./DiscussionWidget.module.css";

export type DiscussionWidgetVariant = "full" | "brainZone";

export interface DiscussionWidgetProps {
  activeDiscussionId?: string | null;
  variant?: DiscussionWidgetVariant;
  navigation?: DiscussionNavigationModel;
  messages?: ChatMessage[];
  chatProps?: Omit<ChatWidgetProps, "messages">;
  onAuthRequired?: () => void;
  switcherDefaultOpen?: boolean;
  /** Lookup state of the active discussion. */
  threadStatus?: "ready" | "loading" | "not-found";
}

export function DiscussionWidget({
  activeDiscussionId = null,
  variant = "full",
  navigation,
  messages = [],
  chatProps,
  switcherDefaultOpen,
  threadStatus = "ready",
}: DiscussionWidgetProps) {
  const cls = [
    styles.root,
    variant === "brainZone" ? styles.brainZone : styles.full,
  ].join(" ");

  return (
    <div className={cls}>
      <DiscussionSwitcher
        navigation={navigation}
        activeId={activeDiscussionId}
        defaultOpen={switcherDefaultOpen}
      />
      <div className={styles.body}>
        {threadStatus === "loading" ? (
          <div className={styles.center}>
            <div className={styles.spinner} />
          </div>
        ) : threadStatus === "not-found" ? (
          <div className={styles.center}>
            <span className={styles.notFound}>Discussion not found.</span>
          </div>
        ) : (
          <ChatWidget messages={messages} {...chatProps} />
        )}
      </div>
    </div>
  );
}
