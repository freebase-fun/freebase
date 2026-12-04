import styles from "./Logo.module.css";

export interface LogoProps {
  size?: "sm" | "md" | "lg";
  variant?: "full" | "wordmark" | "monogram";
}

const sizeMap = {
  sm: styles.sm,
  md: styles.md,
  lg: styles.lg,
};

export function Logo({ size = "md", variant = "full" }: LogoProps) {
  const cls = `${styles.logo} ${sizeMap[size]}`;

  if (variant === "monogram") {
    return (
      <span className={cls}>
        <span className={styles.monogram}>FB</span>
      </span>
    );
  }

  return (
    <span className={cls}>
      <span className={styles.wordmark}>FreeBase</span>
      {variant === "full" && <span className={styles.dotFun}>.fun</span>}
    </span>
  );
}
