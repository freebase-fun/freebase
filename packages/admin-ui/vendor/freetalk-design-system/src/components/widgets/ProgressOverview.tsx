import { useMemo } from "react";
import { LP2DStackedBars, buildLP2DData } from "../displays/LP2DStackedBars";
import styles from "./ProgressOverview.module.css";

export interface ModalityProgress {
  modality: string;
  bloomLevel: number;
  score: number;
  state?: string;
  suspension?: boolean;
  nextReviewAt?: number;
}

export interface ProgressOverviewProps {
  dueCount?: number | null;
  progressByLpId?: Map<string, ModalityProgress[]>;
  onStartReview?: () => void;
}

export function ProgressOverview({
  dueCount = 12,
  progressByLpId,
  onStartReview,
}: ProgressOverviewProps) {
  const {
    totalLPs,
    chartData,
    dueBySpeaking,
    dueByReading,
    dueByWriting,
    dueByListening,
  } = useMemo(() => {
    const allRecords: Array<{
      modality: string;
      bloomLevel: number;
      score: number;
      state?: string;
    }> = [];
    const lpIds = new Set<string>();
    const dueByMod: Record<string, number> = {
      speaking: 0,
      reading: 0,
      writing: 0,
      listening: 0,
    };

    if (progressByLpId) {
      for (const [lpId, records] of progressByLpId) {
        lpIds.add(lpId);
        for (const r of records) {
          allRecords.push(r);
          if (
            r.state !== "mastered" &&
            !r.suspension &&
            (r.nextReviewAt ?? 0) <= Date.now()
          ) {
            dueByMod[r.modality] = (dueByMod[r.modality] ?? 0) + 1;
          }
        }
      }
    }

    return {
      totalLPs: lpIds.size,
      chartData: buildLP2DData(allRecords),
      dueBySpeaking: dueByMod.speaking,
      dueByReading: dueByMod.reading,
      dueByWriting: dueByMod.writing,
      dueByListening: dueByMod.listening,
    };
  }, [progressByLpId]);

  return (
    <div className={styles.grid}>
      <div className={styles.card}>
        <div className={styles.metric} data-variant="due">
          {dueCount ?? "—"}
        </div>
        <div className={styles.label}>Reviews due</div>
        <div className={styles.sub}>
          {dueBySpeaking} Speaking &middot; {dueByReading} Reading
          <br />
          {dueByWriting} Writing &middot; {dueByListening} Listening
        </div>
        <button type="button" className={styles.cta} onClick={onStartReview}>
          Start Session
        </button>
      </div>
      <div className={styles.card}>
        <div className={styles.metric}>{totalLPs}</div>
        <div className={styles.label}>Learning Points</div>
        <LP2DStackedBars data={chartData} variant="compact" />
      </div>
    </div>
  );
}
