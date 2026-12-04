import { Icon } from "../primitives/Icon";
import { SkeletonLoader } from "../primitives/SkeletonLoader";
import styles from "./SubscriptionSection.module.css";

export interface SubscriptionData {
  tier: string;
  savedLPCount: number;
}

export interface SubscriptionSectionProps {
  subscription?: SubscriptionData | null;
  loading?: boolean;
}

export function SubscriptionSection({
  subscription = { tier: "free", savedLPCount: 18 },
  loading = false,
}: SubscriptionSectionProps) {
  if (loading) return <SubscriptionSkeleton />;

  const tierDisplay =
    subscription?.tier === "free" ? "Free" : subscription?.tier ?? "...";
  const learningPointsUsed = subscription?.savedLPCount ?? 0;
  const learningPointsLimit = subscription?.tier === "free" ? 50 : "\u221E";

  return (
    <div className={styles.card}>
      <div className={styles.settingsRow}>
        <div className={styles.rowIcon}>
          <Icon name="star" size={20} />
        </div>
        <div className={styles.rowContent}>
          <p className={styles.rowLabel}>
            Subscription
            <span className={styles.tierBadge}>
              {!subscription ? "..." : tierDisplay}
            </span>
          </p>
          <p className={styles.rowDescription}>
            {!subscription
              ? "Manage your plan and learning limits."
              : `${learningPointsUsed} of ${learningPointsLimit} learning points used`}
          </p>
        </div>
      </div>
    </div>
  );
}

export function SubscriptionSkeleton() {
  return (
    <div className={styles.card}>
      <div className={styles.settingsRow}>
        <div className={styles.rowIcon}>
          <Icon name="star" size={20} />
        </div>
        <div className={styles.rowContent}>
          <SkeletonLoader variant="text" width={180} height={16} />
          <SkeletonLoader variant="text" width={240} height={12} />
        </div>
      </div>
    </div>
  );
}
