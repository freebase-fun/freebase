import { Icon } from "../primitives/Icon";
import styles from "./EmptyState.module.css";

export interface DashboardRouteFlags {
  isStudioEditor?: boolean;
  isStudioVideo?: boolean;
  isMyLearning?: boolean;
  isExploreIndex?: boolean;
}

export interface EmptyStateProps {
  routeFlags?: DashboardRouteFlags;
  message?: string;
}

function getEmptyMessage(flags?: DashboardRouteFlags): string {
  if (flags?.isStudioEditor || flags?.isStudioVideo) {
    return "Open a document to see its metadata";
  }
  if (flags?.isMyLearning) {
    return "Select a word to see its details";
  }
  if (flags?.isExploreIndex) {
    return "Open an article or video to see details";
  }
  return "Select content to see details";
}

export function EmptyState({ routeFlags, message }: EmptyStateProps) {
  return (
    <div className={styles.root}>
      <Icon name="layers" size={24} />
      <p className={styles.text}>{message ?? getEmptyMessage(routeFlags)}</p>
    </div>
  );
}
