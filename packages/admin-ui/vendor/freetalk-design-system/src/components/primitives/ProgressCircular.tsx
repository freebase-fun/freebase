import styles from "./ProgressCircular.module.css";

export interface ProgressCircularProps {
  size?: number;
  percent?: number;
  indeterminate?: boolean;
  label?: string;
}

const STROKE_WIDTH = 4;

export function ProgressCircular({
  size = 48,
  percent,
  indeterminate,
  label,
}: ProgressCircularProps) {
  const cx = size / 2;
  const cy = size / 2;
  const r = (size - STROKE_WIDTH) / 2;
  const circumference = 2 * Math.PI * r;

  const progressDash =
    percent != null && !indeterminate
      ? `${(percent / 100) * circumference} ${circumference}`
      : undefined;

  const indeterminateDash = indeterminate
    ? `${0.25 * circumference} ${circumference}`
    : undefined;

  return (
    <div className={styles.wrapper} style={{ width: size, height: size }}>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        aria-hidden
        style={{ display: "block" }}
      >
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill="none"
          stroke="var(--border-default)"
          strokeWidth={STROKE_WIDTH}
        />
        {indeterminate ? (
          <circle
            className={styles.spinner}
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            stroke="var(--semantic-primary)"
            strokeWidth={STROKE_WIDTH}
            strokeLinecap="round"
            strokeDasharray={indeterminateDash}
          />
        ) : (
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            stroke="var(--semantic-primary)"
            strokeWidth={STROKE_WIDTH}
            strokeLinecap="round"
            transform={`rotate(-90 ${cx} ${cy})`}
            strokeDasharray={progressDash}
          />
        )}
      </svg>
      {label ? <span className={styles.label}>{label}</span> : null}
    </div>
  );
}
