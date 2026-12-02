import { useEffect, useRef, useState } from "react";
import { Icon } from "../primitives/Icon";
import styles from "./AddMenu.module.css";

export interface AddMenuProps {
  term?: string;
  saved?: boolean;
  disabled?: boolean;
  onSave?: (term: string) => void | Promise<boolean | void>;
  onAfterMastered?: () => void;
  addLabel?: string;
  addedLabel?: string;
  alreadyKnowLabel?: string;
}

export function AddMenu({
  term = "word",
  saved: savedProp,
  disabled = false,
  onSave,
  onAfterMastered,
  addLabel = "Add",
  addedLabel = "Added",
  alreadyKnowLabel = "I already know this",
}: AddMenuProps) {
  const [internalSaved, setInternalSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const isSaved = savedProp ?? internalSaved;
  const surface = term.trim();

  useEffect(() => {
    if (!menuOpen) return;
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [menuOpen]);

  if (!surface) return null;

  const canInteract = !disabled;

  const flash = (text: string) => {
    setMsg(text);
    window.setTimeout(() => setMsg(null), 2600);
  };

  const handleSave = async () => {
    setMenuOpen(false);
    if (isSaved) return;
    setBusy(true);
    try {
      const res = await onSave?.(surface);
      if (savedProp === undefined) setInternalSaved(res !== false);
      flash(res === false ? "Not in the FT Dictionary yet" : "Saved to My Learning");
    } catch {
      flash("Could not save");
    } finally {
      setBusy(false);
    }
  };

  const handleAlreadyKnow = async () => {
    setMenuOpen(false);
    setBusy(true);
    try {
      if (onAfterMastered) {
        onAfterMastered();
      } else {
        flash("Marked mastered");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.addMenuWrap}>
      {msg && <span className={styles.flashMsg}>{msg}</span>}
      <div ref={menuRef} style={{ position: "relative" }}>
        <button
          type="button"
          disabled={!canInteract || busy}
          aria-disabled={!canInteract || busy}
          onClick={
            !canInteract
              ? undefined
              : isSaved
                ? () => setMenuOpen((v) => !v)
                : () => void handleSave()
          }
          className={`${styles.addTrigger} ${!canInteract ? styles.addTriggerInactive : ""} ${canInteract && isSaved ? styles.addTriggerSaved : ""}`}
        >
          {canInteract && isSaved ? (
            <>
              <Icon name="check" size={14} />
              {addedLabel}
              <Icon name="chevron-down" size={14} />
            </>
          ) : (
            <>
              <Icon name="plus" size={14} />
              {addLabel}
            </>
          )}
        </button>
        {menuOpen && isSaved && (
          <div className={styles.addDropdown}>
            <button
              type="button"
              className={styles.menuItem}
              disabled={busy}
              onClick={() => void handleAlreadyKnow()}
            >
              {alreadyKnowLabel}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
