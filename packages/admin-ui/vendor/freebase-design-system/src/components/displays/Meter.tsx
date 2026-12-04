import styles from "./Meter.module.css";

export interface MeterProps {
  value: number;
  max?: number;
  label?: string;
  sublabel?: string;
  size?: number;
  color?: string;
  suffix?: string;
}

export function Meter({
  value,
  max = 100,
  label,
  sublabel,
  size = 110,
  color = "var(--semantic-primary)",
  suffix = "%",
}: MeterProps) {
  const pct = Math.min(value / max, 1);
  const strokeW = 8;
  const r = (size - strokeW) / 2;
  const circumference = 2 * Math.PI * r;
  const arcLength = circumference * 0.75;
  const dashOffset = arcLength * (1 - pct);

  return (
    <div className={styles.root}>
      <div className={styles.gaugeWrap} style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="var(--bg-normal)"
            strokeWidth={strokeW}
            strokeDasharray={`${arcLength} ${circumference}`}
            strokeDashoffset={0}
            strokeLinecap="round"
            transform={`rotate(135 ${size / 2} ${size / 2})`}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={color}
            strokeWidth={strokeW}
            strokeDasharray={`${arcLength} ${circumference}`}
            strokeDashoffset={dashOffset}
            strokeLinecap="round"
            transform={`rotate(135 ${size / 2} ${size / 2})`}
            style={{ transition: "stroke-dashoffset 300ms cubic-bezier(0.4, 0, 0.2, 1)" }}
          />
        </svg>
        <div className={styles.valueText}>
          <span className={styles.valueNumber} style={{ color }}>{Math.round(pct * max)}</span>
          {suffix && <span className={styles.valueSuffix}>{suffix}</span>}
        </div>
      </div>
      {label && <p className={styles.label}>{label}</p>}
      {sublabel && <p className={styles.sublabel}>{sublabel}</p>}
    </div>
  );
}
