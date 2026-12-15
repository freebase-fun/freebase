import { InputBoolean } from '@ds/components/inputs/InputBoolean';
import { Button } from '@ds/components/primitives/Button';
import { Dialog } from '@ds/components/primitives/Dialog';
import { Input } from '@ds/components/primitives/Input';
import { Notice } from '@ds/components/primitives/Notice';
import { Select, type SelectOption } from '@ds/components/primitives/Select';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type SyntheticEvent } from 'react';
import { assignRoleToUser, createUser, listRoles } from '../../api/access';
import { queryKeys } from '../../api/query-keys';
import type { SystemUserRecord } from '../../api/types';
import styles from './CreateUserModal.module.css';

export interface CreateUserModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (user: SystemUserRecord) => void;
}

const NO_ROLE_VALUE = '__none__';

const KIND_OPTIONS: SelectOption[] = [
  { value: 'human', label: 'Human user' },
  { value: 'ai', label: 'AI Agent (MCP / API token)' },
];

export function CreateUserModal({ open, onOpenChange, onCreated }: CreateUserModalProps) {
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<'human' | 'ai'>('human');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [roleId, setRoleId] = useState<string>(NO_ROLE_VALUE);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rolesQuery = useQuery({
    queryKey: queryKeys.roles,
    queryFn: listRoles,
    enabled: open,
  });

  useEffect(() => {
    if (open) {
      setKind('human');
      setEmail('');
      setPassword('');
      setIsAdmin(false);
      setRoleId(NO_ROLE_VALUE);
      setSubmitting(false);
      setError(null);
    }
  }, [open]);

  const roleOptions = useMemo<SelectOption[]>(() => {
    const roles = rolesQuery.data ?? [];
    return [
      { value: NO_ROLE_VALUE, label: 'No initial role' },
      ...roles.map((r) => ({ value: r.id, label: r.name })),
    ];
  }, [rolesQuery.data]);

  const passwordTooShort = kind === 'human' && password.length > 0 && password.length < 8;

  const handleSubmit = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting || passwordTooShort) {
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const trimmedEmail = email.trim();
      const created = await createUser({
        kind,
        email: trimmedEmail.length > 0 ? trimmedEmail : null,
        ...(kind === 'human' && password.length >= 8 ? { password } : {}),
        is_admin: isAdmin,
        status: 'active',
      });

      if (roleId !== NO_ROLE_VALUE) {
        await assignRoleToUser(created.id, roleId);
        await queryClient.invalidateQueries({
          queryKey: queryKeys.userRoles(created.id),
        });
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.users() }),
        queryClient.invalidateQueries({ queryKey: ['table-rows', '/system/users'] }),
      ]);
      onCreated(created);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create user');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={submitting ? undefined : onOpenChange}
      title="New user or AI agent"
      maxWidth="460px"
      portal
    >
      <form className={`fb-base ${styles.form}`} onSubmit={(e) => void handleSubmit(e)}>
        <div className={styles.field}>
          <span className={styles.label}>Account kind</span>
          <Select
            value={kind}
            options={KIND_OPTIONS}
            ariaLabel="Account kind"
            onChange={(next) => setKind(next === 'ai' ? 'ai' : 'human')}
          />
          <span className={styles.hint}>
            {kind === 'ai'
              ? 'AI agents authenticate via revocable freebase_... API tokens on REST and /system/mcp.'
              : 'Human users can sign in with password, magic link, or OAuth.'}
          </span>
        </div>

        <div className={styles.field}>
          <label className={styles.label} htmlFor="create-user-email">
            Email
          </label>
          <Input
            id="create-user-email"
            type="email"
            value={email}
            placeholder={
              kind === 'ai' ? 'triage-bot@acme.dev (optional)' : 'ada@acme.dev'
            }
            disabled={submitting}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>

        {kind === 'human' ? (
          <div className={styles.field}>
            <label className={styles.label} htmlFor="create-user-password">
              Password (optional)
            </label>
            <Input
              id="create-user-password"
              type="password"
              value={password}
              placeholder="8+ characters (leave blank for magic link / OAuth)"
              disabled={submitting}
              onChange={(e) => setPassword(e.target.value)}
            />
            {passwordTooShort ? (
              <span className={styles.errorText}>
                Password must be at least 8 characters.
              </span>
            ) : (
              <span className={styles.hint}>
                Hashed server-side. Leave blank for passwordless sign-in.
              </span>
            )}
          </div>
        ) : null}

        <div className={styles.field}>
          <span className={styles.label}>Initial role (optional)</span>
          <Select
            value={roleId}
            options={roleOptions}
            ariaLabel="Initial role"
            onChange={setRoleId}
          />
        </div>

        <div className={styles.toggleWrap}>
          <InputBoolean
            checked={isAdmin}
            disabled={submitting}
            label="Administrator (full schema & system access)"
            onChange={setIsAdmin}
          />
        </div>

        {error ? (
          <Notice type="danger" title="Could not create user">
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
          <Button type="submit" kind="primary" disabled={submitting || passwordTooShort}>
            {submitting ? 'Creating…' : 'Create user'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
