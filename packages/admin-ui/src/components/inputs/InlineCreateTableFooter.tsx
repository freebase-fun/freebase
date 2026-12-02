import { Button } from '@ds/components/primitives/Button';
import { Icon } from '@ds/components/primitives/Icon';
import { Input } from '@ds/components/primitives/Input';
import { useEffect, useRef, useState } from 'react';
import styles from './InlineCreateTableFooter.module.css';

export interface InlineCreateTableFooterProps {
  onCreateTable: (tableName: string) => Promise<void> | void;
  disabled?: boolean;
}

export function InlineCreateTableFooter({
  onCreateTable,
  disabled = false,
}: InlineCreateTableFooterProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const input = wrapRef.current?.querySelector('input');
    input?.focus();
  }, [isOpen]);

  const handleCancel = () => {
    if (busy) {
      return;
    }
    setIsOpen(false);
    setName('');
    setError(null);
  };

  const handleSubmit = async () => {
    const trimmed = name.trim();
    if (!trimmed || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCreateTable(trimmed);
      setName('');
      setIsOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create table');
    } finally {
      setBusy(false);
    }
  };

  if (!isOpen) {
    return (
      <div className={styles.footer}>
        <button
          type="button"
          className={styles.triggerBtn}
          disabled={disabled}
          onClick={() => setIsOpen(true)}
        >
          <Icon name="plus" size={14} />
          <span>Create Table</span>
        </button>
      </div>
    );
  }

  return (
    <div ref={wrapRef} className={styles.footerForm}>
      <div
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void handleSubmit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            handleCancel();
          }
        }}
      >
        <Input
          small
          value={name}
          placeholder="Untitled table"
          aria-label="New table name"
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      {error ? <p className={styles.errorText}>{error}</p> : null}
      <div className={styles.actions}>
        <Button kind="info" outlined small disabled={busy} onClick={handleCancel}>
          Cancel
        </Button>
        <Button
          kind="primary"
          small
          disabled={busy || name.trim().length === 0}
          onClick={() => void handleSubmit()}
        >
          {busy ? 'Creating…' : 'Create'}
        </Button>
      </div>
    </div>
  );
}
