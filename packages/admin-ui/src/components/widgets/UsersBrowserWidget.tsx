import {
  DataTable,
  type DataColumn,
  type DataTableDisplayMode,
} from '@ds/components/displays/DataTable';
import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Text } from '@ds/components/primitives/Text';
import { ModuleWorkspace } from '@ds/components/widgets/ModuleWorkspace';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { deleteUser, updateUser } from '../../api/access';
import { queryKeys } from '../../api/query-keys';
import type { SystemUserRecord } from '../../api/types';
import { useAuthStore } from '../../state/auth-store';
import { useNotificationsStore } from '../../state/notifications-store';
import { UserAvatar } from '../displays/UserAvatar';
import styles from './UsersBrowserWidget.module.css';

export type UsersViewMode = 'grid' | 'list';

export interface UsersBrowserWidgetProps {
  users: SystemUserRecord[];
  totalUsersCount: number;
  categoryLabel: string;
  activeUserId?: string;
  isLoading: boolean;
  viewMode: UsersViewMode;
  hasActiveFilters: boolean;
  onClearFilters: () => void;
  onSelectUser: (userId: string) => void;
  onCreateUserClick: () => void;
  onDeletedUser: (deletedId: string) => void;
}

function getUserDisplayName(user: SystemUserRecord): string {
  return user.email && user.email.trim().length > 0 ? user.email : 'Unnamed account';
}

function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  });
}

