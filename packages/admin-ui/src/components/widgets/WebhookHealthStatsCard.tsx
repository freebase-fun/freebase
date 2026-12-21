import { Button } from '@ds/components/primitives/Button';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { queryKeys } from '../../api/query-keys';
import { getTriggerStat } from '../../api/triggers';
import type { TriggerStatsWindow } from '../../api/types';
import {
  formatRelativeTime,
  formatTriggerDateTime,
} from '../../utils/webhook-formatters';
import styles from './WebhookHealthStatsCard.module.css';

const STATS_WINDOWS: readonly TriggerStatsWindow[] = ['24h', '7d', '30d'];

export interface WebhookHealthStatsCardProps {
  triggerId: string;
}

export function WebhookHealthStatsCard({ triggerId }: WebhookHealthStatsCardProps) {
  const [statsWindow, setStatsWindow] = useState<TriggerStatsWindow>('24h');

  const statsQuery = useQuery({
    queryKey: queryKeys.triggerStat(triggerId, statsWindow),
    queryFn: () => getTriggerStat(triggerId, statsWindow),
    retry: false,
  });

  const stat = statsQuery.data;
  const hasDeliveries = stat !== undefined && stat.success_count + stat.failed_count > 0;
  const successRatePct =
    stat && stat.success_rate !== null ? Math.round(stat.success_rate * 100) : null;
  const successRateClassName =
    successRatePct === null
      ? styles.statValue
      : successRatePct >= 95
        ? styles.statValueSuccess
        : successRatePct < 80
          ? styles.statValueDanger
          : styles.statValue;

  const fullLastFiredTitle = stat?.last_fired_at
    ? formatTriggerDateTime(stat.last_fired_at)
    : undefined;

  return (
    <div className={styles.root}>
      <div className={styles.header}>
        <span className={styles.windowLabel}>Window: {statsWindow}</span>
        <div className={styles.windowToggle} role="group" aria-label="Health window">
          {STATS_WINDOWS.map((win) => (
            <Button
              key={win}
              type="button"
              kind={statsWindow === win ? 'primary' : 'info'}
              outlined={statsWindow !== win}
              small
              onClick={() => setStatsWindow(win)}
            >
              {win}
            </Button>
          ))}
        </div>
      </div>

      <div className={styles.grid}>
        <div className={styles.statItem}>
          <span className={styles.statLabel}>Last fired</span>
          <span className={styles.statValue} title={fullLastFiredTitle}>
            {statsQuery.isPending ? '…' : formatRelativeTime(stat?.last_fired_at)}
          </span>
        </div>

        <div className={styles.statItem}>
          <span className={styles.statLabel}>Success rate</span>
          <span className={successRateClassName}>
            {statsQuery.isPending
              ? '…'
              : hasDeliveries && successRatePct !== null
                ? `${successRatePct}%`
                : '—'}
          </span>
        </div>

        <div className={styles.statItem}>
          <span className={styles.statLabel}>Avg latency</span>
          <span className={styles.statValue}>
            {statsQuery.isPending
              ? '…'
              : stat && stat.avg_duration_ms !== null
                ? `${Math.round(stat.avg_duration_ms)} ms`
                : '—'}
          </span>
        </div>

        <div className={styles.statItem}>
          <span className={styles.statLabel}>Failed</span>
          <span
            className={
              stat && stat.failed_count > 0 ? styles.statValueDanger : styles.statValue
            }
          >
            {statsQuery.isPending ? '…' : stat ? String(stat.failed_count) : '0'}
          </span>
        </div>
      </div>
    </div>
  );
}
