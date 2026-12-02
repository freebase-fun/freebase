import { DataTable, type DataColumn } from '@ds/components/displays/DataTable';
import { InputBoolean } from '@ds/components/inputs/InputBoolean';
import { Button } from '@ds/components/primitives/Button';
import { Card } from '@ds/components/primitives/Card';
import { Chip } from '@ds/components/primitives/Chip';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Icon } from '@ds/components/primitives/Icon';
import { Input } from '@ds/components/primitives/Input';
import { Notice } from '@ds/components/primitives/Notice';
import { Select, type SelectOption } from '@ds/components/primitives/Select';
import { Text } from '@ds/components/primitives/Text';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import {
  assignPolicyToUser,
  assignRoleToUser,
  deleteUser,
  listApiTokens,
  listPolicies,
  listRoles,
  listUserPolicies,
  listUserRoles,
  removeUserPolicy,
  removeUserRole,
  revokeApiToken,
  updateUser,
} from '../../api/access';
import { queryKeys } from '../../api/query-keys';
import type { SystemApiTokenRecord, SystemUserRecord } from '../../api/types';
import { useAuthStore } from '../../state/auth-store';
import { MintApiTokenModal } from '../inputs/MintApiTokenModal';
import styles from './UsersWorkspaceWidget.module.css';

export interface UsersWorkspaceWidgetProps {
  user: SystemUserRecord | null;
  isLoading: boolean;
  loadError?: string | null;
  onRetryLoad?: () => void;
  onCreateUserClick: () => void;
  onUserDeleted: (deletedUserId: string) => void;
}

