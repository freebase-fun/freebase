import { useState } from "react";
import { Button } from "../primitives/Button";
import { Icon } from "../primitives/Icon";
import { Select, type SelectOption } from "../primitives/Select";
import { Text } from "../primitives/Text";
import styles from "./ProfileAccountSection.module.css";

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

export interface ProfileAccountSectionProps {
  locale?: string;
  localeOptions?: SelectOption[];
  onLocaleChange?: (locale: string) => void;
  onManageAccount?: () => void;
}

export function ProfileAccountSection({
  locale: localeProp,
  localeOptions = DEFAULT_LOCALE_OPTIONS,
  onLocaleChange,
  onManageAccount,
}: ProfileAccountSectionProps) {
  const [internalLocale, setInternalLocale] = useState("en");
  const locale = localeProp ?? internalLocale;

  const handleLocaleChange = (next: string) => {
    if (localeProp === undefined) setInternalLocale(next);
    onLocaleChange?.(next);
  };

  return (
    <div className={styles.root}>
      <div className={styles.row}>
        <div className={styles.rowInfo}>
          <Icon name="shield" size={18} />
          <div>
            <Text preset="body-sm">Security & Account</Text>
            <Text preset="caption" color="muted">
              Manage password, connected accounts, and active sessions.
            </Text>
          </div>
        </div>
        <Button kind="primary" outlined small onClick={onManageAccount}>
          Manage
        </Button>
      </div>

      <div className={styles.row}>
        <div className={styles.rowInfo}>
          <Icon name="globe" size={18} />
          <div>
            <Text preset="body-sm">Interface language</Text>
            <Text preset="caption" color="muted">
              Language used across menus and controls.
            </Text>
          </div>
        </div>
        <Select
          value={locale}
          options={localeOptions}
          onChange={handleLocaleChange}
          small
        />
      </div>
    </div>
  );
}
