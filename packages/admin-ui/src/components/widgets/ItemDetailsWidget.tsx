import {
  ViewModeToggle,
  type ViewModeOption,
} from '@ds/components/inputs/ViewModeToggle';
import { ConfirmDialog } from '@ds/components/primitives/ConfirmDialog';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Reveal } from '@ds/components/primitives/Reveal';
import { Text } from '@ds/components/primitives/Text';
import { Textarea } from '@ds/components/primitives/Textarea';
import { Tooltip } from '@ds/components/primitives/Tooltip';
import {
  RecordFormWidget,
  type RecordFieldDef,
} from '@ds/components/widgets/RecordFormWidget';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import styles from './ItemDetailsWidget.module.css';

export type ItemDetailsView = 'form' | 'json';

const VIEW_OPTIONS: readonly ViewModeOption<ItemDetailsView>[] = [
  { value: 'form', label: 'Form view', icon: 'list' },
  { value: 'json', label: 'Raw JSON', icon: 'code' },
];

export type ItemFieldDef = RecordFieldDef & {
  /** Omit this field from Form view while keeping it in Raw JSON. */
  hidden?: boolean;
  /** Optional collapsible section name; ungrouped fields render first. */
  group?: string;
  /** Optional sort priority for collapsible groups (lower renders first). */
  groupOrder?: number;
  /** Whether the field's group starts expanded. */
  groupDefaultOpen?: boolean;
};

export interface ItemDetailsExtraCard {
  id: string;
  title: string;
  subtitle?: string;
  content: ReactNode;
}

