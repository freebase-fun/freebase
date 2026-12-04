import { ExploreContentCard } from "../displays/ExploreContentCard";
import { ContentSection } from "../displays/ContentSection";
import { ProfileCarouselCard, type ProfileCardData } from "../displays/ProfileCarouselCard";
import { Logo } from "../primitives/Logo";
import styles from "./ExploreHub.module.css";

export interface PublicCourse {
  _id: string;
  title?: string;
  description?: string;
  coverImageUrl?: string;
  tags?: string[];
  estimatedMinutes?: number;
  lessonCount?: number;
}

export interface PublicArticle {
  _id: string;
  title?: string;
  description?: string;
  coverImageUrl?: string;
  tags?: string[];
  slug?: string;
  publishedAt?: number;
}

export interface PublicVideo {
  _id: string;
  title?: string;
  description?: string;
  coverImageUrl?: string;
  thumbnailUrl?: string;
  youtubeVideoId?: string;
  tags?: string[];
  duration?: number;
}

export interface PublicJourney {
  _id: string;
  title?: string;
  description?: string;
  coverImageUrl?: string;
  courseCount: number;
}

export type ExploreFilter =
  | "all"
  | "journeys"
  | "courses"
  | "articles"
  | "videos"
  | "audio";

export interface ExploreHubProps {
  courses?: PublicCourse[];
  articles?: PublicArticle[];
  videos?: PublicVideo[];
  journeys?: PublicJourney[];
  profiles?: ProfileCardData[];
  filter?: ExploreFilter;
  basePath?: string;
  tagline?: string;
  onSelectContent?: (type: string, id: string) => void;
  onSelectProfile?: (profile: ProfileCardData) => void;
}

function buildJourneyMeta(courseCount: number): string {
  return `${courseCount} ${courseCount === 1 ? "course" : "courses"}`;
}

function buildCourseMeta(lessonCount?: number, estimatedMinutes?: number): string | undefined {
  const parts: string[] = [];
  if (lessonCount && lessonCount > 0) {
    parts.push(`${lessonCount} ${lessonCount === 1 ? "lesson" : "lessons"}`);
  }
  if (estimatedMinutes && estimatedMinutes > 0) {
    parts.push(`${estimatedMinutes} min`);
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

const DEFAULT_COURSES: PublicCourse[] = [
  {
    _id: "c1",
    title: "Conversational Fluency in Everyday Cafes",
    description: "Master natural ordering, small talk, and polite idioms.",
    tags: ["B1", "Speaking"],
    lessonCount: 6,
    estimatedMinutes: 45,
  },
];

const DEFAULT_ARTICLES: PublicArticle[] = [
  {
    _id: "a1",
    title: "The Science of Spaced Repetition in Real Contexts",
    description: "How stories and dialogues anchor new words in long-term memory.",
    slug: "spaced-repetition-in-context",
    tags: ["B2", "Reading"],
    publishedAt: Date.now() - 86_400_000 * 2,
  },
];

const DEFAULT_VIDEOS: PublicVideo[] = [
  {
    _id: "v1",
    title: "A Morning Walk Through Madrid",
    description: "Listen to authentic street interviews with dual subtitles.",
    tags: ["A2", "Listening"],
    duration: 360,
  },
];

const DEFAULT_JOURNEYS: PublicJourney[] = [
  {
    _id: "j1",
    title: "Zero to Confident Traveler",
    description: "A step-by-step path through real travel situations.",
    courseCount: 4,
  },
];

export function ExploreHub({
  courses = DEFAULT_COURSES,
  articles = DEFAULT_ARTICLES,
  videos = DEFAULT_VIDEOS,
  journeys = DEFAULT_JOURNEYS,
  profiles = [],
  filter = "all",
  basePath = "/explore",
  tagline = "Learn naturally through stories, videos, and conversations.",
  onSelectContent,
  onSelectProfile,
}: ExploreHubProps) {
  const show = (section: ExploreFilter) => filter === "all" || filter === section;

  const handleNav = (e: React.MouseEvent, type: string, id: string) => {
    if (onSelectContent) {
      e.preventDefault();
      onSelectContent(type, id);
    }
  };

  return (
    <div className={styles.root}>
      <div className={styles.hero}>
        <h1 className={styles.heroTitle}>
          <Logo size="lg" />
        </h1>
        <p className={styles.heroSubtitle}>{tagline}</p>
      </div>

      {filter === "all" && profiles.length > 0 && (
        <ContentSection label="People">
          {profiles.map((p) => (
            <ProfileCarouselCard
              key={p._id}
              profile={p}
              onClick={onSelectProfile}
            />
          ))}
        </ContentSection>
      )}

      <div className={styles.content}>
        {show("journeys") && journeys.length > 0 && (
          <ContentSection label="Learning Journeys">
            {journeys.map((j) => (
              <a
                key={j._id}
                href={`${basePath}/journeys/${j._id}`}
                className={styles.cardLink}
                onClick={(e) => handleNav(e, "journey", j._id)}
              >
                <ExploreContentCard
                  type="journey"
                  title={j.title ?? ""}
                  description={j.description}
                  coverImageUrl={j.coverImageUrl}
                  meta={buildJourneyMeta(j.courseCount)}
                />
              </a>
            ))}
          </ContentSection>
        )}

        {show("courses") && courses.length > 0 && (
          <ContentSection label="Courses">
            {courses.map((c) => (
              <a
                key={c._id}
                href={`${basePath}/courses/${c._id}`}
                className={styles.cardLink}
                onClick={(e) => handleNav(e, "course", c._id)}
              >
                <ExploreContentCard
                  type="course"
                  title={c.title ?? ""}
                  description={c.description}
                  coverImageUrl={c.coverImageUrl}
                  meta={buildCourseMeta(c.lessonCount, c.estimatedMinutes)}
                  tags={c.tags}
                />
              </a>
            ))}
          </ContentSection>
        )}

        {show("articles") && articles.length > 0 && (
          <ContentSection label="Articles">
            {articles.map((a) => (
              <a
                key={a._id}
                href={`${basePath}/articles/${a.slug ?? a._id}`}
                className={styles.cardLink}
                onClick={(e) => handleNav(e, "article", a.slug ?? a._id)}
              >
                <ExploreContentCard
                  type="article"
                  title={a.title ?? ""}
                  description={a.description}
                  coverImageUrl={a.coverImageUrl}
                  meta={undefined}
                  tags={a.tags}
                />
              </a>
            ))}
          </ContentSection>
        )}

        {show("videos") && videos.length > 0 && (
          <ContentSection label="Videos">
            {videos.map((v) => (
              <a
                key={v._id}
                href={`${basePath}/videos/${v._id}`}
                className={styles.cardLink}
                onClick={(e) => handleNav(e, "video", v._id)}
              >
                <ExploreContentCard
                  type="video"
                  title={v.title ?? ""}
                  description={v.description}
                  coverImageUrl={v.coverImageUrl ?? v.thumbnailUrl}
                  meta={v.duration ? `${Math.ceil(v.duration / 60)} min` : undefined}
                  tags={v.tags}
                />
              </a>
            ))}
          </ContentSection>
        )}

        {filter === "audio" && (
          <div className={styles.empty}>
            <p className={styles.emptyText}>No audio available yet — check back soon!</p>
          </div>
        )}
      </div>
    </div>
  );
}
