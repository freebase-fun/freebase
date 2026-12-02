import { Button } from "../primitives/Button";
import { Input } from "../primitives/Input";
import styles from "./WaitlistView.module.css";

export interface WaitlistViewProps {
  joined?: boolean;
  homeHref?: string;
  signInHref?: string;
}

/** Standalone waitlist page: join form (Clerk Waitlist look) or joined confirmation. */
export function WaitlistView({ joined = false, homeHref = "/", signInHref = "/" }: WaitlistViewProps) {
  return (
    <div className={styles.root}>
      <div className={styles.inner}>
        {joined ? (
          <div className={styles.success}>
            <h1 className={styles.successTitle}>You&apos;re on the waitlist!</h1>
            <p className={styles.successBody}>
              We&apos;ve sent a confirmation to your inbox. We&apos;ll let you know as soon as your spot is ready.
            </p>
            <a href={homeHref} className={styles.link}>
              Back to home
            </a>
          </div>
        ) : (
          <>
            <div className={styles.clerkWrap}>
              <div className={styles.clerkCard}>
                <div className={styles.clerkHeader}>
                  <h1 className={styles.clerkTitle}>Join the waitlist</h1>
                  <p className={styles.clerkSubtitle}>
                    Enter your email address and we&apos;ll let you know when your spot is ready
                  </p>
                </div>
                <label className={styles.clerkField}>
                  <span className={styles.clerkLabel}>Email address</span>
                  <Input type="email" placeholder="Enter your email address" />
                </label>
                <Button>Join the waitlist</Button>
                <p className={styles.clerkFooter}>Secured by Clerk</p>
              </div>
            </div>

            <p className={styles.footer}>
              Already have an account?{" "}
              <a href={signInHref} className={styles.link}>
                Sign in
              </a>
            </p>
          </>
        )}
      </div>
    </div>
  );
}
