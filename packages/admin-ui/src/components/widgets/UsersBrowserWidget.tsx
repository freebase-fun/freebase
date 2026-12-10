import { DataTable, type DataColumn } from '@ds/components/displays/DataTable';
import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Text } from '@ds/components/primitives/Text';
import { ModuleWorkspace } from '@ds/components/widgets/ModuleWorkspace';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { deleteUser } from '../../api/access';
import { queryKeys } from '../../api/query-keys';
import type { SystemUserRecord } from '../../api/types';
import { useAuthStore } from '../../state/auth-store';
import { useNotificationsStore } from '../../state/notifications-store';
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

function getUserInitial(user: SystemUserRecord): string {
  const email = user.email?.trim();
  if (email && email.length > 0) {
    return email.slice(0, 1).toUpperCase();
  }
  return user.id.slice(0, 1).toUpperCase();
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
        key: 'user',
        label: 'User',
        cellClassName: styles.tdName,
        render: (user) => {
          const displayName = getUserDisplayName(user);
          const isSelf = signedInUserId === user.id;
          return (
            <div className={styles.nameCell}>
              <span
                className={user.kind === 'ai' ? styles.avatarSmAi : styles.avatarSm}
                aria-hidden
              >
                {user.kind === 'ai' ? (
                  <Icon name="sparkles" size={13} />
                ) : (
                  getUserInitial(user)
                )}
              </span>
              <div className={styles.nameStack}>
                <div className={styles.rowTitleRow}>
                  <span className={styles.rowTitle} title={displayName}>
                    {displayName}
                  </span>
                  {isSelf ? <Chip label="You" tone="neutral" small outlined /> : null}
                </div>
                <span className={styles.rowSubname} title={user.id}>
                  {user.id.slice(0, 8)}
                </span>
              </div>
            </div>
          );
        },
      },
      {
        key: 'kind',
        label: 'Type',
        render: (user) => (
          <Chip
            label={user.kind === 'ai' ? 'AI Agent · MCP' : 'Human'}
            tone="neutral"
            small
            outlined={user.kind === 'human'}
          />
        ),
      },
      {
        key: 'is_admin',
        label: 'Access',
        render: (user) =>
          user.is_admin ? (
            <Chip label="Admin" tone="neutral" small active />
          ) : (
            <span className={styles.tdMuted}>Standard</span>
          ),
      },
      {
        key: 'status',
        label: 'Status',
        render: (user) => {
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
        cellClassName: styles.tdMuted,
        render: (user) => formatShortDate(user.created_at),
      },
    ],
    [signedInUserId],
  );

  const isBleedTable =
    !isLoading && totalUsersCount > 0 && sortedUsers.length > 0 && viewMode === 'list';

  return (
    <div className={styles.workspace}>
      <ModuleWorkspace
        layout={isBleedTable ? 'bleed' : 'padded'}
        title={categoryLabel}
        count={`${sortedUsers.length} ${sortedUsers.length === 1 ? 'user' : 'users'}`}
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
                      <span
                        className={
                          user.kind === 'ai' ? styles.avatarBadgeAi : styles.avatarBadge
                        }
                        aria-hidden
                      >
                        {user.kind === 'ai' ? (
                          <Icon name="sparkles" size={16} />
                        ) : (
                          getUserInitial(user)
                        )}
                      </span>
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
            bleed
            stickyHeader
            gridLines
            density="compact"
            headerCase="normal"
            columns={tableColumns}
            rows={sortedUsers}
            rowKey={(user) => user.id}
            activeRowKey={activeUserId}
            onRowClick={(user) => onSelectUser(user.id)}
            rowActionsWidth="92px"
            rowActions={(user) => {
              const displayName = getUserDisplayName(user);
              const isSelf = signedInUserId === user.id;
              return (
                <>
                  <IconButton
                    icon="pencil"
                    size="sm"
                    variant="ghost"
                    label={`View or edit ${displayName}`}
                    onClick={() => onSelectUser(user.id)}
                  />
                  <span
                    title={
                      isSelf
                        ? 'Cannot delete your own active admin session'
                        : `Delete ${displayName}`
                    }
                  >
                    <IconButton
                      icon="trash-2"
                      size="sm"
                      variant="ghost"
                      disabled={isSelf}
                      label={
                        isSelf
                          ? 'Cannot delete your own active admin session'
                          : `Delete ${displayName}`
                      }
                      onClick={() => setDeleteTarget(user)}
                    />
                  </span>
                </>
              );
            }}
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
    </div>
  );
}
