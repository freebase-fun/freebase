import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import { ModuleSidebar, type SidebarRow } from '@ds/components/widgets/ModuleSidebar';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { listUsers } from '../api/access';
import { queryKeys } from '../api/query-keys';
import { CreateUserModal } from '../components/inputs/CreateUserModal';
import { AdminAppShell } from '../components/shells/AdminAppShell';
import { UsersWorkspaceWidget } from '../components/widgets/UsersWorkspaceWidget';
import { useAdminShellProps } from '../hooks/useAdminShellProps';

export interface UsersPageProps {
  userId?: string;
  onSelectUser: (userId: string | undefined) => void;
}

type UserKindTab = 'all' | 'human' | 'ai';

const USER_TABS: { id: UserKindTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'human', label: 'Humans' },
  { id: 'ai', label: 'AI Agents' },
];

export function UsersPage({ userId, onSelectUser }: UsersPageProps) {
  const shellProps = useAdminShellProps('users');
  const [activeTab, setActiveTab] = useState<UserKindTab>('all');
  const [search, setSearch] = useState('');
  const [createModalOpen, setCreateModalOpen] = useState(false);

  const usersQuery = useQuery({
    queryKey: queryKeys.users(),
    queryFn: () => listUsers(),
  });

  const allUsers = useMemo(() => usersQuery.data?.data ?? [], [usersQuery.data]);

  const firstUserId = allUsers.at(0)?.id;

  useEffect(() => {
    if (userId === undefined && firstUserId !== undefined) {
      onSelectUser(firstUserId);
    }
  }, [userId, firstUserId, onSelectUser]);

  const selectedUser = useMemo(() => {
    if (userId !== undefined) {
      return allUsers.find((u) => u.id === userId) ?? null;
    }
    return allUsers.at(0) ?? null;
  }, [allUsers, userId]);

  const filteredUsers = useMemo(() => {
    const query = search.trim().toLowerCase();
    return allUsers.filter((u) => {
      if (activeTab !== 'all' && u.kind !== activeTab) {
        return false;
      }
      if (query.length === 0) {
        return true;
      }
      const emailMatch = (u.email ?? '').toLowerCase().includes(query);
      const idMatch = u.id.toLowerCase().includes(query);
      return emailMatch || idMatch;
    });
  }, [allUsers, activeTab, search]);

  const sidebarRows = useMemo<SidebarRow[]>(
    () =>
      filteredUsers.map((u) => ({
        id: u.id,
        icon: <Icon name={u.kind === 'ai' ? 'sparkles' : 'user'} size={14} />,
        label: u.email ?? u.id.slice(0, 8),
        active: u.id === selectedUser?.id,
        onClick: () => onSelectUser(u.id),
      })),
    [filteredUsers, selectedUser?.id, onSelectUser],
  );

  const handleUserDeleted = (deletedUserId: string) => {
    const nextUser = allUsers.find((u) => u.id !== deletedUserId);
    onSelectUser(nextUser?.id);
  };

  const usersErrorMessage = usersQuery.error ? usersQuery.error.message : null;

  return (
    <AdminAppShell
      {...shellProps}
      sideBar={
        <ModuleSidebar
          title="Users"
          headerAction={
            <IconButton
              icon="user-plus"
              size="sm"
              variant="ghost"
              label="New user or AI agent"
              onClick={() => setCreateModalOpen(true)}
            />
          }
          tabs={USER_TABS}
          activeTab={activeTab}
          onTabChange={(id) => {
            if (id === 'all' || id === 'human' || id === 'ai') {
              setActiveTab(id);
            }
          }}
          searchPlaceholder="Search users..."
          searchValue={search}
          onSearchChange={setSearch}
          rows={sidebarRows}
          emptyMessage={
            usersQuery.isLoading
              ? 'Loading users…'
              : usersQuery.isError
                ? 'Failed to load users'
                : 'No matching users'
          }
        />
      }
    >
      <UsersWorkspaceWidget
        user={selectedUser}
        isLoading={usersQuery.isLoading}
        loadError={usersErrorMessage}
        onRetryLoad={() => void usersQuery.refetch()}
        onCreateUserClick={() => setCreateModalOpen(true)}
        onUserDeleted={handleUserDeleted}
      />

      <CreateUserModal
        open={createModalOpen}
        onOpenChange={setCreateModalOpen}
        onCreated={(created) => {
          onSelectUser(created.id);
        }}
      />
    </AdminAppShell>
  );
}
