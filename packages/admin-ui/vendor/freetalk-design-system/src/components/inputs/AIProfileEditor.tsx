import { useState } from "react";
import { Textarea } from "../primitives/Textarea";
import { Select } from "../primitives/Select";
import { Toggle } from "../primitives/Toggle";
import { Button } from "../primitives/Button";
import { Icon } from "../primitives/Icon";
import { Text } from "../primitives/Text";
import styles from "./AIProfileEditor.module.css";

const PROMPT_MAX = 8000;

export interface AICapabilityItem {
  id: string;
  label: string;
  description: string;
  icon: string;
  category: "tool" | "context";
}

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

export interface AIProfileEditorProps {
  profileId?: string;
  systemPrompt?: string;
  defaultModel?: string;
  models?: string[];
  isStudyBuddy?: boolean;
  enabledCapabilities?: string[];
  capabilities?: AICapabilityItem[];
  onChange?: (patch: { systemPrompt?: string; defaultModel?: string }) => void;
  onDelete?: (profileId?: string) => void | Promise<void>;
}

export function AIProfileEditor({
  profileId,
  systemPrompt: initialPrompt = "You are a friendly, encouraging language tutor.",
  defaultModel: initialModel = "",
  models = ["gpt-4o", "claude-3-5-sonnet"],
  isStudyBuddy = true,
  enabledCapabilities = ["dictionary_lookup", "active_content"],
  capabilities = DEFAULT_CAPABILITY_CATALOG,
  onChange,
  onDelete,
}: AIProfileEditorProps) {
  const [prompt, setPrompt] = useState(initialPrompt);
  const [model, setModel] = useState(initialModel);
  const [deleting, setDeleting] = useState(false);

  const modelOptions = [
    { label: "System Default", value: "" },
    ...models.map((m) => ({ label: m, value: m })),
  ];

  const studyBuddyEnabled = new Set(enabledCapabilities);

  async function handleDelete() {
    setDeleting(true);
    try {
      await onDelete?.(profileId);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className={styles.root}>
      <section className={styles.section}>
        <Text preset="label-sm" color="muted" as="h3">
          AI Identity
        </Text>

        <label className={styles.field}>
          <Text preset="label-sm" color="muted" as="span">
            System Prompt
          </Text>
          <Textarea
            value={prompt}
            maxLength={PROMPT_MAX}
            rows={6}
            onChange={(e) => {
              setPrompt(e.target.value);
              onChange?.({ systemPrompt: e.target.value });
            }}
            placeholder="Describe how this AI agent should behave..."
          />
          <Text preset="caption" color="muted" align="end">
            {prompt.length} / {PROMPT_MAX}
          </Text>
        </label>

        <label className={styles.field}>
          <Text preset="label-sm" color="muted" as="span">
            Default Model
          </Text>
          <Select
            value={model}
            options={modelOptions}
            onChange={(val) => {
              setModel(val);
              onChange?.({ defaultModel: val || undefined });
            }}
            small
          />
        </label>
      </section>

      <section className={styles.section}>
        <Text preset="label-sm" color="muted" as="h3">
          Capabilities
        </Text>
        {!isStudyBuddy && (
          <Text preset="caption" color="muted">
            Custom AI tool permissions are managed by workspace admins.
          </Text>
        )}

        <div className={styles.capList}>
          {capabilities
            .filter((c) => c.category === "tool")
            .map((cap) => (
              <div key={cap.id} className={styles.capRow}>
                <div className={styles.capInfo}>
                  <span className={styles.capIcon}>
                    <Icon name={cap.icon} size={16} />
                  </span>
                  <div>
                    <Text preset="body-sm">{cap.label}</Text>
                    <Text preset="caption" color="muted">
                      {cap.description}
                    </Text>
                  </div>
                </div>
                <Toggle
                  checked={isStudyBuddy ? studyBuddyEnabled.has(cap.id) : false}
                  disabled={!isStudyBuddy}
                />
              </div>
            ))}
        </div>

        <div className={styles.capList}>
          {capabilities
            .filter((c) => c.category === "context")
            .map((cap) => (
              <div key={cap.id} className={styles.capRow}>
                <div className={styles.capInfo}>
                  <span className={styles.capIcon}>
                    <Icon name={cap.icon} size={16} />
                  </span>
                  <div>
                    <Text preset="body-sm">{cap.label}</Text>
                    <Text preset="caption" color="muted">
                      {cap.description}
                    </Text>
                  </div>
                </div>
                <Toggle
                  checked={isStudyBuddy ? studyBuddyEnabled.has(cap.id) : false}
                  disabled={!isStudyBuddy}
                />
              </div>
            ))}
        </div>
      </section>

      <section className={styles.dangerSection}>
        {isStudyBuddy ? (
          <Text preset="caption" color="muted">
            Study Buddy is your built-in personal tutor and cannot be deleted.
          </Text>
        ) : (
          <Button
            kind="danger"
            outlined
            onClick={() => void handleDelete()}
            disabled={deleting}
          >
            <Icon name="trash" size={16} />
            {deleting ? "Deleting..." : "Delete AI User"}
          </Button>
        )}
      </section>
    </div>
  );
}