function formatDateTime(iso: string | null): string {
  if (!iso) {
    return 'Never';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function UsersWorkspaceWidget({
  user,
  isLoading,
  loadError,
  onRetryLoad,
  onCreateUserClick,
  onUserDeleted,
}: UsersWorkspaceWidgetProps) {
  const queryClient = useQueryClient();
  const signedInUserId = useAuthStore((s) => s.user?.id);

  const [email, setEmail] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [isSuspended, setIsSuspended] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [savingAccount, setSavingAccount] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [accountSaved, setAccountSaved] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const [selectedRoleId, setSelectedRoleId] = useState('');
  const [selectedPolicyId, setSelectedPolicyId] = useState('');
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessError, setAccessError] = useState<string | null>(null);

  const [mintModalOpen, setMintModalOpen] = useState(false);
  const [revokingTokenId, setRevokingTokenId] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);

  const userId = user?.id;

  useEffect(() => {
    if (!user) {
      return;
    }
    setEmail(user.email ?? '');
    setIsAdmin(user.is_admin);
    setIsSuspended(user.status === 'suspended');
    setNewPassword('');
    setAccountError(null);
    setAccountSaved(false);
    setSelectedRoleId('');
    setSelectedPolicyId('');
    setAccessError(null);
    setTokenError(null);
  }, [user]);

  const rolesQuery = useQuery({
    queryKey: queryKeys.roles,
    queryFn: listRoles,
    enabled: Boolean(userId),
  });

  const userRolesQuery = useQuery({
    queryKey: queryKeys.userRoles(userId),
    queryFn: () => listUserRoles(userId),
    enabled: Boolean(userId),
  });

  const policiesQuery = useQuery({
    queryKey: queryKeys.policies,
    queryFn: listPolicies,
    enabled: Boolean(userId),
  });

  const userPoliciesQuery = useQuery({
    queryKey: queryKeys.userPolicies(userId),
    queryFn: () => listUserPolicies(userId),
    enabled: Boolean(userId),
  });

  const tokensQuery = useQuery({
    queryKey: queryKeys.apiTokens(userId),
    queryFn: () => listApiTokens(userId),
    enabled: Boolean(userId),
  });

  const rolesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const role of rolesQuery.data ?? []) {
      map.set(role.id, role.name);
    }
    return map;
  }, [rolesQuery.data]);

  const policiesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const policy of policiesQuery.data ?? []) {
      map.set(policy.id, policy.name);
    }
    return map;
  }, [policiesQuery.data]);

  const assignedRoleIds = useMemo(
    () => new Set((userRolesQuery.data ?? []).map((ur) => ur.role_id)),
    [userRolesQuery.data],
  );

  const availableRoleOptions = useMemo<SelectOption[]>(
    () =>
      (rolesQuery.data ?? [])
        .filter((role) => !assignedRoleIds.has(role.id))
        .map((role) => ({ value: role.id, label: role.name })),
    [rolesQuery.data, assignedRoleIds],
  );

  const grantedPolicyIds = useMemo(
    () => new Set((userPoliciesQuery.data ?? []).map((up) => up.policy_id)),
    [userPoliciesQuery.data],
  );

  const availablePolicyOptions = useMemo<SelectOption[]>(
    () =>
      (policiesQuery.data ?? [])
        .filter((policy) => !grantedPolicyIds.has(policy.id))
        .map((policy) => ({ value: policy.id, label: policy.name })),
    [policiesQuery.data, grantedPolicyIds],
  );

  useEffect(() => {
    if (
      selectedRoleId &&
      !availableRoleOptions.some((opt) => opt.value === selectedRoleId)
    ) {
      setSelectedRoleId(availableRoleOptions[0]?.value ?? '');
    } else if (!selectedRoleId && availableRoleOptions.length > 0) {
      setSelectedRoleId(availableRoleOptions[0]?.value ?? '');
    }
  }, [availableRoleOptions, selectedRoleId]);

  useEffect(() => {
    if (
      selectedPolicyId &&
      !availablePolicyOptions.some((opt) => opt.value === selectedPolicyId)
    ) {
      setSelectedPolicyId(availablePolicyOptions[0]?.value ?? '');
    } else if (!selectedPolicyId && availablePolicyOptions.length > 0) {
      setSelectedPolicyId(availablePolicyOptions[0]?.value ?? '');
    }
  }, [availablePolicyOptions, selectedPolicyId]);

  const accessQueryError =
    rolesQuery.error ??
    policiesQuery.error ??
    userRolesQuery.error ??
    userPoliciesQuery.error;
  const accessQueryErrorMessage = accessQueryError ? accessQueryError.message : null;

  const handleRetryAccessQueries = () => {
    if (rolesQuery.isError) {
      void rolesQuery.refetch();
    }
    if (policiesQuery.isError) {
      void policiesQuery.refetch();
    }
    if (userRolesQuery.isError) {
      void userRolesQuery.refetch();
    }
    if (userPoliciesQuery.isError) {
      void userPoliciesQuery.refetch();
    }
  };

  const tokensQueryErrorMessage = tokensQuery.error ? tokensQuery.error.message : null;

  if (isLoading) {
    return (
      <div className={styles.emptyState}>
        <Text preset="body-sm" color="muted">
          Loading users…
        </Text>
      </div>
    );
  }

  if (loadError && !user) {
    return (
      <div className={styles.emptyState}>
        <div className={styles.errorBox}>
          <Notice type="danger" title="Failed to load users">
            <div className={styles.noticeRow}>
              <p className={styles.noticeText}>{loadError}</p>
              {onRetryLoad ? (
                <Button type="button" kind="primary" small onClick={onRetryLoad}>
                  Retry
                </Button>
              ) : null}
            </div>
          </Notice>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className={styles.emptyState}>
        <Card>
          <div className={styles.emptyBody}>
            <span className={styles.emptyIcon} aria-hidden>
              <Icon name="users" size={20} color="var(--fg-muted)" />
            </span>
            <Text preset="heading-lg">No user selected</Text>
            <Text preset="body-sm" color="muted">
              Choose an account in the sidebar or create a new human user or AI agent.
            </Text>
            <Button kind="primary" onClick={onCreateUserClick}>
              <span className={styles.btnInline}>
                <Icon name="user-plus" size={14} />
                <span>New User</span>
              </span>
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  const isCurrentSessionUser = signedInUserId === user.id;
  const passwordTooShort =
    user.kind === 'human' && newPassword.length > 0 && newPassword.length < 8;

  const handleSaveAccount = async () => {
    if (savingAccount || passwordTooShort) {
      return;
    }
    setSavingAccount(true);
    setAccountError(null);
    setAccountSaved(false);

    try {
      const trimmedEmail = email.trim();
      const updated = await updateUser(user.id, {
        email: trimmedEmail.length > 0 ? trimmedEmail : null,
        is_admin: isCurrentSessionUser ? user.is_admin : isAdmin,
        status: isCurrentSessionUser ? user.status : isSuspended ? 'suspended' : 'active',
        ...(user.kind === 'human' && newPassword.length >= 8
          ? { password: newPassword }
          : {}),
      });
      if (isCurrentSessionUser) {
        useAuthStore.setState((s) =>
          s.user ? { user: { ...s.user, email: updated.email } } : s,
        );
      }
      setNewPassword('');
      setAccountSaved(true);
      await queryClient.invalidateQueries({ queryKey: queryKeys.users() });
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Failed to update user');
    } finally {
      setSavingAccount(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (isCurrentSessionUser) {
      return;
    }
    setAccountError(null);
    try {
      const deletedId = user.id;
      await deleteUser(deletedId);
      await queryClient.invalidateQueries({ queryKey: queryKeys.users() });
      onUserDeleted(deletedId);
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Failed to delete user');
      throw err;
    }
  };

  const handleAssignRole = async () => {
    if (!selectedRoleId || accessBusy) {
      return;
    }
    setAccessBusy(true);
    setAccessError(null);
    try {
      await assignRoleToUser(user.id, selectedRoleId);
      await queryClient.invalidateQueries({ queryKey: queryKeys.userRoles(user.id) });
    } catch (err) {
      setAccessError(err instanceof Error ? err.message : 'Failed to assign role');
    } finally {
      setAccessBusy(false);
    }
  };

  const handleRemoveRole = async (userRoleId: string) => {
    if (accessBusy) {
      return;
    }
    setAccessBusy(true);
    setAccessError(null);
    try {
      await removeUserRole(userRoleId);
      await queryClient.invalidateQueries({ queryKey: queryKeys.userRoles(user.id) });
    } catch (err) {
      setAccessError(err instanceof Error ? err.message : 'Failed to remove role');
    } finally {
      setAccessBusy(false);
    }
  };

  const handleGrantPolicy = async () => {
    if (!selectedPolicyId || accessBusy) {
      return;
    }
    setAccessBusy(true);
    setAccessError(null);
    try {
      await assignPolicyToUser(user.id, selectedPolicyId);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.userPolicies(user.id),
      });
    } catch (err) {
      setAccessError(err instanceof Error ? err.message : 'Failed to grant policy');
    } finally {
      setAccessBusy(false);
    }
  };

  const handleRemovePolicy = async (userPolicyId: string) => {
    if (accessBusy) {
      return;
    }
    setAccessBusy(true);
    setAccessError(null);
    try {
      await removeUserPolicy(userPolicyId);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.userPolicies(user.id),
      });
    } catch (err) {
      setAccessError(err instanceof Error ? err.message : 'Failed to revoke policy');
    } finally {
      setAccessBusy(false);
    }
  };

  const handleRevokeToken = async (tokenId: string) => {
    if (revokingTokenId) {
      return;
    }
    setRevokingTokenId(tokenId);
    setTokenError(null);
    try {
      await revokeApiToken(tokenId);
      await queryClient.invalidateQueries({ queryKey: queryKeys.apiTokens(user.id) });
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : 'Failed to revoke token');
    } finally {
      setRevokingTokenId(null);
    }
  };

  const tokenColumns: DataColumn<SystemApiTokenRecord>[] = [
    {
      key: 'name',
      label: 'Name',
      render: (row) => <Text preset="label-base">{row.name}</Text>,
    },
    {
      key: 'token_prefix',
      label: 'Prefix',
      render: (row) => <code className={styles.tokenPrefix}>{row.token_prefix}…</code>,
    },
    {
      key: 'last_used_at',
      label: 'Last used',
      render: (row) => (
        <Text preset="body-sm" color="muted">
          {formatDateTime(row.last_used_at)}
        </Text>
      ),
    },
    {
      key: 'expires_at',
      label: 'Expires',
      render: (row) => {
        if (!row.expires_at) {
          return (
            <Text preset="body-sm" color="muted">
              Never
            </Text>
          );
        }
        const expired = new Date(row.expires_at).getTime() <= Date.now();
        return expired ? (
          <Chip label="Expired" tone="danger" small outlined />
        ) : (
          <Text preset="body-sm" color="muted">
            {formatDateTime(row.expires_at)}
          </Text>
        );
      },
    },
    {
      key: 'actions',
      label: '',
      width: '110px',
      render: (row) => (
        <div className={styles.rowEnd}>
          <Button
            type="button"
            kind="danger"
            outlined
            small
            disabled={revokingTokenId === row.id}
            onClick={() => void handleRevokeToken(row.id)}
          >
            {revokingTokenId === row.id ? 'Revoking…' : 'Revoke'}
          </Button>
        </div>
      ),
    },
  ];

  const userDisplayLabel = user.email ?? user.id.slice(0, 8);
  const tokens = tokensQuery.data ?? [];
  const userRoles = userRolesQuery.data ?? [];
  const userPolicies = userPoliciesQuery.data ?? [];

  return (
    <div className={styles.workspace}>
      {loadError ? (
        <Notice type="danger" title="Failed to refresh users">
          <div className={styles.noticeRow}>
            <p className={styles.noticeText}>{loadError}</p>
            {onRetryLoad ? (
              <Button type="button" kind="primary" small onClick={onRetryLoad}>
                Retry
              </Button>
            ) : null}
          </div>
        </Notice>
      ) : null}

      {/* 1. Account Card */}
      <Card>
        <div className={styles.cardInner}>
          <div className={styles.cardHeader}>
            <div className={styles.titleStack}>
              <Text preset="heading-xl">{user.email ?? 'Unnamed account'}</Text>
              <span className={styles.monoMeta}>ID: {user.id}</span>
            </div>
            <div className={styles.chipsRow}>
              <Chip
                label={user.kind === 'ai' ? 'AI Agent · MCP' : 'Human'}
                tone={user.kind === 'ai' ? 'info' : 'neutral'}
                small
                outlined={user.kind === 'human'}
              />
              {user.is_admin ? <Chip label="Admin" tone="primary" small /> : null}
              <Chip
                label={user.status === 'suspended' ? 'Suspended' : 'Active'}
                tone={user.status === 'suspended' ? 'danger' : 'success'}
                small
              />
              {isCurrentSessionUser ? (
                <Chip label="Current session" tone="neutral" small outlined />
              ) : null}
            </div>
          </div>

          <div className={styles.formGrid}>
            <div className={styles.field}>
              <label className={styles.label} htmlFor="edit-user-email">
                Email
              </label>
              <Input
                id="edit-user-email"
                type="email"
                value={email}
                placeholder="user@acme.dev"
                disabled={savingAccount}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setAccountSaved(false);
                }}
              />
            </div>

            {user.kind === 'human' ? (
              <div className={styles.field}>
                <label className={styles.label} htmlFor="edit-user-password">
                  Set new password
                </label>
                <Input
                  id="edit-user-password"
                  type="password"
                  value={newPassword}
                  placeholder="Leave blank to keep current (8+ chars)"
                  disabled={savingAccount}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    setAccountSaved(false);
                  }}
                />
                {passwordTooShort ? (
                  <span className={styles.errorText}>
                    Password must be at least 8 characters.
                  </span>
                ) : (
                  <span className={styles.hint}>
                    Updating password revokes existing browser refresh sessions.
                  </span>
                )}
              </div>
            ) : null}
          </div>

          <div className={styles.togglesStack}>
            <InputBoolean
              checked={isAdmin}
              disabled={savingAccount || isCurrentSessionUser}
              label="Administrator (full schema & system table access)"
              onChange={(checked) => {
                setIsAdmin(checked);
                setAccountSaved(false);
              }}
            />
            <InputBoolean
              checked={isSuspended}
              disabled={savingAccount || isCurrentSessionUser}
              label="Suspended (instant cutoff on HTTP requests & live WebSocket connections)"
              onChange={(checked) => {
                setIsSuspended(checked);
                setAccountSaved(false);
              }}
            />
            {isCurrentSessionUser ? (
              <span className={styles.hint}>
                You cannot demote or suspend your own active session.
              </span>
            ) : null}
          </div>

          {accountError ? (
            <Notice type="danger" title="Update failed">
              <p>{accountError}</p>
            </Notice>
          ) : null}

          <div className={styles.accountFooter}>
            <div className={styles.footerSide}>
              <Button
                type="button"
                kind="danger"
                outlined
                disabled={isCurrentSessionUser || savingAccount}
                title={
                  isCurrentSessionUser
                    ? 'Cannot delete your own active admin session'
                    : undefined
                }
                onClick={() => setDeleteDialogOpen(true)}
              >
                Delete user
              </Button>
              {isCurrentSessionUser ? (
                <span className={styles.hint}>
                  Active admin session cannot delete itself.
                </span>
              ) : null}
            </div>

            <div className={styles.footerSide}>
              {accountSaved ? (
                <span className={styles.successText}>Changes saved</span>
              ) : null}
              <Button
                type="button"
                kind="primary"
                disabled={savingAccount || passwordTooShort}
                onClick={() => void handleSaveAccount()}
              >
                {savingAccount ? 'Saving…' : 'Save changes'}
              </Button>
            </div>
          </div>
        </div>
      </Card>

      {/* 2. Roles & Direct Policies Card */}
      <Card>
        <div className={styles.cardInner}>
          <div className={styles.titleStack}>
            <Text preset="heading-lg">Roles &amp; Direct Policies</Text>
            <Text preset="body-sm" color="muted">
              Effective permissions are the allow-only union of assigned roles and direct
              policy grants.
            </Text>
          </div>

          {accessQueryErrorMessage ? (
            <Notice type="danger" title="Failed to load roles and policies">
              <div className={styles.noticeRow}>
                <p className={styles.noticeText}>{accessQueryErrorMessage}</p>
                <Button
                  type="button"
                  kind="primary"
                  small
                  onClick={handleRetryAccessQueries}
                >
                  Retry
                </Button>
              </div>
            </Notice>
          ) : null}

          {accessError ? (
            <Notice type="danger" title="Access update error">
              <p>{accessError}</p>
            </Notice>
          ) : null}

          {!accessQueryErrorMessage ? (
            <>
              <div className={styles.grantSection}>
                <span className={styles.label}>Assigned Roles</span>
                <div className={styles.chipsRow}>
                  {userRoles.length === 0 ? (
                    <Text preset="body-sm" color="muted">
                      No roles assigned.
                    </Text>
                  ) : (
                    userRoles.map((ur) => (
                      <Chip
                        key={ur.id}
                        label={rolesById.get(ur.role_id) ?? ur.role_id.slice(0, 8)}
                        tone="primary"
                        outlined
                        onClose={() => void handleRemoveRole(ur.id)}
                      />
                    ))
                  )}
                </div>
                <div className={styles.grantControls}>
                  <div className={styles.selectBox}>
                    <Select
                      value={selectedRoleId}
                      options={availableRoleOptions}
                      placeholder={
                        availableRoleOptions.length === 0
                          ? 'All roles assigned'
                          : 'Select role…'
                      }
                      small
                      ariaLabel="Select role to assign"
                      onChange={setSelectedRoleId}
                    />
                  </div>
                  <Button
                    type="button"
                    kind="primary"
                    outlined
                    small
                    disabled={
                      accessBusy ||
                      availableRoleOptions.length === 0 ||
                      selectedRoleId.length === 0
                    }
                    onClick={() => void handleAssignRole()}
                  >
                    Assign role
                  </Button>
                </div>
              </div>

              <div className={styles.divider} />

              <div className={styles.grantSection}>
                <span className={styles.label}>Direct Policy Grants</span>
                <div className={styles.chipsRow}>
                  {userPolicies.length === 0 ? (
                    <Text preset="body-sm" color="muted">
                      No direct policies granted.
                    </Text>
                  ) : (
                    userPolicies.map((up) => (
                      <Chip
                        key={up.id}
                        label={policiesById.get(up.policy_id) ?? up.policy_id.slice(0, 8)}
                        tone="info"
                        outlined
                        onClose={() => void handleRemovePolicy(up.id)}
                      />
                    ))
                  )}
                </div>
                <div className={styles.grantControls}>
                  <div className={styles.selectBox}>
                    <Select
                      value={selectedPolicyId}
                      options={availablePolicyOptions}
                      placeholder={
                        availablePolicyOptions.length === 0
                          ? 'All policies granted'
                          : 'Select policy…'
                      }
                      small
                      ariaLabel="Select policy to grant"
                      onChange={setSelectedPolicyId}
                    />
                  </div>
                  <Button
                    type="button"
                    kind="primary"
                    outlined
                    small
                    disabled={
                      accessBusy ||
                      availablePolicyOptions.length === 0 ||
                      selectedPolicyId.length === 0
                    }
                    onClick={() => void handleGrantPolicy()}
                  >
                    Grant policy
                  </Button>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </Card>

      {/* 3. API Tokens Card */}
      <Card>
        <div className={styles.cardInner}>
          <div className={styles.cardHeader}>
            <div className={styles.titleStack}>
              <Text preset="heading-lg">API Tokens</Text>
              <Text preset="body-sm" color="muted">
                Revocable <code>baas_...</code> tokens for MCP clients and scripts.
              </Text>
            </div>
            <Button
              type="button"
              kind="primary"
              small
              onClick={() => setMintModalOpen(true)}
            >
              + Mint Token
            </Button>
          </div>

          {tokensQueryErrorMessage ? (
            <Notice type="danger" title="Failed to load API tokens">
              <div className={styles.noticeRow}>
                <p className={styles.noticeText}>{tokensQueryErrorMessage}</p>
                <Button
                  type="button"
                  kind="primary"
                  small
                  onClick={() => void tokensQuery.refetch()}
                >
                  Retry
                </Button>
              </div>
            </Notice>
          ) : null}

          {tokenError ? (
            <Notice type="danger" title="Token error">
              <p>{tokenError}</p>
            </Notice>
          ) : null}

          {!tokensQueryErrorMessage ? (
            tokens.length === 0 ? (
              <div className={styles.emptyTokens}>
                <Text preset="body-sm" color="muted">
                  No API tokens minted for {userDisplayLabel}.
                </Text>
              </div>
            ) : (
              <DataTable columns={tokenColumns} rows={tokens} rowKey={(row) => row.id} />
            )
          ) : null}
        </div>
      </Card>

      <MintApiTokenModal
        open={mintModalOpen}
        onOpenChange={setMintModalOpen}
        userId={user.id}
        userLabel={userDisplayLabel}
      />

      <ConfirmDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        variant="destructive"
        title="Delete user?"
        description={`Permanently delete ${userDisplayLabel}? Active sessions and API tokens for this account will be removed immediately.`}
        confirmLabel="Delete user"
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
