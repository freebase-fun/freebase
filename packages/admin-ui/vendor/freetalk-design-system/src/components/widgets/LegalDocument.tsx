import styles from "./LegalDocument.module.css";

export interface LegalDoc {
  title: string;
  lastUpdated: string;
  contactEmail: string;
  contactPrompt: string;
  intro: string;
  sections: {
    heading: string;
    paragraphs?: string[];
    items?: string[];
  }[];
}

export interface LegalDocumentProps {
  doc: LegalDoc;
  homeHref?: string;
  termsHref?: string;
  privacyHref?: string;
}

/** Full-page Terms / Privacy document. */
export function LegalDocument({
  doc,
  homeHref = "/",
  termsHref = "/legal/terms",
  privacyHref = "/legal/privacy",
}: LegalDocumentProps) {
  return (
    <main className={styles.root}>
      <article className={styles.doc}>
        <a href={homeHref} className={styles.back}>
          &larr; Back to FreeTalk
        </a>
        <h1 className={styles.title}>{doc.title}</h1>
        <p className={styles.lastUpdated}>Last updated: {doc.lastUpdated}</p>
        <p className={styles.intro}>{doc.intro}</p>

        {doc.sections.map((section, idx) => (
          <section key={idx} className={styles.section}>
            <h2 className={styles.heading}>{section.heading}</h2>
            {section.paragraphs?.map((p, i) => (
              <p key={i} className={styles.paragraph}>
                {p}
              </p>
            ))}
            {section.items && (
              <ul className={styles.list}>
                {section.items.map((li, i) => (
                  <li key={i}>{li}</li>
                ))}
              </ul>
            )}
          </section>
        ))}

        <p className={styles.contact}>
          {doc.contactPrompt} <a href={`mailto:${doc.contactEmail}`}>{doc.contactEmail}</a>
        </p>

        <nav className={styles.crossLinks}>
          <a href={termsHref}>Terms of Service</a>
          <span aria-hidden>·</span>
          <a href={privacyHref}>Privacy Policy</a>
        </nav>
      </article>
    </main>
  );
}
