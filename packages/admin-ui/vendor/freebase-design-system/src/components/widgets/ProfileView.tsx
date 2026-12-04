import { useState } from "react";
import { ProfileHeader } from "../displays/ProfileHeader";
import { ProfileStats } from "../displays/ProfileStats";
import {
  ProfileContentGrid,
} from "../displays/ProfileContentGrid";
import type { ContentNode } from "../displays/ProfileContentCard";
import { ProfileAbout } from "../displays/ProfileAbout";
import { ProfileHeaderEditor } from "../inputs/ProfileHeaderEditor";
import { ProfileAboutEditor } from "../inputs/ProfileAboutEditor";
import { ProfileAccountSection } from "../inputs/ProfileAccountSection";
import { AIProfileEditor } from "../inputs/AIProfileEditor";
import { SubscriptionSection } from "./SubscriptionSection";
import { LegalSection } from "./LegalSection";
import { Tabs } from "../inputs/Tabs";
import { CollectionControls } from "../inputs/CollectionControls";
import type { FilterFieldDefinition } from "../inputs/FilterBuilder";
import { useCollectionQuery } from "../inputs/collectionQuery";
import { Toggle } from "../primitives/Toggle";
import { Text } from "../primitives/Text";
import styles from "./ProfileView.module.css";

export interface PublicProfileData {
  _id: string;
  _creationTime: number;
  kind?: "human" | "ai" | "service_account";
  name?: string;
  username?: string;
  avatarUrl?: string;
  bio?: string;
  nativeLanguage?: string;
  cefrLevel?: string;
  isPublic?: boolean;
  followerCount: number;
  followingCount: number;
  publishedCount: number;
  creatorProfileId?: string;
  aiPersonality?: {
    systemPrompt?: string;
    defaultModel?: string;
  };
  isStudyBuddy?: boolean;
}

export interface ProfileViewProps {
  profile?: PublicProfileData;
  isOwn?: boolean;
  isOwnedAI?: boolean;
  initialEditMode?: boolean;
  editMode?: boolean;
  onEditModeChange?: (editMode: boolean) => void;
  saveStatus?: "idle" | "saving" | "saved";
  contentItems?: ContentNode[];
  canLoadMoreContent?: boolean;
  onLoadMoreContent?: () => void;
  onSelectContent?: (node: ContentNode) => void;
  onGoToStudio?: () => void;
}

const DEFAULT_PUBLIC_PROFILE: PublicProfileData = {
  _id: "seed-study-buddy",
  _creationTime: 1_735_689_600_000,
  kind: "ai",
  name: "Study Buddy",
  username: "study-buddy",
  bio: "Your AI language learning companion.",
  isPublic: true,
  followerCount: 0,
  followingCount: 0,
  publishedCount: 0,
  isStudyBuddy: true,
};

const CONTENT_FILTER_FIELDS: FilterFieldDefinition[] = [
  {
    id: "type",
    label: "Content type",
    type: "enum",
    operators: ["_eq", "_neq", "_in", "_nin"],
    choices: [
      { label: "Article", value: "article" },
      { label: "Video", value: "video" },
      { label: "Course", value: "course" },
      { label: "Audio", value: "audio" },
      { label: "Post", value: "social_post" },
    ],
  },
  {
    id: "locale",
    label: "Language",
    type: "text",
    operators: ["_eq", "_neq", "_icontains", "_empty", "_nempty"],
  },
  {
    id: "likeCount",
    label: "Likes",
    type: "number",
    operators: ["_eq", "_neq", "_gt", "_gte", "_lt", "_lte", "_between"],
  },
];

const CONTENT_SORT_FIELDS = [
  { id: "publishedAt", label: "Published date", kind: "date" as const },
  { id: "title", label: "Title", kind: "alpha" as const },
  { id: "likeCount", label: "Likes", kind: "numeric" as const },
];

export function ProfileView({
  profile = DEFAULT_PUBLIC_PROFILE,
  isOwn = false,
  isOwnedAI = false,
  initialEditMode = false,
  editMode: controlledEditMode,
  onEditModeChange,
  saveStatus = "idle",
  contentItems = [],
  canLoadMoreContent = false,
  onLoadMoreContent,
  onSelectContent,
  onGoToStudio,
}: ProfileViewProps) {
  const [internalEditMode, setInternalEditMode] = useState(initialEditMode);
  const editMode = controlledEditMode ?? internalEditMode;
  const setEditMode = (next: boolean) => {
    if (controlledEditMode === undefined) setInternalEditMode(next);
    onEditModeChange?.(next);
  };
  const editableAs: "self" | "ai-owner" | null = isOwn
    ? "self"
    : isOwnedAI
      ? "ai-owner"
      : null;

  const isAI = profile.kind === "ai";
  const contentQuery = useCollectionQuery<ContentNode>({
    searchText: (node) => [
      node.title,
      node.summary,
      node.type,
      node.locale,
    ],
    searchPlaceholder: "Search published content…",
    filterFields: CONTENT_FILTER_FIELDS,
    sortFields: CONTENT_SORT_FIELDS,
    sortLabel: "Sort published content",
  });
  const visibleContent = contentQuery.apply(contentItems);

  const tabs = isAI
    ? [
        {
          label: "AI Settings",
          content:
            editableAs === "ai-owner" && editMode ? (
              <AIProfileEditor
                profileId={profile._id}
                systemPrompt={profile.aiPersonality?.systemPrompt}
                defaultModel={profile.aiPersonality?.defaultModel}
                isStudyBuddy={profile.isStudyBuddy}
              />
            ) : (
              <ProfileAbout profile={profile} />
            ),
        },
      ]
    : [
        {
          label: "Published",
          content: (
            <>
              <div className={styles.contentControls}>
                <CollectionControls {...contentQuery.controls} />
              </div>
              <ProfileContentGrid
                authorId={profile._id}
                isOwn={editableAs === "self"}
                items={visibleContent}
                canLoadMore={canLoadMoreContent}
                onLoadMore={onLoadMoreContent}
                onSelectContent={onSelectContent}
                onGoToStudio={onGoToStudio}
                emptyTitle={
                  contentQuery.active ? "No matching published content." : undefined
                }
              />
            </>
          ),
        },
        {
          label: "About",
          content:
            editableAs === "self" && editMode ? (
              <>
                <ProfileAboutEditor />
                <div className={styles.accountSettings}>
                  <ProfileAccountSection />
                  <SubscriptionSection />
                  <LegalSection />
                </div>
              </>
            ) : (
              <ProfileAbout profile={profile} />
            ),
        },
      ];

  return (
    <div className={styles.container}>
      {editableAs && (
        <div className={styles.toolbar}>
          <Toggle
            checked={editMode}
            onChange={setEditMode}
            label={editMode ? "Preview" : "Edit profile"}
          />
          {saveStatus !== "idle" && (
            <Text preset="caption" color="muted" role="status" aria-live="polite">
              {saveStatus === "saving" ? "Saving..." : "Saved"}
            </Text>
          )}
        </div>
      )}

      {editableAs && editMode ? (
        <ProfileHeaderEditor profile={profile} hideHumanFields={isAI} />
      ) : (
        <ProfileHeader profile={profile} isOwn={!!editableAs} />
      )}

      {!isAI && (
        <ProfileStats
          profileId={profile._id}
          publishedCount={profile.publishedCount}
        />
      )}

      <Tabs tabs={tabs} />
    </div>
  );
}
