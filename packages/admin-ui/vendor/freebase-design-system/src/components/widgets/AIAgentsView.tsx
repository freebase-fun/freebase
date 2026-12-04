import { useState } from "react";
import { Button } from "../primitives/Button";
import { Chip } from "../primitives/Chip";
import { Dialog } from "../primitives/Dialog";
import { Input } from "../primitives/Input";
import { Select } from "../primitives/Select";
import { Textarea } from "../primitives/Textarea";
import { CreateUserWizard } from "./CreateUserWizard";
import styles from "./AIAgentsView.module.css";

export interface AIAgentItem {
  _id: string;
  name?: string;
  username?: string;
  bio?: string;
  aiPersonality?: {
    systemPrompt?: string;
    defaultModel?: string;
  };
}

export interface AIAgentsViewProps {
  agents?: AIAgentItem[];
  models?: string[];
  loading?: boolean;
  onDeleteAgent?: (id: string) => void;
}

interface EditingState {
  profileId: string;
  name: string;
  bio: string;
  systemPrompt: string;
  defaultModel: string;
}

const DEFAULT_AGENTS: AIAgentItem[] = [
  {
    _id: "ai-1",
    name: "Study Buddy",
    username: "study-buddy",
    bio: "Your personal language tutor and practice partner.",
    aiPersonality: {
      systemPrompt: "Encourage natural conversation and gently highlight grammar patterns.",
      defaultModel: "gpt-4o",
    },
  },
];

export function AIAgentsView({
  agents = DEFAULT_AGENTS,
  models = ["gpt-4o", "claude-3-5-sonnet"],
  loading = false,
  onDeleteAgent,
}: AIAgentsViewProps) {
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<EditingState | null>(null);

  const modelOptions = [
    { label: "System Default", value: "" },
    ...models.map((m) => ({ label: m, value: m })),
  ];

  function startEdit(agent: AIAgentItem) {
    setEditing({
      profileId: agent._id,
      name: agent.name ?? "",
      bio: agent.bio ?? "",
      systemPrompt: agent.aiPersonality?.systemPrompt ?? "",
      defaultModel: agent.aiPersonality?.defaultModel ?? "",
    });
  }

  return (
    <div className={styles.root}>
      <header className={styles.header}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>My AI Agents</h1>
          <p className={styles.subtitle}>Create and customize AI companions for practice.</p>
        </div>
        <Button kind="primary" onClick={() => setCreateOpen(true)}>
          New AI Agent
        </Button>
      </header>

      {loading ? (
        <div className={styles.empty}>Loading AI agents...</div>
      ) : agents.length === 0 ? (
        <div className={styles.empty}>No custom AI agents yet.</div>
      ) : (
        <ul className={styles.list}>
          {agents.map((agent) => (
            <li key={agent._id} className={styles.card}>
              <div className={styles.cardHeader}>
                <div>
                  <div className={styles.cardTitle}>
                    {agent.name ?? agent.username ?? "—"}
                  </div>
                  {agent.username ? (
                    <div className={styles.cardSubtitle}>@{agent.username}</div>
                  ) : null}
                </div>
                <div className={styles.cardActions}>
                  <Button
                    kind="info"
                    outlined
                    small
                    onClick={() => startEdit(agent)}
                  >
                    Edit
                  </Button>
                  <Button
                    kind="danger"
                    outlined
                    small
                    onClick={() => onDeleteAgent?.(agent._id)}
                  >
                    Delete
                  </Button>
                </div>
              </div>
              {agent.bio ? <p className={styles.bio}>{agent.bio}</p> : null}
              {agent.aiPersonality?.defaultModel ? (
                <Chip
                  label={agent.aiPersonality.defaultModel}
                  tone="info"
                  small
                  outlined
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <Dialog
        open={editing !== null}
        onOpenChange={(o) => (o ? null : setEditing(null))}
        maxWidth="560px"
      >
        {editing ? (
          <div className={styles.editor}>
            <h2 className={styles.title}>Edit AI Agent</h2>
            <div className={styles.field}>
              <label className={styles.label}>Name</label>
              <Input
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Bio</label>
              <Textarea
                value={editing.bio}
                onChange={(e) => setEditing({ ...editing, bio: e.target.value })}
                rows={2}
              />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>System Prompt</label>
              <Textarea
                value={editing.systemPrompt}
                onChange={(e) =>
                  setEditing({ ...editing, systemPrompt: e.target.value })
                }
                rows={5}
              />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>Default Model</label>
              <Select
                value={editing.defaultModel}
                options={modelOptions}
                onChange={(v) => setEditing({ ...editing, defaultModel: v })}
              />
            </div>
            <div className={styles.actions}>
              <Button kind="info" outlined onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button kind="primary" onClick={() => setEditing(null)}>
                Save
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        maxWidth="720px"
      >
        <CreateUserWizard onClose={() => setCreateOpen(false)} />
      </Dialog>
    </div>
  );
}
