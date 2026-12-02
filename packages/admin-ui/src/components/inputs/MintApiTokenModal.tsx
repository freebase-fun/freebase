import { Button } from '@ds/components/primitives/Button';
import { Dialog } from '@ds/components/primitives/Dialog';
import { Icon } from '@ds/components/primitives/Icon';
import { Input } from '@ds/components/primitives/Input';
import { Notice } from '@ds/components/primitives/Notice';
import { Select, type SelectOption } from '@ds/components/primitives/Select';
import { Text } from '@ds/components/primitives/Text';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type SyntheticEvent } from 'react';
import { mintApiToken } from '../../api/access';
import { queryKeys } from '../../api/query-keys';
import type { MintApiTokenResponse } from '../../api/types';
import styles from './MintApiTokenModal.module.css';

export interface MintApiTokenModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId: string;
  userLabel: string;
}

const EXPIRY_OPTIONS: SelectOption[] = [
  { value: 'never', label: 'Never expires' },
  { value: '86400', label: '24 hours' },
  { value: '604800', label: '7 days' },
  { value: '2592000', label: '30 days' },
  { value: '7776000', label: '90 days' },
  { value: '31536000', label: '1 year' },
];

export function MintApiTokenModal({
  open,
  onOpenChange,
  userId,
  userLabel,
}: MintApiTokenModalProps) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [expiry, setExpiry] = useState('never');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [minted, setMinted] = useState<MintApiTokenResponse | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (open) {
      setName('');
      setExpiry('never');
      setSubmitting(false);
      setError(null);
      setMinted(null);
      setCopied(false);
    }
  }, [open]);

  const handleMint = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || submitting) {
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const expiresInSeconds =
        expiry === 'never' ? undefined : Number.parseInt(expiry, 10);
      const response = await mintApiToken({
        user_id: userId,
        name: trimmedName,
        ...(expiresInSeconds !== undefined && Number.isFinite(expiresInSeconds)
          ? { expires_in_seconds: expiresInSeconds }
          : {}),
      });
      setMinted(response);
      await queryClient.invalidateQueries({ queryKey: queryKeys.apiTokens(userId) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to mint API token');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async () => {
    if (!minted) {
      return;
    }
    try {
      await navigator.clipboard.writeText(minted.token);
      setCopied(true);
    } catch {
      setError('Clipboard access was denied. Select and copy the token manually.');
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={submitting ? undefined : onOpenChange}
      title={minted ? 'API token minted' : 'Mint API token'}
      maxWidth="500px"
      portal
    >
      {minted ? (
        <div className={`ft-base ${styles.tokenSection}`}>
          <Notice type="warning" title="Copy this token now — it is only shown once">
            <p>
              Only the SHA-256 hash is stored in Postgres. You will not be able to view
              this secret again after closing this dialog.
            </p>
          </Notice>

          <div className={styles.tokenBox}>
            <code className={styles.tokenValue}>{minted.token}</code>
            <div className={styles.copyRow}>
              <Text preset="caption" color="muted">
                Token name: {minted.api_token.name}
              </Text>
              <Button
                type="button"
                kind={copied ? 'success' : 'primary'}
                small
                onClick={() => void handleCopy()}
              >
                <span className={styles.buttonContent}>
                  <Icon name={copied ? 'check' : 'copy'} size={14} />
                  <span>{copied ? 'Copied!' : 'Copy token'}</span>
                </span>
              </Button>
            </div>
          </div>

          {error ? (
            <Notice type="danger" title="Copy error">
              <p>{error}</p>
            </Notice>
          ) : null}

          <div className={styles.actions}>
            <Button type="button" kind="primary" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          </div>
        </div>
      ) : (
        <form className={`ft-base ${styles.form}`} onSubmit={(e) => void handleMint(e)}>
          <Text preset="body-sm" color="muted">
            Mint a revocable <code>baas_...</code> Bearer token for{' '}
            <strong>{userLabel}</strong>. The token inherits this account&apos;s roles and
            policies on REST, WebSockets, and <code>/system/mcp</code>.
          </Text>

          <div className={styles.field}>
            <label className={styles.label} htmlFor="mint-token-name">
              Token name
            </label>
            <Input
              id="mint-token-name"
              value={name}
              placeholder="e.g. Claude Desktop MCP or CI worker"
              disabled={submitting}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className={styles.field}>
            <span className={styles.label}>Expiration</span>
            <Select
              value={expiry}
              options={EXPIRY_OPTIONS}
              ariaLabel="Token expiration"
              onChange={setExpiry}
            />
            <span className={styles.hint}>
              Tokens can be revoked immediately at any time.
            </span>
          </div>

          {error ? (
            <Notice type="danger" title="Could not mint token">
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
              {submitting ? 'Minting…' : 'Mint token'}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
