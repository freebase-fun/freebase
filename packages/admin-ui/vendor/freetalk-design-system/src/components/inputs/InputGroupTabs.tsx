import { type ReactNode } from "react";
import { Tabs, type TabDef } from "./Tabs";
import styles from "./InputGroupTabs.module.css";

export interface GroupTabDef {
  label: string;
  content?: ReactNode;
}

export interface InputGroupTabsProps {
  tabs?: GroupTabDef[];
}

export function InputGroupTabs({ tabs = [] }: InputGroupTabsProps) {
  if (tabs.length === 0) {
    return (
      <div className={styles.empty}>No tabs configured</div>
    );
  }

  const tabDefs: TabDef[] = tabs.map((t) => ({
    label: t.label,
    content: <div className={styles.panel}>{t.content}</div>,
  }));

  return (
    <div className={styles.wrapper}>
      <Tabs tabs={tabDefs} />
    </div>
  );
}
