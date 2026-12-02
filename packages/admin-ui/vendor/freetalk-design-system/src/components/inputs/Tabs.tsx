import { type ReactNode, useState, useRef, useCallback, useId } from "react";
import styles from "./Tabs.module.css";

export interface TabDef {
  label: string;
  content?: ReactNode;
}

export interface TabsProps {
  tabs: TabDef[];
  defaultTab?: number;
  variant?: "underline" | "pill";
}

export function Tabs({ tabs, defaultTab = 0, variant = "underline" }: TabsProps) {
  const [active, setActive] = useState(defaultTab);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const baseId = useId();

  const tabId = (i: number) => `${baseId}-tab-${i}`;
  const panelId = (i: number) => `${baseId}-panel-${i}`;

  const focusTab = useCallback(
    (index: number) => {
      const clamped = ((index % tabs.length) + tabs.length) % tabs.length;
      setActive(clamped);
      tabRefs.current[clamped]?.focus();
    },
    [tabs.length],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const isRtl = document.documentElement.dir === "rtl";
      const nextKey = isRtl ? "ArrowLeft" : "ArrowRight";
      const prevKey = isRtl ? "ArrowRight" : "ArrowLeft";

      switch (e.key) {
        case nextKey:
          e.preventDefault();
          focusTab(active + 1);
          break;
        case prevKey:
          e.preventDefault();
          focusTab(active - 1);
          break;
        case "Home":
          e.preventDefault();
          focusTab(0);
          break;
        case "End":
          e.preventDefault();
          focusTab(tabs.length - 1);
          break;
      }
    },
    [active, focusTab, tabs.length],
  );

  return (
    <div>
      <div
        className={`${styles.tabBar} ${styles[variant]}`}
        role="tablist"
        onKeyDown={handleKeyDown}
      >
        {tabs.map((tab, i) => (
          <button
            key={tab.label}
            ref={(el) => { tabRefs.current[i] = el; }}
            id={tabId(i)}
            type="button"
            role="tab"
            aria-selected={i === active}
            aria-controls={panelId(i)}
            tabIndex={i === active ? 0 : -1}
            className={`${styles.tab} ${i === active ? styles.active : ""}`}
            onClick={() => setActive(i)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {tabs[active]?.content != null && (
        <div
          id={panelId(active)}
          className={styles.panel}
          role="tabpanel"
          aria-labelledby={tabId(active)}
          tabIndex={0}
        >
          {tabs[active].content}
        </div>
      )}
    </div>
  );
}
