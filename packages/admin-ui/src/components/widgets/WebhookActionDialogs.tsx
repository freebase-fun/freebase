import { Button } from '@ds/components/primitives/Button';
import { Checkbox } from '@ds/components/primitives/Checkbox';
import { Chip } from '@ds/components/primitives/Chip';
import { Dialog } from '@ds/components/primitives/Dialog';
import { IconButton } from '@ds/components/primitives/IconButton';
import { Input } from '@ds/components/primitives/Input';
import { Notice } from '@ds/components/primitives/Notice';
import { Text } from '@ds/components/primitives/Text';
import { useEffect, useState, type SyntheticEvent } from 'react';
import type { PingTriggerMode, PingTriggerResult } from '../../api/types';
import { toPresetSlug } from '../../utils/webhook-formatters';
import styles from './WebhookActionDialogs.module.css';

const IS_DEV = import.meta.env.DEV;
const PRESET_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function formatPingResponseBody(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string') {
    return value.trim().length > 0 ? value : null;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return '[unserializable response body]';
  }
}

export interface PingResultBannerProps {
  result: PingTriggerResult;
  onDismiss: () => void;
}

export function PingResultBanner({ result, onDismiss }: PingResultBannerProps) {
  const formattedBody = formatPingResponseBody(result.response_body);

  return (
    <div className={styles.pingResultCard}>
      <div className={styles.pingResultHeader}>
        <div className={styles.pingResultMeta}>
          <Chip
            label={result.ok ? 'Ping OK' : 'Ping Failed'}
            tone={result.ok ? 'success' : 'danger'}
            small
            outlined
          />
          {result.status_code !== null ? (
            <Chip
              label={`HTTP ${result.status_code}`}
              tone={
                result.status_code >= 200 && result.status_code < 300
                  ? 'success'
                  : 'danger'
              }
              small
              outlined
            />
          ) : null}
          <span className={styles.pingLatency}>{result.duration_ms} ms</span>
        </div>
        <IconButton
          icon="x"
          size="sm"
          variant="ghost"
          label="Dismiss ping result"
          onClick={onDismiss}
        />
      </div>

      {result.error ? <div className={styles.pingErrorText}>{result.error}</div> : null}

      {formattedBody ? (
        <pre className={styles.pingResponsePre}>
          <code>{formattedBody}</code>
        </pre>
      ) : null}
    </div>
  );
}

export interface SendPingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerName: string;
  targetUrl: string;
  isPinging: boolean;
  pingError: string | null;
  onSend: (mode: PingTriggerMode) => Promise<void>;
}

export function SendPingDialog({
  open,
  onOpenChange,
  triggerName,
  targetUrl,
  isPinging,
  pingError,
  onSend,
}: SendPingDialogProps) {
  const [pingMode, setPingMode] = useState<PingTriggerMode>('ping');

  useEffect(() => {
    if (open) {
      setPingMode('ping');
    }
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={isPinging ? undefined : onOpenChange}
      title={`Send ping to "${triggerName}"`}
      maxWidth="480px"
      portal
    >
      <div className={`fb-base ${styles.modalBody}`}>
        <Text preset="body-sm" color="muted">
          Sends a signed test event directly to this trigger&apos;s target URL without
          queuing real workflow deliveries.
        </Text>

        <div className={styles.targetPreview}>{targetUrl}</div>

        {IS_DEV ? (
          <Checkbox
            label="Send fake sample payload (Dev only)"
            checked={pingMode === 'sample'}
            disabled={isPinging}
            onChange={(checked) => setPingMode(checked ? 'sample' : 'ping')}
          />
        ) : null}

        {pingError ? (
          <Notice type="danger" title="Ping failed">
            <p className={styles.noticeText}>{pingError}</p>
          </Notice>
        ) : null}

        <div className={styles.modalActions}>
          <Button
            type="button"
            kind="info"
            outlined
            disabled={isPinging}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            kind="primary"
            disabled={isPinging}
            onClick={() => void onSend(IS_DEV ? pingMode : 'ping')}
          >
            {isPinging ? 'Sending…' : 'Send ping'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export interface SavePresetDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultName: string;
  isSaving: boolean;
  error: string | null;
  onClearError: () => void;
  onSave: (input: { name: string; slug: string; description: string }) => Promise<void>;
}

export function SavePresetDialog({
  open,
  onOpenChange,
  defaultName,
  isSaving,
  error,
  onClearError,
  onSave,
}: SavePresetDialogProps) {
  const [presetName, setPresetName] = useState(defaultName);
  const [presetSlug, setPresetSlug] = useState(() => toPresetSlug(defaultName));
  const [presetSlugTouched, setPresetSlugTouched] = useState(false);
  const [presetDescription, setPresetDescription] = useState('');

  useEffect(() => {
    if (open) {
      setPresetName(defaultName);
      setPresetSlug(toPresetSlug(defaultName));
      setPresetSlugTouched(false);
      setPresetDescription('');
    }
  }, [open, defaultName]);

  const trimmedName = presetName.trim();
  const trimmedSlug = presetSlug.trim();
  const slugValid =
    trimmedSlug.length > 0 &&
    trimmedSlug.length <= 64 &&
    PRESET_SLUG_PATTERN.test(trimmedSlug);

  const handleSubmit = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSaving || trimmedName.length === 0 || !slugValid) {
      return;
    }
    await onSave({
      name: trimmedName,
      slug: trimmedSlug,
      description: presetDescription.trim(),
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={isSaving ? undefined : onOpenChange}
      title="Save as preset"
      maxWidth="460px"
      portal
    >
      <form
        className={`fb-base ${styles.modalBody}`}
        onSubmit={(e) => void handleSubmit(e)}
      >
        <Text preset="body-sm" color="muted">
          Save this webhook&apos;s kind, custom headers, and payload template as a
          reusable starter preset.
        </Text>

        <div className={styles.field}>
          <label className={styles.fieldLabel} htmlFor="save-preset-name">
            Name
          </label>
          <Input
            id="save-preset-name"
            value={presetName}
            placeholder="Slack order alert"
            disabled={isSaving}
            onChange={(e) => {
              const next = e.target.value;
              setPresetName(next);
              if (!presetSlugTouched) {
                setPresetSlug(toPresetSlug(next));
              }
              onClearError();
            }}
          />
        </div>

        <div className={styles.field}>
          <label className={styles.fieldLabel} htmlFor="save-preset-slug">
            Slug
          </label>
          <Input
            id="save-preset-slug"
            value={presetSlug}
            placeholder="slack-order-alert"
            spellCheck={false}
            disabled={isSaving}
            onChange={(e) => {
              setPresetSlugTouched(true);
              setPresetSlug(e.target.value);
              onClearError();
            }}
          />
        </div>

        <div className={styles.field}>
          <label className={styles.fieldLabel} htmlFor="save-preset-description">
            Description (optional)
          </label>
          <Input
            id="save-preset-description"
            value={presetDescription}
            placeholder="Posts new orders to #ops"
            disabled={isSaving}
            onChange={(e) => {
              setPresetDescription(e.target.value);
              onClearError();
            }}
          />
        </div>

        {error ? (
          <Notice type="danger" title="Could not save preset">
            <p className={styles.noticeText}>{error}</p>
          </Notice>
        ) : null}

        <div className={styles.modalActions}>
          <Button
            type="button"
            kind="info"
            outlined
            disabled={isSaving}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            kind="primary"
            disabled={isSaving || trimmedName.length === 0 || !slugValid}
          >
            {isSaving ? 'Saving…' : 'Save preset'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
