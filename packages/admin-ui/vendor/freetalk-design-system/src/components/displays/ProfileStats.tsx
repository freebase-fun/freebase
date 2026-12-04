import { useId } from "react";
import { Icon } from "../primitives/Icon";
import { Text } from "../primitives/Text";
import styles from "./ProfileStats.module.css";

export interface ProfileStatsProps {
  profileId?: string;
  publishedCount?: number;
}

export function ProfileStats({ publishedCount = 12 }: ProfileStatsProps) {
  return (
    <div className={styles.bar}>
      <StatItem
        icon="book-open"
        label={`${publishedCount} published`}
      />
    </div>
  );
}

function StatItem({
  icon,
  label,
}: {
  icon: string;
  label: string;
}) {
  const id = useId();
  const labelId = `${id}-lbl`;

  return (
    <div className={styles.stat} aria-labelledby={labelId}>
      <Icon name={icon} size={16} />
      <Text preset="label-lg" id={labelId}>
        {label}
      </Text>
    </div>
  );
}
