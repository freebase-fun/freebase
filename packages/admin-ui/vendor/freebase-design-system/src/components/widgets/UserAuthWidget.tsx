import { useEffect, useState } from "react";
import { AuthCard } from "../inputs/AuthCard";
import { Avatar } from "../primitives/Avatar";
import { SafeImage } from "../primitives/SafeImage";
import { Icon } from "../primitives/Icon";
import { Overlay } from "../primitives/Overlay";
import styles from "./UserAuthWidget.module.css";

export interface UserNavTriggerProps {
  active?: boolean;
  onClick?: () => void;
  isAuthenticated?: boolean;
  loading?: boolean;
  displayName?: string;
  avatarUrl?: string;
}

export function UserNavTrigger({
  active,
  onClick,
  isAuthenticated = true,
  loading = false,
  displayName = "Elena Rostova",
  avatarUrl,
}: UserNavTriggerProps) {
  if (loading) {
    return <span className={styles.navTriggerSkeleton} aria-hidden />;
  }

  if (!isAuthenticated) {
    return (
      <button
        type="button"
        className={`${styles.navTrigger} ${active ? styles.navTriggerActive : ""}`}
        onClick={onClick}
        aria-label="Sign in"
        aria-expanded={active}
      >
        <Icon name="log-in" size={18} />
      </button>
    );
  }

  const initial = (displayName[0] ?? "U").toUpperCase();

  return (
    <button
      type="button"
      className={`${styles.navTrigger} ${active ? styles.navTriggerActive : ""}`}
      onClick={onClick}
      aria-label={displayName}
      aria-expanded={active}
    >
      <Avatar size="sm" shape="round">
        <SafeImage
          src={avatarUrl}
          alt={`${displayName} avatar`}
          className={styles.avatarImg}
          fallback={<span className={styles.initials}>{initial}</span>}
        />
      </Avatar>
    </button>
  );
}

export interface UserAuthWidgetProps {
  displayName?: string;
  email?: string;
  username?: string;
  avatarUrl?: string;
  isAdmin?: boolean;
  onNavigateProfile?: (username: string) => void;
  onNavigateSettings?: () => void;
  onNavigateUsers?: () => void;
  onNavigateRoles?: () => void;
  onSignOut?: () => void;
}

export function UserAuthWidget({
  displayName = "Elena Rostova",
  email = "elena@freebase.fun",
  username = "elena",
  avatarUrl,
  isAdmin = false,
  onNavigateProfile,
  onNavigateSettings,
  onNavigateUsers,
  onNavigateRoles,
  onSignOut,
}: UserAuthWidgetProps) {
  const initial = (displayName[0] ?? email[0] ?? "U").toUpperCase();

  return (
    <div className={styles.root}>
      <div className={styles.profile}>
        <Avatar size="sm" shape="round">
          <SafeImage
            src={avatarUrl}
            alt={`${displayName} avatar`}
            className={styles.avatarImg}
            fallback={<span className={styles.initials}>{initial}</span>}
          />
        </Avatar>
        <div className={styles.info}>
          <span className={styles.name}>{displayName}</span>
          <span className={styles.email}>{email}</span>
        </div>
      </div>

      {username && (
        <button
          type="button"
          className={styles.item}
          onClick={() => onNavigateProfile?.(username)}
        >
          <Icon name="person" size={16} />
          <span>My Profile</span>
        </button>
      )}

      <button
        type="button"
        className={styles.item}
        onClick={onNavigateSettings}
      >
        <Icon name="lucide-settings" size={16} />
        <span>Settings</span>
      </button>

      <button
        type="button"
        className={styles.item}
        onClick={onNavigateUsers}
      >
        <Icon name="users" size={16} />
        <span>People</span>
      </button>

      {isAdmin && (
        <button
          type="button"
          className={styles.item}
          onClick={onNavigateRoles}
        >
          <Icon name="check-square" size={16} />
          <span>Roles & Policies</span>
        </button>
      )}

      <button
        type="button"
        className={`${styles.item} ${styles.danger}`}
        onClick={onSignOut}
      >
        <Icon name="log-out" size={16} />
        <span>Sign Out</span>
      </button>
    </div>
  );
}

export type SignInModalMode = "waitlist" | "signin" | "joined";

export interface SignInModalProps {
  open: boolean;
  onClose: () => void;
  /** Starting view. Freebase opens on the waitlist form. */
  mode?: SignInModalMode;
}

/** Auth modal: waitlist form by default, with a toggle to sign in. */
export function SignInModal({ open, onClose, mode: initialMode = "waitlist" }: SignInModalProps) {
  const [mode, setMode] = useState<SignInModalMode>(initialMode);
  useEffect(() => setMode(initialMode), [initialMode]);

  return (
    <Overlay open={open} onClose={onClose}>
      <div className={styles.signInModal} onClick={(e) => e.stopPropagation()}>
        {mode === "joined" ? (
          <div className={styles.waitlistJoined}>
            <div className={styles.waitlistJoinedIcon} aria-hidden>
              <Icon name="check-square" size={28} />
            </div>
            <h2 className={styles.waitlistJoinedTitle}>You&apos;re on the waitlist!</h2>
            <p className={styles.waitlistJoinedBody}>
              We&apos;ve sent a confirmation to your inbox. We&apos;ll let you
              know as soon as your spot is ready.
            </p>
            <button type="button" className={styles.waitlistJoinedClose} onClick={onClose}>
              Got it
            </button>
          </div>
        ) : mode === "waitlist" ? (
          <>
            <AuthCard
              title="Join the waitlist"
              subtitle="Enter your email address and we'll let you know when your spot is ready"
              emailField={{ label: "Email address", placeholder: "Enter your email address" }}
              submitLabel="Join the waitlist"
              footerPrompt="Already have access?"
              footerAction="Sign in"
              onFooterAction={() => setMode("signin")}
            />
            <p className={styles.modalFooter}>
              Already have an account?{" "}
              <button type="button" className={styles.modalToggle} onClick={() => setMode("signin")}>
                Sign in
              </button>
            </p>
          </>
        ) : (
          <>
            <AuthCard
              title="Sign in to Freebase"
              subtitle="Welcome back! Please sign in to continue"
              emailField={{ label: "Email address", placeholder: "Enter your email address" }}
              submitLabel="Continue"
            />
            <p className={styles.modalFooter}>
              Don&apos;t have access?{" "}
              <button type="button" className={styles.modalToggle} onClick={() => setMode("waitlist")}>
                Join the waitlist
              </button>
            </p>
          </>
        )}
      </div>
    </Overlay>
  );
}
