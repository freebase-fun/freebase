import { Button } from '@ds/components/primitives/Button';
import { Card } from '@ds/components/primitives/Card';
import { Chip } from '@ds/components/primitives/Chip';
import { Icon } from '@ds/components/primitives/Icon';
import { Text } from '@ds/components/primitives/Text';
import styles from './ComingSoonWidget.module.css';

export interface ComingSoonWidgetProps {
  title: string;
  description?: string;
  badgeLabel?: string;
  icon?: string;
  actionLabel?: string;
  onAction?: () => void;
}

export function ComingSoonWidget({
  title,
  description = 'This module is out of scope for the MVP.',
  badgeLabel = 'Under construction: coming soon',
  icon = 'layers',
  actionLabel,
  onAction,
}: ComingSoonWidgetProps) {
  return (
    <div className={styles.wrap}>
      <Card>
        <div className={styles.body}>
          <span className={styles.iconCircle} aria-hidden>
            <Icon name={icon} size={22} color="var(--fg-muted)" />
          </span>
          <Chip label={badgeLabel} tone="neutral" small outlined />
          <Text preset="heading-lg">{title}</Text>
          <Text preset="body-sm" color="muted">
            {description}
          </Text>
          {actionLabel && onAction ? (
            <Button kind="primary" small onClick={onAction}>
              {actionLabel}
            </Button>
          ) : null}
        </div>
      </Card>
    </div>
  );
}
