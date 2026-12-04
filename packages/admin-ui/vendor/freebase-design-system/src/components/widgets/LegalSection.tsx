import { useState } from "react";
import { Icon } from "../primitives/Icon";
import styles from "./LegalSection.module.css";

export interface PolicySection {
  heading: string;
  paragraphs?: string[];
  items?: string[];
}

export interface LegalSectionProps {
  title?: string;
  description?: string;
  policyTitle?: string;
  lastUpdated?: string;
  sections?: PolicySection[];
  contactPrompt?: string;
  contactEmail?: string;
}

const DEFAULT_SECTIONS: PolicySection[] = [
  {
    heading: "1. Information We Collect",
    paragraphs: [
      "We collect account details and learning activity needed to personalize your language study experience.",
    ],
  },
  {
    heading: "2. How We Use Your Data",
    items: [
      "Provide spaced repetition scheduling and progress tracking",
      "Power contextual AI tutoring when enabled in AI Permissions",
    ],
  },
];

export function LegalSection({
  title = "Privacy & Legal",
  description = "Read our privacy policy and terms of service.",
  policyTitle = "Privacy Policy",
  lastUpdated = "2026-01-01",
  sections = DEFAULT_SECTIONS,
  contactPrompt = "Questions? Reach us at",
  contactEmail = "privacy@freebase.fun",
}: LegalSectionProps) {
  const [expanded, setExpanded] = useState(false);

  return (
    <section className={styles.root}>
      <button
        type="button"
        className={styles.trigger}
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <Icon name="lock" size={18} />
        <div className={styles.triggerText}>
          <span className={styles.triggerLabel}>{title}</span>
          <span className={styles.triggerDesc}>{description}</span>
        </div>
        <Icon name={expanded ? "chevron-down" : "chevron-right"} size={16} />
      </button>

      {expanded && (
        <div className={styles.body}>
          <h3 className={styles.policyTitle}>{policyTitle}</h3>
          <p className={styles.lastUpdated}>Last updated: {lastUpdated}</p>

          {sections.map((s, idx) => (
            <div key={idx} className={styles.policySection}>
              <h4 className={styles.policyHeading}>{s.heading}</h4>
              {s.paragraphs?.map((p, i) => (
                <p key={i} className={styles.policyParagraph}>
                  {p}
                </p>
              ))}
              {s.items && (
                <ul className={styles.policyList}>
                  {s.items.map((li, i) => (
                    <li key={i}>{li}</li>
                  ))}
                </ul>
              )}
            </div>
          ))}

          <p className={styles.contact}>
            {contactPrompt}{" "}
            <a href={`mailto:${contactEmail}`}>{contactEmail}</a>
          </p>
        </div>
      )}
    </section>
  );
}
