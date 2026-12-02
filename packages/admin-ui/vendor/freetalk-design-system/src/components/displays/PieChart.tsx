import styles from "./PieChart.module.css";

export interface PieSegment {
  label: string;
  value: number;
  color: string;
}

export interface PieChartProps {
  title?: string;
  segments: PieSegment[];
  size?: number;
  donut?: boolean;
}

function polarToCartesian(cx: number, cy: number, r: number, angle: number) {
  const rad = ((angle - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function arcPath(cx: number, cy: number, r: number, startAngle: number, endAngle: number) {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const large = endAngle - startAngle > 180 ? 1 : 0;
  return `M${start.x},${start.y} A${r},${r} 0 ${large} 0 ${end.x},${end.y}`;
}

export function PieChart({ title, segments, size = 120, donut = true }: PieChartProps) {
  const total = segments.reduce((s, d) => s + d.value, 0) || 1;
  const cx = size / 2;
  const cy = size / 2;
  const r = (size - 8) / 2;
  const innerR = donut ? r * 0.6 : 0;

  let currentAngle = 0;
  const arcs = segments.map((seg) => {
    const sweep = (seg.value / total) * 360;
    const startAngle = currentAngle;
    const endAngle = currentAngle + sweep;
    currentAngle = endAngle;

    if (donut) {
      return { ...seg, d: arcPath(cx, cy, r, startAngle, endAngle), sweep };
    }

    const s = polarToCartesian(cx, cy, r, endAngle);
    const e = polarToCartesian(cx, cy, r, startAngle);
    const large = sweep > 180 ? 1 : 0;
    return {
      ...seg,
      d: `M${cx},${cy} L${s.x},${s.y} A${r},${r} 0 ${large} 0 ${e.x},${e.y}Z`,
      sweep,
    };
  });

  return (
    <div className={styles.root}>
      {title && <h3 className={styles.title}>{title}</h3>}
      <div className={styles.content}>
        <svg className={styles.svgWrap} width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          {arcs.map((arc, i) =>
            donut ? (
              <path key={i} d={arc.d} fill="none" stroke={arc.color} strokeWidth={r - innerR} strokeLinecap="butt" />
            ) : (
              <path key={i} d={arc.d} fill={arc.color} stroke="var(--bg-page)" strokeWidth={2} />
            )
          )}
          {donut && (
            <circle cx={cx} cy={cy} r={innerR} fill="var(--bg-page)" />
          )}
        </svg>
        <div className={styles.legend}>
          {segments.map((seg, i) => (
            <div key={i} className={styles.legendItem}>
              <span className={styles.legendDot} style={{ background: seg.color }} />
              <span className={styles.legendLabel}>{seg.label}</span>
              <span className={styles.legendValue}>{Math.round((seg.value / total) * 100)}%</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
