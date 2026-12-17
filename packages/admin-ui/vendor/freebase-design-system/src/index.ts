import "./styles/tokens.css";

// ── Design Tokens & Themes ──
export * from "./styles/tokens";
export * from "./styles/themes";

// ── Hooks ──
export * from "./hooks/useMicRecorder";

// ── Components (L1–L5) ──
export { FocusPoint, FocusPointOverlay } from "./components/containers/FocusPoint";
export type {
  FocusPointProps,
  FocusPointOverlayProps,
} from "./components/containers/FocusPoint";
export { Navigator } from "./components/containers/Navigator";
export type { NavigatorItem, NavigatorProps } from "./components/containers/Navigator";
export { SideBar } from "./components/containers/SideBar";
export type { SideBarProps } from "./components/containers/SideBar";
export { BrainZone } from "./components/containers/BrainZone";
export type { BrainZoneTab, BrainZoneProps } from "./components/containers/BrainZone";
export { StudyBuddy } from "./components/containers/StudyBuddy";
export type { StudyBuddyTab, StudyBuddyProps } from "./components/containers/StudyBuddy";
export { TopBar } from "./components/containers/TopBar";
export type { TopBarProps } from "./components/containers/TopBar";
export { AIConversationRow } from "./components/displays/AIConversationRow";
export type { AIConversationRowProps } from "./components/displays/AIConversationRow";
export { BarChart } from "./components/displays/BarChart";
export type { BarChartItem, BarChartProps } from "./components/displays/BarChart";
export { CategoryItem } from "./components/displays/CategoryItem";
export type { CategoryItemProps } from "./components/displays/CategoryItem";
export { ChatBubble } from "./components/displays/ChatBubble";
export type { ChatBubbleProps } from "./components/displays/ChatBubble";
export { ContentCard } from "./components/displays/ContentCard";
export type { ContentCardProps } from "./components/displays/ContentCard";
export { ConversationRow } from "./components/displays/ConversationRow";
export type { ConversationRowProps } from "./components/displays/ConversationRow";
export { CourseCard } from "./components/displays/CourseCard";
export type { CourseCardProps } from "./components/displays/CourseCard";
export { CourseRow } from "./components/displays/CourseRow";
export type { CourseRowProps } from "./components/displays/CourseRow";
export { DataTable } from "./components/displays/DataTable";
export type {
  DataCellEditContext,
  DataColumn,
  DataTableDisplayMode,
  DataTableProps,
} from "./components/displays/DataTable";
export { DictionaryEntry } from "./components/displays/DictionaryEntry";
export type { DictionaryEntryProps } from "./components/displays/DictionaryEntry";
export { DiscussionAvatar } from "./components/displays/DiscussionAvatar";
export type { DiscussionAvatarProps } from "./components/displays/DiscussionAvatar";
export { DisplayLabel } from "./components/displays/DisplayLabel";
export type { DisplayLabelProps } from "./components/displays/DisplayLabel";
export { DrilldownBitePanel } from "./components/displays/DrilldownBitePanel";
export type { DrilldownBitePanelProps } from "./components/displays/DrilldownBitePanel";
export { DrilldownOverlay } from "./components/displays/DrilldownOverlay";
export type { DrilldownOverlayProps } from "./components/displays/DrilldownOverlay";
export { ErdTable } from "./components/displays/ErdTable";
export type { ErdField, ErdIndex, ErdStatus, ErdTableProps } from "./components/displays/ErdTable";
export { ErdFieldRow, normalizeErdType } from "./components/displays/ErdFieldRow";
export type {
  ErdColumnDef,
  ErdFieldRowProps,
  ErdForeignKeyTargetOption,
} from "./components/displays/ErdFieldRow";
export { ErdFieldEditor, ERD_TYPE_OPTIONS, ERD_KEY_OPTIONS } from "./components/inputs/ErdFieldEditor";
export type { ErdFieldEditorProps } from "./components/inputs/ErdFieldEditor";
export { ErdIndexRow, parseIndexFields, formatIndexFields } from "./components/displays/ErdIndexRow";
export type { ErdIndexDef, ErdIndexRowProps } from "./components/displays/ErdIndexRow";
export { ErdIndexEditor } from "./components/inputs/ErdIndexEditor";
export type { ErdIndexEditorProps } from "./components/inputs/ErdIndexEditor";
export {
  ErdTableWidget,
  DEFAULT_ERD_COLUMNS,
  DEFAULT_ERD_INDEXES,
  convertErdFieldsToColumns,
  inferTableNameFromFields,
} from "./components/widgets/ErdTableWidget";
export type {
  ErdTableCommitPayload,
  ErdTableWidgetProps,
} from "./components/widgets/ErdTableWidget";
export { ExploreContentCard } from "./components/displays/ExploreContentCard";
export type { ExploreContentType, ExploreContentCardProps } from "./components/displays/ExploreContentCard";
export { FileRow } from "./components/displays/FileRow";
export type { FileRowProps } from "./components/displays/FileRow";
export { FolderRow } from "./components/displays/FolderRow";
export type { FolderRowProps } from "./components/displays/FolderRow";
export { GapContentDisplay } from "./components/displays/GapContentDisplay";
export type { ContextExample, GapContentDisplayProps } from "./components/displays/GapContentDisplay";
export { GapSentence } from "./components/displays/GapSentence";
export type { GapSentenceProps } from "./components/displays/GapSentence";
export { InteractiveSentence } from "./components/displays/InteractiveSentence";
export type { InteractiveSentenceProps } from "./components/displays/InteractiveSentence";
export { LP2DStackedBars, buildLP2DData } from "./components/displays/LP2DStackedBars";
export type { LP2DStackedBarsData, LP2DStackedBarsProps } from "./components/displays/LP2DStackedBars";
export { LessonRow } from "./components/displays/LessonRow";
export type { LessonRowProps } from "./components/displays/LessonRow";
export { LineChart } from "./components/displays/LineChart";
export type { LineChartPoint, LineChartProps } from "./components/displays/LineChart";
export { MeaningContent } from "./components/displays/MeaningContent";
export type { MeaningContentProps } from "./components/displays/MeaningContent";
export { Meter } from "./components/displays/Meter";
export type { MeterProps } from "./components/displays/Meter";
export { MetricList } from "./components/displays/MetricList";
export type { MetricRow, MetricListProps } from "./components/displays/MetricList";
export { NotificationItem } from "./components/displays/NotificationItem";
export type { NotificationItemProps } from "./components/displays/NotificationItem";
export { PieChart } from "./components/displays/PieChart";
export type { PieSegment, PieChartProps } from "./components/displays/PieChart";
export { QuotaBar } from "./components/displays/QuotaBar";
export type { QuotaBarProps } from "./components/displays/QuotaBar";
export { ReviewItem } from "./components/displays/ReviewItem";
export type { ReviewItemProps } from "./components/displays/ReviewItem";
export { ScoreBadge } from "./components/displays/ScoreBadge";
export type { ScoreBadgeProps } from "./components/displays/ScoreBadge";
export { SentenceExamplesNav } from "./components/displays/SentenceExamplesNav";
export type { SentenceExample, SentenceExamplesNavProps } from "./components/displays/SentenceExamplesNav";
export { SpeakingContentDisplay } from "./components/displays/SpeakingContentDisplay";
export type { SpeakingContentDisplayProps } from "./components/displays/SpeakingContentDisplay";
export { StatCard, PanelMetric } from "./components/displays/StatCard";
export type { StatCardTrend, StatCardProps, PanelMetricProps } from "./components/displays/StatCard";
export { SubtitleDisplay } from "./components/displays/SubtitleDisplay";
export type { SubtitleDisplayProps } from "./components/displays/SubtitleDisplay";
export { SummaryList } from "./components/displays/SummaryList";
export type { ListItem, SummaryListProps } from "./components/displays/SummaryList";
export { ThemeSelector } from "./components/displays/ThemeSelector";
export type { ThemeOption, ThemeSelectorProps } from "./components/displays/ThemeSelector";
export { TimeSeries } from "./components/displays/TimeSeries";
export type { TimeSeriesPoint, TimeSeriesProps } from "./components/displays/TimeSeries";
export { TranscriptSegment } from "./components/displays/TranscriptSegment";
export type { TranscriptSegmentProps } from "./components/displays/TranscriptSegment";
export { TranslationContentDisplay } from "./components/displays/TranslationContentDisplay";
export type { TranslationContentDisplayProps } from "./components/displays/TranslationContentDisplay";
export { TranslationSelector } from "./components/displays/TranslationSelector";
export type { LanguageOption, TranslationSelectorProps } from "./components/displays/TranslationSelector";
export { WordDetail } from "./components/displays/WordDetail";
export type { WordDetailProps } from "./components/displays/WordDetail";
export { useWordDrilldown, WordDrilldownProvider } from "./components/displays/WordDrilldownProvider";
export type { DrilldownFrame } from "./components/displays/WordDrilldownProvider";
export { WordTooltip } from "./components/displays/WordTooltip";
export type { WordTooltipData, TooltipCoords, WordTooltipProps } from "./components/displays/WordTooltip";
export { ChatInputBar } from "./components/inputs/ChatInputBar";
export type { ModelOption, PendingFile, ChatInputBarProps } from "./components/inputs/ChatInputBar";
export { EmojiPicker } from "./components/inputs/EmojiPicker";
export type { EmojiPickerProps } from "./components/inputs/EmojiPicker";
export { ExploreCategories } from "./components/inputs/ExploreCategories";
export type { ExploreCategoryItem, ExploreCategoriesProps } from "./components/inputs/ExploreCategories";
export { FancySelect } from "./components/inputs/FancySelect";
export type { FancySelectOption, FancySelectProps } from "./components/inputs/FancySelect";
export { FileUpload } from "./components/inputs/FileUpload";
export type { UploadedFile, FileUploadProps } from "./components/inputs/FileUpload";
export {
  CollectionControl,
  SortControl,
  GroupControl,
  CardSortControl,
} from "./components/inputs/CollectionControl";
export type {
  CollectionControlOption,
  CollectionControlProps,
  SortControlProps,
  GroupControlProps,
  CardSortControlProps,
} from "./components/inputs/CollectionControl";
export { CollectionControls } from "./components/inputs/CollectionControls";
export type {
  CollectionControlsProps,
  CollectionFilterControl,
  CollectionSearchControl,
  CollectionSortControl as CollectionSortControlConfig,
  CollectionSortField,
  CollectionSortRule,
} from "./components/inputs/CollectionControls";
export { CreateMenu } from "./components/inputs/CreateMenu";
export type { CreateMenuItem, CreateMenuProps } from "./components/inputs/CreateMenu";
export { FilterBar } from "./components/inputs/FilterBar";
export type { FilterBarProps } from "./components/inputs/FilterBar";
export {
  FilterBuilder,
  countFilterRules,
  isFilterTreeValid,
} from "./components/inputs/FilterBuilder";
export type {
  FilterBuilderProps,
  FilterChoice,
  FilterFieldDefinition,
  FilterFieldType,
  FilterGroupValue,
  FilterNodeValue,
  FilterOperator,
  FilterRuleValue,
  FilterScalarValue,
  FilterValue,
} from "./components/inputs/FilterBuilder";
export { FilterPanel } from "./components/inputs/FilterPanel";
export type { FilterItem, FilterPanelProps } from "./components/inputs/FilterPanel";
export { FormField } from "./components/inputs/FormField";
export type { FormFieldProps } from "./components/inputs/FormField";
export { InputAutocompleteApi } from "./components/inputs/InputAutocompleteApi";
export type { InputAutocompleteApiProps } from "./components/inputs/InputAutocompleteApi";
export { InputBlockEditor } from "./components/inputs/InputBlockEditor";
export type { InputBlockEditorProps } from "./components/inputs/InputBlockEditor";
export { InputBoolean } from "./components/inputs/InputBoolean";
export type { InputBooleanProps } from "./components/inputs/InputBoolean";
export { InputCode } from "./components/inputs/InputCode";
export type { InputCodeProps } from "./components/inputs/InputCode";
export { InputCollectionItemDropdown } from "./components/inputs/InputCollectionItemDropdown";
export type { CollectionItem, InputCollectionItemDropdownProps } from "./components/inputs/InputCollectionItemDropdown";
export { InputCollectionItemMultipleDropdown } from "./components/inputs/InputCollectionItemMultipleDropdown";
export type { InputCollectionItemMultipleDropdownProps } from "./components/inputs/InputCollectionItemMultipleDropdown";
export { InputDatetime } from "./components/inputs/InputDatetime";
export type { InputDatetimeProps } from "./components/inputs/InputDatetime";
export { InputFile } from "./components/inputs/InputFile";
export type { InputFileProps } from "./components/inputs/InputFile";
export { InputFileImage } from "./components/inputs/InputFileImage";
export type { InputFileImageProps } from "./components/inputs/InputFileImage";
export { InputFiles } from "./components/inputs/InputFiles";
export type { FileItem, InputFilesProps } from "./components/inputs/InputFiles";
export { InputGroupTabs } from "./components/inputs/InputGroupTabs";
export type { GroupTabDef, InputGroupTabsProps } from "./components/inputs/InputGroupTabs";
export { InputHash } from "./components/inputs/InputHash";
export type { InputHashProps } from "./components/inputs/InputHash";
export { InputList } from "./components/inputs/InputList";
export type { InputListItem, InputListProps } from "./components/inputs/InputList";
export { InputListM2a } from "./components/inputs/InputListM2a";
export type { InputListM2aItem, InputListM2aProps } from "./components/inputs/InputListM2a";
export { InputListM2m } from "./components/inputs/InputListM2m";
export type { InputListM2mItem, InputListM2mProps } from "./components/inputs/InputListM2m";
export { InputListO2m } from "./components/inputs/InputListO2m";
export type { InputListO2mItem, InputListO2mProps } from "./components/inputs/InputListO2m";
export { InputListO2mTreeView } from "./components/inputs/InputListO2mTreeView";
export type { TreeNode, InputListO2mTreeViewProps } from "./components/inputs/InputListO2mTreeView";
export { InputMap } from "./components/inputs/InputMap";
export type { InputMapProps } from "./components/inputs/InputMap";
export { InputMultiline } from "./components/inputs/InputMultiline";
export type { InputMultilineProps } from "./components/inputs/InputMultiline";
export { InputRelationalVariable } from "./components/inputs/InputRelationalVariable";
export type { InputRelationalVariableProps } from "./components/inputs/InputRelationalVariable";
export { InputRepeater } from "./components/inputs/InputRepeater";
export type { RepeaterField, RepeaterRow, InputRepeaterProps } from "./components/inputs/InputRepeater";
export { InputRichTextHtml } from "./components/inputs/InputRichTextHtml";
export type { InputRichTextHtmlProps } from "./components/inputs/InputRichTextHtml";
export { InputRichTextMd } from "./components/inputs/InputRichTextMd";
export type { InputRichTextMdProps } from "./components/inputs/InputRichTextMd";
export { InputSelectColor } from "./components/inputs/InputSelectColor";
export type { InputSelectColorProps } from "./components/inputs/InputSelectColor";
export { InputSelectDropdownM2o } from "./components/inputs/InputSelectDropdownM2o";
export type { M2oItem, InputSelectDropdownM2oProps } from "./components/inputs/InputSelectDropdownM2o";
export { InputSelectIcon } from "./components/inputs/InputSelectIcon";
export type { InputSelectIconProps } from "./components/inputs/InputSelectIcon";
export { InputSelectMultipleCheckbox } from "./components/inputs/InputSelectMultipleCheckbox";
export type { CheckboxOption, InputSelectMultipleCheckboxProps } from "./components/inputs/InputSelectMultipleCheckbox";
export { InputSelectMultipleCheckboxTree } from "./components/inputs/InputSelectMultipleCheckboxTree";
export type { InputSelectMultipleCheckboxTreeProps } from "./components/inputs/InputSelectMultipleCheckboxTree";
export { InputSelectMultipleDropdown } from "./components/inputs/InputSelectMultipleDropdown";
export type { DropdownOption, InputSelectMultipleDropdownProps } from "./components/inputs/InputSelectMultipleDropdown";
export { InputSelectRadio } from "./components/inputs/InputSelectRadio";
export type { RadioOption, InputSelectRadioProps } from "./components/inputs/InputSelectRadio";
export { InputSlider } from "./components/inputs/InputSlider";
export type { InputSliderProps } from "./components/inputs/InputSlider";
export { InputTags } from "./components/inputs/InputTags";
export type { InputTagsProps } from "./components/inputs/InputTags";
export { InputTranslations } from "./components/inputs/InputTranslations";
export type { TranslationLanguage, TranslationField, InputTranslationsProps } from "./components/inputs/InputTranslations";
export { InputVariable } from "./components/inputs/InputVariable";
export type { InputVariableProps } from "./components/inputs/InputVariable";
export { ItemGroup } from "./components/inputs/ItemGroup";
export type { ItemGroupProps } from "./components/inputs/ItemGroup";
export { McqOptions } from "./components/inputs/McqOptions";
export type { McqOption, McqOptionsProps } from "./components/inputs/McqOptions";
export { MediaPlaybackControls } from "./components/inputs/MediaPlaybackControls";
export type { CaptionToggles, MediaPlaybackControlsProps } from "./components/inputs/MediaPlaybackControls";
export { Menu } from "./components/inputs/Menu";
export type { MenuItem, MenuProps } from "./components/inputs/Menu";
export { ModelSelector } from "./components/inputs/ModelSelector";
export type { ModelSelectorProps } from "./components/inputs/ModelSelector";
export { Pagination } from "./components/inputs/Pagination";
export type { PaginationProps } from "./components/inputs/Pagination";
export { RecordingBar } from "./components/inputs/RecordingBar";
export type { RecPhase, RecordingBarProps } from "./components/inputs/RecordingBar";
export { SearchBar } from "./components/inputs/SearchBar";
export type { SearchBarProps } from "./components/inputs/SearchBar";
export { SelfScoreGrid } from "./components/inputs/SelfScoreGrid";
export type { SelfScoreGridProps } from "./components/inputs/SelfScoreGrid";
export { SettingsCategories } from "./components/inputs/SettingsCategories";
export type { SettingsCategorySection, SettingsCategoriesProps } from "./components/inputs/SettingsCategories";
export { Tabs } from "./components/inputs/Tabs";
export type { TabDef, TabsProps } from "./components/inputs/Tabs";
export { TransportBar } from "./components/inputs/TransportBar";
export type { TransportBarProps } from "./components/inputs/TransportBar";
export { VoiceRecorder } from "./components/inputs/VoiceRecorder";
export type { VoiceRecorderProps } from "./components/inputs/VoiceRecorder";
export { WritingInput } from "./components/inputs/WritingInput";
export type { WritingInputProps } from "./components/inputs/WritingInput";
export { AlertBanner } from "./components/primitives/AlertBanner";
export type { AlertBannerVariant, AlertBannerProps } from "./components/primitives/AlertBanner";
export { AudioPlayButton } from "./components/primitives/AudioPlayButton";
export type { AudioPlayButtonProps } from "./components/primitives/AudioPlayButton";
export { Avatar } from "./components/primitives/Avatar";
export type { AvatarSize, AvatarShape, AvatarProps } from "./components/primitives/Avatar";
export { Badge } from "./components/primitives/Badge";
export type { BadgeProps } from "./components/primitives/Badge";
export { Banner } from "./components/primitives/Banner";
export type { BannerAccent, BannerProps } from "./components/primitives/Banner";
export { Breadcrumb } from "./components/primitives/Breadcrumb";
export type { BreadcrumbItem, BreadcrumbProps } from "./components/primitives/Breadcrumb";
export { Button } from "./components/primitives/Button";
export type { ButtonProps } from "./components/primitives/Button";
export { Card } from "./components/primitives/Card";
export type { CardProps } from "./components/primitives/Card";
export { Checkbox } from "./components/primitives/Checkbox";
export type { CheckboxProps } from "./components/primitives/Checkbox";
export { Chip } from "./components/primitives/Chip";
export type { ChipProps } from "./components/primitives/Chip";
export { ChipGroup } from "./components/primitives/ChipGroup";
export type { ChipGroupProps } from "./components/primitives/ChipGroup";
export { ConfirmDialog } from "./components/primitives/ConfirmDialog";
export type { ConfirmDialogProps } from "./components/primitives/ConfirmDialog";
export { Detail } from "./components/primitives/Detail";
export type { DetailProps } from "./components/primitives/Detail";
export { Dialog } from "./components/primitives/Dialog";
export type { DialogProps } from "./components/primitives/Dialog";
export { DisplayBoolean } from "./components/primitives/DisplayBoolean";
export type { DisplayBooleanProps } from "./components/primitives/DisplayBoolean";
export { DisplayCollection } from "./components/primitives/DisplayCollection";
export type { DisplayCollectionProps } from "./components/primitives/DisplayCollection";
export { DisplayColor } from "./components/primitives/DisplayColor";
export type { DisplayColorProps } from "./components/primitives/DisplayColor";
export { DisplayDatetime } from "./components/primitives/DisplayDatetime";
export type { DisplayDatetimeProps } from "./components/primitives/DisplayDatetime";
export { DisplayFile } from "./components/primitives/DisplayFile";
export type { DisplayFileProps } from "./components/primitives/DisplayFile";
export { DisplayFilesize } from "./components/primitives/DisplayFilesize";
export type { DisplayFilesizeProps } from "./components/primitives/DisplayFilesize";
export { DisplayFormattedJsonValue } from "./components/primitives/DisplayFormattedJsonValue";
export type { DisplayFormattedJsonValueProps } from "./components/primitives/DisplayFormattedJsonValue";
export { DisplayFormattedValue } from "./components/primitives/DisplayFormattedValue";
export type { DisplayFormattedValueProps } from "./components/primitives/DisplayFormattedValue";
export { DisplayHash } from "./components/primitives/DisplayHash";
export type { DisplayHashProps } from "./components/primitives/DisplayHash";
export { DisplayIcon } from "./components/primitives/DisplayIcon";
export type { DisplayIconProps } from "./components/primitives/DisplayIcon";
export { DisplayImage } from "./components/primitives/DisplayImage";
export type { DisplayImageProps } from "./components/primitives/DisplayImage";
export { DisplayLabels } from "./components/primitives/DisplayLabels";
export type { DisplayLabelsProps } from "./components/primitives/DisplayLabels";
export { DisplayMimeType } from "./components/primitives/DisplayMimeType";
export type { DisplayMimeTypeProps } from "./components/primitives/DisplayMimeType";
export { DisplayRating } from "./components/primitives/DisplayRating";
export type { DisplayRatingProps } from "./components/primitives/DisplayRating";
export { DisplayRaw } from "./components/primitives/DisplayRaw";
export type { DisplayRawProps } from "./components/primitives/DisplayRaw";
export { DisplayRelatedValues } from "./components/primitives/DisplayRelatedValues";
export type { DisplayRelatedValuesProps } from "./components/primitives/DisplayRelatedValues";
export { DisplayTranslations } from "./components/primitives/DisplayTranslations";
export type { DisplayTranslationsProps } from "./components/primitives/DisplayTranslations";
export { DisplayUser } from "./components/primitives/DisplayUser";
export type { DisplayUserProps } from "./components/primitives/DisplayUser";
export { Divider } from "./components/primitives/Divider";
export type { DividerProps } from "./components/primitives/Divider";
export { DotIndicator } from "./components/primitives/DotIndicator";
export type { DotIndicatorProps } from "./components/primitives/DotIndicator";
export { DropZone } from "./components/primitives/DropZone";
export type { DropZoneProps } from "./components/primitives/DropZone";
export { DropdownMenu, DropdownItem } from "./components/primitives/DropdownMenu";
export type { DropdownMenuProps, DropdownItemProps } from "./components/primitives/DropdownMenu";
export { FieldShell } from "./components/primitives/FieldShell";
export type { FieldShellState, FieldShellProps } from "./components/primitives/FieldShell";
export { GroupAccordion } from "./components/primitives/GroupAccordion";
export type { AccordionSection, GroupAccordionProps } from "./components/primitives/GroupAccordion";
export { GroupDetail } from "./components/primitives/GroupDetail";
export type { GroupDetailProps } from "./components/primitives/GroupDetail";
export { GroupRaw } from "./components/primitives/GroupRaw";
export type { GroupRawProps } from "./components/primitives/GroupRaw";
export { Highlight } from "./components/primitives/Highlight";
export type { HighlightProps } from "./components/primitives/Highlight";
export { Hover } from "./components/primitives/Hover";
export { Icon, iconNames } from "./components/primitives/Icon";
export type { IconProps } from "./components/primitives/Icon";
export { IconButton } from "./components/primitives/IconButton";
export type { IconButtonProps } from "./components/primitives/IconButton";
export { IconFile } from "./components/primitives/IconFile";
export type { IconFileProps } from "./components/primitives/IconFile";
export { Input } from "./components/primitives/Input";
export type { InputProps } from "./components/primitives/Input";
export { Item } from "./components/primitives/Item";
export type { ItemProps } from "./components/primitives/Item";
export { List, ListGroup } from "./components/primitives/List";
export type { ListProps, ListItemProps, ListGroupProps } from "./components/primitives/List";
export { ListRow } from "./components/primitives/ListRow";
export type { ListRowProps } from "./components/primitives/ListRow";
export { Logo } from "./components/primitives/Logo";
export type { LogoProps } from "./components/primitives/Logo";
export { Notice } from "./components/primitives/Notice";
export type { NoticeProps } from "./components/primitives/Notice";
export { Overlay } from "./components/primitives/Overlay";
export type { OverlayProps } from "./components/primitives/Overlay";
export { PresentationDivider } from "./components/primitives/PresentationDivider";
export type { PresentationDividerProps } from "./components/primitives/PresentationDivider";
export { PresentationHeader } from "./components/primitives/PresentationHeader";
export type { PresentationHeaderProps } from "./components/primitives/PresentationHeader";
export { PresentationLinks } from "./components/primitives/PresentationLinks";
export type { LinkItem, PresentationLinksProps } from "./components/primitives/PresentationLinks";
export { PresentationNotice } from "./components/primitives/PresentationNotice";
export type { PresentationNoticeProps } from "./components/primitives/PresentationNotice";
export { ProgressCircular } from "./components/primitives/ProgressCircular";
export type { ProgressCircularProps } from "./components/primitives/ProgressCircular";
export { ProgressLinear } from "./components/primitives/ProgressLinear";
export type { ProgressLinearProps } from "./components/primitives/ProgressLinear";
export { Radio } from "./components/primitives/Radio";
export type { RadioProps } from "./components/primitives/Radio";
export { Reveal } from "./components/primitives/Reveal";
export type { RevealProps } from "./components/primitives/Reveal";
export { ImagePlaceholder } from "./components/primitives/ImagePlaceholder";
export type {
  ImagePlaceholderProps,
  ImagePlaceholderShape,
  ImagePlaceholderSize,
} from "./components/primitives/ImagePlaceholder";
export { SafeImage } from "./components/primitives/SafeImage";
export type { SafeImageProps } from "./components/primitives/SafeImage";
export { Popover } from "./components/primitives/Popover";
export type { PopoverProps } from "./components/primitives/Popover";
export { Select } from "./components/primitives/Select";
export type { SelectOption, SelectProps } from "./components/primitives/Select";
export { Sheet } from "./components/primitives/Sheet";
export type { SheetProps } from "./components/primitives/Sheet";
export { SkeletonLoader } from "./components/primitives/SkeletonLoader";
export type { SkeletonLoaderProps } from "./components/primitives/SkeletonLoader";
export { SlideTransition } from "./components/primitives/SlideTransition";
export type { SlideTransitionProps } from "./components/primitives/SlideTransition";
export { Slider } from "./components/primitives/Slider";
export type { SliderProps } from "./components/primitives/Slider";
export { StatusIndicator } from "./components/primitives/StatusIndicator";
export type { StatusIndicatorProps } from "./components/primitives/StatusIndicator";
export { StatusMessage } from "./components/primitives/StatusMessage";
export type { StatusMessageVariant, StatusMessageProps } from "./components/primitives/StatusMessage";
export { Text } from "./components/primitives/Text";
export type { TextSize, TextWeight, TextColor, TextPreset, TextLeading, TruncateMode, TextProps } from "./components/primitives/Text";
export { TextOverflow } from "./components/primitives/TextOverflow";
export type { TextOverflowProps } from "./components/primitives/TextOverflow";
export { Textarea } from "./components/primitives/Textarea";
export type { TextareaProps } from "./components/primitives/Textarea";
export { Toggle } from "./components/primitives/Toggle";
export type { ToggleProps } from "./components/primitives/Toggle";
export { Tooltip } from "./components/primitives/Tooltip";
export type { TooltipProps } from "./components/primitives/Tooltip";
export { WaveformCanvas } from "./components/primitives/WaveformCanvas";
export type { WaveformCanvasProps } from "./components/primitives/WaveformCanvas";
export { useExerciseTranslation, useExerciseL1, ExerciseTranslationProvider } from "./components/providers/ExerciseTranslationProvider";
export type { ExerciseTranslationState, ExerciseTranslationProviderProps } from "./components/providers/ExerciseTranslationProvider";
export { AppShell } from "./components/shells/AppShell";
export type { AppShellProps } from "./components/shells/AppShell";
export { ArticleViewer } from "./components/widgets/ArticleViewer";
export type { AnnotatedSegment, ArticleViewerProps } from "./components/widgets/ArticleViewer";
export { AudioContent } from "./components/widgets/AudioContent";
export type { AudioContentProps } from "./components/widgets/AudioContent";
export { BlockNoteEditor } from "./components/widgets/BlockNoteEditor";
export type { BlockNoteEditorProps } from "./components/widgets/BlockNoteEditor";
export { BlockNoteReadOnly } from "./components/widgets/BlockNoteReadOnly";
export type { BlockNoteReadOnlyProps } from "./components/widgets/BlockNoteReadOnly";
export { ChatWidget } from "./components/widgets/ChatWidget";
export type { ChatMessage, ChatWidgetProps } from "./components/widgets/ChatWidget";
export { ContentDrafter } from "./components/widgets/ContentDrafter";
export type { ContentDrafterProps } from "./components/widgets/ContentDrafter";
export { CourseContents } from "./components/widgets/CourseContents";
export type { CourseLesson, CourseContentsProps } from "./components/widgets/CourseContents";
export { CourseLanding } from "./components/widgets/CourseLanding";
export type { CourseLandingLesson, CourseLandingProps } from "./components/widgets/CourseLanding";
export { Dashboard } from "./components/widgets/Dashboard";
export type { CourseStatus, CourseItem, SrsState, LearningPoint, DashboardStat, DashboardProps } from "./components/widgets/Dashboard";
export { DetailsWidget } from "./components/widgets/DetailsWidget";
export type { DetailsWidgetProps } from "./components/widgets/DetailsWidget";
export { ExerciseShell } from "./components/widgets/ExerciseShell";
export type { ExerciseModality, ExerciseShellProps } from "./components/widgets/ExerciseShell";
export { JourneyLanding } from "./components/widgets/JourneyLanding";
export type { JourneyCourseItem, JourneyLandingProps } from "./components/widgets/JourneyLanding";
export { LessonWidget } from "./components/widgets/LessonWidget";
export type { LessonStep, LessonEntry, LessonWidgetProps } from "./components/widgets/LessonWidget";
export { ModuleSidebar } from "./components/widgets/ModuleSidebar";
export type { SidebarRow, ModuleSidebarProps } from "./components/widgets/ModuleSidebar";
export { ModuleWorkspace } from "./components/widgets/ModuleWorkspace";
export type { ModuleWorkspaceLayout, ModuleWorkspaceProps } from "./components/widgets/ModuleWorkspace";
export { RecordFormWidget } from "./components/widgets/RecordFormWidget";
export type {
  RecordFieldType,
  RecordFieldDef,
  RecordFormWidgetProps,
} from "./components/widgets/RecordFormWidget";
export { CollectionTableWidget } from "./components/widgets/CollectionTableWidget";
export type {
  CollectionTableState,
  CollectionTableWidgetProps,
} from "./components/widgets/CollectionTableWidget";
export { DictionaryBiteClient } from "./components/widgets/DictionaryBiteClient";
export type { DictionaryBiteClientProps } from "./components/widgets/DictionaryBiteClient";
export { StudyContentView } from "./components/widgets/StudyContentView";
export type {
  StudyContentNode,
  StudyContentViewProps,
} from "./components/widgets/StudyContentView";
export { StudySessionRunner } from "./components/widgets/StudySessionRunner";
export type {
  StudySessionState,
  StudySessionExercise,
  StudySessionRunnerProps,
} from "./components/widgets/StudySessionRunner";
export { StudioDocumentList } from "./components/widgets/StudioDocumentList";
export type { DocType, DocStatus, StudioDocument, StudioDocumentListProps } from "./components/widgets/StudioDocumentList";
export { TranscriptWidget } from "./components/widgets/TranscriptWidget";
export type { TranscriptSegmentItem, TranscriptWidgetProps } from "./components/widgets/TranscriptWidget";
export { VideoContent } from "./components/widgets/VideoContent";
export type { VideoContentProps } from "./components/widgets/VideoContent";
export { ContentBrowser } from "./components/widgets/layouts/ContentBrowser";
export type { ContentBrowserItem, ContentBrowserProps } from "./components/widgets/layouts/ContentBrowser";
export { DiscussionList } from "./components/widgets/layouts/DiscussionList";
export type { DMConversationItem, AIConversationItem, SearchResultItem, DiscussionListProps } from "./components/widgets/layouts/DiscussionList";
export { FileDrawer } from "./components/widgets/layouts/FileDrawer";
export type { FileDrawerFile, FileDrawerFolder, FileDrawerNavLink, FileDrawerProps } from "./components/widgets/layouts/FileDrawer";
export { LayoutCalendar } from "./components/widgets/layouts/LayoutCalendar";
export type { CalendarEvent, LayoutCalendarProps } from "./components/widgets/layouts/LayoutCalendar";
export { LayoutCards } from "./components/widgets/layouts/LayoutCards";
export type { CardItem, LayoutCardsProps } from "./components/widgets/layouts/LayoutCards";
export { LayoutKanban } from "./components/widgets/layouts/LayoutKanban";
export type { KanbanCard, KanbanColumn, LayoutKanbanProps } from "./components/widgets/layouts/LayoutKanban";
export { LayoutMap } from "./components/widgets/layouts/LayoutMap";
export type { MapLocation, LayoutMapProps } from "./components/widgets/layouts/LayoutMap";
export { LayoutTabular } from "./components/widgets/layouts/LayoutTabular";
export type { LayoutTabularProps } from "./components/widgets/layouts/LayoutTabular";

