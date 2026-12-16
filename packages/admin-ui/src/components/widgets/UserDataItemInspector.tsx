import {
  InputSelectMultipleDropdown,
  type DropdownOption,
} from '@ds/components/inputs/InputSelectMultipleDropdown';
import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Notice } from '@ds/components/primitives/Notice';
import { Reveal } from '@ds/components/primitives/Reveal';
import { Text } from '@ds/components/primitives/Text';
import { Tooltip } from '@ds/components/primitives/Tooltip';
import type { RecordFieldDef } from '@ds/components/widgets/RecordFormWidget';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  assignPolicyToUser,
  assignRoleToUser,
  listApiTokens,
  listPolicies,
  listRoles,
  listUserPolicies,
  listUserRoles,
  mintApiToken,
  removeUserPolicy,
  removeUserRole,
  revokeApiToken,
} from '../../api/access';
import { FREEBASE_BASE_URL } from '../../api/client';
import { queryKeys } from '../../api/query-keys';
import type { ManagedTableMetadata, SystemUserRecord } from '../../api/types';
import { useAuthStore } from '../../state/auth-store';
import { DataRowFormDrawer, type DataRowFieldOverrideContext } from './DataRowFormDrawer';
import { ImagePickerField } from './ImagePickerField';
import type { ItemDetailsExtraCard } from './ItemDetailsWidget';
import type { RelationPickerRequest } from './RelationPickerField';
import styles from './UserDataItemInspector.module.css';

export interface UserDataItemInspectorProps {
  table: ManagedTableMetadata;
  mode: 'create' | 'edit';
  initialRow?: Record<string, unknown>;
  onClose: () => void;
  onSaved?: (savedRow?: Record<string, unknown>) => void;
  onDeleted?: (deletedId: string) => void;
  onNavigateTable?: (targetTable: string, targetFilter?: string) => void;
  onOpenRelationPicker?: (request: RelationPickerRequest) => void;
}

const KIND_OPTIONS = [
  { value: 'human', label: 'Human user' },
  { value: 'ai', label: 'AI Agent (MCP / API token)' },
];

const EXTRA_INVALIDATE_KEYS = [queryKeys.users()] as const;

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

