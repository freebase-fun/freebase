import styles from "./DetailsSkeleton.module.css";

export function DetailsSkeleton() {
  return (
    <div className={styles.root}>
      <div className={styles.bar} style={{ width: "60%", height: 16 }} />
      <div className={styles.bar} style={{ width: "40%", height: 12 }} />
      <div className={styles.spacer} />
      <div className={styles.bar} style={{ width: "100%", height: 10 }} />
      <div className={styles.bar} style={{ width: "80%", height: 10 }} />
      <div className={styles.bar} style={{ width: "90%", height: 10 }} />
    </div>
  );
}
