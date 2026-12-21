import type { JobStatus, TriggerKind } from '../api/types';

export function getTriggerKindIcon(kind: TriggerKind): string {
  switch (kind) {
    case 'data':
      return 'table';
    case 'auth':
      return 'lock';
    case 'schedule':
      return 'clock';
    case 'endpoint':
      return 'globe';
  }
}

export function getTriggerKindLabel(kind: TriggerKind): string {
  switch (kind) {
    case 'data':
      return 'Data';
    case 'auth':
      return 'Auth';
    case 'schedule':
      return 'Schedule';
    case 'endpoint':
      return 'Endpoint';
  }
}

export function getJobStatusTone(
  status: JobStatus,
): 'neutral' | 'info' | 'success' | 'warning' | 'danger' {
  switch (status) {
    case 'completed':
      return 'success';
    case 'failed':
      return 'danger';
    case 'running':
      return 'info';
    case 'pending':
      return 'warning';
  }
}

export function formatTriggerDateTime(iso: string | null | undefined): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) {
    return 'Never';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) {
    return 'just now';
  }
  if (diffSec < 3600) {
    return `${Math.floor(diffSec / 60)}m ago`;
  }
  if (diffSec < 86400) {
    return `${Math.floor(diffSec / 3600)}h ago`;
  }
  if (diffSec < 2_592_000) {
    return `${Math.floor(diffSec / 86400)}d ago`;
  }
  return `${Math.floor(diffSec / 2_592_000)}mo ago`;
}

export function generateHexSecret(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function toPresetSlug(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}
