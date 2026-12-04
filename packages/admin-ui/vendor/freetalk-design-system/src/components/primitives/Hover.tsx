import styles from "./Hover.module.css";

export function Hover() {
  return (
    <div style={{ display: "flex", gap: 20, alignItems: "center" }}>
      <div className={styles.card}>
        <p className={styles.label}>Default</p>
      </div>
      <div className={styles.card} style={{ borderColor: "var(--semantic-primary)", background: "var(--bg-highlight)", boxShadow: "0 4px 12px rgba(0,0,0,0.08)" }}>
        <p className={styles.label}>Hovered</p>
      </div>
      <div className={styles.card} style={{ borderColor: "var(--semantic-primary)", background: "var(--bg-accent)", transform: "scale(0.97)" }}>
        <p className={styles.label}>Active</p>
      </div>
    </div>
  );
}
