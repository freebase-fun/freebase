import { Input } from "../primitives/Input";
import styles from "./InputDatetime.module.css";

export interface InputDatetimeProps {
  value?: string;
  type?: "date" | "datetime" | "time";
  disabled?: boolean;
}

function CalendarIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M19 3h-1V1h-2v2H8V1H6v2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V8h14v11zM9 10H7v2h2v-2zm4 0h-2v2h2v-2zm4 0h-2v2h2v-2z" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67V7z" />
    </svg>
  );
}

export function InputDatetime({
  value,
  type = "date",
  disabled,
}: InputDatetimeProps) {
  const icon = type === "time" ? <ClockIcon /> : <CalendarIcon />;

  return (
    <div className={styles.wrapper}>
      <Input
        type={type === "datetime" ? "datetime-local" : type}
        defaultValue={value}
        disabled={disabled}
        suffix={icon}
      />
    </div>
  );
}
