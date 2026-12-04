import { useState } from "react";
import { Icon } from "../primitives/Icon";
import styles from "./AddMenu.module.css";

export interface AddContentButtonProps {
  nodeId?: string;
  added?: boolean;
  disabled?: boolean;
  onToggle?: (nodeId: string, nextAdded: boolean) => void | Promise<void>;
  addLabel?: string;
  addedLabel?: string;
}

export function AddContentButton({
  nodeId = "content-1",
  added: addedProp,
  disabled = false,
  onToggle,
  addLabel = "Add",
  addedLabel = "Added",
}: AddContentButtonProps) {
  const [internalAdded, setInternalAdded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const isAdded = addedProp ?? internalAdded;

  const flash = (text: string) => {
    setMsg(text);
    window.setTimeout(() => setMsg(null), 2600);
  };

  const handleToggle = async () => {
    setBusy(true);
    try {
      const next = !isAdded;
      await onToggle?.(nodeId, next);
      if (addedProp === undefined) setInternalAdded(next);
      if (next) flash("Saved to My Learning");
    } catch {
      flash("Could not save");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.addMenuWrap}>
      {msg && <span className={styles.flashMsg}>{msg}</span>}
      <button
        type="button"
        disabled={busy || disabled}
        onClick={() => void handleToggle()}
        className={`${styles.addTrigger} ${isAdded ? styles.addTriggerSaved : ""}`}
      >
        {isAdded ? (
          <>
            <Icon name="check" size={14} />
            {addedLabel}
          </>
        ) : (
          <>
            <Icon name="plus" size={14} />
            {addLabel}
          </>
        )}
      </button>
    </div>
  );
}
