import { Icon } from "../primitives/Icon";
import { SkeletonLoader } from "../primitives/SkeletonLoader";
import styles from "./AuthCodeErrorView.module.css";

export type AuthCodeErrorVariant = "default" | "link-expired" | "access-denied";

const COPY: Record<AuthCodeErrorVariant, { title: string; description: string }> = {
  default: {
    title: "Authentication error",
    description: "Something went wrong during sign in. Please try again.",
  },
  "link-expired": {
    title: "Link expired",
    description: "This confirmation link has expired. Please request a new one.",
  },
  "access-denied": {
    title: "Access denied",
    description: "Unable to complete authentication.",
  },
};

export interface AuthCodeErrorViewProps {
  variant?: AuthCodeErrorVariant;
  /** Overrides the variant description (e.g. provider error_description). */
  description?: string;
  loading?: boolean;
  homeHref?: string;
  supportEmail?: string;
}

/** Full-page sign-in callback error. */
export function AuthCodeErrorView({
  variant = "default",
  description,
  loading = false,
  homeHref = "/",
  supportEmail = "eron@freetalk.fun",
}: AuthCodeErrorViewProps) {
  const copy = COPY[variant];
  return (
    <div className={styles.page}>
      <div className={styles.wrapper}>
        {loading ? (
          <div className={styles.card}>
            <SkeletonLoader width={64} height={64} />
            <SkeletonLoader width="75%" height={24} />
            <SkeletonLoader width="100%" height={16} />
          </div>
        ) : (
          <div className={styles.card}>
            <div className={styles.iconWrapper}>
              <Icon name="alert-triangle" size={32} />
            </div>
            <h1 className={styles.title}>{copy.title}</h1>
            <p className={styles.description}>{description ?? copy.description}</p>
            <div className={styles.actions}>
              <a href={homeHref} className={styles.homeLink}>
                Go to homepage
              </a>
              <p className={styles.helpText}>
                Need help?{" "}
                <a href={`mailto:${supportEmail}`} className={styles.helpLink}>
                  Contact support
                </a>
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
