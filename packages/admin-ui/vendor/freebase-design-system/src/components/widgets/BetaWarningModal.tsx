import { useState } from "react";
import { Dialog } from "../primitives/Dialog";
import { Icon } from "../primitives/Icon";
import styles from "./BetaWarningModal.module.css";

export interface BetaWarningModalProps {
  open?: boolean;
  /** Start with the checkbox ticked (canvas / preview). */
  defaultConfirmed?: boolean;
  onAcknowledge?: () => void;
  title?: string;
  body?: string;
  confirmLabel?: string;
  cta?: string;
  termsLabel?: string;
  privacyLabel?: string;
  termsHref?: string;
  privacyHref?: string;
}

export function BetaWarningModal({
  open = true,
  defaultConfirmed = false,
  onAcknowledge,
  title = "Experimental Beta",
  body = "You're using an early experimental version of Freebase. Expect major bugs, crashes, and even data loss. Your feedback helps us improve — but please don't rely on this for anything critical yet.",
  confirmLabel = "I understand this is experimental and my data may be lost.",
  cta = "I understand",
  termsLabel = "Terms of Service",
  privacyLabel = "Privacy Policy",
  termsHref = "/legal/terms",
  privacyHref = "/legal/privacy",
}: BetaWarningModalProps) {
  const [confirmed, setConfirmed] = useState(defaultConfirmed);

  return (
    <Dialog
      open={open}
      onOpenChange={() => {}}
      preventClose
      labelledBy="beta-modal-title"
      maxWidth="420px"
    >
      <div className={styles.content}>
        <div className={styles.iconWrap}>
          <Icon name="alert-triangle" size={32} />
        </div>
        <h2 id="beta-modal-title" className={styles.title}>
          {title}
        </h2>
        <p className={styles.body}>{body}</p>
        <label className={styles.checkRow}>
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            className={styles.checkbox}
          />
          <span className={styles.checkLabel}>{confirmLabel}</span>
        </label>
        <button
          type="button"
          className={styles.cta}
          onClick={() => confirmed && onAcknowledge?.()}
          disabled={!confirmed}
        >
          {cta}
        </button>
        <p className={styles.legal}>
          By continuing, you agree to our{" "}
          <a href={termsHref} className={styles.legalLink}>
            {termsLabel}
          </a>{" "}
          and{" "}
          <a href={privacyHref} className={styles.legalLink}>
            {privacyLabel}
          </a>
          .
        </p>
      </div>
    </Dialog>
  );
}
