import { HocuspocusProvider, WebSocketStatus } from '@hocuspocus/provider';
import type { HocuspocusProviderConfiguration } from '@hocuspocus/provider';
import * as Y from 'yjs';
import { getConnectedPeers, setLocalPresence, subscribeToPeers } from './awareness.js';
import type {
  RealtimeAwareness,
  RealtimePeerState,
  RealtimePresenceUser,
  RealtimeUserKind,
} from './awareness.js';

export { getConnectedPeers, setLocalPresence, subscribeToPeers };
export type {
  RealtimeAwareness,
  RealtimePeerState,
  RealtimePresenceUser,
  RealtimeUserKind,
};

export interface RealtimeTableTarget {
  type: 'table';
  table: string;
  id: string;
  column: string;
}

export interface RealtimeFileTarget {
  type: 'file';
  id: string;
}

export type RealtimeRoomTarget = RealtimeTableTarget | RealtimeFileTarget;

export type RealtimeConnectionStatus =
  'connecting' | 'connected' | 'reconnecting' | 'disconnected';

export interface RealtimeAccessStatelessMessage {
  type: 'freebase:access';
  readOnly: boolean;
}

export interface ConnectRealtimeRoomOptions {
  url: string;
  target: RealtimeRoomTarget;
  getToken: () => string | Promise<string>;
  user?: RealtimePresenceUser;
  doc?: Y.Doc;
  refreshBufferMs?: number;
  WebSocketPolyfill?: unknown;
  onStatus?: (status: RealtimeConnectionStatus) => void;
  onReadOnly?: (isReadOnly: boolean) => void;
  onAuthError?: (reason: string) => void;
}

export interface RealtimeRoomConnection {
  roomName: string;
  doc: Y.Doc;
  provider: HocuspocusProvider;
  awareness: RealtimeAwareness | null;
  setUser: (user: RealtimePresenceUser) => void;
  getPeers: () => RealtimePeerState[];
  refreshToken: () => Promise<void>;
  destroy: () => void;
}

const DEFAULT_REFRESH_BUFFER_MS = 60_000;
const MIN_REFRESH_DELAY_MS = 1_000;
const SAME_TOKEN_BACKOFF_MS = 5_000;
const RECONNECT_FALLBACK_MS = 2_000;
const INVALID_SEGMENT_PATTERN = /[:/\\\s]/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function validateRoomSegment(value: string, fieldName: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(
      `Invalid realtime room target: "${fieldName}" must be a non-empty string`,
    );
  }

  if (
    INVALID_SEGMENT_PATTERN.test(value) ||
    value.includes('..') ||
    hasControlChar(value)
  ) {
    throw new Error(
      `Invalid realtime room target: "${fieldName}" contains disallowed characters`,
    );
  }

  return value;
}

export function formatRealtimeRoomName(target: RealtimeRoomTarget): string {
  if (target.type === 'table') {
    const table = validateRoomSegment(target.table, 'table');
    const id = validateRoomSegment(target.id, 'id');
    const column = validateRoomSegment(target.column, 'column');
    return `table:${table}:${id}:${column}`;
  }

  const id = validateRoomSegment(target.id, 'id');
  return `file:${id}`;
}

export function decodeJwtExpiryMs(token: string): number | null {
  const trimmed = token.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const parts = trimmed.split('.');
  if (parts.length !== 3) {
    return null;
  }

  const payloadSegment = parts[1];
  if (!payloadSegment) {
    return null;
  }

  try {
    const base64 = payloadSegment.replace(/-/g, '+').replace(/_/g, '/');
    const padLength = (4 - (base64.length % 4)) % 4;
    const decoded = globalThis.atob(base64 + '='.repeat(padLength));
    const parsed: unknown = JSON.parse(decoded);

    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }

    const exp = (parsed as Record<string, unknown>)['exp'];
    if (typeof exp !== 'number' || !Number.isFinite(exp)) {
      return null;
    }

    return exp * 1000;
  } catch {
    return null;
  }
}

export function computeRefreshDelayMs(
  expiresAtMs: number | null,
  nowMs: number = Date.now(),
  bufferMs: number = DEFAULT_REFRESH_BUFFER_MS,
): number | null {
  if (expiresAtMs === null || !Number.isFinite(expiresAtMs)) {
    return null;
  }

  const delayMs = expiresAtMs - bufferMs - nowMs;
  return Math.max(MIN_REFRESH_DELAY_MS, delayMs);
}

function parseAccessStatelessMessage(
  payload: string,
): RealtimeAccessStatelessMessage | null {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }

    const record = parsed as Record<string, unknown>;
    if (record['type'] !== 'freebase:access' || typeof record['readOnly'] !== 'boolean') {
      return null;
    }

    return {
      type: 'freebase:access',
      readOnly: record['readOnly'],
    };
  } catch {
    return null;
  }
}

