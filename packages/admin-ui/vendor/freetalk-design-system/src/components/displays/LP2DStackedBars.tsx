import React, { useMemo } from "react";

const BLOOM_LABELS = ["B1", "B2", "B3", "B4", "B5", "B6"] as const;
const MOD_LABELS = ["L", "S", "R", "W"] as const;
const MODALITY_KEYS = ["listening", "speaking", "reading", "writing"] as const;

const MASTERY_LAYERS = [
  { key: "mastered", cssVar: "var(--progress-mastered)" },
  { key: "easy", cssVar: "var(--progress-easy)" },
  { key: "good", cssVar: "var(--progress-good)" },
  { key: "hard", cssVar: "var(--progress-hard)" },
  { key: "again", cssVar: "var(--progress-again)" },
  { key: "notStarted", cssVar: "var(--progress-not-started)" },
] as const;

type MasteryKey = (typeof MASTERY_LAYERS)[number]["key"];
type CellData = Record<MasteryKey, number>;

export interface LP2DStackedBarsData {
  /** 4 modalities (L, S, R, W) x 6 bloom levels, each with mastery breakdown */
  cells: CellData[][];
}

interface LayoutConfig {
  barW: number;
  barGap: number;
  groupGap: number;
  maxH: number;
  margin: { top: number; right: number; bottom: number; left: number };
  showModLabels: boolean;
  showCounts: boolean;
  countSize: number;
  bloomSize: number;
  modSize: number;
}

const COMPACT_LAYOUT: LayoutConfig = {
  barW: 8,
  barGap: 2,
  groupGap: 14,
  maxH: 48,
  margin: { top: 12, right: 4, bottom: 16, left: 4 },
  showModLabels: false,
  showCounts: true,
  countSize: 5.5,
  bloomSize: 7,
  modSize: 5,
};

const FULL_LAYOUT: LayoutConfig = {
  barW: 14,
  barGap: 3,
  groupGap: 28,
  maxH: 80,
  margin: { top: 16, right: 8, bottom: 28, left: 8 },
  showModLabels: true,
  showCounts: true,
  countSize: 7,
  bloomSize: 9,
  modSize: 7,
};

export interface LP2DStackedBarsProps {
  data: LP2DStackedBarsData;
  variant?: "compact" | "full";
  className?: string;
}

const NORM_H = 80;

export function LP2DStackedBars({
  data,
  variant = "compact",
  className,
}: LP2DStackedBarsProps) {
  const layout = variant === "full" ? FULL_LAYOUT : COMPACT_LAYOUT;

  const { viewBox, elements } = useMemo(() => {
    const { barW, barGap, groupGap, maxH, margin, showModLabels, showCounts, countSize, bloomSize, modSize } = layout;
    const rows = MODALITY_KEYS.length;
    const cols = BLOOM_LABELS.length;
    const groupW = rows * barW + (rows - 1) * barGap;
    const totalW = margin.left + cols * groupW + (cols - 1) * groupGap + margin.right;
    const totalH = margin.top + maxH + margin.bottom;
    const baseY = margin.top + maxH;
    const els: React.JSX.Element[] = [];
    let key = 0;

    for (let bloom = 0; bloom < cols; bloom++) {
      const groupX = margin.left + bloom * (groupW + groupGap);

      for (let mod = 0; mod < rows; mod++) {
        const barX = groupX + mod * (barW + barGap);
        const cell = data.cells[mod]?.[bloom];
        if (!cell) continue;

        const total = Object.values(cell).reduce((a, b) => a + b, 0);
        const normalized: Record<string, number> = {};
        if (total === 0) {
          normalized.notStarted = NORM_H;
        } else {
          for (const k of Object.keys(cell)) {
            normalized[k] = ((cell as Record<string, number>)[k] / total) * NORM_H;
          }
        }

        let yOff = 0;
        for (const layer of MASTERY_LAYERS) {
          const segVal = normalized[layer.key] ?? 0;
          if (segVal <= 0) continue;
          const segPx = (segVal / NORM_H) * maxH;
          els.push(
            <rect
              key={key++}
              x={barX}
              y={baseY - yOff - segPx}
              width={barW}
              height={segPx}
              fill={layer.cssVar}
              rx={1}
            />,
          );
          yOff += segPx;
        }

        if (showCounts && total > 0) {
          els.push(
            <text
              key={key++}
              x={barX + barW / 2}
              y={baseY - yOff - 2}
              textAnchor="middle"
              fill="var(--fg-subdued)"
              fontSize={countSize}
              fontWeight={600}
            >
              {total}
            </text>,
          );
        }

        if (showModLabels) {
          els.push(
            <text
              key={key++}
              x={barX + barW / 2}
              y={baseY + 10 + bloomSize}
              textAnchor="middle"
              fill="var(--fg-subdued)"
              fontSize={modSize}
            >
              {MOD_LABELS[mod]}
            </text>,
          );
        }
      }

      els.push(
        <text
          key={key++}
          x={groupX + groupW / 2}
          y={baseY + 10}
          textAnchor="middle"
          fill="var(--fg-subdued)"
          fontSize={bloomSize}
          fontWeight={600}
        >
          {BLOOM_LABELS[bloom]}
        </text>,
      );
    }

    return {
      viewBox: `0 0 ${totalW} ${totalH}`,
      elements: els,
    };
  }, [data, layout]);

  return (
    <svg
      viewBox={viewBox}
      className={className}
      style={{ width: "100%", height: "auto" }}
      role="img"
      aria-label="Learning progress by modality and Bloom level"
    >
      {elements}
    </svg>
  );
}

/**
 * Build LP2DStackedBarsData from flat progress records.
 * Each record should have modality, bloomLevel, score, and state.
 */
export function buildLP2DData(
  records: Array<{
    modality: string;
    bloomLevel: number;
    score: number;
    state?: string;
  }>,
): LP2DStackedBarsData {
  const cells: CellData[][] = MODALITY_KEYS.map(() =>
    BLOOM_LABELS.map(() => ({
      mastered: 0,
      easy: 0,
      good: 0,
      hard: 0,
      again: 0,
      notStarted: 0,
    })),
  );

  for (const r of records) {
    const modIdx = MODALITY_KEYS.indexOf(r.modality as (typeof MODALITY_KEYS)[number]);
    if (modIdx === -1) continue;
    const bloomIdx = r.bloomLevel - 1;
    if (bloomIdx < 0 || bloomIdx >= 6) continue;

    const cell = cells[modIdx][bloomIdx];
    if (r.state === "mastered") {
      cell.mastered++;
    } else if (r.score === 0 || r.state === "not_started") {
      cell.notStarted++;
    } else if (r.score === 1) {
      cell.again++;
    } else if (r.score === 2) {
      cell.hard++;
    } else if (r.score === 3) {
      cell.good++;
    } else {
      cell.easy++;
    }
  }

  return { cells };
}
