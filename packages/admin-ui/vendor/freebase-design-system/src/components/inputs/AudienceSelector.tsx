import { useState, useRef, useEffect } from "react";
import { Icon } from "../primitives/Icon";
import styles from "./AudienceSelector.module.css";

export type AudienceVisibility = "public" | "followers" | "friends" | "private";

export interface AudienceSelectorProps {
  value?: AudienceVisibility;
  onChange?: (v: AudienceVisibility) => Promise<void> | void;
  exclude?: AudienceVisibility[];
  disabledOptions?: AudienceVisibility[];
  disabled?: boolean;
}

const ICON_MAP: Record<AudienceVisibility, string> = {
  public: "globe",
  followers: "users",
  friends: "heart",
  private: "lock",
};

const LABEL_MAP: Record<AudienceVisibility, string> = {
  public: "Public",
  followers: "Followers",
  friends: "Friends",
  private: "Private",
};

const ALL_OPTIONS: AudienceVisibility[] = ["public", "followers", "friends", "private"];

export function AudienceSelector({
  value = "public",
  onChange,
  exclude,
  disabledOptions,
  disabled,
}: AudienceSelectorProps) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<AudienceVisibility>(value);
  const [confirming, setConfirming] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const options = exclude ? ALL_OPTIONS.filter((o) => !exclude.includes(o)) : ALL_OPTIONS;

  useEffect(() => {
    if (!open) return;
    const handler = (e: globalThis.MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  useEffect(() => {
    setPending(value);
  }, [value]);

  const handleToggle = () => {
    if (disabled) return;
    setOpen((v) => !v);
    setPending(value);
  };

  const handleConfirm = async () => {
    if (pending === value) return;
    setConfirming(true);
    try {
      await onChange?.(pending);
    } finally {
      setConfirming(false);
      setOpen(false);
    }
  };

  return (
    <div ref={rootRef} className={styles.root}>
      <button
        type="button"
        className={styles.trigger}
        data-open={open}
        onClick={handleToggle}
        disabled={disabled}
      >
        <Icon name={ICON_MAP[value]} size={14} />
        <span>{LABEL_MAP[value]}</span>
        <span className={styles.chevron}>
          <Icon name="chevron-down" size={12} />
        </span>
      </button>

      {open && (
        <div className={styles.panel}>
          <div className={styles.header}>Audience</div>
          <div className={styles.options}>
            {options.map((opt) => {
              const isDisabled = disabledOptions?.includes(opt);
              return (
                <button
                  key={opt}
                  type="button"
                  className={styles.option}
                  data-selected={opt === pending}
                  data-disabled={isDisabled || undefined}
                  disabled={isDisabled}
                  onClick={() => setPending(opt)}
                >
                  <span className={styles.optionIcon}>
                    <Icon name={ICON_MAP[opt]} size={16} />
                  </span>
                  <span className={styles.optionContent}>
                    <span className={styles.optionLabel}>{LABEL_MAP[opt]}</span>
                  </span>
                  <span className={styles.check}>
                    <Icon name="check" size={14} />
                  </span>
                </button>
              );
            })}
          </div>
          <div className={styles.footer}>
            <button
              type="button"
              className={styles.cancelBtn}
              onClick={() => setOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className={styles.confirmBtn}
              disabled={pending === value || confirming}
              onClick={handleConfirm}
            >
              Confirm
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
