import { Button } from '@ds/components/primitives/Button';
import { Icon } from '@ds/components/primitives/Icon';
import { ModuleWorkspace } from '@ds/components/widgets/ModuleWorkspace';
import { useQuery } from '@tanstack/react-query';
import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  useNavigate,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { getAuthConfig, logoutSession } from './api/auth';
import { buildApiUrl } from './api/client';
import { queryKeys } from './api/query-keys';
import { AdminAppShell } from './components/shells/AdminAppShell';
import { AuthPageShell } from './components/shells/AuthPageShell';
import { ComingSoonWidget } from './components/widgets/ComingSoonWidget';
import { LoginSignupWidget } from './components/widgets/LoginSignupWidget';
import { useAdminShellProps } from './hooks/useAdminShellProps';
import { DataPage } from './pages/DataPage';
import { FilesPage } from './pages/FilesPage';
import { PermissionsPage } from './pages/PermissionsPage';
import { SchemaPage } from './pages/SchemaPage';
import { SettingsPage } from './pages/SettingsPage';
import { UsersPage } from './pages/UsersPage';
import { WebhooksPage } from './pages/WebhooksPage';
import { queryClient } from './query-client';
import { useAuthStore } from './state/auth-store';

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function RequireAuth({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const accessToken = useAuthStore((s) => s.accessToken);
  const refreshToken = useAuthStore((s) => s.refreshToken);
  const user = useAuthStore((s) => s.user);
  const clearSession = useAuthStore((s) => s.clearSession);

  if (!accessToken) {
    return <Navigate to="/login" replace />;
  }

  if (user && !user.is_admin) {
    return (
      <AuthPageShell>
        <ComingSoonWidget
          title="Admin access required"
          badgeLabel="Insufficient permissions"
          icon="lock"
          description={`Signed in as ${user.email ?? user.id}, which is not an administrator account. Sign in with an admin account to manage schema, data, and policies.`}
          actionLabel="Sign out"
          onAction={() => {
            const token = refreshToken;
            clearSession();
            queryClient.clear();
            if (token) {
              void logoutSession(token).catch(() => undefined);
            }
            void navigate({ to: '/login', replace: true });
          }}
        />
      </AuthPageShell>
    );
  }

  return <>{children}</>;
}

const rootRoute = createRootRoute({
  component: () => <Outlet />,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: function IndexRouteComponent() {
    const hasToken = useAuthStore((s) => Boolean(s.accessToken));
    return <Navigate to={hasToken ? '/data' : '/login'} replace />;
  },
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: (
    search: Record<string, unknown>,
  ): { token?: string; code?: string; error?: string } => {
    const token = optionalString(search.token);
    const code = optionalString(search.code);
    const error = optionalString(search.error);
    return {
      ...(token ? { token } : {}),
      ...(code ? { code } : {}),
      ...(error ? { error } : {}),
    };
  },
  component: function LoginRouteComponent() {
    const navigate = useNavigate();
    const setSession = useAuthStore((s) => s.setSession);
    const accessToken = useAuthStore((s) => s.accessToken);
    const { token, code, error } = loginRoute.useSearch();

    if (accessToken && !token && !code) {
      return <Navigate to="/data" replace />;
    }

    return (
      <AuthPageShell>
        <LoginSignupWidget
          mode="login"
          magicToken={token}
          oauthCode={code}
          oauthError={error}
          onAuthenticated={(session) => {
            setSession(session);
            void navigate({ to: '/data', replace: true });
          }}
          onSwitchMode={(nextMode) => {
            void navigate({
              to: nextMode === 'signup' ? '/signup' : '/login',
              replace: true,
            });
          }}
        />
      </AuthPageShell>
    );
  },
});

const signupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/signup',
  component: function SignupRouteComponent() {
    const navigate = useNavigate();
    const setSession = useAuthStore((s) => s.setSession);
    const accessToken = useAuthStore((s) => s.accessToken);
    const authConfigQuery = useQuery({
      queryKey: queryKeys.authConfig,
      queryFn: getAuthConfig,
      staleTime: 60_000,
      retry: false,
    });

    if (accessToken) {
      return <Navigate to="/data" replace />;
    }

    if (authConfigQuery.data && !authConfigQuery.data.signup_enabled) {
      return <Navigate to="/login" replace />;
    }

    return (
      <AuthPageShell>
        <LoginSignupWidget
          mode="signup"
          onAuthenticated={(session) => {
            setSession(session);
            void navigate({ to: '/data', replace: true });
          }}
          onSwitchMode={(nextMode) => {
            void navigate({
              to: nextMode === 'signup' ? '/signup' : '/login',
              replace: true,
            });
          }}
        />
      </AuthPageShell>
    );
  },
});

