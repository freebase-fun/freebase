import {
  InputSelectMultipleDropdown,
  type DropdownOption,
} from '@ds/components/inputs/InputSelectMultipleDropdown';
import {
  ViewModeToggle,
  type ViewModeOption,
} from '@ds/components/inputs/ViewModeToggle';
import { Button } from '@ds/components/primitives/Button';
import { Card } from '@ds/components/primitives/Card';
import { Chip } from '@ds/components/primitives/Chip';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Notice } from '@ds/components/primitives/Notice';
import { Reveal } from '@ds/components/primitives/Reveal';
import { Text } from '@ds/components/primitives/Text';
import { ModuleWorkspace } from '@ds/components/widgets/ModuleWorkspace';
import {
  RecordFormWidget,
  type RecordFieldDef,
} from '@ds/components/widgets/RecordFormWidget';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  assignPolicyToUser,
  assignRoleToUser,
  deleteUser,
  listApiTokens,
  listPolicies,
  listRoles,
  listUserPolicies,
  listUserRoles,
  mintApiToken,
  removeUserPolicy,
  removeUserRole,
  revokeApiToken,
  updateUser,
} from '../../api/access';
import { FREEBASE_BASE_URL } from '../../api/client';
import { queryKeys } from '../../api/query-keys';
import type { SystemUserRecord } from '../../api/types';
import { useAuthStore } from '../../state/auth-store';
import styles from './UsersWorkspaceWidget.module.css';

type UserSaveStatus = 'saved' | 'dirty' | 'saving' | 'error';

const EDIT_MODE_OPTIONS: readonly ViewModeOption<'edit' | 'locked'>[] = [
  { value: 'edit', label: 'Edit mode', icon: 'pencil' },
  { value: 'locked', label: 'Locked (read-only)', icon: 'lock' },
];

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

function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const setB = new Set(b);
  return a.every((id) => setB.has(id));
}

