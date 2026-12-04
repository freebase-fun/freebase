import styles from "./InputRelationalVariable.module.css";

export interface InputRelationalVariableProps {
  label: string;
  displayValue: string;
  secondaryValue?: string;
  collection?: string;
  avatarColor?: string;
  avatarLabel?: string;
  onClick?: () => void;
}

export function InputRelationalVariable({
  label,
  displayValue,
  secondaryValue,
  collection,
  avatarColor = "var(--semantic-primary)",
  avatarLabel,
  onClick,
}: InputRelationalVariableProps) {
  return (
    <div className={styles.root}>
      <p className={styles.label}>{label}</p>
      <div
        className={styles.selector}
        tabIndex={0}
        onClick={onClick}
        onKeyDown={(e) => e.key === "Enter" && onClick?.()}
        role="button"
      >
        <span className={styles.avatar} style={{ background: avatarColor }}>
          {avatarLabel ?? displayValue.charAt(0)}
        </span>
        <div className={styles.info}>
          <p className={styles.primaryText}>{displayValue}</p>
          {secondaryValue && <p className={styles.secondaryText}>{secondaryValue}</p>}
        </div>
        {collection && <span className={styles.collection}>{collection}</span>}
        <svg className={styles.chevron} width={16} height={16} viewBox="0 0 24 24" fill="currentColor">
          <path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" />
        </svg>
      </div>
    </div>
  );
}
