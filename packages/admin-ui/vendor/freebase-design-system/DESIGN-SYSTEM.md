# Unified Component Taxonomy — Five Levels

Every element at every scale is a **discrete thing** — with its own well-defined boundary and reason for existing.

- **L1 Shell** (`shells/`) — The page wrapper or structure. Defines slots for Containers.
- **L2 Containers** (`containers/`) — Dedicated screen regions that serve a specific type of activity.
- **L3 Widgets** (`widgets/`) — A complete task that combines Parts into input + output working together.
- **L4 Parts** (`inputs/`, `displays/`) — Single-direction components that either capture input (`inputs/`) or show data (`displays/`).
- **L5 Primitives** (`primitives/`) — Content-agnostic building blocks (`Button`, `Card`, `Icon`, `Input`, `List`, `Dialog`, `Text`, etc.).

---

## L1 — Shell

The entire page. Defines slots for Containers.
One Shell per screen. Everything else lives inside it.

```
AppShell
├── TopBar           slot
├── Navigator        slot
├── SideBar          slot
├── FocusPoint       slot
└── BrainZone        slot (also aliased as StudyBuddy)
```

---

## L2 — Container

A dedicated place on screen where a specific type of activity happens.
Each Container is a slot in the Shell. Containers hold Widgets.

```
TopBar
  Dismissable alert strip for promos, system notices, reminders.
  Logo anchor. Platform-wide announcements.

Navigator
  Global navigator rail.
  Module nav, login/logout, language selector, theme selector, avatar.
  Always present. Defines "where am I in the app?"

SideBar
  Contextual selector.
  Second nav, filters, message list, article selector,
  course browser, saved words list, etc.
  Changes based on what module you're in.

FocusPoint
  Main content area. The primary task at hand.
  What renders here depends on the user's current activity:
  ├── Dashboard          — understand your progress
  ├── ContentBrowser     — browse things to look at
  ├── CourseLanding      — view a course syllabus and progress
  ├── JourneyLanding     — view a learning journey
  ├── ArticleViewer      — read an article
  ├── VideoContent       — watch & learn
  ├── AudioContent       — listen & learn
  ├── ExerciseShell      — practice exercises
  ├── ContentDrafter     — create content
  └── StudioDocumentList — manage documents

StudyBuddy (BrainZone)
  Companion panel for the FocusPoint.
  Tab-based slot system — panels change by context:
  ├── ChatWidget         — talk about what you're working on
  ├── DetailsWidget      — inspect the current item
  ├── TranscriptWidget   — follow along with video/audio
  └── LessonWidget       — see what's next in the lesson
```

---

## L3 — Widget

A complete functional tool. Combines Parts (`inputs/` and `displays/`) into an
end-to-end user task (input AND output working together). Self-contained — you
can complete a task with a Widget alone.

**Layouts** (`widgets/layouts/`) are a sub-category of Widget — the browse + select
pattern (`LayoutTabular`, `LayoutCards`, `LayoutKanban`, `LayoutCalendar`, `LayoutMap`,
`ContentBrowser`, `DiscussionList`, `FileDrawer`).

```
LAYOUT WIDGETS (browse + select)
  ContentBrowser          — browse & discover content
  CourseContents          — course syllabus / lesson list
  DiscussionList          — browse conversations
  FileDrawer              — browse files
  LayoutTabular           — table browse view
  LayoutCards             — card grid browse view
  LayoutKanban            — board columns browse view
  LayoutCalendar          — calendar browse view
  LayoutMap               — map browse view

FEATURE WIDGETS (complete tools)
  ChatWidget              — AI/human conversation
    ├── ChatBubble            [L4 display, slot-based]
    └── ChatInputBar          [L4 input]

  Dashboard               — progress overview
    ├── StatCard              [L4 display]
    └── progress & course rows

  CourseLanding           — course overview & syllabus
    ├── LP2DStackedBars       [L4 display]
    └── LessonRow             [L4 display]

  JourneyLanding          — multi-course learning path
    └── CourseRow             [L4 display]

  ArticleViewer           — read an article
  VideoContent            — video player + captions + controls
  AudioContent            — audio player + waveform + controls
  ExerciseShell           — exercise wrapper + transport bar
  ContentDrafter          — rich-text drafting studio
  BlockNoteEditor         — block-based document editor
  StudioDocumentList      — filterable document manager
  DetailsWidget           — item inspector
  TranscriptWidget        — synced media transcript
  LessonWidget            — lesson & step outline
```

