import styles from "./LineChart.module.css";

export interface LineChartPoint {
  label: string;
  value: number;
}

export interface LineChartProps {
  title?: string;
  points: LineChartPoint[];
  height?: number;
  color?: string;
}

export function LineChart({ title, points, height = 160, color = "var(--semantic-primary)" }: LineChartProps) {
  if (points.length === 0) return null;

  const max = Math.max(...points.map((p) => p.value));
  const min = Math.min(...points.map((p) => p.value));
  const range = max - min || 1;
  const pad = 20;
  const svgW = 400;
  const svgH = height;
  const chartW = svgW - pad * 2;
  const chartH = svgH - pad * 2;

  const coords = points.map((p, i) => ({
    x: pad + (i / (points.length - 1)) * chartW,
    y: pad + chartH - ((p.value - min) / range) * chartH,
  }));

  const polyline = coords.map((c) => `${c.x},${c.y}`).join(" ");
  const areaPath = `M${coords[0].x},${svgH - pad} ${coords.map((c) => `L${c.x},${c.y}`).join(" ")} L${coords[coords.length - 1].x},${svgH - pad}Z`;
  const gridLines = 4;

  return (
    <div className={styles.root}>
      {title && <h3 className={styles.title}>{title}</h3>}
      <div className={styles.chartWrap}>
        <svg width="100%" height={svgH} viewBox={`0 0 ${svgW} ${svgH}`} preserveAspectRatio="none">
          {Array.from({ length: gridLines + 1 }).map((_, i) => {
            const y = pad + (i / gridLines) * chartH;
            return <line key={i} x1={pad} x2={svgW - pad} y1={y} y2={y} stroke="var(--border-subtle)" strokeWidth={1} />;
          })}
          <path d={areaPath} fill={color} opacity={0.08} />
          <polyline points={polyline} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
          {coords.map((c, i) => (
            <circle key={i} cx={c.x} cy={c.y} r={3.5} fill="var(--bg-page)" stroke={color} strokeWidth={2} />
          ))}
        </svg>
        <div className={styles.labels}>
          {points.map((p, i) => (
            <span key={i} className={styles.label}>{p.label}</span>
          ))}
        </div>
      </div>
    </div>
  );
}