export function UsersBrowserWidget({
  users,
  totalUsersCount,
  categoryLabel,
  activeUserId,
  isLoading,
  viewMode,
  hasActiveFilters,
  onClearFilters,
  onSelectUser,
  onCreateUserClick,
  onDeletedUser,
}: UsersBrowserWidgetProps) {
  const queryClient = useQueryClient();
  const signedInUserId = useAuthStore((s) => s.user?.id);

  const [deleteTarget, setDeleteTarget] = useState<SystemUserRecord | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [displayMode, setDisplayMode] = useState<DataTableDisplayMode>('styled');

  const deleteMutation = useMutation({
    mutationFn: (target: SystemUserRecord) => deleteUser(target.id),
    onSuccess: async (_data, target) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.users() });
      onDeletedUser(target.id);
      setDeleteTarget(null);
      useNotificationsStore.getState().pushNotification({
        id: 'user-delete',
        variant: 'info',
        message: `Deleted ${getUserDisplayName(target)}.`,
      });
    },
    onError: (err: unknown) => {
      useNotificationsStore.getState().pushNotification({
        id: 'user-delete',
        variant: 'warning',
        message:
          err instanceof Error
            ? `Failed to delete user: ${err.message}`
            : 'Failed to delete user.',
      });
    },
  });

  const sortedUsers = users;

  const tableColumns = useMemo<DataColumn<SystemUserRecord>[]>(
    () => [
      {
        key: 'avatar_file_id',
        label: 'Avatar',
        width: '56px',
        renderStyled: (user) => <UserAvatar user={user} size="sm" />,
      },
      {
        key: 'email',
        label: 'Email',
        meta: 'text',
        cellClassName: styles.tdName,
        editable: true,
        onCommitEdit: async (user, nextRaw) => {
          await updateUser(user.id, { email: nextRaw.trim() || null });
          await queryClient.invalidateQueries({ queryKey: queryKeys.users() });
        },
        renderStyled: (user) => (
          <span className={styles.rowTitle} title={getUserDisplayName(user)}>
            {getUserDisplayName(user)}
          </span>
        ),
      },
      {
        key: 'id',
        label: 'ID',
        badge: 'PK',
        meta: 'uuid',
        cellClassName: styles.tdMuted,
        renderStyled: (user) => (
          <span className={styles.rowSubname} title={user.id}>
            {user.id.slice(0, 8)}
          </span>
        ),
      },
      {
        key: 'kind',
        label: 'Type',
        meta: 'text',
        renderStyled: (user) => (
          <Chip
            label={user.kind === 'ai' ? 'AI Agent' : 'Human'}
            tone="neutral"
            small
            outlined={user.kind === 'human'}
          />
        ),
      },
      {
        key: 'is_admin',
        label: 'Access',
        meta: 'bool',
        renderStyled: (user) =>
          user.is_admin ? (
            <Chip label="Admin" tone="neutral" small active />
          ) : (
            <span className={styles.tdMuted}>Standard</span>
          ),
      },
      {
        key: 'status',
        label: 'Status',
        meta: 'text',
        renderStyled: (user) => {
          const suspended = user.status === 'suspended';
          return (
            <Chip
              label={suspended ? 'Suspended' : 'Active'}
              tone="neutral"
              small
              active={suspended}
              outlined={!suspended}
            />
          );
        },
      },
      {
        key: 'created_at',
        label: 'Created',
        meta: 'timestamptz',
        cellClassName: styles.tdMuted,
        renderStyled: (user) => formatShortDate(user.created_at),
      },
    ],
    [queryClient],
  );

  const deletableSelectedUsers = sortedUsers.filter(
    (u) => selectedIds.has(u.id) && u.id !== signedInUserId,
  );

  const handleBulkDelete = async () => {
    await Promise.all(deletableSelectedUsers.map((u) => deleteUser(u.id)));
    for (const u of deletableSelectedUsers) {
      onDeletedUser(u.id);
    }
    setSelectedIds(new Set());
    await queryClient.invalidateQueries({ queryKey: queryKeys.users() });
  };

  const isBleedTable =
    !isLoading && totalUsersCount > 0 && sortedUsers.length > 0 && viewMode === 'list';

  const selectedUsers = sortedUsers.filter((u) => selectedIds.has(u.id));
  const singleSelectedUser = selectedUsers.length === 1 ? selectedUsers[0] : undefined;

  const headerActions = (
    <>
      <IconButton
        icon="code"
        size="sm"
        variant={displayMode === 'raw' ? 'default' : 'ghost'}
        label={displayMode === 'raw' ? 'Show styled cells' : 'Show raw values'}
        disabled={viewMode !== 'list'}
        onClick={() => setDisplayMode((m) => (m === 'raw' ? 'styled' : 'raw'))}
      />
      <IconButton
        icon="pencil"
        size="sm"
        variant="ghost"
        label={
          singleSelectedUser
            ? `Edit ${getUserDisplayName(singleSelectedUser)}`
            : 'Select a user to edit'
        }
        disabled={!singleSelectedUser}
        onClick={() => {
          if (singleSelectedUser) onSelectUser(singleSelectedUser.id);
        }}
      />
      <IconButton
        icon="trash-2"
        size="sm"
        variant="ghost"
        label={
          deletableSelectedUsers.length > 0
            ? `Delete ${deletableSelectedUsers.length} selected ${deletableSelectedUsers.length === 1 ? 'user' : 'users'}`
            : selectedUsers.length > 0
              ? 'Cannot delete your own active admin session'
              : 'Select users to delete'
        }
        disabled={deletableSelectedUsers.length === 0}
        onClick={() => setBulkDeleteOpen(true)}
      />
    </>
  );

  return (
    <div className={styles.workspace}>
      <ModuleWorkspace
        layout={isBleedTable ? 'bleed' : 'padded'}
        title={categoryLabel}
        count={`${sortedUsers.length} ${sortedUsers.length === 1 ? 'user' : 'users'}`}
        actions={headerActions}
      >
        {isLoading ? (
          <div className={styles.emptyState}>
            <Icon name="loader" size={22} color="var(--fg-muted)" />
            <Text preset="body-sm" color="muted">
              Loading users…
            </Text>
          </div>
        ) : totalUsersCount === 0 ? (
          <div className={styles.emptyState}>
            <span className={styles.emptyIconCircle} aria-hidden>
              <Icon name="users" size={22} color="var(--fg-muted)" />
            </span>
            <Text preset="label-base">No users yet</Text>
            <Text preset="body-sm" color="muted">
              Create your first human account or AI agent to manage access and API tokens.
            </Text>
            <Button type="button" kind="primary" small onClick={onCreateUserClick}>
              <span className={styles.buttonInner}>
                <Icon name="user-plus" size={14} />
                <span>New user</span>
              </span>
            </Button>
          </div>
        ) : sortedUsers.length === 0 ? (
          <div className={styles.emptyState}>
            <span className={styles.emptyIconCircle} aria-hidden>
              <Icon name="users" size={22} color="var(--fg-muted)" />
            </span>
            <Text preset="label-base">No users match the current filter</Text>
            <Text preset="body-sm" color="muted">
              Try a different search term or switch categories.
            </Text>
            {hasActiveFilters ? (
              <Button type="button" outlined small onClick={onClearFilters}>
                Clear filters
              </Button>
            ) : null}
          </div>
        ) : viewMode === 'grid' ? (
          <div className={styles.grid}>
            {sortedUsers.map((user) => {
              const isSelected = user.id === activeUserId;
              const isSelf = signedInUserId === user.id;
              const displayName = getUserDisplayName(user);
              const suspended = user.status === 'suspended';

              return (
                <div
                  key={user.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  className={isSelected ? styles.gridCardSelected : styles.gridCard}
                  onClick={() => onSelectUser(user.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectUser(user.id);
                    }
                  }}
                >
                  <div className={styles.cardTopRow}>
                    <div className={styles.cardIdentity}>
                      <UserAvatar user={user} size="md" />
                      <div className={styles.cardNameBlock}>
                        <span className={styles.cardTitle} title={displayName}>
                          {displayName}
                        </span>
                        <span className={styles.cardMonoId} title={user.id}>
                          {user.id.slice(0, 8)}
                        </span>
                      </div>
                    </div>

                    <div
                      className={styles.cardQuickActions}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className={styles.quickActionBtn}
                        aria-label={`View or edit ${displayName}`}
                        title="View or edit"
                        onClick={() => onSelectUser(user.id)}
                      >
                        <Icon name="pencil" size={13} />
                      </button>
                      <button
                        type="button"
                        className={styles.quickActionBtn}
                        disabled={isSelf}
                        aria-label={
                          isSelf
                            ? 'Cannot delete your own active admin session'
                            : `Delete ${displayName}`
                        }
                        title={
                          isSelf
                            ? 'Cannot delete your own active admin session'
                            : 'Delete'
                        }
                        onClick={() => setDeleteTarget(user)}
                      >
                        <Icon name="trash-2" size={13} />
                      </button>
                    </div>
                  </div>

                  <div className={styles.cardChips}>
                    <Chip
                      label={user.kind === 'ai' ? 'AI Agent · MCP' : 'Human'}
                      tone="neutral"
                      small
                      outlined={user.kind === 'human'}
                    />
                    {user.is_admin ? (
                      <Chip label="Admin" tone="neutral" small active />
                    ) : null}
                    <Chip
                      label={suspended ? 'Suspended' : 'Active'}
                      tone="neutral"
                      small
                      active={suspended}
                      outlined={!suspended}
                    />
                    {isSelf ? <Chip label="You" tone="neutral" small outlined /> : null}
                  </div>

                  <div className={styles.cardFooter}>
                    <span>Created {formatShortDate(user.created_at)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <DataTable<SystemUserRecord>
            displayMode={displayMode}
            selectable
            selectedKeys={selectedIds}
            onSelectChange={setSelectedIds}
            columns={tableColumns}
            rows={sortedUsers}
            rowKey={(user) => user.id}
            activeRowKey={activeUserId}
            onRowClick={(user) => onSelectUser(user.id)}
          />
        )}
      </ModuleWorkspace>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
          }
        }}
        title="Delete user?"
        description={
          deleteTarget
            ? `Permanently delete ${getUserDisplayName(deleteTarget)}? Active sessions and API tokens for this account will be removed immediately.`
            : ''
        }
        confirmLabel="Delete user"
        variant="destructive"
        onConfirm={async () => {
          if (deleteTarget) {
            await deleteMutation.mutateAsync(deleteTarget);
          }
        }}
      />

      <ConfirmDialog
        open={bulkDeleteOpen}
        onOpenChange={setBulkDeleteOpen}
        title={`Delete ${deletableSelectedUsers.length} selected ${deletableSelectedUsers.length === 1 ? 'user' : 'users'}?`}
        description={
          selectedIds.size > deletableSelectedUsers.length
            ? 'Your own active admin session will be skipped. All other selected accounts, sessions, and API tokens will be permanently deleted.'
            : 'Permanently delete the selected accounts, active sessions, and API tokens? This cannot be undone.'
        }
        confirmLabel={`Delete ${deletableSelectedUsers.length} ${deletableSelectedUsers.length === 1 ? 'user' : 'users'}`}
        variant="destructive"
        onConfirm={handleBulkDelete}
      />
    </div>
  );
}
