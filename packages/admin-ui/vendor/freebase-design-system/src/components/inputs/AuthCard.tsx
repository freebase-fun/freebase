import { Icon } from "../primitives/Icon";
import styles from "./AuthCard.module.css";

export type AuthCardTone = "neutral" | "success" | "danger";

export interface AuthCardProps {
  title: string;
  subtitle?: string;
  /** Round badge above the title (message states). */
  icon?: string;
  tone?: AuthCardTone;
  /** Renders a single email field (waitlist and sign-in forms). */
  emailField?: { label: string; placeholder: string };
  submitLabel?: string;
  secondaryLabel?: string;
  note?: { title: string; body: string };
  /** Gray footer row, e.g. "Already have access?" + "Sign in". */
  footerPrompt?: string;
  footerAction?: string;
  securedBy?: boolean;
  onSubmit?: () => void;
  onSecondary?: () => void;
  onFooterAction?: () => void;
}

/** Card styled like the Clerk components Freebase uses for auth (waitlist, sign-in, auth messages). */
export function AuthCard({
  title,
  subtitle,
  icon,
  tone = "neutral",
  emailField,
  submitLabel,
  secondaryLabel,
  note,
  footerPrompt,
  footerAction,
  securedBy = true,
  onSubmit,
  onSecondary,
  onFooterAction,
}: AuthCardProps) {
  return (
    <div className={styles.root}>
      <div className={styles.main}>
        <div className={styles.header}>
          {icon ? (
            <span className={`${styles.badge} ${styles[tone]}`} aria-hidden>
              <Icon name={icon} size={22} />
            </span>
          ) : null}
          <h1 className={styles.title}>{title}</h1>
          {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
        </div>

        {emailField ? (
          <label className={styles.field}>
            <span className={styles.label}>{emailField.label}</span>
            <input className={styles.input} type="email" placeholder={emailField.placeholder} />
          </label>
        ) : null}

        {note ? (
          <div className={styles.note}>
            <p className={styles.noteTitle}>{note.title}</p>
            <p className={styles.noteBody}>{note.body}</p>
          </div>
        ) : null}

        {submitLabel || secondaryLabel ? (
          <div className={styles.actions}>
            {submitLabel ? (
              <button type="button" className={styles.primary} onClick={onSubmit}>
                {submitLabel}
              </button>
            ) : null}
            {secondaryLabel ? (
              <button type="button" className={styles.secondary} onClick={onSecondary}>
                {secondaryLabel}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {footerPrompt || securedBy ? (
        <div className={styles.footer}>
          {footerPrompt ? (
            <p className={styles.footerRow}>
              {footerPrompt}{" "}
              {footerAction ? (
                <button type="button" className={styles.link} onClick={onFooterAction}>
                  {footerAction}
                </button>
              ) : null}
            </p>
          ) : null}
          {securedBy ? (
            <p className={`${styles.footerRow} ${styles.secured}`}>
              Secured by <strong className={styles.brand}>clerk</strong>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
