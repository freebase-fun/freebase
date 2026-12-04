import styles from "./DisplayTranslations.module.css";

export interface DisplayTranslationsProps {
  languages: { code: string; complete: boolean }[];
}

export function DisplayTranslations({ languages }: DisplayTranslationsProps) {
  const completed = languages.filter((l) => l.complete).length;

  return (
    <span className={styles.wrapper}>
      <span className={styles.badges}>
        {languages.map((lang) => (
          <span
            key={lang.code}
            className={`${styles.badge} ${lang.complete ? styles.complete : styles.incomplete}`}
          >
            {lang.code.toUpperCase()}
          </span>
        ))}
      </span>
      <span className={styles.count}>
        {completed}/{languages.length}
      </span>
    </span>
  );
}
