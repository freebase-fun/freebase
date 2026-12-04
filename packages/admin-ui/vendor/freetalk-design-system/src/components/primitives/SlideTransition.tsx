import { type ReactNode, useEffect, useRef, useState } from "react";
import styles from "./SlideTransition.module.css";

export interface SlideTransitionProps {
  activeKey: string;
  children: ReactNode;
  direction?: "left" | "right";
  durationMs?: number;
}

/**
 * Animates children in/out when `activeKey` changes.
 * The outgoing child slides out and the incoming child slides in.
 */
export function SlideTransition({
  activeKey,
  children,
  direction = "left",
  durationMs = 280,
}: SlideTransitionProps) {
  const [displayed, setDisplayed] = useState<{ key: string; node: ReactNode }>({
    key: activeKey,
    node: children,
  });
  const [phase, setPhase] = useState<"idle" | "exit" | "enter">("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    if (activeKey === displayed.key) return;

    clearTimeout(timerRef.current);
    setPhase("exit");

    timerRef.current = setTimeout(() => {
      setDisplayed({ key: activeKey, node: children });
      setPhase("enter");

      timerRef.current = setTimeout(() => {
        setPhase("idle");
      }, durationMs);
    }, durationMs);

    return () => clearTimeout(timerRef.current);
  }, [activeKey, children, displayed.key, durationMs]);

  useEffect(() => {
    if (activeKey === displayed.key) {
      setDisplayed((prev) => ({ ...prev, node: children }));
    }
  }, [children, activeKey, displayed.key]);

  const exitDir = direction === "left" ? "Left" : "Right";
  const enterDir = direction === "left" ? "Right" : "Left";

  const cls =
    phase === "exit"
      ? styles[`exit${exitDir}`]
      : phase === "enter"
        ? styles[`enter${enterDir}`]
        : "";

  return (
    <div
      className={`${styles.root} ${cls}`}
      style={{ "--slide-duration": `${durationMs}ms` } as React.CSSProperties}
    >
      {displayed.node}
    </div>
  );
}
