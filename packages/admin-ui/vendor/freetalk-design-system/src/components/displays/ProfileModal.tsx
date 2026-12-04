import { useState } from "react";
import { ConnectButton } from "../inputs/ConnectButton";
import { Dialog } from "../primitives/Dialog";
import { Avatar } from "../primitives/Avatar";
import { Button } from "../primitives/Button";
import { Icon } from "../primitives/Icon";
import styles from "./ProfileModal.module.css";

export interface ProfileModalData {
  _id: string;
  name?: string;
  username?: string;
  nativeLanguage?: string;
  cefrLevel?: string;
}

export interface ProfileModalProps {
  profileId?: string;
  profile?: ProfileModalData | null;
  open?: boolean;
  onClose?: () => void;
  onMessage?: (profileId: string) => void;
}

type TabId = "about" | "courses" | "mutual";

const DEFAULT_MODAL_PROFILE: ProfileModalData = {
  _id: "profile-1",
  name: "Elena Rostova",
  username: "elena",
  nativeLanguage: "English",
  cefrLevel: "C1",
};

export function ProfileModal({
  profileId = "profile-1",
  profile = DEFAULT_MODAL_PROFILE,
  open = true,
  onClose,
  onMessage,
}: ProfileModalProps) {
  const [activeTab, setActiveTab] = useState<TabId>("about");

  if (profile === null) {
    return (
      <Dialog open={open} onOpenChange={(next) => !next && onClose?.()}>
        <div className={styles.loading}>Profile not found</div>
      </Dialog>
    );
  }

  const tabs: { id: TabId; label: string }[] = [
    { id: "about", label: "About" },
    { id: "courses", label: "Courses" },
    { id: "mutual", label: "Mutual" },
  ];

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose?.()} maxWidth="420px">
      <div className={styles.content}>
        <div className={styles.profileHeader}>
          <Avatar size="xl" shape="round">
            {(profile.name ?? profile.username ?? "?").charAt(0)}
          </Avatar>

          <h2 className={styles.name}>
            {profile.name ?? "Unknown"}
          </h2>

          {profile.username && (
            <span className={styles.username}>@{profile.username}</span>
          )}
        </div>

        <div className={styles.actions}>
          <ConnectButton profileId={profileId} />
          <Button
            small
            secondary
            onClick={() => {
              onMessage?.(profileId);
              onClose?.();
            }}
          >
            <Icon name="message-square" size={16} />
            &nbsp;Message
          </Button>
        </div>

        <div className={styles.tabs} role="tablist">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`${styles.tab} ${activeTab === tab.id ? styles.active : ""}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className={styles.tabContent} role="tabpanel">
          {activeTab === "about" && (
            <div className={styles.aboutSection}>
              {profile.nativeLanguage && (
                <div className={styles.aboutRow}>
                  <span className={styles.aboutLabel}>Language</span>
                  <span className={styles.aboutValue}>
                    {profile.nativeLanguage}
                  </span>
                </div>
              )}
              {profile.cefrLevel && (
                <div className={styles.aboutRow}>
                  <span className={styles.aboutLabel}>CEFR</span>
                  <span className={styles.aboutValue}>
                    {profile.cefrLevel}
                  </span>
                </div>
              )}
              {!profile.nativeLanguage && !profile.cefrLevel && (
                <div className={styles.emptyTab}>
                  No details available
                </div>
              )}
            </div>
          )}

          {activeTab === "courses" && (
            <div className={styles.emptyTab}>
              No courses yet
            </div>
          )}

          {activeTab === "mutual" && (
            <div className={styles.emptyTab}>
              Mutual connections
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
