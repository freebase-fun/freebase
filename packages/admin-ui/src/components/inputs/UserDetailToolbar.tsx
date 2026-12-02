import { Button } from '@ds/components/primitives/Button';
import { Chip } from '@ds/components/primitives/Chip';
import { Icon } from '@ds/components/primitives/Icon';
import { IconButton } from '@ds/components/primitives/IconButton';
import styles from './UserDetailToolbar.module.css';

export type UserDetailSaveStatus = 'saved' | 'dirty' | 'saving' | 'error';

export interface UserDetailToolbarProps {
  title: string;
  userId: string;
  kind: 'human' | 'ai';
  isAdmin: boolean;
  isSuspended: boolean;
  isCurrentSession: boolean;
  isEditing: boolean;
  onToggleEditing: () => void;
  isDirty: boolean;
  isSaving: boolean;
  hasValidationError?: boolean;
  saveStatus: UserDetailSaveStatus;
  onDiscard: () => void;
  onDelete: () => void;
  onSave: () => void;
}

export function UserDetailToolbar({
  title,
  userId,
  kind,
  isAdmin,
  isSuspended,
  isCurrentSession,
  isEditing,
  onToggleEditing,
  isDirty,
  isSaving,
  hasValidationError = false,
  saveStatus,
  onDiscard,
  onDelete,
  onSave,
}: UserDetailToolbarProps) {
  const statusLabel =
    saveStatus === 'saving'
      ? 'Saving…'
      : saveStatus === 'error'
        ? 'Save failed'
        : saveStatus === 'dirty'
          ? 'Unsaved changes'
          : 'Saved';

  return (
    <header className={styles.root} aria-label="User management toolbar">
      <div className={styles.left}>
        <span className={styles.avatarBadge} aria-hidden>
          <Icon
            name={kind === 'ai' ? 'sparkles' : 'user'}
            size={15}
            color="var(--fg-muted)"
          />
        </span>

        <div className={styles.identityGroup}>
          <div className={styles.titleRow}>
            <span className={styles.title}>{title}</span>
            <span className={styles.userId} title={userId}>
              {userId.slice(0, 8)}
            </span>
          </div>

          <div className={styles.chips}>
            <Chip
              label={kind === 'ai' ? 'AI Agent · MCP' : 'Human'}
              tone="neutral"
              small
              outlined={kind === 'human'}
            />
            {isAdmin ? <Chip label="Admin" tone="neutral" small active /> : null}
            <Chip
              label={isSuspended ? 'Suspended' : 'Active'}
              tone="neutral"
              small
              active={isSuspended}
              outlined={!isSuspended}
            />
            {isCurrentSession ? (
              <Chip label="Current session" tone="neutral" small outlined />
            ) : null}
          </div>
        </div>
      </div>

      <div className={styles.right}>
        <span
          className={styles.saveIndicator}
          data-status={saveStatus}
          aria-live="polite"
        >
          {statusLabel}
        </span>

        <div
          className={`${styles.segmented} ${isSaving ? styles.segmentedDisabled : ''}`}
          role="group"
          aria-label="Edit mode"
        >
          <button
            type="button"
            className={isEditing ? styles.segmentActive : styles.segment}
            disabled={isSaving}
            aria-pressed={isEditing}
            onClick={() => {
              if (!isEditing) {
                onToggleEditing();
              }
            }}
          >
            <Icon name="pencil" size={12} />
            <span>Edit</span>
          </button>
          <button
            type="button"
            className={!isEditing ? styles.segmentActive : styles.segment}
            disabled={isSaving}
            aria-pressed={!isEditing}
            onClick={() => {
              if (isEditing) {
                onToggleEditing();
              }
            }}
          >
            <Icon name="lock" size={12} />
            <span>Locked</span>
          </button>
        </div>

        <span className={styles.divider} aria-hidden />

        {isDirty ? (
          <button
            type="button"
            className={styles.discardBtn}
            disabled={isSaving}
            onClick={onDiscard}
          >
            <Icon name="undo-2" size={13} />
            <span>Discard</span>
          </button>
        ) : null}

        <span
          title={
            isCurrentSession
              ? 'Cannot delete your own active admin session'
              : 'Delete user'
          }
        >
          <IconButton
            icon="trash-2"
            size="sm"
            variant="ghost"
            disabled={isCurrentSession || isSaving}
            label={
              isCurrentSession
                ? 'Cannot delete your own active admin session'
                : 'Delete user'
            }
            onClick={onDelete}
          />
        </span>

        <Button
          type="button"
          kind="primary"
          small
          disabled={!isDirty || isSaving || hasValidationError}
          onClick={onSave}
        >
          <span className={styles.btnContent}>
            <Icon name="check" size={14} />
            <span>{isSaving ? 'Saving…' : 'Save'}</span>
          </span>
        </Button>
      </div>
    </header>
  );
}