---

## L4 — Part (`inputs/` & `displays/`)

Single-direction: **input OR output**, never both.
Alone, a Part does one job — Widgets combine Parts into a complete workflow.

Two folders:

```
DISPLAYS (`src/components/displays/` — output: renders data, cards, rows, or charts)
  Record & Content Displays:
    ChatBubble                slot-based message bubble
    DiscussionAvatar          user/AI avatar with fallback badge
    TranscriptSegment         timestamped transcript row
    CourseCard                course preview card
    CourseRow                 compact course list row
    ExploreContentCard        media/content card with type badge
    ContentCard               generic content preview card
    CategoryItem              sidebar category row
    ConversationRow           human chat thread row
    AIConversationRow         AI chat thread row
    LessonRow                 lesson syllabus row
    FileRow / FolderRow       file browser rows
    NotificationItem          notification row
    ReviewItem                vocabulary review row
    DictionaryEntry           dictionary headword + senses
    WordDetail / WordTooltip  word lookup & hover tooltip
    MeaningContent            definition + examples display
    InteractiveSentence       clickable/hoverable sentence
    GapSentence               fill-in-the-blank sentence
    GapContentDisplay         gap exercise card body
    SpeakingContentDisplay    speaking exercise card body
    TranslationContentDisplay translation exercise card body
    SentenceExamplesNav       example sentences carousel
    SubtitleDisplay           dual-language subtitle overlay
    DrilldownBitePanel        drilldown card panel
    DrilldownOverlay          stacked drilldown overlay
    ErdTable                  schema table card
    ScoreBadge                1–4 self-score badge
    TranslationSelector       language picker display
    ThemeSelector             theme switcher

  Stats, Tables, & Charts:
    StatCard                  metric card with icon or trend chip
    QuotaBar                  usage quota bar
    DataTable                 sortable/selectable data table
    LP2DStackedBars           stacked mastery bar chart
    BarChart                  vertical bar chart
    LineChart                 SVG line chart
    PieChart                  donut / pie chart
    TimeSeries                time-series area/line chart
    Meter                     radial gauge meter
    MetricList                labeled metric rows with trends
    SummaryList               icon + label + value list
    DisplayLabel              styled text label

INPUTS (`src/components/inputs/` — input: captures a value or action from the user)
  App & Media Inputs:
    ChatInputBar              text + file + voice message composer
    RecordingBar              live mic recorder with waveform playback
    VoiceRecorder             compact voice recorder
    WritingInput              multi-line exercise writing input
    McqOptions                multiple-choice option buttons
    SelfScoreGrid             1–4 self-grading buttons
    MediaPlaybackControls     scrubber + speed + volume + caption toggles
    TransportBar              exercise bottom navigation bar
    SearchBar                 search input with clear button
    FilterPanel               toggleable filter chip bar
    ModelSelector             AI model dropdown
    EmojiPicker               emoji search + picker
    FancySelect               card-style option selector
    FileUpload                drag-and-drop file uploader
    ExploreCategories         category filter list
    SettingsCategories        settings section nav list
    ItemGroup                 selection group controller
    Menu                      action menu
    Pagination                page number controls
    Tabs                      tab bar + panel switcher
    InputGroupTabs            tabbed field group

  Form & Schema Inputs (`Input*`):
    InputBoolean              toggle switch
    InputDatetime             date/time picker
    InputSlider               range slider input
    InputTags                 tag chip input
    InputFile / InputFiles    single & multi-file inputs
    InputFileImage            image file input
    InputMap                  interactive Leaflet map input
    InputCode                 CodeMirror code editor
    InputHash                 hashed value input
    InputMultiline            multiline text input
    InputRichTextHtml         TipTap HTML rich-text editor
    InputRichTextMd           CodeMirror Markdown editor
    InputBlockEditor          BlockNote block editor
    InputAutocompleteApi      autocomplete input
    InputSelectColor          color swatch picker
    InputSelectIcon           icon picker
    InputSelectRadio          radio group input
    InputSelectDropdownM2o    many-to-one dropdown
    InputSelectMultipleCheckbox      checkbox group
    InputSelectMultipleCheckboxTree  hierarchical checkbox tree
    InputSelectMultipleDropdown      multi-select dropdown
    InputCollectionItemDropdown         collection item picker
    InputCollectionItemMultipleDropdown multi-collection item picker
    InputList / InputRepeater           repeatable row inputs
    InputListO2m / InputListO2mTreeView one-to-many list & tree inputs
    InputListM2m / InputListM2a         many-to-many & many-to-any inputs
    InputTranslations         per-locale translation fields
    InputVariable             editable variable field
    InputRelationalVariable   relational item variable selector
```

