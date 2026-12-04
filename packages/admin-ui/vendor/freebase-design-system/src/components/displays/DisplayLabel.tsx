import styles from "./DisplayLabel.module.css";

export interface DisplayLabelProps {
  text: string;
  size?: "xs" | "sm" | "md" | "lg" | "xl" | "xxl";
  weight?: "normal" | "medium" | "semibold" | "bold";
  align?: "left" | "center" | "right";
  color?: string;
}

export function DisplayLabel({
  text,
  size = "lg",
  weight = "semibold",
  align = "left",
  color = "var(--fg-default)",
}: DisplayLabelProps) {
  const cls = [styles.label, styles[size], styles[weight], styles[align]].join(" ");

  return (
    <div className={styles.root}>
      <p className={cls} style={{ color }}>{text}</p>
    </div>
  );
}
