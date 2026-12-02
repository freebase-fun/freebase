import styles from "./AboutPageView.module.css";

export interface AboutPageViewProps {
  mission?: {
    badge: string;
    title: string;
    titleHighlight: string;
    intro1: string;
    intro2: string;
  };
  story?: {
    title: string;
    paragraph1: string;
    paragraph2: string;
    paragraph3: string;
  };
  actions?: {
    getExtension: string;
    viewOnGitHub: string;
  };
  avatarUrl?: string;
  avatarAlt?: string;
  extensionHref?: string;
  githubHref?: string;
}

const DEFAULT_MISSION = {
  badge: "Our Mission",
  title: "English Learning is Broken.",
  titleHighlight: "FreeTalk is Fixing It.",
  intro1:
    "Learning a new language should be an exciting adventure, not a frustrating chore. But for too long, English learners have been stuck with tools that are overly complex, poorly designed, and just plain boring.",
  intro2:
    "FreeTalk exists to change that. We build simple, beautiful, and effective tools that help you truly understand the language, not just memorize it.",
};

const DEFAULT_STORY = {
  title: "Built for Learners, by a Learner",
  paragraph1:
    "Hey, I'm Eron Powell. After years of teachings students English and pushing myself to learn Chinese with a dozen different apps, boring content, and no actual way to track progress from zero to fluent, I knew there had to be a better way to learn. I'm not a giant corporation; I'm a language learner and software developer, just like many of you.",
  paragraph2:
    "I am creating FreeTalk with a simple goal: to build the tools and mental map I wish I had, and that my students had on my own learning journey. That means clear explanations, real-world examples, and a design that inspires you to keep learning.",
  paragraph3:
    "This project is open-source and community-driven. If you believe in this mission, I invite you to join us!",
};

export function AboutPageView({
  mission = DEFAULT_MISSION,
  story = DEFAULT_STORY,
  actions = { getExtension: "Get the Extension", viewOnGitHub: "View on GitHub" },
  avatarUrl,
  avatarAlt = "Eron Powell, Founder of FreeTalk.fun",
  extensionHref = "https://chromewebstore.google.com/detail/freetalk-dictionary/hklbhgcopmfnjllpiheklhfjdgeiogig",
  githubHref = "https://github.com/orgs/freetalk-fun/repositories",
}: AboutPageViewProps) {
  return (
    <main className={styles.root}>
      <section className={styles.hero}>
        <div className={styles.heroInner}>
          <span className={styles.badge}>{mission.badge}</span>
          <h1 className={styles.title}>
            {mission.title}{" "}
            <span className={styles.highlight}>{mission.titleHighlight}</span>
          </h1>
          <p className={styles.intro}>{mission.intro1}</p>
          <p className={styles.intro}>{mission.intro2}</p>
        </div>
      </section>

      <section className={styles.story}>
        <div className={styles.storyGrid}>
          <div className={styles.avatarWrap}>
            {avatarUrl ? (
              <img src={avatarUrl} alt={avatarAlt} width={400} height={400} className={styles.avatar} />
            ) : null}
          </div>

          <div className={styles.storyContent}>
            <h2 className={styles.storyTitle}>{story.title}</h2>
            <div className={styles.storyBody}>
              <p>{story.paragraph1}</p>
              <p>{story.paragraph2}</p>
              <p className={styles.storyBold}>{story.paragraph3}</p>
            </div>
            <div className={styles.ctaRow}>
              <a href={extensionHref} target="_blank" rel="noopener noreferrer" className={styles.primaryCta}>
                {actions.getExtension}
              </a>
              <a href={githubHref} target="_blank" rel="noopener noreferrer" className={styles.secondaryCta}>
                {actions.viewOnGitHub}
              </a>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