function useRetainedMessage(message: string | null | undefined): string {
  const [retained, setRetained] = useState(message ?? '');

  useEffect(() => {
    if (message) {
      setRetained(message);
    }
  }, [message]);

  return message ?? retained;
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

  const [isEditing, setIsEditing] = useState(true);
  const [email, setEmail] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [isSuspended, setIsSuspended] = useState(false);
  const [newPassword, setNewPassword] = useState('');

  const [draftRoleIdsOverride, setDraftRoleIdsOverride] = useState<string[] | null>(null);
  const [draftPolicyIdsOverride, setDraftPolicyIdsOverride] = useState<string[] | null>(
    null,
  );

  const [isSaving, setIsSaving] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const [tokenBusy, setTokenBusy] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [freshTokenSecret, setFreshTokenSecret] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedMcpConfig, setCopiedMcpConfig] = useState(false);

  const userId = user?.id;
  const serverEmail = user?.email ?? '';
  const serverIsAdmin = user?.is_admin ?? false;
  const serverIsSuspended = user?.status === 'suspended';

  const lastUserIdRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!userId) {
      lastUserIdRef.current = undefined;
      return;
    }
    if (lastUserIdRef.current !== userId) {
      lastUserIdRef.current = userId;
      setEmail(serverEmail);
      setIsAdmin(serverIsAdmin);
      setIsSuspended(serverIsSuspended);
      setNewPassword('');
      setIsEditing(true);
      setDraftRoleIdsOverride(null);
      setDraftPolicyIdsOverride(null);
      setAccountError(null);
      setAccessError(null);
      setTokenError(null);
      setFreshTokenSecret(null);
      setCopiedToken(false);
      setCopiedMcpConfig(false);
    }
  }, [userId, serverEmail, serverIsAdmin, serverIsSuspended]);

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

  const serverRoleIds = useMemo(
    () => (userRolesQuery.data ?? []).map((ur) => ur.role_id),
    [userRolesQuery.data],
  );

  const serverPolicyIds = useMemo(
    () => (userPoliciesQuery.data ?? []).map((up) => up.policy_id),
    [userPoliciesQuery.data],
  );

  const draftRoleIds = draftRoleIdsOverride ?? serverRoleIds;
  const draftPolicyIds = draftPolicyIdsOverride ?? serverPolicyIds;

  const roleOptions = useMemo<DropdownOption[]>(
    () =>
      (rolesQuery.data ?? []).map((role) => ({
        value: role.id,
        label: role.name,
      })),
    [rolesQuery.data],
  );

  const policyOptions = useMemo<DropdownOption[]>(
    () =>
      (policiesQuery.data ?? []).map((policy) => ({
        value: policy.id,
        label: policy.name,
      })),
    [policiesQuery.data],
  );

  const accessQueryError =
    rolesQuery.error ??
    policiesQuery.error ??
    userRolesQuery.error ??
    userPoliciesQuery.error;
  const accessQueryErrorMessage = accessQueryError ? accessQueryError.message : null;
  const tokensQueryErrorMessage = tokensQuery.error ? tokensQuery.error.message : null;

  const retainedLoadError = useRetainedMessage(loadError);
  const retainedAccountError = useRetainedMessage(accountError);
  const retainedAccessQueryError = useRetainedMessage(accessQueryErrorMessage);
  const retainedAccessError = useRetainedMessage(accessError);
  const retainedTokensQueryError = useRetainedMessage(tokensQueryErrorMessage);
  const retainedTokenError = useRetainedMessage(tokenError);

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

  if (isLoading) {
    return (
      <ModuleWorkspace
        icon={<Icon name="users" size={16} />}
        title="Users"
        layout="padded"
      >
        <div className={styles.emptyState}>
          <Text preset="body-sm" color="muted">
            Loading users…
          </Text>
        </div>
      </ModuleWorkspace>
    );
  }

  if (loadError && !user) {
    return (
      <ModuleWorkspace
        icon={<Icon name="users" size={16} />}
        title="Users"
        layout="padded"
        notices={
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
        }
      >
        <div className={styles.emptyState}>
          <Text preset="body-sm" color="muted">
            Unable to display user details until the user list loads.
          </Text>
        </div>
      </ModuleWorkspace>
    );
  }

  if (!user) {
    return (
      <ModuleWorkspace
        icon={<Icon name="users" size={16} />}
        title="Users"
        layout="padded"
        actions={
          <Button kind="primary" small onClick={onCreateUserClick}>
            <span className={styles.btnInline}>
              <Icon name="user-plus" size={14} />
              <span>New User</span>
            </span>
          </Button>
        }
      >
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
      </ModuleWorkspace>
    );
  }

  const isCurrentSessionUser = signedInUserId === user.id;
  const passwordTooShort =
    user.kind === 'human' && newPassword.length > 0 && newPassword.length < 8;

  const trimmedEmail = email.trim();
  const normalizedDraftEmail = trimmedEmail.length > 0 ? trimmedEmail : null;
  const normalizedServerEmail = user.email ?? null;

  const emailChanged = normalizedDraftEmail !== normalizedServerEmail;
  const adminChanged = !isCurrentSessionUser && isAdmin !== user.is_admin;
  const suspendedChanged =
    !isCurrentSessionUser && isSuspended !== (user.status === 'suspended');
  const passwordEntered = user.kind === 'human' && newPassword.length > 0;

  const accountDirty =
    emailChanged || adminChanged || suspendedChanged || passwordEntered;
  const rolesDirty =
    userRolesQuery.data !== undefined && !sameIdSet(draftRoleIds, serverRoleIds);
  const policiesDirty =
    userPoliciesQuery.data !== undefined && !sameIdSet(draftPolicyIds, serverPolicyIds);

  const isDirty = accountDirty || rolesDirty || policiesDirty;
  const fieldsLocked = !isEditing || isSaving;

  const saveStatus: UserSaveStatus = isSaving
    ? 'saving'
    : accountError || accessError
      ? 'error'
      : isDirty
        ? 'dirty'
        : 'saved';

  const statusLabel =
    saveStatus === 'saving'
      ? 'Saving…'
      : saveStatus === 'error'
        ? 'Save failed'
        : saveStatus === 'dirty'
          ? 'Unsaved changes'
          : 'Saved';

  const handleDiscard = () => {
    if (isSaving) {
      return;
    }
    setEmail(user.email ?? '');
    setNewPassword('');
    setIsAdmin(user.is_admin);
    setIsSuspended(user.status === 'suspended');
    setDraftRoleIdsOverride(null);
    setDraftPolicyIdsOverride(null);
    setAccountError(null);
    setAccessError(null);
  };

  const handleSave = async () => {
    if (!isDirty || isSaving || passwordTooShort) {
      return;
    }
    setIsSaving(true);
    setAccountError(null);
    setAccessError(null);

    let stage: 'account' | 'access' = 'account';
    try {
      if (accountDirty) {
        const updated = await updateUser(user.id, {
          email: normalizedDraftEmail,
          is_admin: isCurrentSessionUser ? user.is_admin : isAdmin,
          status: isCurrentSessionUser
            ? user.status
            : isSuspended
              ? 'suspended'
              : 'active',
          ...(user.kind === 'human' && newPassword.length >= 8
            ? { password: newPassword }
            : {}),
        });
        if (isCurrentSessionUser) {
          useAuthStore.setState((s) =>
            s.user ? { user: { ...s.user, email: updated.email } } : s,
          );
        }
        setEmail(updated.email ?? '');
        setIsAdmin(updated.is_admin);
        setIsSuspended(updated.status === 'suspended');
        setNewPassword('');
      }

      stage = 'access';
      if (rolesDirty) {
        const currentUserRoles = userRolesQuery.data;
        const currentRoleSet = new Set(currentUserRoles.map((ur) => ur.role_id));
        const nextRoleSet = new Set(draftRoleIds);

        const rolesToAdd = draftRoleIds.filter((roleId) => !currentRoleSet.has(roleId));
        const userRolesToRemove = currentUserRoles.filter(
          (ur) => !nextRoleSet.has(ur.role_id),
        );

        await Promise.all([
          ...rolesToAdd.map((roleId) => assignRoleToUser(user.id, roleId)),
          ...userRolesToRemove.map((ur) => removeUserRole(ur.id)),
        ]);
      }

      if (policiesDirty) {
        const currentUserPolicies = userPoliciesQuery.data;
        const currentPolicySet = new Set(currentUserPolicies.map((up) => up.policy_id));
        const nextPolicySet = new Set(draftPolicyIds);

        const policiesToAdd = draftPolicyIds.filter(
          (policyId) => !currentPolicySet.has(policyId),
        );
        const userPoliciesToRemove = currentUserPolicies.filter(
          (up) => !nextPolicySet.has(up.policy_id),
        );

        await Promise.all([
          ...policiesToAdd.map((policyId) => assignPolicyToUser(user.id, policyId)),
          ...userPoliciesToRemove.map((up) => removeUserPolicy(up.id)),
        ]);
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.users() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.userRoles(user.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.userPolicies(user.id) }),
      ]);

      setDraftRoleIdsOverride(null);
      setDraftPolicyIdsOverride(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to save changes';
      if (stage === 'account') {
        setAccountError(message);
      } else {
        setAccessError(message);
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.users() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.userRoles(user.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.userPolicies(user.id) });
    } finally {
      setIsSaving(false);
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

  const handleSelectRole = (roleId: string) => {
    if (fieldsLocked) {
      return;
    }
    setAccessError(null);
    setDraftRoleIdsOverride((prev) => {
      const base = prev ?? serverRoleIds;
      return base.includes(roleId) ? base : [...base, roleId];
    });
  };

  const handleRemoveRole = (roleId: string) => {
    if (fieldsLocked) {
      return;
    }
    setAccessError(null);
    setDraftRoleIdsOverride((prev) =>
      (prev ?? serverRoleIds).filter((id) => id !== roleId),
    );
  };

  const handleSelectPolicy = (policyId: string) => {
    if (fieldsLocked) {
      return;
    }
    setAccessError(null);
    setDraftPolicyIdsOverride((prev) => {
      const base = prev ?? serverPolicyIds;
      return base.includes(policyId) ? base : [...base, policyId];
    });
  };

  const handleRemovePolicy = (policyId: string) => {
    if (fieldsLocked) {
      return;
    }
    setAccessError(null);
    setDraftPolicyIdsOverride((prev) =>
      (prev ?? serverPolicyIds).filter((id) => id !== policyId),
    );
  };

  const tokens = tokensQuery.data ?? [];
  const latestToken = tokens.at(0);
  const hasActiveToken = tokens.length > 0 || freshTokenSecret !== null;

  const handleGenerateToken = async () => {
    if (tokenBusy) {
      return;
    }
    setTokenBusy(true);
    setTokenError(null);
    setCopiedToken(false);
    setCopiedMcpConfig(false);

    try {
      if (tokens.length > 0) {
        await Promise.all(tokens.map((t) => revokeApiToken(t.id)));
      }
      const minted = await mintApiToken({
        user_id: user.id,
        name: user.email ? `${user.email} token` : 'API token',
      });
      setFreshTokenSecret(minted.token);
      await queryClient.invalidateQueries({ queryKey: queryKeys.apiTokens(user.id) });
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : 'Failed to generate API token');
      void queryClient.invalidateQueries({ queryKey: queryKeys.apiTokens(user.id) });
    } finally {
      setTokenBusy(false);
    }
  };

  const handleClearTokens = async () => {
    if (tokenBusy) {
      return;
    }
    setTokenBusy(true);
    setTokenError(null);
    setCopiedToken(false);
    setCopiedMcpConfig(false);

    try {
      if (tokens.length > 0) {
        await Promise.all(tokens.map((t) => revokeApiToken(t.id)));
      }
      setFreshTokenSecret(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.apiTokens(user.id) });
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : 'Failed to revoke API token');
    } finally {
      setTokenBusy(false);
    }
  };

  const handleCopyToken = async () => {
    if (!freshTokenSecret) {
      return;
    }
    try {
      await navigator.clipboard.writeText(freshTokenSecret);
      setCopiedToken(true);
    } catch {
      setTokenError('Clipboard access was denied. Select and copy the token manually.');
    }
  };

  const mcpEndpointUrl = `${
    FREEBASE_BASE_URL ||
    (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000')
  }/system/mcp`;

  const mcpConfigJson = JSON.stringify(
    {
      mcpServers: {
        freebase: {
          url: mcpEndpointUrl,
          headers: {
            Authorization: `Bearer ${freshTokenSecret ?? '<YOUR_FREEBASE_TOKEN>'}`,
          },
        },
      },
    },
    null,
    2,
  );

  const handleCopyMcpConfig = async () => {
    try {
      await navigator.clipboard.writeText(mcpConfigJson);
      setCopiedMcpConfig(true);
    } catch {
      setTokenError(
        'Clipboard access was denied. Select and copy the MCP config manually.',
      );
    }
  };

  const userDisplayLabel = user.email ?? user.id.slice(0, 8);
  const hasNotices = Boolean(
    loadError || accountError || accessQueryErrorMessage || accessError,
  );

  const headerBadges = (
    <>
      <code className={styles.userId} title={user.id}>
        {user.id.slice(0, 8)}
      </code>
      <Chip
        label={user.kind === 'ai' ? 'AI Agent · MCP' : 'Human'}
        tone="neutral"
        small
        outlined={user.kind === 'human'}
      />
      {isAdmin ? <Chip label="Admin" tone="neutral" small active /> : null}
      <Chip
        label={isSuspended ? 'Suspended' : 'Active'}
        tone="neutral"
        small
        active={isSuspended}
        outlined={!isSuspended}
      />
      {isCurrentSessionUser ? (
        <Chip label="Current session" tone="neutral" small outlined />
      ) : null}
    </>
  );

  const headerActions = (
    <>
      <span className={styles.saveIndicator} data-status={saveStatus} aria-live="polite">
        {statusLabel}
      </span>

      <div className={isSaving ? styles.toggleDisabled : undefined}>
        <ViewModeToggle
          options={EDIT_MODE_OPTIONS}
          value={isEditing ? 'edit' : 'locked'}
          ariaLabel="Edit mode"
          onChange={(mode) => {
            if (!isSaving) {
              setIsEditing(mode === 'edit');
            }
          }}
        />
      </div>

      <span className={styles.actionDivider} aria-hidden />

      {isDirty ? (
        <Button
          type="button"
          kind="info"
          outlined
          small
          disabled={isSaving}
          onClick={handleDiscard}
        >
          <span className={styles.btnInline}>
            <Icon name="undo-2" size={13} />
            <span>Discard</span>
          </span>
        </Button>
      ) : null}

      <span
        title={
          isCurrentSessionUser
            ? 'Cannot delete your own active admin session'
            : 'Delete user'
        }
      >
        <IconButton
          icon="trash-2"
          size="sm"
          variant="ghost"
          disabled={isCurrentSessionUser || isSaving}
          label={
            isCurrentSessionUser
              ? 'Cannot delete your own active admin session'
              : 'Delete user'
          }
          onClick={() => setDeleteDialogOpen(true)}
        />
      </span>

      <Button
        type="button"
        kind="primary"
        small
        disabled={!isDirty || isSaving || passwordTooShort}
        onClick={() => void handleSave()}
      >
        <span className={styles.btnInline}>
          <Icon name="check" size={14} />
          <span>{isSaving ? 'Saving…' : 'Save'}</span>
        </span>
      </Button>
    </>
  );

  const workspaceNotices = hasNotices ? (
    <>
      <Reveal open={Boolean(loadError)} duration={500}>
        <Notice type="danger" title="Failed to refresh users">
          <div className={styles.noticeRow}>
            <p className={styles.noticeText}>{retainedLoadError}</p>
            {onRetryLoad ? (
              <Button type="button" kind="primary" small onClick={onRetryLoad}>
                Retry
              </Button>
            ) : null}
          </div>
        </Notice>
      </Reveal>

      <Reveal open={Boolean(accountError)} duration={500}>
        <Notice type="danger" title="Update failed">
          <p className={styles.noticeText}>{retainedAccountError}</p>
        </Notice>
      </Reveal>

      <Reveal open={Boolean(accessQueryErrorMessage)} duration={500}>
        <Notice type="danger" title="Failed to load roles and policies">
          <div className={styles.noticeRow}>
            <p className={styles.noticeText}>{retainedAccessQueryError}</p>
            <Button type="button" kind="primary" small onClick={handleRetryAccessQueries}>
              Retry
            </Button>
          </div>
        </Notice>
      </Reveal>

      <Reveal open={Boolean(accessError)} duration={500}>
        <Notice type="danger" title="Access update error">
          <p className={styles.noticeText}>{retainedAccessError}</p>
        </Notice>
      </Reveal>
    </>
  ) : undefined;

  const fields: RecordFieldDef[] = [
    {
      name: 'email',
      label: 'Email',
      type: 'email',
      value: email,
      placeholder: 'user@acme.dev',
      width: 'full',
      onChange: (next) => {
        setEmail(typeof next === 'string' ? next : '');
        setAccountError(null);
      },
    },
    {
      name: 'is_admin',
      label: 'Admin Access',
      type: 'boolean',
      value: isAdmin,
      readOnly: isCurrentSessionUser,
      booleanLabel: isAdmin ? 'Enabled' : 'Disabled',
      width: 'half',
      hint: 'Full schema, DDL, and system table access.',
      onChange: (next) => {
        setIsAdmin(Boolean(next));
        setAccountError(null);
      },
    },
    {
      name: 'is_suspended',
      label: 'Suspended',
      type: 'boolean',
      value: isSuspended,
      readOnly: isCurrentSessionUser,
      booleanLabel: isSuspended ? 'Suspended' : 'Active',
      width: 'half',
      hint: isCurrentSessionUser
        ? 'Active session cannot demote or suspend itself.'
        : 'Instant cutoff on HTTP & live WebSockets.',
      onChange: (next) => {
        setIsSuspended(Boolean(next));
        setAccountError(null);
      },
    },
    ...(!accessQueryErrorMessage
      ? [
          {
            name: 'assigned_roles',
            label: 'Assigned Roles',
            type: 'custom' as const,
            value: draftRoleIds,
            width: 'half' as const,
            hint: 'Allow-only union with public and direct policies.',
            render: () => (
              <div className={fieldsLocked ? styles.dropdownLocked : undefined}>
                <InputSelectMultipleDropdown
                  value={draftRoleIds}
                  options={roleOptions}
                  placeholder={
                    rolesQuery.isLoading
                      ? 'Loading roles…'
                      : roleOptions.length === 0
                        ? 'No roles available'
                        : 'Select roles…'
                  }
                  open={fieldsLocked ? false : undefined}
                  onToggleOpen={fieldsLocked ? () => undefined : undefined}
                  onSelect={handleSelectRole}
                  onRemove={handleRemoveRole}
                />
              </div>
            ),
          },
          {
            name: 'direct_policies',
            label: 'Direct Policy Grants',
            type: 'custom' as const,
            value: draftPolicyIds,
            width: 'half' as const,
            hint: 'Extra policies attached directly to this user.',
            render: () => (
              <div className={fieldsLocked ? styles.dropdownLocked : undefined}>
                <InputSelectMultipleDropdown
                  value={draftPolicyIds}
                  options={policyOptions}
                  placeholder={
                    policiesQuery.isLoading
                      ? 'Loading policies…'
                      : policyOptions.length === 0
                        ? 'No policies available'
                        : 'Select policies…'
                  }
                  open={fieldsLocked ? false : undefined}
                  onToggleOpen={fieldsLocked ? () => undefined : undefined}
                  onSelect={handleSelectPolicy}
                  onRemove={handleRemovePolicy}
                />
              </div>
            ),
          },
        ]
      : []),
    {
      name: 'id',
      label: 'User ID',
      type: 'text',
      value: user.id,
      readOnly: true,
      mono: true,
      copyable: true,
      width: 'half',
    },
    {
      name: 'created_at',
      label: 'Created',
      type: 'text',
      value: formatDateTime(user.created_at),
      readOnly: true,
      width: 'half',
    },
    {
      name: 'new_password',
      label: 'New Password',
      type: user.kind === 'human' ? 'password' : 'text',
      value: user.kind === 'human' ? newPassword : 'Not applicable for AI agents',
      placeholder: 'Leave blank to keep current (8+ chars)',
      readOnly: user.kind !== 'human',
      width: 'full',
      error:
        user.kind === 'human' && passwordTooShort
          ? 'Password must be at least 8 characters.'
          : undefined,
      hint:
        user.kind === 'human'
          ? 'Changing password revokes existing browser sessions.'
          : 'AI agents authenticate with a Static API Token instead of a password.',
      onChange:
        user.kind === 'human'
          ? (next: unknown) => {
              setNewPassword(typeof next === 'string' ? next : '');
              setAccountError(null);
            }
          : undefined,
    },
    {
      name: 'api_token',
      label: 'Static API Token',
      type: 'custom',
      value: freshTokenSecret ?? latestToken?.token_prefix ?? '',
      width: 'full',
      render: () => (
        <div className={styles.tokenField}>
          <div className={styles.tokenInlineRow}>
            <div className={styles.tokenDisplayBox}>
              {freshTokenSecret ? (
                <>
                  <code className={styles.tokenSecretText}>{freshTokenSecret}</code>
                  <button
                    type="button"
                    className={styles.inlineCopyBtn}
                    onClick={() => void handleCopyToken()}
                  >
                    <Icon name={copiedToken ? 'check' : 'copy'} size={13} />
                    <span>{copiedToken ? 'Copied' : 'Copy'}</span>
                  </button>
                </>
              ) : latestToken ? (
                <>
                  <code className={styles.tokenMaskedText}>
                    {latestToken.token_prefix}••••••••••••
                  </code>
                  <span className={styles.tokenMeta}>
                    {latestToken.last_used_at
                      ? `Used ${formatDateTime(latestToken.last_used_at)}`
                      : 'Unused'}
                  </span>
                </>
              ) : (
                <span className={styles.tokenPlaceholder}>
                  {tokensQuery.isLoading ? 'Loading…' : 'No active token'}
                </span>
              )}
            </div>

            <div className={styles.tokenActions}>
              <Button
                type="button"
                kind="primary"
                outlined
                small
                disabled={tokenBusy || Boolean(tokensQueryErrorMessage)}
                onClick={() => void handleGenerateToken()}
              >
                <span className={styles.btnInline}>
                  <Icon name={hasActiveToken ? 'rotate-cw' : 'plus'} size={14} />
                  <span>
                    {tokenBusy
                      ? 'Generating…'
                      : hasActiveToken
                        ? 'Regenerate'
                        : 'Generate'}
                  </span>
                </span>
              </Button>

              {hasActiveToken ? (
                <span title="Revoke active API token">
                  <IconButton
                    icon="trash-2"
                    size="sm"
                    variant="ghost"
                    disabled={tokenBusy}
                    label="Revoke active API token"
                    onClick={() => void handleClearTokens()}
                  />
                </span>
              ) : null}
            </div>
          </div>

          <span className={styles.hint}>
            Bearer <code>freebase_...</code> token for REST, WebSockets, and{' '}
            <code>/system/mcp</code>.
          </span>

          <Reveal open={Boolean(freshTokenSecret)} duration={500}>
            <div className={styles.revealTopPad}>
              <Notice type="info" title="Copy this token now — it is only shown once">
                <p className={styles.noticeText}>
                  Only the SHA-256 hash is stored in Postgres. Regenerating or leaving
                  this user will hide the raw secret.
                </p>
              </Notice>
            </div>
          </Reveal>

          <Reveal open={Boolean(tokensQueryErrorMessage)} duration={500}>
            <div className={styles.revealTopPad}>
              <Notice type="danger" title="Failed to load API token">
                <div className={styles.noticeRow}>
                  <p className={styles.noticeText}>{retainedTokensQueryError}</p>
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
            </div>
          </Reveal>

          <Reveal open={Boolean(tokenError)} duration={500}>
            <div className={styles.revealTopPad}>
              <Notice type="danger" title="Token error">
                <p className={styles.noticeText}>{retainedTokenError}</p>
              </Notice>
            </div>
          </Reveal>

          <div
            className={
              user.kind === 'ai'
                ? styles.mcpSnippetBlock
                : `${styles.mcpSnippetBlock} ${styles.mcpSnippetBlockObsolete}`
            }
            aria-disabled={user.kind !== 'ai'}
          >
            <div className={styles.mcpSnippetHeader}>
              <span className={styles.mcpSnippetTitle}>Cursor / MCP Config</span>
              <button
                type="button"
                className={styles.inlineCopyBtn}
                disabled={user.kind !== 'ai'}
                onClick={() => void handleCopyMcpConfig()}
              >
                <Icon name={copiedMcpConfig ? 'check' : 'copy'} size={13} />
                <span>{copiedMcpConfig ? 'Copied JSON' : 'Copy JSON'}</span>
              </button>
            </div>
            <pre className={styles.mcpSnippetCode}>
              <code>{mcpConfigJson}</code>
            </pre>
            <span className={styles.hint}>
              {user.kind === 'ai' ? (
                <>
                  Paste into <code>~/.cursor/mcp.json</code> (global) or{' '}
                  <code>.cursor/mcp.json</code> (this project, gitignored).
                </>
              ) : (
                'Not applicable for Human accounts — only used by AI Agent accounts.'
              )}
            </span>
          </div>
        </div>
      ),
    },
  ];

  return (
    <>
      <ModuleWorkspace
        className={styles.cardFit}
        icon={<Icon name={user.kind === 'ai' ? 'sparkles' : 'user'} size={16} />}
        title={user.email ?? 'Unnamed account'}
        badges={headerBadges}
        actions={headerActions}
        notices={workspaceNotices}
        layout="padded"
      >
        <div className={styles.workspace}>
          <RecordFormWidget fields={fields} readOnly={!isEditing} disabled={isSaving} />
        </div>
      </ModuleWorkspace>

      <ConfirmDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        variant="destructive"
        title="Delete user?"
        description={`Permanently delete ${userDisplayLabel}? Active sessions and API tokens for this account will be removed immediately.`}
        confirmLabel="Delete user"
        onConfirm={handleConfirmDelete}
      />
    </>
  );
}