export interface ItemDetailsWidgetProps {
  /** Stable identifier for the current item; resets view/edit state on change. */
  itemKey: string;
  /** Optional hero/preview area in the intro card (e.g. file image thumbnail with Expand). */
  hero?: ReactNode;
  /** Optional extra controls on the left of the top bar (e.g. Deliveries toggle). */
  topBarExtra?: ReactNode;
  /** Optional compact icon actions on the right before Edit/Delete (e.g. Download, Copy URL). */
  extraActions?: ReactNode;
  /** Error, warning, or info notices rendered above the item card. */
  notices?: ReactNode;
  /** Fields rendered in Form Display (read-only) and Form Edit modes. */
  fields?: readonly ItemFieldDef[];
  /** Raw JSON object for the Raw JSON view. */
  rawJson?: Record<string, unknown>;
  /** Supplementary cards that are NOT part of the actual item data model (e.g. API tokens, MCP config). */
  extraCards?: readonly ItemDetailsExtraCard[];
  /** Start directly in edit mode (e.g. creating a new row). */
  initialEditing?: boolean;
  /** Disable editing altogether (e.g. read-only views or delivery logs). */
  canEdit?: boolean;
  /** Whether form fields have unsaved edits. */
  isDirty?: boolean;
  /** Whether a save operation is currently in flight. */
  isSaving?: boolean;
  /** Disable saving (e.g. form validation error). */
  saveDisabled?: boolean;
  /** Called when clicking the green check in Form Edit mode. Return false to stay in edit mode. */
  onSave?:
    (() => Promise<boolean>) | (() => Promise<void>) | (() => boolean) | (() => void);
  /** Called when discarding edits (clicking cancel X). */
  onDiscard?: () => void;
  /** Optional schema validator for Raw JSON edit mode. Return an error message string if invalid. */
  validateJson?: (parsed: Record<string, unknown>) => string | null;
  /** Called when saving valid JSON in Raw JSON edit mode. Return false to stay in edit mode. */
  onSaveJson?:
    | ((parsed: Record<string, unknown>) => Promise<boolean>)
    | ((parsed: Record<string, unknown>) => Promise<void>)
    | ((parsed: Record<string, unknown>) => boolean)
    | ((parsed: Record<string, unknown>) => void);
  /** Called when edit mode changes, if the parent needs to sync anything. */
  onEditingChange?: (editing: boolean) => void;
  /** Built-in delete action with confirmation dialog. */
  onDelete?: () => Promise<void> | void;
  deleteTitle?: string;
  deleteDescription?: string;
  deleteConfirmLabel?: string;
  deleteDisabled?: boolean;
  deleteDisabledReason?: string;
  /** Optional replacement body (e.g. Webhooks Deliveries table when toggled). */
  customBody?: ReactNode;
  className?: string;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* ignore clipboard errors */
    }
  };

  return (
    <Tooltip content={copied ? 'Copied' : `Copy ${label}`}>
      <IconButton
        icon={copied ? 'check' : 'copy'}
        size="sm"
        variant="ghost"
        label={`Copy ${label}`}
        onClick={() => {
          void handleCopy();
        }}
      />
    </Tooltip>
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function ItemDetailsWidget({
  itemKey,
  hero,
  topBarExtra,
  extraActions,
  notices,
  fields,
  rawJson,
  extraCards,
  initialEditing = false,
  canEdit = true,
  isDirty = false,
  isSaving = false,
  saveDisabled = false,
  onSave,
  onDiscard,
  validateJson,
  onSaveJson,
  onEditingChange,
  onDelete,
  deleteTitle = 'Delete item?',
  deleteDescription = 'This action cannot be undone.',
  deleteConfirmLabel = 'Delete',
  deleteDisabled = false,
  deleteDisabledReason,
  customBody,
  className,
}: ItemDetailsWidgetProps) {
  const [view, setView] = useState<ItemDetailsView>('form');
  const [isEditing, setIsEditing] = useState(initialEditing);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});

  const { primaryFields, fieldGroups } = useMemo(() => {
    const visible = (fields ?? []).filter((f) => !f.hidden);
    const primary: ItemFieldDef[] = [];
    const groupMap = new Map<
      string,
      {
        name: string;
        order: number;
        defaultOpen: boolean;
        hasError: boolean;
        fields: ItemFieldDef[];
      }
    >();

    for (const field of visible) {
      if (!field.group) {
        primary.push(field);
        continue;
      }
      let entry = groupMap.get(field.group);
      if (!entry) {
        entry = {
          name: field.group,
          order: field.groupOrder ?? 100,
          defaultOpen: Boolean(field.groupDefaultOpen),
          hasError: Boolean(field.error),
          fields: [],
        };
        groupMap.set(field.group, entry);
      } else {
        if (field.groupOrder !== undefined && field.groupOrder < entry.order) {
          entry.order = field.groupOrder;
        }
        if (field.groupDefaultOpen) entry.defaultOpen = true;
        if (field.error) entry.hasError = true;
      }
      entry.fields.push(field);
    }

    return {
      primaryFields: primary,
      fieldGroups: Array.from(groupMap.values()).sort((a, b) => a.order - b.order),
    };
  }, [fields]);

  const formattedRawJson = useMemo(
    () => (rawJson ? JSON.stringify(rawJson, null, 2) : '{}'),
    [rawJson],
  );
  const [jsonDraft, setJsonDraft] = useState(formattedRawJson);

  useEffect(() => {
    setView('form');
    setIsEditing(initialEditing);
    setDeleteDialogOpen(false);
    setOpenGroups({});
  }, [itemKey, initialEditing]);

  useEffect(() => {
    setOpenGroups((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const group of fieldGroups) {
        if ((group.defaultOpen || group.hasError) && !(group.name in next)) {
          next[group.name] = true;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [fieldGroups]);

  useEffect(() => {
    if (!isEditing) {
      setJsonDraft(formattedRawJson);
    }
  }, [formattedRawJson, isEditing]);

  const jsonValidation = useMemo<{
    parsed: Record<string, unknown> | null;
    error: string | null;
  }>(() => {
    if (view !== 'json' || !isEditing) {
      return { parsed: null, error: null };
    }
    try {
      const parsed: unknown = JSON.parse(jsonDraft);
      if (!isPlainObject(parsed)) {
        return { parsed: null, error: 'Root value must be a JSON object.' };
      }
      if (rawJson) {
        const allowedKeys = new Set(Object.keys(rawJson));
        const draftKeys = Object.keys(parsed);
        const unknownKey = draftKeys.find((k) => !allowedKeys.has(k));
        if (unknownKey) {
          return {
            parsed: null,
            error: `Cannot add or rename key "${unknownKey}". Only values may be edited.`,
          };
        }
        const missingKey = Object.keys(rawJson).find((k) => !(k in parsed));
        if (missingKey) {
          return {
            parsed: null,
            error: `Cannot remove key "${missingKey}". Only values may be edited.`,
          };
        }
      }
      if (validateJson) {
        const schemaError = validateJson(parsed);
        if (schemaError) {
          return { parsed: null, error: schemaError };
        }
      }
      return { parsed, error: null };
    } catch (err) {
      return {
        parsed: null,
        error: err instanceof Error ? err.message : 'Invalid JSON syntax.',
      };
    }
  }, [view, isEditing, jsonDraft, rawJson, validateJson]);

  const jsonDirty = jsonDraft !== formattedRawJson;
  const canEditJson = Boolean(onSaveJson);
  const hasJsonView = rawJson !== undefined;

  const setEditingState = (next: boolean) => {
    setIsEditing(next);
    onEditingChange?.(next);
  };

  const handleStartEdit = () => {
    if (!canEdit || isSaving) {
      return;
    }
    if (view === 'json') {
      setJsonDraft(formattedRawJson);
    }
    setEditingState(true);
  };

  const handleCancelEdit = () => {
    if (isSaving) {
      return;
    }
    setJsonDraft(formattedRawJson);
    onDiscard?.();
    if (!initialEditing) {
      setEditingState(false);
    }
  };

  const handleConfirmSave = async () => {
    if (isSaving) {
      return;
    }

    if (view === 'json') {
      if (!canEditJson || jsonValidation.error || !jsonValidation.parsed) {
        return;
      }
      if (!jsonDirty) {
        setEditingState(false);
        return;
      }
      const result = await onSaveJson?.(jsonValidation.parsed);
      if (result !== false) {
        setEditingState(false);
      }
      return;
    }

    if (saveDisabled) {
      return;
    }
    if (!isDirty && !initialEditing) {
      setEditingState(false);
      return;
    }
    const result = await onSave?.();
    if (result !== false && !initialEditing) {
      setEditingState(false);
    }
  };

  const isSaveButtonDisabled =
    isSaving ||
    (view === 'json' ? !canEditJson || Boolean(jsonValidation.error) : saveDisabled);

  const isViewToggleDisabled = Boolean(customBody) || !hasJsonView;
  const isEditModeActive = isEditing && canEdit && !customBody;

  const rootClassName = [styles.root, className].filter(Boolean).join(' ');
  const hasItemContent = Boolean(
    customBody || view === 'json' || (fields && fields.length > 0),
  );

  return (
    <>
      <div className={rootClassName}>
        {/* 1. Intro + Edit Controls Card */}
        <section className={styles.card}>
          <div className={styles.topBar}>
            <div className={styles.topBarStart}>
              <div
                className={isViewToggleDisabled ? styles.viewToggleDisabled : undefined}
                aria-disabled={isViewToggleDisabled || undefined}
              >
                <ViewModeToggle
                  options={VIEW_OPTIONS}
                  value={view}
                  ariaLabel="Item view mode"
                  onChange={(next) => {
                    if (isViewToggleDisabled) {
                      return;
                    }
                    setView(next);
                    if (next === 'json') {
                      setJsonDraft(formattedRawJson);
                    }
                  }}
                />
              </div>
              {topBarExtra}
            </div>

            <div className={styles.topBarEnd}>
              {extraActions}

              {isEditModeActive ? (
                <>
                  {!initialEditing ? (
                    <IconButton
                      icon="x"
                      size="sm"
                      variant="ghost"
                      disabled={isSaving}
                      label="Cancel editing"
                      onClick={handleCancelEdit}
                    />
                  ) : null}
                  <IconButton
                    icon={isSaving ? 'loader' : 'check'}
                    size="sm"
                    variant="default"
                    disabled={isSaveButtonDisabled}
                    label="Save changes"
                    onClick={() => {
                      void handleConfirmSave();
                    }}
                  />
                </>
              ) : (
                <IconButton
                  icon="pencil"
                  size="sm"
                  variant="ghost"
                  disabled={!canEdit || Boolean(customBody) || isSaving}
                  label="Edit item"
                  onClick={handleStartEdit}
                />
              )}

              {onDelete ? (
                <IconButton
                  icon="trash-2"
                  size="sm"
                  variant="ghost"
                  disabled={deleteDisabled || isSaving}
                  label={
                    deleteDisabled && deleteDisabledReason
                      ? deleteDisabledReason
                      : 'Delete item'
                  }
                  onClick={() => setDeleteDialogOpen(true)}
                />
              ) : null}
            </div>
          </div>

          {hero != null && !customBody ? <div className={styles.hero}>{hero}</div> : null}
        </section>

        {notices != null ? <div className={styles.notices}>{notices}</div> : null}

        {/* 2. Actual Item Card */}
        {hasItemContent ? (
          <section className={styles.card}>
            {customBody ? (
              customBody
            ) : view === 'json' ? (
              <div className={styles.jsonWrap}>
                <div className={styles.jsonHeader}>
                  <Text preset="label-sm" color="muted">
                    {isEditing && canEditJson ? 'Edit Raw JSON' : 'Raw JSON'}
                  </Text>
                  <CopyButton
                    text={isEditing ? jsonDraft : formattedRawJson}
                    label="JSON"
                  />
                </div>

                {isEditing && canEditJson ? (
                  <>
                    <Textarea
                      className={styles.jsonEditor}
                      value={jsonDraft}
                      rows={16}
                      spellCheck={false}
                      disabled={isSaving}
                      onChange={(e) => setJsonDraft(e.target.value)}
                    />
                    {jsonValidation.error ? (
                      <span className={styles.jsonError} role="alert">
                        {jsonValidation.error}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <pre className={styles.jsonPre}>
                    <code>{formattedRawJson}</code>
                  </pre>
                )}
              </div>
            ) : primaryFields.length > 0 || fieldGroups.length > 0 ? (
              <div className={styles.formSections}>
                {primaryFields.length > 0 ? (
                  <RecordFormWidget
                    fields={primaryFields}
                    readOnly={!isEditing}
                    disabled={isSaving}
                  />
                ) : null}
                {fieldGroups.map((group) => {
                  const isOpen = openGroups[group.name] ?? group.defaultOpen;
                  const toggleGroup = () =>
                    setOpenGroups((prev) => ({
                      ...prev,
                      [group.name]: !isOpen,
                    }));
                  return (
                    <div key={group.name} className={styles.fieldGroup}>
                      <div className={styles.fieldGroupToggle} onClick={toggleGroup}>
                        <span className={styles.fieldGroupToggleStart}>
                          <span onClick={(e) => e.stopPropagation()}>
                            <IconButton
                              icon={isOpen ? 'chevron-down' : 'chevron-right'}
                              size="sm"
                              variant="ghost"
                              label={
                                isOpen ? `Collapse ${group.name}` : `Expand ${group.name}`
                              }
                              onClick={toggleGroup}
                            />
                          </span>
                          <Text preset="label-sm">{group.name}</Text>
                        </span>
                        <Text preset="caption" color="muted">
                          {group.fields.length}{' '}
                          {group.fields.length === 1 ? 'field' : 'fields'}
                        </Text>
                      </div>
                      <Reveal open={isOpen} duration={200}>
                        <div className={styles.fieldGroupBody}>
                          <RecordFormWidget
                            fields={group.fields}
                            readOnly={!isEditing}
                            disabled={isSaving}
                          />
                        </div>
                      </Reveal>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </section>
        ) : null}

        {/* 3. Supplementary / Other Stuff Cards */}
        {!customBody && extraCards && extraCards.length > 0
          ? extraCards.map((card) => (
              <section key={card.id} className={styles.card}>
                <div className={styles.cardHeader}>
                  <Text preset="label-sm">{card.title}</Text>
                  {card.subtitle ? (
                    <Text preset="caption" color="muted">
                      {card.subtitle}
                    </Text>
                  ) : null}
                </div>
                {card.content}
              </section>
            ))
          : null}
      </div>

      {onDelete ? (
        <ConfirmDialog
          open={deleteDialogOpen}
          onOpenChange={setDeleteDialogOpen}
          variant="destructive"
          title={deleteTitle}
          description={deleteDescription}
          confirmLabel={deleteConfirmLabel}
          onConfirm={onDelete}
        />
      ) : null}
    </>
  );
}
