import { BrainZone, type BrainZoneTab } from '@ds/components/containers/BrainZone';
import { FocusPoint } from '@ds/components/containers/FocusPoint';
import { Navigator, type NavigatorItem } from '@ds/components/containers/Navigator';
import { SideBar } from '@ds/components/containers/SideBar';
import { Icon } from '@ds/components/primitives/Icon';
import { Logo } from '@ds/components/primitives/Logo';
import { AppShell } from '@ds/components/shells/AppShell';
import { UserAuthWidget, UserNavTrigger } from '@ds/components/widgets/UserAuthWidget';
import type { ThemeId } from '@ds/styles/themes';
import { useState, type ReactNode } from 'react';
import styles from './AdminAppShell.module.css';

export type AdminModuleId =
  | 'data'
  | 'schema'
  | 'files'
  | 'users'
  | 'permissions'
  | 'webhooks'
  | 'settings'
  | 'docs';

export interface AdminAppShellProps {
  activeModule: AdminModuleId;
  onSelectModule: (moduleId: AdminModuleId) => void;
  userEmail: string;
  isAdmin: boolean;
  onSignOut: () => void;
  theme: ThemeId;
  onThemeChange: (theme: ThemeId) => void;
  sideBar?: ReactNode;
  inspectorTitle?: string;
  inspectorTabs?: BrainZoneTab[];
  inspectorPanels?: Record<string, ReactNode>;
  inspector?: ReactNode;
  inspectorOpen?: boolean;
  onInspectorOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export function AdminAppShell({
  activeModule,
  onSelectModule,
  userEmail,
  isAdmin,
  onSignOut,
  theme,
  onThemeChange,
  sideBar,
  inspectorTitle = 'Inspector',
  inspectorTabs,
  inspectorPanels,
  inspector,
  inspectorOpen,
  onInspectorOpenChange,
  children,
}: AdminAppShellProps) {
  const [accountOpen, setAccountOpen] = useState(false);

  const navigateModule = (moduleId: AdminModuleId) => {
    setAccountOpen(false);
    onSelectModule(moduleId);
  };

  const navItems: NavigatorItem[] = [
    {
      label: 'Data',
      icon: <Icon name="table" size={18} />,
      active: activeModule === 'data',
      onClick: () => navigateModule('data'),
    },
    {
      label: 'Schema',
      icon: <Icon name="network" size={18} />,
      active: activeModule === 'schema',
      onClick: () => navigateModule('schema'),
    },
    {
      label: 'Files',
      icon: <Icon name="folder" size={18} />,
      active: activeModule === 'files',
      onClick: () => navigateModule('files'),
    },
    {
      label: 'Users',
      icon: <Icon name="users" size={18} />,
      active: activeModule === 'users',
      onClick: () => navigateModule('users'),
    },
    {
      label: 'Roles & Permissions',
      icon: <Icon name="shield" size={18} />,
      active: activeModule === 'permissions',
      onClick: () => navigateModule('permissions'),
    },
    {
      label: 'Webhooks',
      icon: <Icon name="repeat" size={18} />,
      active: activeModule === 'webhooks',
      onClick: () => navigateModule('webhooks'),
    },
  ];

  const bottomItems: NavigatorItem[] = [
    {
      label: 'Settings',
      icon: <Icon name="settings" size={18} />,
      active: activeModule === 'settings',
      onClick: () => navigateModule('settings'),
    },
    {
      label: 'Docs',
      icon: <Icon name="book-open" size={18} />,
      active: activeModule === 'docs',
      onClick: () => navigateModule('docs'),
    },
  ];

  const resolvedSideBar = accountOpen ? (
    <SideBar title="Account">
      <UserAuthWidget
        displayName={userEmail.split('@')[0] ?? 'Admin'}
        email={userEmail}
        username=""
        isAdmin={isAdmin}
        onNavigateSettings={() => navigateModule('settings')}
        onNavigateUsers={() => navigateModule('users')}
        onNavigateRoles={() => navigateModule('permissions')}
        onSignOut={() => {
          setAccountOpen(false);
          onSignOut();
        }}
      />
    </SideBar>
  ) : sideBar != null ? (
    <SideBar>{sideBar}</SideBar>
  ) : undefined;

  const hasInspector =
    inspectorOpen === true && (inspector != null || inspectorPanels != null);

  const brainZoneNode = hasInspector ? (
    <BrainZone
      title={inspectorTitle}
      tabs={inspectorTabs}
      panels={inspectorPanels}
      open
      onOpenChange={onInspectorOpenChange}
      closeLabel="Close inspector"
    >
      {inspector}
    </BrainZone>
  ) : undefined;

  return (
    <div className={styles.viewport}>
      <AppShell
        navigator={
          <Navigator
            logo={<Logo variant="monogram" />}
            items={navItems}
            bottomItems={bottomItems}
            hideLanguageSelector
            hideThemeSelector
            theme={theme === 'grayscale' ? theme : 'grayscale'}
            onThemeChange={onThemeChange}
            userSlot={
              <UserNavTrigger
                active={accountOpen}
                isAuthenticated
                displayName={userEmail}
                onClick={() => setAccountOpen((prev) => !prev)}
              />
            }
          />
        }
        sideBar={resolvedSideBar}
        brainZone={brainZoneNode}
      >
        <FocusPoint>{children}</FocusPoint>
      </AppShell>
    </div>
  );
}
