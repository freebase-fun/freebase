import styles from "./InputVariable.module.css";

export interface InputVariableProps {
  label: string;
  value: string;
  type?: string;
  editable?: boolean;
  onChange?: (value: string) => void;
}

export function InputVariable({
  label,
  value,
  type,
  editable = false,
  onChange,
}: InputVariableProps) {
  return (
    <div className={styles.root}>
      <p className={styles.label}>{label}</p>
      {editable ? (
        <div className={styles.inputWrap}>
          <input
            className={styles.input}
            value={value}
            onChange={(e) => onChange?.(e.target.value)}
          />
          {type && <span className={styles.type}>{type}</span>}
        </div>
      ) : (
        <div className={styles.inputWrap}>
          <span className={styles.readonlyValue}>{value}</span>
          {type && <span className={styles.type}>{type}</span>}
        </div>
      )}
    </div>
  );
}
