import styles from "./DisplayBoolean.module.css";

export interface DisplayBooleanProps {
  value: boolean;
  format?: "dot" | "icon" | "text";
}

export function DisplayBoolean({ value, format = "dot" }: DisplayBooleanProps) {
  if (format === "text") {
    return (
      <span className={`${styles.text} ${value ? styles.true : styles.false}`}>
        {value ? "True" : "False"}
      </span>
    );
  }

  if (format === "icon") {
    return (
      <span className={`${styles.icon} ${value ? styles.true : styles.false}`}>
        <svg width={16} height={16} viewBox="0 0 24 24" fill="currentColor">
          {value ? (
            <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
          ) : (
            <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
          )}
        </svg>
      </span>
    );
  }

  return <span className={`${styles.dot} ${value ? styles.true : styles.false}`} />;
}