const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset-password',
  validateSearch: (search: Record<string, unknown>): { token?: string } => {
    const token = optionalString(search.token);
    return token ? { token } : {};
  },
  component: function ResetPasswordRouteComponent() {
    const navigate = useNavigate();
    const setSession = useAuthStore((s) => s.setSession);
    const { token } = resetPasswordRoute.useSearch();

    return (
      <AuthPageShell>
        <LoginSignupWidget
          mode="reset-confirm"
          resetToken={token}
          onAuthenticated={(session) => {
            setSession(session);
            void navigate({ to: '/data', replace: true });
          }}
          onSwitchMode={(nextMode) => {
            void navigate({
              to: nextMode === 'signup' ? '/signup' : '/login',
              replace: true,
            });
          }}
        />
      </AuthPageShell>
    );
  },
});

const dataRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/data',
  validateSearch: (
    search: Record<string, unknown>,
  ): { table?: string; filter?: string } => {
    const table = optionalString(search.table);
    const filter = optionalString(search.filter);
    return {
      ...(table ? { table } : {}),
      ...(filter ? { filter } : {}),
    };
  },
  component: function DataRouteComponent() {
    const navigate = useNavigate();
    const { table, filter } = dataRoute.useSearch();
    return (
      <RequireAuth>
        <DataPage
          table={table}
          filter={filter}
          onSelectTable={(nextTable, nextFilter) => {
            void navigate({
              to: '/data',
              search: {
                ...(nextTable ? { table: nextTable } : {}),
                ...(nextFilter ? { filter: nextFilter } : {}),
              },
            });
          }}
          onOpenSchema={(targetTable) => {
            void navigate({
              to: '/schema',
              search: targetTable ? { table: targetTable } : {},
            });
          }}
        />
      </RequireAuth>
    );
  },
});

const schemaRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/schema',
  validateSearch: (search: Record<string, unknown>): { table?: string } => {
    const table = optionalString(search.table);
    return table ? { table } : {};
  },
  component: function SchemaRouteComponent() {
    const navigate = useNavigate();
    const { table } = schemaRoute.useSearch();
    return (
      <RequireAuth>
        <SchemaPage
          table={table}
          onSelectTable={(nextTable) => {
            void navigate({
              to: '/schema',
              search: nextTable ? { table: nextTable } : {},
            });
          }}
          onOpenTableData={(targetTable) => {
            void navigate({
              to: '/data',
              search: targetTable ? { table: targetTable } : {},
            });
          }}
        />
      </RequireAuth>
    );
  },
});

const filesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/files',
  validateSearch: (search: Record<string, unknown>): { fileId?: string } => {
    const fileId = optionalString(search.fileId);
    return fileId ? { fileId } : {};
  },
  component: function FilesRouteComponent() {
    const navigate = useNavigate();
    const { fileId } = filesRoute.useSearch();
    return (
      <RequireAuth>
        <FilesPage
          fileId={fileId}
          onSelectFile={(nextFileId) => {
            void navigate({
              to: '/files',
              search: nextFileId ? { fileId: nextFileId } : {},
            });
          }}
        />
      </RequireAuth>
    );
  },
});

const usersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/users',
  validateSearch: (search: Record<string, unknown>): { userId?: string } => {
    const userId = optionalString(search.userId);
    return userId ? { userId } : {};
  },
  component: function UsersRouteComponent() {
    const navigate = useNavigate();
    const { userId } = usersRoute.useSearch();
    return (
      <RequireAuth>
        <UsersPage
          userId={userId}
          onSelectUser={(nextUserId) => {
            void navigate({
              to: '/users',
              search: nextUserId ? { userId: nextUserId } : {},
            });
          }}
        />
      </RequireAuth>
    );
  },
});

const permissionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/permissions',
  validateSearch: (
    search: Record<string, unknown>,
  ): { role?: string; table?: string } => {
    const role = optionalString(search.role);
    const table = optionalString(search.table);
    return {
      ...(role ? { role } : {}),
      ...(table ? { table } : {}),
    };
  },
  component: function PermissionsRouteComponent() {
    const navigate = useNavigate();
    const { role, table } = permissionsRoute.useSearch();
    return (
      <RequireAuth>
        <PermissionsPage
          role={role}
          table={table}
          onSelectRole={(nextRole, options) => {
            void navigate({
              to: '/permissions',
              replace: options?.replace,
              search: {
                ...(nextRole ? { role: nextRole } : {}),
                ...(table ? { table } : {}),
              },
            });
          }}
          onSelectTable={(nextTable) => {
            void navigate({
              to: '/permissions',
              replace: true,
              search: {
                ...(role ? { role } : {}),
                ...(nextTable ? { table: nextTable } : {}),
              },
            });
          }}
        />
      </RequireAuth>
    );
  },
});

const webhooksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/webhooks',
  validateSearch: (search: Record<string, unknown>): { triggerId?: string } => {
    const triggerId = optionalString(search.triggerId);
    return triggerId ? { triggerId } : {};
  },
  component: function WebhooksRouteComponent() {
    const navigate = useNavigate();
    const { triggerId } = webhooksRoute.useSearch();
    return (
      <RequireAuth>
        <WebhooksPage
          triggerId={triggerId}
          onSelectTrigger={(nextTriggerId) => {
            void navigate({
              to: '/webhooks',
              search: nextTriggerId ? { triggerId: nextTriggerId } : {},
            });
          }}
        />
      </RequireAuth>
    );
  },
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  validateSearch: (search: Record<string, unknown>): { section?: string } => {
    const section = optionalString(search.section);
    return section ? { section } : {};
  },
  component: function SettingsRouteComponent() {
    const navigate = useNavigate();
    const { section } = settingsRoute.useSearch();
    return (
      <RequireAuth>
        <SettingsPage
          section={section}
          onSelectSection={(nextSection) => {
            void navigate({
              to: '/settings',
              search: nextSection ? { section: nextSection } : {},
            });
          }}
        />
      </RequireAuth>
    );
  },
});

const docsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/docs',
  component: function DocsRouteComponent() {
    const shellProps = useAdminShellProps('docs');
    const openApiDocs = () => {
      window.open(buildApiUrl('/system/docs'), '_blank', 'noopener,noreferrer');
    };
    return (
      <RequireAuth>
        <AdminAppShell {...shellProps}>
          <ModuleWorkspace
            icon={<Icon name="book-open" size={18} />}
            title="Documentation"
            layout="padded"
            actions={
              <Button kind="primary" small onClick={openApiDocs}>
                Open Live OpenAPI Explorer
              </Button>
            }
          >
            <ComingSoonWidget
              title="Documentation"
              description="Hosted Markdown guides are coming soon. The live caller-scoped OpenAPI explorer is already available on the API server."
              icon="book-open"
              actionLabel="Open Live OpenAPI Explorer →"
              onAction={openApiDocs}
            />
          </ModuleWorkspace>
        </AdminAppShell>
      </RequireAuth>
    );
  },
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  loginRoute,
  signupRoute,
  resetPasswordRoute,
  dataRoute,
  schemaRoute,
  filesRoute,
  usersRoute,
  permissionsRoute,
  webhooksRoute,
  settingsRoute,
  docsRoute,
]);

const basepath = import.meta.env.BASE_URL.replace(/\/+$/, '') || '/';

export const router = createRouter({
  routeTree,
  basepath,
  defaultPreload: 'intent',
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
