import { BrainZone, type BrainZoneTab } from '@ds/components/containers/BrainZone';
import { FocusPoint } from '@ds/components/containers/FocusPoint';
import { Navigator, type NavigatorItem } from '@ds/components/containers/Navigator';
import { SideBar } from '@ds/components/containers/SideBar';
import { TopBar } from '@ds/components/containers/TopBar';
import { AlertBanner } from '@ds/components/primitives/AlertBanner';
import { Icon } from '@ds/components/primitives/Icon';
import { Logo } from '@ds/components/primitives/Logo';
import { Popover } from '@ds/components/primitives/Popover';
import { AppShell } from '@ds/components/shells/AppShell';
import { UserAuthWidget, UserNavTrigger } from '@ds/components/widgets/UserAuthWidget';
import type { ThemeId } from '@ds/styles/themes';
import { useState, type ReactNode } from 'react';
import { useNotificationsStore } from '../../state/notifications-store';
import { useUiStore } from '../../state/ui-store';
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
  topBarBanner?: ReactNode;
  focusOverlay?: ReactNode;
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
  topBarBanner,
  focusOverlay,
  children,
}: AdminAppShellProps) {
  const [accountOpen, setAccountOpen] = useState(false);
  const notifications = useNotificationsStore((s) => s.notifications);
  const dismissNotification = useNotificationsStore((s) => s.dismissNotification);
  const sidebarOpen = useUiStore((s) => s.sidebarOpen);
  const setSidebarOpen = useUiStore((s) => s.setSidebarOpen);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const sidebarWidth = useUiStore((s) => s.sidebarWidth);
  const setSidebarWidth = useUiStore((s) => s.setSidebarWidth);
  const brainZoneWidth = useUiStore((s) => s.brainZoneWidth);
  const setBrainZoneWidth = useUiStore((s) => s.setBrainZoneWidth);

  const navigateModule = (moduleId: AdminModuleId) => {
    setAccountOpen(false);
    const isSameModule =
      moduleId === activeModule || (moduleId === 'data' && activeModule === 'schema');
    if (isSameModule) {
      if (sideBar != null) {
        toggleSidebar();
      }
      return;
    }
    setSidebarOpen(true);
    onSelectModule(moduleId);
  };

  const navigateFromAccount = (moduleId: AdminModuleId) => {
    setAccountOpen(false);
    setSidebarOpen(true);
    onSelectModule(moduleId);
  };

  const navItems: NavigatorItem[] = [
    {
      label: 'Data',
      icon: <Icon name="table" size={18} />,
      active: activeModule === 'data' || activeModule === 'schema',
      onClick: () => navigateModule('data'),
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

  const resolvedSideBar =
    sidebarOpen && sideBar != null ? <SideBar>{sideBar}</SideBar> : undefined;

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

  const activeNotification = notifications.at(-1);

  const activeAlertBanner =
    topBarBanner ??
    (activeNotification ? (
      <AlertBanner
        variant={activeNotification.variant}
        action={activeNotification.action}
        onDismiss={() => dismissNotification(activeNotification.id)}
      >
        {activeNotification.message}
      </AlertBanner>
    ) : undefined);

  const resolvedTopBarBanner = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <AlertBanner variant="warning">
        Experimental Pre-Beta — Freebase Studio is under active development.
      </AlertBanner>
      {activeAlertBanner}
    </div>
  );

  return (
    <div className={styles.viewport}>
      <AppShell
        topBar={<TopBar banner={resolvedTopBarBanner} />}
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
              <Popover
                open={accountOpen}
                onOpenChange={setAccountOpen}
                minWidth={240}
                role="menu"
                ariaLabel="Account menu"
                anchorClassName={styles.accountAnchor}
                trigger={
                  <UserNavTrigger
                    active={accountOpen}
                    isAuthenticated
                    displayName={userEmail}
                    onClick={() => setAccountOpen((prev) => !prev)}
                  />
                }
              >
                <UserAuthWidget
                  displayName={userEmail.split('@')[0] ?? 'Admin'}
                  email={userEmail}
                  username=""
                  isAdmin={isAdmin}
                  onNavigateSettings={() => navigateFromAccount('settings')}
                  onNavigateUsers={() => navigateFromAccount('users')}
                  onNavigateRoles={() => navigateFromAccount('permissions')}
                  onSignOut={() => {
                    setAccountOpen(false);
                    onSignOut();
                  }}
                />
              </Popover>
            }
          />
        }
        sideBar={resolvedSideBar}
        sideBarResizable
        sideBarWidth={sidebarWidth}
        onSideBarWidthChange={setSidebarWidth}
        brainZone={brainZoneNode}
        brainZoneResizable
        brainZoneWidth={brainZoneWidth}
        onBrainZoneWidthChange={setBrainZoneWidth}
      >
        <FocusPoint overlay={focusOverlay}>{children}</FocusPoint>
      </AppShell>
    </div>
  );
}