---

## L5 — Primitive (`src/components/primitives/`)

Content-agnostic building blocks. The smallest components we abstract to use
everywhere. Zero domain knowledge and no opinion about what data they render.

**The test:** If it knows about a specific domain shape (courses, messages,
exercises, charts), it's a Part (L4). If it's a general-purpose UI mechanism
that anything can use, it's a Primitive (L5).

```
VISUAL & TYPOGRAPHY ATOMS
  Text            Icon            IconFile        Logo
  Avatar          SafeImage       Badge           Chip
  ChipGroup       Divider         DotIndicator    Highlight
  StatusIndicator ProgressLinear  ProgressCircular
  SkeletonLoader  WaveformCanvas  TextOverflow

INTERACTIVE & FORM ATOMS
  Button          IconButton      AudioPlayButton
  Input           Textarea        Checkbox
  Radio           Select          Slider
  Toggle          DropZone        Tooltip
  Hover           DropdownMenu    Popover

SURFACES, CONTAINERS, & OVERLAYS
  Card            Sheet           Detail
  Dialog          ConfirmDialog   Overlay
  List            ListRow         Item
  Breadcrumb      Reveal          SlideTransition

FEEDBACK & BANNERS
  AlertBanner     Banner          Notice          StatusMessage

ATOMIC VALUE FORMATTERS (`Display*`)
  DisplayBoolean          DisplayColor            DisplayDatetime
  DisplayFile             DisplayFilesize         DisplayFormattedJsonValue
  DisplayFormattedValue   DisplayHash             DisplayIcon
  DisplayImage            DisplayLabels           DisplayMimeType
  DisplayRating           DisplayRaw              DisplayRelatedValues
  DisplayCollection       DisplayTranslations     DisplayUser

GROUP & PRESENTATION WRAPPERS
  GroupAccordion          GroupDetail             GroupRaw
  PresentationDivider     PresentationHeader      PresentationLinks
  PresentationNotice
```

All dropdowns use the L5 `Popover` behavior: outside click closes the active
panel, Escape closes the deepest open panel first, and nested panels do not
close their parent.

---

## Folder Structure & Strict Import Rules

Every component is a co-located pair (`ComponentName.tsx` + `ComponentName.module.css`),
and imports strictly flow top-down (`Shell → Container → Widget → Part → Primitive`),
enforced automatically by `pnpm run lint` (`eslint-plugin-boundaries`):

```
src/components/
├── shells/           L1 — AppShell
├── containers/       L2 — TopBar, Navigator, SideBar, FocusPoint, StudyBuddy
├── widgets/          L3 — ChatWidget, Dashboard, CourseLanding, etc. (+ widgets/layouts/)
├── inputs/           L4 Part (Input) — ChatInputBar, SearchBar, Tabs, Input*, etc.
├── displays/         L4 Part (Output) — ChatBubble, StatCard, DataTable, BarChart, etc.
├── primitives/       L5 — Button, Icon, Text, Card, Dialog, Display*, etc.
└── providers/        Shared React contexts (ExerciseTranslationProvider)
```