// ── New Ported Providers, Parts (L4), and Widgets (L3) ──
export { useAboveCardSlot, AboveCardProvider } from "./components/providers/AboveCardProvider";
export type { AboveCardProviderProps } from "./components/providers/AboveCardProvider";
export { NotificationChip } from "./components/displays/NotificationChip";
export type { NotificationChipProps } from "./components/displays/NotificationChip";
export { NotificationStrip } from "./components/inputs/NotificationStrip";
export type { NotificationStripItem, NotificationStripProps } from "./components/inputs/NotificationStrip";
export { ContentSection } from "./components/displays/ContentSection";
export type { ContentSectionProps } from "./components/displays/ContentSection";
export { ProfileCarouselCard } from "./components/displays/ProfileCarouselCard";
export type { ProfileCardData, ProfileCarouselCardProps } from "./components/displays/ProfileCarouselCard";
export { AnnotatedText } from "./components/displays/AnnotatedText";
export type { Annotation, AnnotatedTextProps } from "./components/displays/AnnotatedText";
export { ExampleCarousel } from "./components/displays/ExampleCarousel";
export type { ExampleCarouselProps } from "./components/displays/ExampleCarousel";
export { MeaningBlock } from "./components/displays/MeaningBlock";
export type { LPMeaning, MeaningBlockProps } from "./components/displays/MeaningBlock";
export { LearningPointCard, enrichedToLPData } from "./components/displays/LearningPointCard";
export type { LearningPointData, LearningPointCardProps } from "./components/displays/LearningPointCard";
export { AddMenu } from "./components/displays/AddMenu";
export type { AddMenuProps } from "./components/displays/AddMenu";
export { AddContentButton } from "./components/displays/AddContentButton";
export type { AddContentButtonProps } from "./components/displays/AddContentButton";
export { ArticleSurface } from "./components/displays/ArticleSurface";
export type { ArticleSurfaceProps } from "./components/displays/ArticleSurface";
export { ParallelParagraph } from "./components/displays/ParallelParagraph";
export type { ParallelParagraphProps } from "./components/displays/ParallelParagraph";
export { TranslatableArticleBody } from "./components/displays/TranslatableArticleBody";
export type { ArticleTranslationState, TranslatableArticleBodyProps } from "./components/displays/TranslatableArticleBody";
export { BloomBars } from "./components/displays/BloomBars";
export type { ModalityRecord, BloomBarsProps } from "./components/displays/BloomBars";
export { YouTubeEmbed } from "./components/displays/YouTubeEmbed";
export type { YouTubeEmbedProps } from "./components/displays/YouTubeEmbed";
export { InteractiveSubtitleLine } from "./components/displays/InteractiveSubtitleLine";
export type { WordHoverHandler, SubtitleAnnotation, InteractiveSubtitleLineProps } from "./components/displays/InteractiveSubtitleLine";
export { Prose } from "./components/displays/Prose";
export type { ProseVariant, ProseProps } from "./components/displays/Prose";
export { VoiceMessageBubble } from "./components/displays/VoiceMessageBubble";
export type { VoiceMessageBubbleProps } from "./components/displays/VoiceMessageBubble";
export { SessionResults } from "./components/displays/SessionResults";
export type { ScoreEntry, SessionResultsProps } from "./components/displays/SessionResults";
export { UserCard } from "./components/displays/UserCard";
export type { UserKind, UserCardProps } from "./components/displays/UserCard";
export { ProfileHeader } from "./components/displays/ProfileHeader";
export type { ProfileHeaderData, ProfileHeaderProps } from "./components/displays/ProfileHeader";
export { ProfileStats } from "./components/displays/ProfileStats";
export type { ProfileStatsProps } from "./components/displays/ProfileStats";
export { ProfileAbout } from "./components/displays/ProfileAbout";
export type { ProfileAboutData, ProfileAboutProps } from "./components/displays/ProfileAbout";
export { ProfileContentCard } from "./components/displays/ProfileContentCard";
export type { ContentNode, ProfileContentCardProps } from "./components/displays/ProfileContentCard";
export { ProfileContentGrid } from "./components/displays/ProfileContentGrid";
export type { ContentFilter, ProfileContentGridProps } from "./components/displays/ProfileContentGrid";
export { FollowerListModal } from "./components/displays/FollowerListModal";
export type { FollowerItem, FollowerListModalProps } from "./components/displays/FollowerListModal";
export { ProfileModal } from "./components/displays/ProfileModal";
export type { ProfileModalData, ProfileModalProps } from "./components/displays/ProfileModal";
export { FindDiscussionModal } from "./components/displays/FindDiscussionModal";
export type { DiscussionRecipient, FindDiscussionModalProps } from "./components/displays/FindDiscussionModal";
export { AudienceSelector } from "./components/inputs/AudienceSelector";
export type { AudienceVisibility, AudienceSelectorProps } from "./components/inputs/AudienceSelector";
export { EditorToolbar } from "./components/inputs/EditorToolbar";
export type { ViewMode, SaveStatus, PublishMode, EditorToolbarProps } from "./components/inputs/EditorToolbar";
export { SessionCarousel } from "./components/inputs/SessionCarousel";
export type { DotStatus, SessionCarouselProps } from "./components/inputs/SessionCarousel";
export { WordBank } from "./components/inputs/WordBank";
export type { WordBankProps } from "./components/inputs/WordBank";
export { ConnectButton } from "./components/inputs/ConnectButton";
export type { ConnectDisplayState, ConnectButtonProps } from "./components/inputs/ConnectButton";
export { LessonToolbar } from "./components/inputs/LessonToolbar";
export type { LessonToolbarProps } from "./components/inputs/LessonToolbar";
export { AvatarEditor } from "./components/inputs/AvatarEditor";
export type { AvatarEditorProps } from "./components/inputs/AvatarEditor";
export { ProfileHeaderEditor } from "./components/inputs/ProfileHeaderEditor";
export type { ProfileHeaderEditorData, ProfileHeaderEditorProps } from "./components/inputs/ProfileHeaderEditor";
export { ProfileAboutEditor } from "./components/inputs/ProfileAboutEditor";
export type { ProfileAboutEditorData, ProfileAboutEditorProps } from "./components/inputs/ProfileAboutEditor";
export { ProfileAccountSection } from "./components/inputs/ProfileAccountSection";
export type { ProfileAccountSectionProps } from "./components/inputs/ProfileAccountSection";
export { AIProfileEditor } from "./components/inputs/AIProfileEditor";
export type { AICapabilityItem, AIProfileEditorProps } from "./components/inputs/AIProfileEditor";
export { UsersTable } from "./components/inputs/UsersTable";
export type { UsersTableRow, UsersTableProps } from "./components/inputs/UsersTable";
export { RoleTreeView } from "./components/inputs/RoleTreeView";
export type { RoleTreeNode, RoleTreeViewProps } from "./components/inputs/RoleTreeView";
export { PermissionsGrid } from "./components/inputs/PermissionsGrid";
export type {
  GridAction,
  GridPermission,
  PermissionsGridAction,
  PermissionsGridGroup,
  PermissionsGridProps,
} from "./components/inputs/PermissionsGrid";
export { ViewModeToggle } from "./components/inputs/ViewModeToggle";
export type { ViewModeOption, ViewModeToggleProps } from "./components/inputs/ViewModeToggle";
export { RuleEditor } from "./components/inputs/RuleEditor";
export type { RuleEditorProps } from "./components/inputs/RuleEditor";
export { ExploreHub } from "./components/widgets/ExploreHub";
export type { PublicCourse, PublicArticle, PublicVideo, PublicJourney, ExploreFilter, ExploreHubProps } from "./components/widgets/ExploreHub";
export { ProgressOverview } from "./components/widgets/ProgressOverview";
export type { ModalityProgress, ProgressOverviewProps } from "./components/widgets/ProgressOverview";
export { MyLearningView } from "./components/widgets/MyLearningView";
export type { ContentSourceItem, LPTableRow, MyLearningViewProps } from "./components/widgets/MyLearningView";
export { ArticleReaderView } from "./components/widgets/ArticleReaderView";
export type { ArticleReaderData, ArticleReaderViewProps } from "./components/widgets/ArticleReaderView";
export { VideoPlayer } from "./components/widgets/VideoPlayer";
export type { VideoTranscriptSegment, VideoPlayerProps } from "./components/widgets/VideoPlayer";
export { VideoPlayerView } from "./components/widgets/VideoPlayerView";
export type { VideoDetailData, VideoPlayerViewProps } from "./components/widgets/VideoPlayerView";
export { StudioVideoPreview } from "./components/widgets/StudioVideoPreview";
export type { StudioVideoPreviewProps } from "./components/widgets/StudioVideoPreview";
export { TranscriptEditor } from "./components/widgets/TranscriptEditor";
export type { TranscriptEditorProps } from "./components/widgets/TranscriptEditor";
export { ContentEditor } from "./components/widgets/ContentEditor";
export type { ContentEditorProps } from "./components/widgets/ContentEditor";
export { MediaLibraryView } from "./components/widgets/MediaLibraryView";
export type { MediaFolderItem, MediaAssetItem, MediaLibraryViewProps } from "./components/widgets/MediaLibraryView";
export { DiscussionSwitcher } from "./components/widgets/DiscussionSwitcher";
export type { DiscussionNavigationModel, DiscussionSwitcherProps } from "./components/widgets/DiscussionSwitcher";
export { DiscussionWidget } from "./components/widgets/DiscussionWidget";
export type { DiscussionWidgetVariant, DiscussionWidgetProps } from "./components/widgets/DiscussionWidget";
export { ContentDetails } from "./components/widgets/ContentDetails";
export type { ContentDetailsAuthor, ContentDetailsProps } from "./components/widgets/ContentDetails";
export { LearningPointDetails } from "./components/widgets/LearningPointDetails";
export type { LearningPointDetailsExample, LearningPointDetailsProps } from "./components/widgets/LearningPointDetails";
export { StudioDetails } from "./components/widgets/StudioDetails";
export type { StudioVersionItem, StudioDetailsProps } from "./components/widgets/StudioDetails";
export { DetailsSkeleton } from "./components/widgets/DetailsSkeleton";
export { EmptyState } from "./components/widgets/EmptyState";
export type { DashboardRouteFlags, EmptyStateProps } from "./components/widgets/EmptyState";
export { GapComposition } from "./components/widgets/GapComposition";
export type { ScaffoldingLevel, GapCompositionProps } from "./components/widgets/GapComposition";
export { SpeakingComposition } from "./components/widgets/SpeakingComposition";
export type { SpeakingCompositionProps } from "./components/widgets/SpeakingComposition";
export { TranslationComposition } from "./components/widgets/TranslationComposition";
export type { TranslationCompositionProps } from "./components/widgets/TranslationComposition";
export { GeneratingPlaceholder } from "./components/widgets/GeneratingPlaceholder";
export type { GeneratingPlaceholderProps } from "./components/widgets/GeneratingPlaceholder";
export { LessonComplete } from "./components/widgets/LessonComplete";
export type { LessonCompleteProps } from "./components/widgets/LessonComplete";
export { LessonPlayer } from "./components/widgets/LessonPlayer";
export type { LessonSessionItem, LessonPlayerProps } from "./components/widgets/LessonPlayer";
export { SubscriptionSection, SubscriptionSkeleton } from "./components/widgets/SubscriptionSection";
export type { SubscriptionData, SubscriptionSectionProps } from "./components/widgets/SubscriptionSection";
export { AIPermissionsSection, AIPermissionsSkeleton } from "./components/widgets/AIPermissionsSection";
export type { AIPermissionsSectionProps } from "./components/widgets/AIPermissionsSection";
export { LegalSection } from "./components/widgets/LegalSection";
export type { PolicySection, LegalSectionProps } from "./components/widgets/LegalSection";
export { ProfileView } from "./components/widgets/ProfileView";
export type { PublicProfileData, ProfileViewProps } from "./components/widgets/ProfileView";
export { SettingsView } from "./components/widgets/SettingsView";
export type { SettingsViewProps } from "./components/widgets/SettingsView";
export { UserNavTrigger, UserAuthWidget, SignInModal } from "./components/widgets/UserAuthWidget";
export type { UserNavTriggerProps, UserAuthWidgetProps, SignInModalProps, SignInModalMode } from "./components/widgets/UserAuthWidget";
export { AuthCard } from "./components/inputs/AuthCard";
export type { AuthCardProps, AuthCardTone } from "./components/inputs/AuthCard";
export { BetaWarningModal } from "./components/widgets/BetaWarningModal";
export type { BetaWarningModalProps } from "./components/widgets/BetaWarningModal";
export { CreateUserWizard } from "./components/widgets/CreateUserWizard";
export type { CreateUserWizardProps } from "./components/widgets/CreateUserWizard";
export { UsersBrowser } from "./components/widgets/UsersBrowser";
export type { UsersBrowserProps } from "./components/widgets/UsersBrowser";
export { RolesAdminView } from "./components/widgets/RolesAdminView";
export type { PolicyAdminItem, RolesAdminViewProps } from "./components/widgets/RolesAdminView";
export { AIAgentsView } from "./components/widgets/AIAgentsView";
export type { AIAgentItem, AIAgentsViewProps } from "./components/widgets/AIAgentsView";
export { AboutPageView } from "./components/widgets/AboutPageView";
export type { AboutPageViewProps } from "./components/widgets/AboutPageView";
export { LegalDocument } from "./components/widgets/LegalDocument";
export type { LegalDoc, LegalDocumentProps } from "./components/widgets/LegalDocument";
export { AccountDeletedView } from "./components/widgets/AccountDeletedView";
export type { AccountDeletedViewProps } from "./components/widgets/AccountDeletedView";
export { AuthCodeErrorView } from "./components/widgets/AuthCodeErrorView";
export type { AuthCodeErrorVariant, AuthCodeErrorViewProps } from "./components/widgets/AuthCodeErrorView";
export { NotFoundView } from "./components/widgets/NotFoundView";
export type { NotFoundFeaturedWord, NotFoundViewProps } from "./components/widgets/NotFoundView";
export { WaitlistView } from "./components/widgets/WaitlistView";
export type { WaitlistViewProps } from "./components/widgets/WaitlistView";
export { ExploreContentListPage } from "./components/widgets/ExploreContentListPage";
export type { ExploreContentListItem, ExploreContentListPageProps } from "./components/widgets/ExploreContentListPage";
export { ContentFallbackPage } from "./components/widgets/ContentFallbackPage";
export type { ContentFallbackPageProps } from "./components/widgets/ContentFallbackPage";
export { DictionaryLayout } from "./components/widgets/layouts/DictionaryLayout";
export type { DictionaryLayoutProps } from "./components/widgets/layouts/DictionaryLayout";
export { LessonLayout } from "./components/widgets/layouts/LessonLayout";
export type { LessonLayoutProps } from "./components/widgets/layouts/LessonLayout";
export { StudioCollectionLayout } from "./components/widgets/layouts/StudioCollectionLayout";
export type { StudioCollectionLayoutProps } from "./components/widgets/layouts/StudioCollectionLayout";
export { Spinner } from "./components/primitives/Spinner";
export type { SpinnerProps } from "./components/primitives/Spinner";
