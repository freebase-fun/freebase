import { useState } from "react";
import { Icon } from "../primitives/Icon";
import { Toggle } from "../primitives/Toggle";
import type { AICapabilityItem } from "../inputs/AIProfileEditor";
import styles from "./AIPermissionsSection.module.css";

const DEFAULT_CAPABILITY_CATALOG: AICapabilityItem[] = [
  {
    id: "dictionary_lookup",
    label: "Dictionary Lookup",
    description: "Look up definitions, IPA, and examples for words.",
    icon: "book-open",
    category: "tool",
  },
  {
    id: "save_learning_point",
    label: "Save Learning Points",
    description: "Add new vocabulary directly to your study deck.",
    icon: "bookmark",
    category: "tool",
  },
  {
    id: "active_content",
    label: "Current Screen Context",
    description: "Read the article, video transcript, or exercise on screen.",
    icon: "eye",
    category: "context",
  },
  {
    id: "learning_history",
    label: "Learning Progress",
    description: "Access your CEFR level and recent exercise scores.",
    icon: "bar-chart-2",
    category: "context",
  },
];

export interface AIPermissionsSectionProps {
  capabilities?: AICapabilityItem[];
  enabledCapabilities?: string[];
  loading?: boolean;
  onToggle?: (capabilityId: string, enabled: boolean) => void;
}

export function AIPermissionsSection({
  capabilities = DEFAULT_CAPABILITY_CATALOG,
  enabledCapabilities = ["dictionary_lookup", "active_content"],
  loading = false,
  onToggle,
}: AIPermissionsSectionProps) {
  const [enabledSet, setEnabledSet] = useState(() => new Set(enabledCapabilities));

  if (loading) return <AIPermissionsSkeleton capabilities={capabilities} />;

  const handleToggle = (id: string, checked: boolean) => {
    setEnabledSet((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
    onToggle?.(id, checked);
  };

  return (
    <div className={styles.card}>
      <div className={styles.cardHeader}>
        <span className={styles.cardHeaderIcon}>
          <Icon name="sparkles" size={20} />
        </span>
        <div>
          <h2 className={styles.cardTitle}>AI Permissions</h2>
          <p className={styles.cardDescription}>Control what Study Buddy can do</p>
        </div>
      </div>

      <div className={styles.sectionLabel}>Tools</div>
      <div>
        {capabilities
          .filter((c) => c.category === "tool")
          .map((cap) => (
            <div key={cap.id} className={styles.permissionRow}>
              <div className={styles.permissionInfo}>
                <span className={styles.permissionIcon}>
                  <Icon name={cap.icon} size={16} />
                </span>
                <div>
                  <p className={styles.permissionLabel}>{cap.label}</p>
                  <p className={styles.permissionDesc}>{cap.description}</p>
                </div>
              </div>
              <Toggle
                checked={enabledSet.has(cap.id)}
                onChange={(checked) => handleToggle(cap.id, checked)}
              />
            </div>
          ))}
      </div>

      <div className={styles.sectionLabel}>Data Access</div>
      <div>
        {capabilities
          .filter((c) => c.category === "context")
          .map((cap) => (
            <div key={cap.id} className={styles.permissionRow}>
              <div className={styles.permissionInfo}>
                <span className={styles.permissionIcon}>
                  <Icon name={cap.icon} size={16} />
                </span>
                <div>
                  <p className={styles.permissionLabel}>{cap.label}</p>
                  <p className={styles.permissionDesc}>{cap.description}</p>
                </div>
              </div>
              <Toggle
                checked={enabledSet.has(cap.id)}
                onChange={(checked) => handleToggle(cap.id, checked)}
              />
            </div>
          ))}
      </div>
    </div>
  );
}

export function AIPermissionsSkeleton({
  capabilities = DEFAULT_CAPABILITY_CATALOG,
}: {
  capabilities?: AICapabilityItem[];
}) {
  return (
    <div className={styles.card}>
      <div className={styles.cardHeader}>
        <span className={styles.cardHeaderIcon}>
          <Icon name="sparkles" size={20} />
        </span>
        <div>
          <h2 className={styles.cardTitle}>AI Permissions</h2>
          <p className={styles.cardDescription}>Control what Study Buddy can do</p>
        </div>
      </div>
      <div>
        {capabilities.map((cap) => (
          <div key={cap.id} className={styles.permissionRow}>
            <div className={styles.permissionInfo}>
              <span className={styles.permissionIcon}>
                <Icon name={cap.icon} size={16} />
              </span>
              <div>
                <p className={styles.permissionLabel}>{cap.label}</p>
                <p className={styles.permissionDesc}>{cap.description}</p>
              </div>
            </div>
            <Toggle checked={false} disabled />
          </div>
        ))}
      </div>
    </div>
  );
}