export function UserDataItemInspector({
  table,
  mode,
  initialRow,
  onClose,
  onSaved,
  onDeleted,
  onNavigateTable,
  onOpenRelationPicker,
}: UserDataItemInspectorProps) {
  const queryClient = useQueryClient();
  const signedInUserId = useAuthStore((s) => s.user?.id);

  const user =
    mode === 'edit' && initialRow ? (initialRow as unknown as SystemUserRecord) : null;
  const userId = user?.id;
  const isCurrentSessionUser =
    mode === 'edit' && Boolean(userId) && signedInUserId === userId;

  const [draftRoleIdsOverride, setDraftRoleIdsOverride] = useState<string[] | null>(null);
  const [draftPolicyIdsOverride, setDraftPolicyIdsOverride] = useState<string[] | null>(
    null,
  );
  const [isSyncingAccess, setIsSyncingAccess] = useState(false);
  const [accessError, setAccessError] = useState<string | null>(null);

  const [tokenBusy, setTokenBusy] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [freshTokenSecret, setFreshTokenSecret] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedMcpConfig, setCopiedMcpConfig] = useState(false);

  const lastContextKeyRef = useRef<string | undefined>(undefined);
  const contextKey = `${mode}:${userId ?? 'create'}`;

  useEffect(() => {
    if (lastContextKeyRef.current !== contextKey) {
      lastContextKeyRef.current = contextKey;
      setDraftRoleIdsOverride(null);
      setDraftPolicyIdsOverride(null);
      setAccessError(null);
      setTokenError(null);
      setFreshTokenSecret(null);
      setCopiedToken(false);
      setCopiedMcpConfig(false);
    }
  }, [contextKey]);

  const rolesQuery = useQuery({
    queryKey: queryKeys.roles,
    queryFn: listRoles,
  });

  const policiesQuery = useQuery({
    queryKey: queryKeys.policies,
    queryFn: listPolicies,
  });

  const userRolesQuery = useQuery({
    queryKey: queryKeys.userRoles(userId),
    queryFn: () => listUserRoles(userId),
    enabled: mode === 'edit' && Boolean(userId),
  });

  const userPoliciesQuery = useQuery({
    queryKey: queryKeys.userPolicies(userId),
    queryFn: () => listUserPolicies(userId),
    enabled: mode === 'edit' && Boolean(userId),
  });

  const tokensQuery = useQuery({
    queryKey: queryKeys.apiTokens(userId),
    queryFn: () => listApiTokens(userId),
    enabled: mode === 'edit' && Boolean(userId),
  });

  const serverRoleIds = useMemo(
    () => (mode === 'edit' ? (userRolesQuery.data ?? []).map((ur) => ur.role_id) : []),
    [mode, userRolesQuery.data],
  );

  const serverPolicyIds = useMemo(
    () =>
      mode === 'edit' ? (userPoliciesQuery.data ?? []).map((up) => up.policy_id) : [],
    [mode, userPoliciesQuery.data],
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

  const rolesDirty =
    mode === 'edit'
      ? userRolesQuery.data !== undefined && !sameIdSet(draftRoleIds, serverRoleIds)
      : draftRoleIds.length > 0;
  const policiesDirty =
    mode === 'edit'
      ? userPoliciesQuery.data !== undefined &&
        !sameIdSet(draftPolicyIds, serverPolicyIds)
      : draftPolicyIds.length > 0;
  const extraDirty = rolesDirty || policiesDirty;

  const accessQueryError =
    rolesQuery.error ??
    policiesQuery.error ??
    (mode === 'edit' ? (userRolesQuery.error ?? userPoliciesQuery.error) : null);
  const accessQueryErrorMessage = accessQueryError ? accessQueryError.message : null;
  const tokensQueryErrorMessage =
    mode === 'edit' && tokensQuery.error ? tokensQuery.error.message : null;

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
    if (mode === 'edit' && userRolesQuery.isError) {
      void userRolesQuery.refetch();
    }
    if (mode === 'edit' && userPoliciesQuery.isError) {
      void userPoliciesQuery.refetch();
    }
  };

  const handleDiscardExtra = () => {
    setDraftRoleIdsOverride(null);
    setDraftPolicyIdsOverride(null);
    setAccessError(null);
  };

  const handleSelectRole = (roleId: string) => {
    if (isSyncingAccess) {
      return;
    }
    setAccessError(null);
    setDraftRoleIdsOverride((prev) => {
      const base = prev ?? serverRoleIds;
      return base.includes(roleId) ? base : [...base, roleId];
    });
  };

  const handleRemoveRole = (roleId: string) => {
    if (isSyncingAccess) {
      return;
    }
    setAccessError(null);
    setDraftRoleIdsOverride((prev) =>
      (prev ?? serverRoleIds).filter((id) => id !== roleId),
    );
  };

  const handleSelectPolicy = (policyId: string) => {
    if (isSyncingAccess) {
      return;
    }
    setAccessError(null);
    setDraftPolicyIdsOverride((prev) => {
      const base = prev ?? serverPolicyIds;
      return base.includes(policyId) ? base : [...base, policyId];
    });
  };

  const handleRemovePolicy = (policyId: string) => {
    if (isSyncingAccess) {
      return;
    }
    setAccessError(null);
    setDraftPolicyIdsOverride((prev) =>
      (prev ?? serverPolicyIds).filter((id) => id !== policyId),
    );
  };

  const handleAfterSave = async (savedRow: Record<string, unknown>) => {
    const savedId =
      typeof savedRow.id === 'string' && savedRow.id.length > 0 ? savedRow.id : userId;

    if (isCurrentSessionUser) {
      const nextEmail =
        typeof savedRow.email === 'string' || savedRow.email === null
          ? savedRow.email
          : (user?.email ?? null);
      useAuthStore.setState((s) =>
        s.user ? { user: { ...s.user, email: nextEmail } } : s,
      );
    }

    if (!savedId) {
      return;
    }

    setIsSyncingAccess(true);
    setAccessError(null);
    try {
      if (rolesDirty) {
        const currentUserRoles = mode === 'edit' ? (userRolesQuery.data ?? []) : [];
        const currentRoleSet = new Set(currentUserRoles.map((ur) => ur.role_id));
        const nextRoleSet = new Set(draftRoleIds);

        const rolesToAdd = draftRoleIds.filter((roleId) => !currentRoleSet.has(roleId));
        const userRolesToRemove = currentUserRoles.filter(
          (ur) => !nextRoleSet.has(ur.role_id),
        );

        await Promise.all([
          ...rolesToAdd.map((roleId) => assignRoleToUser(savedId, roleId)),
          ...userRolesToRemove.map((ur) => removeUserRole(ur.id)),
        ]);
      }

      if (policiesDirty) {
        const currentUserPolicies = mode === 'edit' ? (userPoliciesQuery.data ?? []) : [];
        const currentPolicySet = new Set(currentUserPolicies.map((up) => up.policy_id));
        const nextPolicySet = new Set(draftPolicyIds);

        const policiesToAdd = draftPolicyIds.filter(
          (policyId) => !currentPolicySet.has(policyId),
        );
        const userPoliciesToRemove = currentUserPolicies.filter(
          (up) => !nextPolicySet.has(up.policy_id),
        );

        await Promise.all([
          ...policiesToAdd.map((policyId) => assignPolicyToUser(savedId, policyId)),
          ...userPoliciesToRemove.map((up) => removeUserPolicy(up.id)),
        ]);
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.users() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.userRoles(savedId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.userPolicies(savedId) }),
      ]);

      setDraftRoleIdsOverride(null);
      setDraftPolicyIdsOverride(null);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to update roles and policies';
      setAccessError(message);
      void queryClient.invalidateQueries({ queryKey: queryKeys.users() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.userRoles(savedId) });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.userPolicies(savedId),
      });
      throw err;
    } finally {
      setIsSyncingAccess(false);
    }
  };

  const tokens = tokensQuery.data ?? [];
  const latestToken = tokens.at(0);
  const hasActiveToken = tokens.length > 0 || freshTokenSecret !== null;

  const handleGenerateToken = async () => {
    if (tokenBusy || !user) {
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
    if (tokenBusy || !user) {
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

  const fieldOverrides: Record<
    string,
    (ctx: DataRowFieldOverrideContext) => RecordFieldDef
  > = {
    avatar_file_id: (ctx) => ({
      ...ctx.defaultField,
      label: 'Avatar',
      type: 'custom',
      width: 'full',
      render: () => (
        <ImagePickerField
          value={typeof ctx.value === 'string' && ctx.value.length > 0 ? ctx.value : null}
          onChange={ctx.setValue}
          readOnly={!ctx.isEditing}
          disabled={ctx.isSaving}
          uploadTitlePrefix={
            user ? `${user.email ?? user.id.slice(0, 8)} avatar` : 'User avatar'
          }
        />
      ),
    }),
    kind: (ctx) =>
      ctx.mode === 'create'
        ? {
            ...ctx.defaultField,
            label: 'Account kind',
            type: 'select',
            value:
              typeof ctx.value === 'string' && ctx.value.length > 0 ? ctx.value : 'human',
            options: KIND_OPTIONS,
            hint:
              ctx.value === 'ai'
                ? 'AI agents authenticate via revocable freebase_... API tokens on REST and /system/mcp.'
                : 'Human users can sign in with password, magic link, or OAuth.',
            onChange: (next) => ctx.setValue(next === 'ai' ? 'ai' : 'human'),
          }
        : {
            ...ctx.defaultField,
            label: 'Type',
            type: 'badge',
            value: user?.kind === 'ai' ? 'AI Agent · MCP' : 'Human',
            readOnly: true,
          },
    is_admin: (ctx) => ({
      ...ctx.defaultField,
      readOnly: isCurrentSessionUser ? true : ctx.defaultField.readOnly,
      hint: isCurrentSessionUser
        ? 'Active session cannot demote or suspend itself.'
        : 'Full schema, DDL, and system table access.',
    }),
    status: (ctx) => ({
      ...ctx.defaultField,
      readOnly: isCurrentSessionUser ? true : ctx.defaultField.readOnly,
      hint: isCurrentSessionUser
        ? 'Active session cannot demote or suspend itself.'
        : 'Instant cutoff on HTTP & live WebSockets.',
    }),
  };

  const extraFields: RecordFieldDef[] = !accessQueryErrorMessage
    ? [
        {
          name: 'assigned_roles',
          label: 'Assigned Roles',
          type: 'custom',
          value: draftRoleIds,
          width: 'half',
          hint: 'Allow-only union with public and direct policies.',
          render: (isReadOnly?: boolean) => {
            if (isReadOnly) {
              const names = draftRoleIds.map(
                (id) => roleOptions.find((r) => r.value === id)?.label ?? id.slice(0, 8),
              );
              return (
                <div className={styles.readOnlyChipBox}>
                  {names.length > 0 ? (
                    names.map((n) => (
                      <Chip key={n} label={n} tone="neutral" small outlined />
                    ))
                  ) : (
                    <Text preset="body-sm" color="muted">
                      None
                    </Text>
                  )}
                </div>
              );
            }
            return (
              <div className={isSyncingAccess ? styles.dropdownLocked : undefined}>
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
                  open={isSyncingAccess ? false : undefined}
                  onToggleOpen={isSyncingAccess ? () => undefined : undefined}
                  onSelect={handleSelectRole}
                  onRemove={handleRemoveRole}
                />
              </div>
            );
          },
        },
        {
          name: 'direct_policies',
          label: 'Direct Policy Grants',
          type: 'custom',
          value: draftPolicyIds,
          width: 'half',
          hint: 'Extra policies attached directly to this user.',
          render: (isReadOnly?: boolean) => {
            if (isReadOnly) {
              const names = draftPolicyIds.map(
                (id) =>
                  policyOptions.find((p) => p.value === id)?.label ?? id.slice(0, 8),
              );
              return (
                <div className={styles.readOnlyChipBox}>
                  {names.length > 0 ? (
                    names.map((n) => (
                      <Chip key={n} label={n} tone="neutral" small outlined />
                    ))
                  ) : (
                    <Text preset="body-sm" color="muted">
                      None
                    </Text>
                  )}
                </div>
              );
            }
            return (
              <div className={isSyncingAccess ? styles.dropdownLocked : undefined}>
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
                  open={isSyncingAccess ? false : undefined}
                  onToggleOpen={isSyncingAccess ? () => undefined : undefined}
                  onSelect={handleSelectPolicy}
                  onRemove={handleRemovePolicy}
                />
              </div>
            );
          },
        },
      ]
    : [];

  const extraNotices =
    accessQueryErrorMessage || accessError ? (
      <>
        <Reveal open={Boolean(accessQueryErrorMessage)} duration={500}>
          <Notice type="danger" title="Failed to load roles and policies">
            <div className={styles.noticeRow}>
              <p className={styles.noticeText}>{retainedAccessQueryError}</p>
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
        </Reveal>

        <Reveal open={Boolean(accessError)} duration={500}>
          <Notice type="danger" title="Access update error">
            <p className={styles.noticeText}>{retainedAccessError}</p>
          </Notice>
        </Reveal>
      </>
    ) : undefined;

  const extraCards: ItemDetailsExtraCard[] | undefined =
    mode === 'edit' && user
      ? [
          {
            id: 'api-token-mcp',
            title: 'API Token & MCP Setup',
            subtitle: 'Credentials and client config — separate from the user record.',
            content: (
              <div className={styles.tokenField}>
                <div className={styles.tokenInlineRow}>
                  <div className={styles.tokenDisplayBox}>
                    {freshTokenSecret ? (
                      <>
                        <code className={styles.tokenSecretText}>{freshTokenSecret}</code>
                        <Tooltip
                          content={copiedToken ? 'Copied' : 'Copy token'}
                          side="left"
                        >
                          <IconButton
                            icon={copiedToken ? 'check' : 'copy'}
                            size="sm"
                            variant="ghost"
                            label={copiedToken ? 'Copied token' : 'Copy token'}
                            onClick={() => void handleCopyToken()}
                          />
                        </Tooltip>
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
                    <Tooltip
                      content={
                        tokenBusy
                          ? 'Generating…'
                          : hasActiveToken
                            ? 'Regenerate API token'
                            : 'Generate API token'
                      }
                      side="top"
                    >
                      <IconButton
                        icon={
                          tokenBusy ? 'loader' : hasActiveToken ? 'rotate-cw' : 'plus'
                        }
                        size="sm"
                        variant="ghost"
                        disabled={tokenBusy || Boolean(tokensQueryErrorMessage)}
                        label={
                          tokenBusy
                            ? 'Generating…'
                            : hasActiveToken
                              ? 'Regenerate API token'
                              : 'Generate API token'
                        }
                        onClick={() => void handleGenerateToken()}
                      />
                    </Tooltip>

                    <Tooltip content="Revoke active API token" side="top">
                      <IconButton
                        icon="trash-2"
                        size="sm"
                        variant="ghost"
                        disabled={!hasActiveToken || tokenBusy}
                        label="Revoke active API token"
                        onClick={() => void handleClearTokens()}
                      />
                    </Tooltip>
                  </div>
                </div>

                <span className={styles.hint}>
                  Bearer <code>freebase_...</code> token for REST, WebSockets, and{' '}
                  <code>/system/mcp</code>.
                </span>

                <Reveal open={Boolean(freshTokenSecret)} duration={500}>
                  <div className={styles.revealTopPad}>
                    <Notice
                      type="info"
                      title="Copy this token now — it is only shown once"
                    >
                      <p className={styles.noticeText}>
                        Only the SHA-256 hash is stored in Postgres. Regenerating or
                        leaving this user will hide the raw secret.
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
                    <Tooltip
                      content={copiedMcpConfig ? 'Copied JSON' : 'Copy JSON'}
                      side="left"
                    >
                      <IconButton
                        icon={copiedMcpConfig ? 'check' : 'copy'}
                        size="sm"
                        variant="ghost"
                        disabled={user.kind !== 'ai'}
                        label={copiedMcpConfig ? 'Copied JSON' : 'Copy JSON'}
                        onClick={() => void handleCopyMcpConfig()}
                      />
                    </Tooltip>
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
        ]
      : undefined;

  const userDisplayLabel = user ? (user.email ?? user.id.slice(0, 8)) : 'this user';

  return (
    <DataRowFormDrawer
      table={table}
      mode={mode}
      initialRow={initialRow}
      onClose={onClose}
      onSaved={onSaved}
      onDeleted={onDeleted}
      extraNotices={extraNotices}
      extraCards={extraCards}
      fieldOverrides={fieldOverrides}
      extraFields={extraFields}
      extraDirty={extraDirty}
      onDiscardExtra={handleDiscardExtra}
      onAfterSave={handleAfterSave}
      extraInvalidateKeys={EXTRA_INVALIDATE_KEYS}
      deleteDisabled={isCurrentSessionUser}
      deleteDisabledReason="Cannot delete your own active admin session"
      deleteTitle="Delete user?"
      deleteDescription={`Permanently delete ${userDisplayLabel}? Active sessions and API tokens for this account will be removed immediately.`}
      deleteConfirmLabel="Delete user"
      closeOnSave={false}
      onNavigateTable={onNavigateTable}
      onOpenRelationPicker={onOpenRelationPicker}
    />
  );
}
