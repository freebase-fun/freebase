import { useState } from "react";
import { Input } from "../primitives/Input";
import styles from "./InputTranslations.module.css";

export interface TranslationLanguage {
  code: string;
  name: string;
}

export interface TranslationField {
  key: string;
  label: string;
}

export interface InputTranslationsProps {
  languages?: TranslationLanguage[];
  fields?: TranslationField[];
  values?: Record<string, Record<string, string>>;
  onChange?: (langCode: string, fieldKey: string, value: string) => void;
}

export function InputTranslations({
  languages = [],
  fields = [],
  values,
  onChange,
}: InputTranslationsProps) {
  const [activeCode, setActiveCode] = useState(languages[0]?.code ?? "");

  return (
    <div className={styles.wrapper}>
      <div className={styles.tabBar}>
        {languages.map((lang) => (
          <button
            key={lang.code}
            type="button"
            className={`${styles.tab} ${lang.code === activeCode ? styles.tabActive : ""}`}
            onClick={() => setActiveCode(lang.code)}
          >
            {lang.code.toUpperCase()}
          </button>
        ))}
      </div>
      <div className={styles.panel}>
        {fields.map((field) => (
          <div key={field.key} className={styles.field}>
            <label className={styles.fieldLabel}>{field.label}</label>
            <Input
              placeholder={`${field.label} (${activeCode.toUpperCase()})`}
              value={values?.[activeCode]?.[field.key] ?? ""}
              onChange={(e) => onChange?.(activeCode, field.key, (e.target as HTMLInputElement).value)}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
