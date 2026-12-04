import { Icon } from '@ds/components/primitives/Icon';
import { ModuleSidebar, type SidebarRow } from '@ds/components/widgets/ModuleSidebar';
import { AdminAppShell } from '../components/shells/AdminAppShell';
import {
  SettingsWorkspaceWidget,
  type SettingsSectionId,
} from '../components/widgets/SettingsWorkspaceWidget';
import { useAdminShellProps } from '../hooks/useAdminShellProps';

export interface SettingsPageProps {
  section?: string;
  onSelectSection: (section: string) => void;
}

export function SettingsPage({ section, onSelectSection }: SettingsPageProps) {
  const shellProps = useAdminShellProps('settings');
  const activeSection: SettingsSectionId = section === 'health' ? 'health' : 'singleton';

  const sidebarRows: SidebarRow[] = [
    {
      id: 'singleton',
      label: 'Singleton & Realtime',
      icon: <Icon name="sliders" size={14} />,
      active: activeSection === 'singleton',
      onClick: () => onSelectSection('singleton'),
    },
    {
      id: 'health',
      label: 'Health & Schema Sync',
      icon: <Icon name="check-circle" size={14} />,
      active: activeSection === 'health',
      onClick: () => onSelectSection('health'),
    },
  ];

  return (
    <AdminAppShell
      {...shellProps}
      sideBar={<ModuleSidebar title="Settings" rows={sidebarRows} />}
    >
      <SettingsWorkspaceWidget section={activeSection} />
    </AdminAppShell>
  );
}
