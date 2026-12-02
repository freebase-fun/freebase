import { useState } from "react";
import { Avatar } from "../primitives/Avatar";
import { Button } from "../primitives/Button";
import { Icon } from "../primitives/Icon";
import { SafeImage } from "../primitives/SafeImage";
import { Select, type SelectOption } from "../primitives/Select";
import { SkeletonLoader } from "../primitives/SkeletonLoader";
import { SubscriptionSection } from "./SubscriptionSection";
import { AIPermissionsSection } from "./AIPermissionsSection";
import { LegalSection } from "./LegalSection";
import styles from "./SettingsView.module.css";

const DEFAULT_LOCALE_OPTIONS: SelectOption[] = [
  { label: "🇺🇸 English", value: "en" },
  { label: "🇪🇸 Español", value: "es" },
  { label: "🇫🇷 Français", value: "fr" },
  { label: "🇩🇪 Deutsch", value: "de" },
  { label: "🇧🇷 Português", value: "pt" },
  { label: "🇮🇹 Italiano", value: "it" },
  { label: "🇯🇵 日本語", value: "ja" },
  { label: "🇰🇷 한국어", value: "ko" },
  { label: "🇨🇳 中文", value: "zh" },
];

export interface SettingsViewProps {
  displayName?: string;
  userEmail?: string;
  avatarUrl?: string;
  locale?: string;
  localeOptions?: SelectOption[];
  loading?: boolean;
  onLocaleChange?: (locale: string) => void;
  onManageAccount?: () => void;
}

export function SettingsView({
  displayName = "Elena Rostova",
  userEmail = "elena@freetalk.app",
  avatarUrl,
  locale: localeProp,
  localeOptions = DEFAULT_LOCALE_OPTIONS,
  loading = false,
  onLocaleChange,
  onManageAccount,
}: SettingsViewProps) {
  const [internalLocale, setInternalLocale] = useState("en");
  const locale = localeProp ?? internalLocale;
  const initial = (displayName[0] ?? userEmail[0] ?? "U").toUpperCase();

  const handleLocaleChange = (next: string) => {
    if (localeProp === undefined) setInternalLocale(next);
    onLocaleChange?.(next);
  };

  return (
    <div className={styles.root}>
      <div className={styles.header}>
        <h1 className={styles.title}>Settings</h1>
        <p className={styles.subtitle}>Manage your account, language, and AI preferences.</p>
      </div>

      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>Profile</h2>
        </div>
        <div className={styles.sectionBody}>
          {loading ? (
            <div className={styles.profileRow}>
              <SkeletonLoader variant="circular" width={64} height={64} />
              <div>
                <SkeletonLoader variant="text" width={140} height={18} />
                <SkeletonLoader variant="text" width={200} height={14} />
              </div>
            </div>
          ) : (
            <div className={styles.profileRow}>
              <Avatar size="lg" shape="round">
                <SafeImage
                  src={avatarUrl}
                  alt={`${displayName} avatar`}
                  className={styles.profileAvatar}
                  fallback={
                    <span className={styles.profileAvatarInitial}>
                      {initial}
                    </span>
                  }
                />
              </Avatar>
              <div>
                <p className={styles.profileName}>{displayName}</p>
                <p className={styles.profileEmail}>{userEmail}</p>
              </div>
            </div>
          )}
        </div>
      </section>

      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>Security & Account</h2>
        </div>
        <div className={styles.sectionBody}>
          <p className={styles.securityDesc}>
            Manage your password, two-factor authentication, and connected social accounts.
          </p>
          <Button kind="primary" onClick={onManageAccount}>
            Manage Account
          </Button>
        </div>
      </section>

      <section className={styles.section}>
        <div className={styles.languageRow}>
          <span className={styles.iconContainer}>
            <Icon name="globe" size={20} />
          </span>
          <div className={styles.languageText}>
            <p className={styles.languageLabel}>Interface Language</p>
            <p className={styles.languageDesc}>Choose the language for menus and translations.</p>
          </div>
          <Select
            value={locale}
            options={localeOptions}
            onChange={handleLocaleChange}
          />
        </div>
      </section>

      <SubscriptionSection />
      <AIPermissionsSection />
      <LegalSection />
    </div>
  );
}