export function connectRealtimeRoom(
  options: ConnectRealtimeRoomOptions,
): RealtimeRoomConnection {
  const roomName = formatRealtimeRoomName(options.target);
  const ownsDoc = options.doc === undefined;
  const doc = options.doc ?? new Y.Doc();
  const refreshBufferMs = options.refreshBufferMs ?? DEFAULT_REFRESH_BUFFER_MS;

  let destroyed = false;
  let hasConnectedOnce = false;
  let currentStatus: WebSocketStatus = WebSocketStatus.Disconnected;
  let lastEmittedStatus: RealtimeConnectionStatus | null = null;
  let isRefreshing = false;
  let awaitingReconnect = false;
  let lastToken: string | null = null;
  let cachedToken: string | null = null;
  let lastReadOnly: boolean | null = null;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingDisconnectResolve: (() => void) | null = null;

  const isDestroyed = (): boolean => destroyed;

  const clearRefreshTimer = (): void => {
    if (refreshTimer !== null) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
  };

  const clearPendingReconnect = (): void => {
    awaitingReconnect = false;
    if (reconnectFallbackTimer !== null) {
      clearTimeout(reconnectFallbackTimer);
      reconnectFallbackTimer = null;
    }
    if (pendingDisconnectResolve !== null) {
      const resolve = pendingDisconnectResolve;
      pendingDisconnectResolve = null;
      resolve();
    }
  };

  const emitReadOnly = (isReadOnly: boolean): void => {
    if (lastReadOnly === isReadOnly) {
      return;
    }
    lastReadOnly = isReadOnly;
    options.onReadOnly?.(isReadOnly);
  };

  const emitStatus = (nextStatus: RealtimeConnectionStatus): void => {
    if (lastEmittedStatus === nextStatus) {
      return;
    }
    lastEmittedStatus = nextStatus;
    options.onStatus?.(nextStatus);
  };

  const scheduleRefreshIn = (delayMs: number): void => {
    clearRefreshTimer();
    if (destroyed) {
      return;
    }

    refreshTimer = setTimeout(() => {
      void refreshToken().catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : 'Token refresh failed';
        options.onAuthError?.(reason);
      });
    }, delayMs);
  };

  const scheduleTokenRefresh = (token: string): void => {
    clearRefreshTimer();
    if (destroyed) {
      return;
    }

    const expiresAtMs = decodeJwtExpiryMs(token);
    const delayMs = computeRefreshDelayMs(expiresAtMs, Date.now(), refreshBufferMs);
    if (delayMs === null) {
      return;
    }

    scheduleRefreshIn(delayMs);
  };

  const resolveToken = async (): Promise<string> => {
    if (cachedToken !== null) {
      const token = cachedToken;
      cachedToken = null;
      lastToken = token;
      return token;
    }

    const token = await Promise.resolve(options.getToken());
    lastToken = token;
    scheduleTokenRefresh(token);
    return token;
  };

  const triggerReconnect = (): void => {
    if (!awaitingReconnect) {
      return;
    }

    clearPendingReconnect();
    if (isDestroyed()) {
      return;
    }

    queueMicrotask(() => {
      if (isDestroyed()) {
        return;
      }
      void provider.connect();
    });
  };

  const providerConfig: HocuspocusProviderConfiguration = {
    url: options.url,
    name: roomName,
    document: doc,
    token: () => resolveToken(),
    onStatus: ({ status }) => {
      currentStatus = status;

      if (status === WebSocketStatus.Connected) {
        hasConnectedOnce = true;
        emitStatus('connected');
        return;
      }

      if (status === WebSocketStatus.Connecting) {
        emitStatus(hasConnectedOnce ? 'reconnecting' : 'connecting');
        return;
      }

      emitStatus('disconnected');
      if (awaitingReconnect) {
        triggerReconnect();
      }
    },
    onAuthenticated: ({ scope }) => {
      emitReadOnly(scope === 'readonly');
    },
    onAuthenticationFailed: ({ reason }) => {
      options.onAuthError?.(reason);
    },
    onStateless: ({ payload }) => {
      const accessMessage = parseAccessStatelessMessage(payload);
      if (accessMessage) {
        emitReadOnly(accessMessage.readOnly);
      }
    },
  };

  if (options.WebSocketPolyfill !== undefined) {
    providerConfig.WebSocketPolyfill = options.WebSocketPolyfill;
  }

  const provider = new HocuspocusProvider(providerConfig);
  const awareness: RealtimeAwareness | null = provider.awareness;

  if (options.user) {
    setLocalPresence(awareness, options.user);
  }

  const refreshToken = async (): Promise<void> => {
    if (destroyed || isRefreshing) {
      return;
    }

    isRefreshing = true;
    try {
      clearRefreshTimer();
      const freshToken = await Promise.resolve(options.getToken());
      if (isDestroyed()) {
        return;
      }

      if (lastToken !== null && freshToken === lastToken) {
        const expiresAtMs = decodeJwtExpiryMs(freshToken);
        const nowMs = Date.now();
        if (expiresAtMs !== null && expiresAtMs <= nowMs) {
          options.onAuthError?.('Token expired and refresh returned the same token');
          scheduleRefreshIn(SAME_TOKEN_BACKOFF_MS);
          return;
        }

        if (expiresAtMs !== null && expiresAtMs - refreshBufferMs <= nowMs) {
          scheduleRefreshIn(SAME_TOKEN_BACKOFF_MS);
          return;
        }

        scheduleTokenRefresh(freshToken);
        return;
      }

      lastToken = freshToken;
      cachedToken = freshToken;
      scheduleTokenRefresh(freshToken);

      if (currentStatus === WebSocketStatus.Disconnected) {
        void provider.connect();
        return;
      }

      clearPendingReconnect();
      awaitingReconnect = true;

      const waitForDisconnect = new Promise<void>((resolve) => {
        pendingDisconnectResolve = resolve;
      });

      reconnectFallbackTimer = setTimeout(() => {
        triggerReconnect();
      }, RECONNECT_FALLBACK_MS);

      provider.disconnect();
      await waitForDisconnect;
    } finally {
      isRefreshing = false;
    }
  };

  return {
    roomName,
    doc,
    provider,
    awareness,
    setUser: (user: RealtimePresenceUser): void => {
      setLocalPresence(awareness, user);
    },
    getPeers: (): RealtimePeerState[] => getConnectedPeers(awareness),
    refreshToken,
    destroy: (): void => {
      if (destroyed) {
        return;
      }
      destroyed = true;
      clearRefreshTimer();
      clearPendingReconnect();
      provider.destroy();
      if (ownsDoc) {
        doc.destroy();
      }
    },
  };
}
