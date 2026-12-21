import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useCallback } from 'react';
import { logoutSession } from '../api/auth';
import type { AdminModuleId } from '../components/shells/AdminAppShell';
import { useAuthStore } from '../state/auth-store';
import { useUiStore } from '../state/ui-store';

const MODULE_PATHS: Record<AdminModuleId, string> = {
  data: '/data',
  schema: '/schema',
  permissions: '/permissions',
  webhooks: '/webhooks',
  settings: '/settings',
  docs: '/docs',
};

export function useAdminShellProps(activeModule: AdminModuleId) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const refreshToken = useAuthStore((s) => s.refreshToken);
  const clearSession = useAuthStore((s) => s.clearSession);
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);

  const onSelectModule = useCallback(
    (moduleId: AdminModuleId) => {
      void navigate({ to: MODULE_PATHS[moduleId] });
    },
    [navigate],
  );

  const onNavigateUsers = useCallback(() => {
    void navigate({ to: '/data', search: { table: 'system_users' } });
  }, [navigate]);

  const onSignOut = useCallback(() => {
    const token = refreshToken;
    clearSession();
    queryClient.clear();
    if (token) {
      void logoutSession(token).catch(() => undefined);
    }
    void navigate({ to: '/login' });
  }, [refreshToken, clearSession, queryClient, navigate]);

  return {
    activeModule,
    onSelectModule,
    onNavigateUsers,
    userEmail: user?.email ?? user?.id.slice(0, 8) ?? 'Account',
    isAdmin: user?.is_admin ?? false,
    onSignOut,
    theme,
    onThemeChange: setTheme,
  };
}
