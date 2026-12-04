import { Icon } from "../primitives/Icon";
import styles from "./AccountDeletedView.module.css";

export interface AccountDeletedViewProps {
  title?: string;
  description?: string;
  noteTitle?: string;
  noteBody?: string;
  goHomeLabel?: string;
  reCreateLabel?: string;
  thanks?: string;
  homeHref?: string;
  signupHref?: string;
}

/** Confirmation page shown after a user deletes their account. */
export function AccountDeletedView({
  title = "Your account has been deleted",
  description = "Your Freebase account and all associated data have been permanently removed from our systems.",
  noteTitle = "A note about email",
  noteBody = "Your authentication record may persist briefly with our identity provider (Clerk) before propagating. Audit-log entries are retained for security forensics per our Privacy Policy.",
  goHomeLabel = "Back to home",
  reCreateLabel = "Create a new account",
  thanks = "Thank you for using Freebase. We are sorry to see you go.",
  homeHref = "/",
  signupHref = "/signup",
}: AccountDeletedViewProps) {
  return (
    <div className={styles.container}>
      <div className={styles.card}>
        <div className={styles.iconWrap} aria-hidden="true">
          <Icon name="check" size={32} />
        </div>
        <h1 className={styles.title}>{title}</h1>
        <p className={styles.description}>{description}</p>

        <div className={styles.note}>
          <p className={styles.noteTitle}>{noteTitle}</p>
          <p className={styles.noteBody}>{noteBody}</p>
        </div>

        <div className={styles.actions}>
          <a href={homeHref} className={styles.secondaryLink}>
            {goHomeLabel}
          </a>
          <a href={signupHref} className={styles.primaryLink}>
            {reCreateLabel}
          </a>
        </div>

        <p className={styles.thanks}>{thanks}</p>
      </div>
    </div>
  );
}
