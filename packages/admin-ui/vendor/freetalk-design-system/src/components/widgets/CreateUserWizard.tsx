import { useState, useCallback } from "react";
import { Button } from "../primitives/Button";
import { Icon } from "../primitives/Icon";
import { Input } from "../primitives/Input";
import { Select } from "../primitives/Select";
import { Textarea } from "../primitives/Textarea";
import { SlideTransition } from "../primitives/SlideTransition";
import styles from "./CreateUserWizard.module.css";

type Step = "pick" | "invite" | "ai";

export interface CreateUserWizardProps {
  onClose?: () => void;
  models?: string[];
  onInviteEmails?: (emails: string[]) => Promise<void> | void;
  onCreateAgent?: (args: {
    name: string;
    username?: string;
    bio?: string;
    systemPrompt?: string;
    defaultModel?: string;
  }) => Promise<void> | void;
}

function parseEmails(raw: string): string[] {
  return raw
    .split(/[,\n]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
}

export function CreateUserWizard({
  onClose,
  models = [],
  onInviteEmails,
  onCreateAgent,
}: CreateUserWizardProps) {
  const [step, setStep] = useState<Step>("pick");
  const [direction, setDirection] = useState<"left" | "right">("left");

  const [emails, setEmails] = useState("");
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [bio, setBio] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [defaultModel, setDefaultModel] = useState("");

  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const resetAll = useCallback(() => {
    setEmails("");
    setName("");
    setUsername("");
    setBio("");
    setSystemPrompt("");
    setDefaultModel("");
    setError(null);
    setSuccess(null);
    setBusy(false);
    setStep("pick");
  }, []);

  function goForward(target: Step) {
    setDirection("left");
    setError(null);
    setSuccess(null);
    setStep(target);
  }

  function goBack() {
    setDirection("right");
    setError(null);
    setSuccess(null);
    setStep("pick");
  }

  function handleClose() {
    resetAll();
    onClose?.();
  }

  async function handleInvite() {
    const parsed = parseEmails(emails);
    if (parsed.length === 0 || !onInviteEmails) return;

    setError(null);
    setSuccess(null);
    setBusy(true);
    try {
      await onInviteEmails(parsed);
      setSuccess(`Sent ${parsed.length} invite(s)`);
      setTimeout(() => handleClose(), 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateAgent() {
    if (!name.trim() || !onCreateAgent) return;
    setError(null);
    setBusy(true);
    try {
      await onCreateAgent({
        name: name.trim(),
        username: username.trim() || undefined,
        bio: bio.trim() || undefined,
        systemPrompt: systemPrompt.trim() || undefined,
        defaultModel: defaultModel || undefined,
      });
      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const modelOptions = [
    { label: "System Default", value: "" },
    ...models.map((m) => ({ label: m, value: m })),
  ];

  const parsedEmails = parseEmails(emails);
  const canInvite = !!onInviteEmails && !busy && parsedEmails.length > 0;
  const canCreateAgent = !!onCreateAgent && !busy && name.trim().length > 0;

  return (
    <div className={styles.root}>
      <SlideTransition activeKey={step} direction={direction}>
        {step === "pick" ? (
          <div className={styles.panel}>
            <h2 className={styles.title}>Create Person</h2>
            <div className={styles.options}>
              <button
                type="button"
                className={styles.optionCard}
                onClick={() => goForward("invite")}
                disabled={!onInviteEmails}
              >
                <Icon name="mail" size={28} />
                <div className={styles.optionText}>
                  <span className={styles.optionLabel}>Invite Human</span>
                  <span className={styles.optionDesc}>Send email invitations</span>
                </div>
              </button>
              <button
                type="button"
                className={styles.optionCard}
                onClick={() => goForward("ai")}
                disabled={!onCreateAgent}
              >
                <Icon name="brain" size={28} />
                <div className={styles.optionText}>
                  <span className={styles.optionLabel}>Create AI Agent</span>
                  <span className={styles.optionDesc}>Configure a custom AI persona</span>
                </div>
              </button>
            </div>
          </div>
        ) : step === "invite" ? (
          <div className={styles.panel}>
            <div className={styles.stepHeader}>
              <button type="button" className={styles.backBtn} onClick={goBack}>
                <Icon name="chevron-left" size={18} />
                Back
              </button>
              <h2 className={styles.title}>Invite Human</h2>
            </div>

            <div className={styles.field}>
              <label className={styles.label}>Email addresses</label>
              <Textarea
                value={emails}
                onChange={(e) => setEmails(e.target.value)}
                placeholder="alice@example.com, bob@example.com"
                rows={3}
              />
              <p className={styles.helper}>
                Separate multiple emails with commas or newlines.
              </p>
            </div>

            {parsedEmails.length > 0 ? (
              <p className={styles.emailCount}>
                {parsedEmails.length} valid email(s)
              </p>
            ) : null}

            {error ? <div className={styles.error}>{error}</div> : null}
            {success ? <div className={styles.success}>{success}</div> : null}

            <div className={styles.actions}>
              <Button kind="info" outlined onClick={handleClose} disabled={busy}>
                Cancel
              </Button>
              <Button kind="primary" disabled={!canInvite} onClick={() => void handleInvite()}>
                {busy ? "Sending..." : "Send Invites"}
              </Button>
            </div>
          </div>
        ) : (
          <div className={styles.panel}>
            <div className={styles.stepHeader}>
              <button type="button" className={styles.backBtn} onClick={goBack}>
                <Icon name="chevron-left" size={18} />
                Back
              </button>
              <h2 className={styles.title}>Create AI Agent</h2>
            </div>

            <div className={styles.field}>
              <label className={styles.label}>Name</label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Research Buddy"
              />
            </div>

            <div className={styles.field}>
              <label className={styles.label}>Username</label>
              <Input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="research-buddy"
              />
            </div>

            <div className={styles.field}>
              <label className={styles.label}>Bio</label>
              <Textarea
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                rows={2}
              />
            </div>

            <div className={styles.field}>
              <label className={styles.label}>System Prompt</label>
              <Textarea
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                rows={4}
              />
            </div>

            <div className={styles.field}>
              <label className={styles.label}>Default Model</label>
              <Select
                value={defaultModel}
                options={modelOptions}
                onChange={setDefaultModel}
              />
            </div>

            {error ? <div className={styles.error}>{error}</div> : null}

            <div className={styles.actions}>
              <Button kind="info" outlined onClick={handleClose} disabled={busy}>
                Cancel
              </Button>
              <Button kind="primary" disabled={!canCreateAgent} onClick={() => void handleCreateAgent()}>
                {busy ? "Saving..." : "Save"}
              </Button>
            </div>
          </div>
        )}
      </SlideTransition>
    </div>
  );
}
