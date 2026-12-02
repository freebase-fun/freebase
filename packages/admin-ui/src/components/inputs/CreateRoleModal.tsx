import { Button } from '@ds/components/primitives/Button';
import { Dialog } from '@ds/components/primitives/Dialog';
import { Input } from '@ds/components/primitives/Input';
import { Notice } from '@ds/components/primitives/Notice';
import { Textarea } from '@ds/components/primitives/Textarea';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type SyntheticEvent } from 'react';
import { createRole } from '../../api/access';
import { queryKeys } from '../../api/query-keys';
import type { SystemRoleRecord } from '../../api/types';
import styles from './CreateRoleModal.module.css';

export interface CreateRoleModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (role: SystemRoleRecord) => void;
}

export function CreateRoleModal({ open, onOpenChange, onCreated }: CreateRoleModalProps) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName('');
      setDescription('');
      setSubmitting(false);
      setError(null);
    }
  }, [open]);

  const handleSubmit = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || submitting) {
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const trimmedDescription = description.trim();
      const created = await createRole({
        name: trimmedName,
        description: trimmedDescription.length > 0 ? trimmedDescription : null,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.roles });
      onCreated?.(created);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create role');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={submitting ? undefined : onOpenChange}
      title="Create role"
      maxWidth="440px"
      portal
    >
      <form className={`ft-base ${styles.form}`} onSubmit={(e) => void handleSubmit(e)}>
        <div className={styles.field}>
          <label className={styles.label} htmlFor="create-role-name">
            Role name
          </label>
          <Input
            id="create-role-name"
            value={name}
            placeholder="e.g. editor, reviewer, support"
            disabled={submitting}
            onChange={(e) => setName(e.target.value)}
          />
          <span className={styles.hint}>
            Tip: A role named &quot;public&quot; applies automatically to both anonymous
            and signed-in callers.
          </span>
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="create-role-description">
            Description (optional)
          </label>
          <Textarea
            id="create-role-description"
            rows={3}
            value={description}
            placeholder="Describe what members of this role can access"
            disabled={submitting}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        {error ? (
          <Notice type="danger" title="Could not create role">
            <p>{error}</p>
          </Notice>
        ) : null}

        <div className={styles.actions}>
          <Button
            type="button"
            kind="info"
            outlined
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            kind="primary"
            disabled={submitting || name.trim().length === 0}
          >
            {submitting ? 'Creating…' : 'Create role'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
