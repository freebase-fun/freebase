import styles from "./TimeSeries.module.css";

export interface TimeSeriesPoint {
  time: string;
  value: number;
}

export interface TimeSeriesProps {
  title?: string;
  range?: string;
  points: TimeSeriesPoint[];
  height?: number;
  color?: string;
  showArea?: boolean;
}

export function TimeSeries({
  title,
  range,
  points,
  height = 160,
  color = "var(--semantic-primary)",
  showArea = true,
}: TimeSeriesProps) {
  if (points.length === 0) return null;

  const max = Math.max(...points.map((p) => p.value));
  const min = Math.min(...points.map((p) => p.value));
  const rng = max - min || 1;
  const pad = 16;
  const svgW = 400;
  const svgH = height;
  const chartW = svgW - pad * 2;
  const chartH = svgH - pad * 2;

  const coords = points.map((p, i) => ({
    x: pad + (i / (points.length - 1)) * chartW,
    y: pad + chartH - ((p.value - min) / rng) * chartH,
  }));

  const linePoints = coords.map((c) => `${c.x},${c.y}`).join(" ");
  const areaPath = `M${coords[0].x},${svgH - pad} ${coords.map((c) => `L${c.x},${c.y}`).join(" ")} L${coords[coords.length - 1].x},${svgH - pad}Z`;
  const gridCount = 4;

  const labelStep = Math.max(1, Math.floor(points.length / 6));
  const visibleLabels = points.filter((_, i) => i % labelStep === 0 || i === points.length - 1);

  return (
    <div className={styles.root}>
      {(title || range) && (
        <div className={styles.header}>
          {title && <h3 className={styles.title}>{title}</h3>}
          {range && <span className={styles.range}>{range}</span>}
        </div>
      )}
      <div className={styles.chartWrap}>
        <svg width="100%" height={svgH} viewBox={`0 0 ${svgW} ${svgH}`} preserveAspectRatio="none">
          {Array.from({ length: gridCount + 1 }).map((_, i) => {
            const y = pad + (i / gridCount) * chartH;
            return <line key={i} x1={pad} x2={svgW - pad} y1={y} y2={y} stroke="var(--border-subtle)" strokeWidth={1} />;
          })}
          {showArea && <path d={areaPath} fill={color} opacity={0.06} />}
          <polyline points={linePoints} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
        </svg>
        <div className={styles.labels}>
          {visibleLabels.map((p, i) => (
            <span key={i} className={styles.label}>{p.time}</span>
          ))}
        </div>
      </div>
    </div>
  );
}
