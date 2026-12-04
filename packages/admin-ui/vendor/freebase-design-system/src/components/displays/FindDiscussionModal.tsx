import { useState, useCallback } from "react";
import { CollectionControls } from "../inputs/CollectionControls";
import { Dialog } from "../primitives/Dialog";
import { Avatar } from "../primitives/Avatar";
import { Button } from "../primitives/Button";
import { Icon } from "../primitives/Icon";
import styles from "./FindDiscussionModal.module.css";

export interface DiscussionRecipient {
  _id: string;
  name?: string;
  username?: string;
  avatarUrl?: string;
}

export interface FindDiscussionModalProps {
  open?: boolean;
  onClose?: () => void;
  users?: DiscussionRecipient[];
  onSendMessage?: (recipient: DiscussionRecipient, message: string) => void | Promise<void>;
}

type Step = "search" | "compose";

const DEFAULT_USERS: DiscussionRecipient[] = [
  { _id: "u1", name: "Elena Rostova", username: "elena" },
  { _id: "u2", name: "Marco Silva", username: "marco" },
];

export function FindDiscussionModal({
  open = true,
  onClose,
  users = DEFAULT_USERS,
  onSendMessage,
}: FindDiscussionModalProps) {
  const [step, setStep] = useState<Step>("search");
  const [query, setQuery] = useState("");
  const [selectedUser, setSelectedUser] = useState<DiscussionRecipient | null>(null);
  const [messageText, setMessageText] = useState("");
  const [sending, setSending] = useState(false);
  const searchResults = query.trim()
    ? users.filter(
        (u) =>
          u.name?.toLowerCase().includes(query.toLowerCase()) ||
          u.username?.toLowerCase().includes(query.toLowerCase()),
      )
    : [];

  const handleSelectUser = useCallback((user: DiscussionRecipient) => {
    setSelectedUser(user);
    setStep("compose");
  }, []);

  const handleSend = useCallback(async () => {
    if (!selectedUser || !messageText.trim() || sending) return;
    setSending(true);
    try {
      await onSendMessage?.(selectedUser, messageText.trim());
      onClose?.();
    } finally {
      setSending(false);
    }
  }, [selectedUser, messageText, sending, onSendMessage, onClose]);

  const handleBack = useCallback(() => {
    setStep("search");
    setSelectedUser(null);
    setMessageText("");
  }, []);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose?.()} maxWidth="440px">
      <div className={styles.content}>
        {step === "search" ? (
          <>
            <h2 className={styles.heading}>New Message</h2>

            <CollectionControls
              search={{
                value: query,
                onChange: setQuery,
                placeholder: "Search people…",
              }}
            />

            <div className={styles.results}>
              {query.trim().length < 1 ? null : searchResults.length === 0 ? (
                <div className={styles.noResults}>No users found</div>
              ) : (
                searchResults.map((user) => (
                  <button
                    key={user._id}
                    type="button"
                    className={styles.resultItem}
                    onClick={() => handleSelectUser(user)}
                  >
                    <Avatar size="sm" shape="round">
                      {(user.name ?? user.username ?? "?").charAt(0)}
                    </Avatar>
                    <div className={styles.resultInfo}>
                      <span className={styles.resultName}>
                        {user.name ?? user.username ?? "Unknown"}
                      </span>
                      {user.username && (
                        <span className={styles.resultHandle}>
                          @{user.username}
                        </span>
                      )}
                    </div>
                  </button>
                ))
              )}
            </div>
          </>
        ) : (
          <>
            <button
              type="button"
              className={styles.backLink}
              onClick={handleBack}
            >
              <Icon name="chevron-left" size={16} />
              Back to search
            </button>

            <div className={styles.composeHeader}>
              <Avatar size="md" shape="round">
                {(selectedUser?.name ?? selectedUser?.username ?? "?").charAt(0)}
              </Avatar>
              <div className={styles.composeRecipient}>
                <span className={styles.composeName}>
                  {selectedUser?.name ?? "Unknown"}
                </span>
                {selectedUser?.username && (
                  <span className={styles.composeHandle}>
                    @{selectedUser.username}
                  </span>
                )}
              </div>
            </div>

            <textarea
              className={styles.composeTextarea}
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              placeholder="Write your first message..."
              autoFocus
            />

            <div className={styles.composeActions}>
              <Button secondary small onClick={onClose}>
                Cancel
              </Button>
              <Button
                small
                onClick={() => void handleSend()}
                disabled={!messageText.trim() || sending}
              >
                {sending ? "Sending..." : "Send"}
              </Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
