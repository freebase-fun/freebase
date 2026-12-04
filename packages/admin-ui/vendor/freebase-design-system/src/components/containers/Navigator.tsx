import { type ReactNode, useState } from "react";
import styles from "./Navigator.module.css";
import { TranslationSelector, type LanguageOption } from "../displays/TranslationSelector";
import { ThemeSelector } from "../displays/ThemeSelector";
import type { ThemeId } from "../../styles/themes";

const DEFAULT_LANGUAGE_OPTIONS: LanguageOption[] = [
  { value: "en", label: "English", flag: "🇺🇸" },
  { value: "es", label: "Español", flag: "🇪🇸" },
  { value: "fr", label: "Français", flag: "🇫🇷" },
  { value: "de", label: "Deutsch", flag: "🇩🇪" },
  { value: "pt", label: "Português", flag: "🇧🇷" },
  { value: "it", label: "Italiano", flag: "🇮🇹" },
  { value: "ja", label: "日本語", flag: "🇯🇵" },
  { value: "ko", label: "한국어", flag: "🇰🇷" },
  { value: "zh", label: "中文", flag: "🇨🇳" },
];

export interface NavigatorItem {
  icon: ReactNode;
  active?: boolean;
  onClick?: () => void;
  label?: string;
}

export interface NavigatorProps {
  logo?: ReactNode;
  items?: NavigatorItem[];
  bottomItems?: NavigatorItem[];
  children?: ReactNode;
  userSlot?: ReactNode;
  languageOptions?: LanguageOption[];
  hideLanguageSelector?: boolean;
  hideThemeSelector?: boolean;
  locale?: string;
  onLocaleChange?: (locale: string) => void;
  theme?: ThemeId;
  onThemeChange?: (theme: ThemeId) => void;
  ariaLabel?: string;
  /** Open the theme menu on mount (canvas / preview). */
  themeMenuOpen?: boolean;
  /** Open the language menu on mount (canvas / preview). */
  localeMenuOpen?: boolean;
}

export function Navigator({
  logo,
  items,
  bottomItems,
  children,
  userSlot,
  languageOptions = DEFAULT_LANGUAGE_OPTIONS,
  hideLanguageSelector = false,
  hideThemeSelector = false,
  locale,
  onLocaleChange,
  theme,
  onThemeChange,
  ariaLabel = "Module navigation",
  themeMenuOpen = false,
  localeMenuOpen = false,
}: NavigatorProps) {
  const [internalLang, setInternalLang] = useState("en");
  const currentLang = locale ?? internalLang;

  const handleLangChange = (next: string) => {
    if (locale === undefined) setInternalLang(next);
    onLocaleChange?.(next);
  };

  const showFooter = !hideThemeSelector || !hideLanguageSelector;

  return (
    <nav className={styles.rail} aria-label={ariaLabel}>
      {logo != null ? <div className={styles.logo}>{logo}</div> : null}

      <div className={styles.pill}>
        {children}
        {items?.map((item, i) => (
          <button
            key={i}
            type="button"
            aria-label={item.label}
            title={item.label}
            className={[styles.btn, item.active ? styles.active : ""].filter(Boolean).join(" ")}
            onClick={item.onClick}
          >
            {item.icon}
          </button>
        ))}
        {bottomItems != null && bottomItems.length > 0 ? (
          <>
            <div className={styles.sep} aria-hidden />
            {bottomItems.map((item, i) => (
              <button
                key={`b-${i}`}
                type="button"
                aria-label={item.label}
                title={item.label}
                className={[styles.btn, item.active ? styles.active : ""].filter(Boolean).join(" ")}
                onClick={item.onClick}
              >
                {item.icon}
              </button>
            ))}
          </>
        ) : null}
        {userSlot != null ? <div className={styles.userSlot}>{userSlot}</div> : null}
      </div>

      {showFooter && (
        <div className={styles.footer}>
          {!hideThemeSelector && (
            <ThemeSelector
              placement="right"
              trigger="icon"
              value={theme}
              onChange={onThemeChange}
              defaultOpen={themeMenuOpen}
            />
          )}
          {!hideLanguageSelector && (
            <TranslationSelector
              options={languageOptions}
              value={currentLang}
              onChange={handleLangChange}
              placement="right"
              trigger="icon"
              defaultOpen={localeMenuOpen}
            />
          )}
        </div>
      )}
    </nav>
  );
}
