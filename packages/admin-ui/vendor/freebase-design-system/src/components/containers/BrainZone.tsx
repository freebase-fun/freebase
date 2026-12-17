import { type ReactNode, useState } from "react";
import { Icon } from "../primitives/Icon";
import { IconButton } from "../primitives/IconButton";
import styles from "./BrainZone.module.css";

export interface BrainZoneTab {
  id: string;
  label: string;
  icon: string;
}

export interface BrainZoneProps {
  tabs?: BrainZoneTab[];
  activeTab?: string;
  onTabChange?: (id: string) => void;
  panels?: Record<string, ReactNode>;
  children?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onToggle?: () => void;
  title?: string;
  openLabel?: string;
  closeLabel?: string;
}

export function BrainZone({
  tabs,
  activeTab: activeTabProp,
  onTabChange,
  panels,
  children,
  open: openProp,
  onOpenChange,
  onToggle,
  title = "Brain Zone",
  openLabel = "Open Brain Zone",
  closeLabel = "Close Brain Zone",
}: BrainZoneProps) {
  const [internalOpen, setInternalOpen] = useState(true);
  const [internalTab, setInternalTab] = useState<string | undefined>();

  const open = openProp ?? internalOpen;
  const hasTabs = tabs != null && tabs.length > 0;
  const hasMultipleTabs = tabs != null && tabs.length > 1;
  const singleTab = tabs != null && tabs.length === 1 ? tabs[0] : undefined;
  const requestedActiveTab =
    activeTabProp ?? internalTab ?? (hasTabs ? tabs[0].id : undefined);
  const activeTab =
    requestedActiveTab == null || tabs?.some((tab) => tab.id === requestedActiveTab)
      ? requestedActiveTab
      : tabs?.[0]?.id;

  const setOpen = (next: boolean) => {
    if (openProp === undefined) setInternalOpen(next);
    if (onOpenChange != null) {
      onOpenChange(next);
    } else {
      onToggle?.();
    }
  };

  const handleTabClick = (id: string) => {
    if (activeTabProp === undefined) setInternalTab(id);
    onTabChange?.(id);
  };

  if (!open) {
    return (
      <button
        type="button"
        className={styles.closedTrigger}
        onClick={() => setOpen(true)}
        aria-label={openLabel}
      >
        <span className={styles.brainIcon} aria-hidden>
          🧠
        </span>
      </button>
    );
  }

  return (
    <aside className={styles.panel} aria-label={title}>
      <div className={styles.header}>
        {hasMultipleTabs ? (
          <div className={styles.tabs} role="tablist">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={[styles.tab, activeTab === tab.id ? styles.tabActive : ""]
                  .filter(Boolean)
                  .join(" ")}
                onClick={() => handleTabClick(tab.id)}
              >
                <Icon name={tab.icon} size={14} />
                {tab.label}
              </button>
            ))}
          </div>
        ) : singleTab ? (
          <div className={styles.titleRow}>
            <Icon name={singleTab.icon} size={14} />
            <span className={styles.titleText}>{singleTab.label}</span>
          </div>
        ) : (
          <div className={styles.titleRow}>
            <span className={styles.brainIcon} aria-hidden>
              🧠
            </span>
            <span className={styles.titleText}>{title}</span>
          </div>
        )}
        <IconButton
          icon="x"
          size="sm"
          variant="ghost"
          onClick={() => setOpen(false)}
          label={closeLabel}
        />
      </div>

      <div className={styles.body}>
        {activeTab != null && panels?.[activeTab] != null
          ? panels[activeTab]
          : children}
      </div>
    </aside>
  );
}
