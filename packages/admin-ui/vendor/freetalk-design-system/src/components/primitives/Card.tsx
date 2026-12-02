import { type ReactNode } from "react";
import styles from "./Card.module.css";

export interface CardProps {
  disabled?: boolean;
  children: ReactNode;
}

function CardRoot({ disabled, children }: CardProps) {
  const cls = [styles.card, disabled && styles.disabled]
    .filter(Boolean)
    .join(" ");

  return <article className={cls}>{children}</article>;
}

function Title({ children }: { children: ReactNode }) {
  return <h2 className={styles.title}>{children}</h2>;
}

function Subtitle({ children }: { children: ReactNode }) {
  return <p className={styles.subtitle}>{children}</p>;
}

function Text({ children }: { children: ReactNode }) {
  return <p className={styles.text}>{children}</p>;
}

function Actions({ children }: { children: ReactNode }) {
  return <div className={styles.actions}>{children}</div>;
}

function Media({ children }: { children: ReactNode }) {
  return <div className={styles.media}>{children}</div>;
}

export const Card = Object.assign(CardRoot, {
  Title,
  Subtitle,
  Text,
  Actions,
  Media,
});
