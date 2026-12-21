import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  computeRefreshDelayMs,
  connectRealtimeRoom,
  decodeJwtExpiryMs,
  formatRealtimeRoomName,
  getConnectedPeers,
  setLocalPresence,
  subscribeToPeers,
} from './index.js';
import type { RealtimeAwareness, RealtimePresenceUser } from './index.js';

function createJwt(payload: Record<string, unknown>): string {
  const encode = (value: Record<string, unknown>): string =>
    Buffer.from(JSON.stringify(value))
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');

  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.signature`;
}

function createMockAwareness(): {
  awareness: RealtimeAwareness;
  states: Map<number, Record<string, unknown>>;
  emitChange: () => void;
} {
  const states = new Map<number, Record<string, unknown>>();
  const listeners = new Set<() => void>();

  const awareness: RealtimeAwareness = {
    getStates: () => states,
    setLocalStateField: (field: string, value: unknown) => {
      const current = states.get(1) ?? {};
      states.set(1, { ...current, [field]: value });
    },
    on: (_event, listener) => {
      listeners.add(listener);
    },
    off: (_event, listener) => {
      listeners.delete(listener);
    },
  };

  return {
    awareness,
    states,
    emitChange: () => {
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

describe('formatRealtimeRoomName', () => {
  it('formats table targets', () => {
    expect(
      formatRealtimeRoomName({
        type: 'table',
        table: 'posts',
        id: '42',
        column: 'body',
      }),
    ).toBe('table:posts:42:body');
  });

  it('formats file targets', () => {
    expect(
      formatRealtimeRoomName({
        type: 'file',
        id: 'a1b2c3d4',
      }),
    ).toBe('file:a1b2c3d4');
  });

  it('rejects empty or invalid table target segments', () => {
    const badValues = [
      '',
      'a:b',
      'a/b',
      'a\\b',
      '..',
      'a..b',
      'a b',
      'a\tb',
      'a\x00b',
      'a\x7fb',
    ];

    for (const bad of badValues) {
      expect(() =>
        formatRealtimeRoomName({ type: 'table', table: bad, id: '1', column: 'body' }),
      ).toThrow();
      expect(() =>
        formatRealtimeRoomName({
          type: 'table',
          table: 'posts',
          id: bad,
          column: 'body',
        }),
      ).toThrow();
      expect(() =>
        formatRealtimeRoomName({ type: 'table', table: 'posts', id: '1', column: bad }),
      ).toThrow();
    }
  });

  it('rejects empty or invalid file target ids', () => {
    const badValues = ['', 'a:b', 'a/b', 'a\\b', '..', 'a..b', 'a b', 'a\nb', 'a\x1fb'];

    for (const bad of badValues) {
      expect(() => formatRealtimeRoomName({ type: 'file', id: bad })).toThrow();
    }
  });
});

describe('decodeJwtExpiryMs', () => {
  it('decodes the exp claim from a valid JWT', () => {
    const expSeconds = 1_800_000_000;
    const token = createJwt({ sub: 'user-1', exp: expSeconds });

    expect(decodeJwtExpiryMs(token)).toBe(expSeconds * 1000);
  });

  it('returns null for Freebase API tokens', () => {
    expect(decodeJwtExpiryMs('freebase_live_abc123def456')).toBeNull();
  });

  it('returns null for malformed tokens or tokens without exp', () => {
    expect(decodeJwtExpiryMs('')).toBeNull();
    expect(decodeJwtExpiryMs('not.a.valid-base64-$$$')).toBeNull();
    expect(decodeJwtExpiryMs('only-two.segments')).toBeNull();
    expect(decodeJwtExpiryMs(createJwt({ sub: 'user-1' }))).toBeNull();
    expect(decodeJwtExpiryMs(createJwt({ exp: 'not-a-number' }))).toBeNull();
  });
});

describe('computeRefreshDelayMs', () => {
  it('returns null when expiry is null', () => {
    expect(computeRefreshDelayMs(null, 100_000)).toBeNull();
  });

  it('schedules refresh 60 seconds before expiry by default', () => {
    const now = 1_000_000;
    const expiresAt = now + 15 * 60_000;

    expect(computeRefreshDelayMs(expiresAt, now)).toBe(14 * 60_000);
  });

  it('supports custom refresh buffer', () => {
    const now = 1_000_000;
    const expiresAt = now + 5 * 60_000;

    expect(computeRefreshDelayMs(expiresAt, now, 30_000)).toBe(270_000);
  });

  it('clamps to a 1 second minimum when nearly expired or already expired', () => {
    const now = 1_000_000;

    expect(computeRefreshDelayMs(now + 20_000, now)).toBe(1_000);
    expect(computeRefreshDelayMs(now - 10_000, now)).toBe(1_000);
  });
});

describe('awareness helpers', () => {
  it('sets local presence and reads human and AI peers', () => {
    const { awareness, states } = createMockAwareness();
    const humanUser: RealtimePresenceUser = {
      id: 'u-1',
      name: 'Eron',
      color: '#4f46e5',
      kind: 'human',
      avatarUrl: 'https://example.com/eron.png',
    };
    const aiUser: RealtimePresenceUser = {
      id: 'ai-1',
      name: 'Docs Assistant',
      color: '#10b981',
      kind: 'ai',
    };

    setLocalPresence(awareness, humanUser);
    states.set(2, { user: aiUser, cursor: { index: 12, length: 0 } });
    states.set(3, { user: { name: 'Invalid', color: '#000', kind: 'bot' } });
    states.set(4, { cursor: { index: 5 } });

    expect(getConnectedPeers(awareness)).toEqual([
      { clientId: 1, user: humanUser },
      { clientId: 2, user: aiUser, cursor: { index: 12, length: 0 } },
    ]);
  });

  it('subscribes to awareness changes and unsubscribes cleanly', () => {
    const { awareness, states, emitChange } = createMockAwareness();
    const onChange = vi.fn();

    const unsubscribe = subscribeToPeers(awareness, onChange);

    states.set(10, {
      user: { name: 'Ada', color: '#ef4444', kind: 'human' },
    });
    emitChange();

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith([
      {
        clientId: 10,
        user: { name: 'Ada', color: '#ef4444', kind: 'human' },
      },
    ]);

    unsubscribe();
    emitChange();

    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('handles null or undefined awareness gracefully', () => {
    expect(() => {
      setLocalPresence(null, { name: 'Eron', color: '#4f46e5', kind: 'human' });
    }).not.toThrow();
    expect(getConnectedPeers(null)).toEqual([]);

    const unsubscribe = subscribeToPeers(undefined, vi.fn());
    expect(() => {
      unsubscribe();
    }).not.toThrow();
  });
});

interface FakeWebSocketController {
  WebSocketPolyfill: new (url: string) => FakeWebSocketInstance;
  instances: FakeWebSocketInstance[];
}

class FakeWebSocketInstance {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  binaryType = 'arraybuffer';
  readyState = FakeWebSocketInstance.CONNECTING;
  closeCalls = 0;
  sent: unknown[] = [];

  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();
  private readonly closeDelayMs: number;

  constructor(url: string, closeDelayMs: number) {
    this.url = url;
    this.closeDelayMs = closeDelayMs;
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string, event: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  open(): void {
    this.readyState = FakeWebSocketInstance.OPEN;
    this.emit('open', {});
  }

  send(data: unknown): void {
    this.sent.push(data);
  }

  close(): void {
    this.closeCalls += 1;
    if (this.readyState === FakeWebSocketInstance.CLOSED) {
      return;
    }
    this.readyState = FakeWebSocketInstance.CLOSING;
    const finishClose = (): void => {
      if (this.readyState === FakeWebSocketInstance.CLOSED) {
        return;
      }
      this.readyState = FakeWebSocketInstance.CLOSED;
      this.emit('close', { code: 1000, reason: 'normal' });
    };
    if (this.closeDelayMs > 0) {
      setTimeout(finishClose, this.closeDelayMs);
    } else {
      finishClose();
    }
  }
}

function createFakeWebSocket(closeDelayMs = 25): FakeWebSocketController {
  const instances: FakeWebSocketInstance[] = [];

  class ControlledWebSocket extends FakeWebSocketInstance {
    constructor(url: string) {
      super(url, closeDelayMs);
      instances.push(this);
    }
  }

  return {
    WebSocketPolyfill: ControlledWebSocket,
    instances,
  };
}

describe('connectRealtimeRoom', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('awaits async disconnect before reconnecting on refreshToken()', async () => {
    vi.useFakeTimers();
    const ws = createFakeWebSocket(50);
    const nowSec = Math.floor(Date.now() / 1000);
    const token1 = createJwt({ sub: 'u1', exp: nowSec + 600 });
    const token2 = createJwt({ sub: 'u1', exp: nowSec + 1200 });
    let currentToken = token1;
    const getToken = vi.fn(() => currentToken);
    const statuses: string[] = [];

    const room = connectRealtimeRoom({
      url: 'ws://localhost:1234',
      target: { type: 'table', table: 'posts', id: '42', column: 'body' },
      getToken,
      WebSocketPolyfill: ws.WebSocketPolyfill,
      onStatus: (status) => statuses.push(status),
    });

    expect(ws.instances).toHaveLength(1);
    ws.instances[0]?.open();
    await Promise.resolve();
    expect(statuses).toContain('connected');

    currentToken = token2;
    const refreshPromise = room.refreshToken();
    await Promise.resolve();

    // Socket is closing asynchronously; connect() must NOT have opened a second socket yet
    expect(ws.instances[0]?.closeCalls).toBe(1);
    expect(ws.instances).toHaveLength(1);

    // Advance past async close delay -> onStatus(disconnected) triggers reconnect
    await vi.advanceTimersByTimeAsync(50);
    await refreshPromise;

    expect(ws.instances).toHaveLength(2);
    expect(statuses).toContain('disconnected');
    expect(statuses[statuses.length - 1]).toBe('reconnecting');

    room.destroy();
  });

  it('guards against tight 1s reconnect loops when getToken returns the same expiring token', async () => {
    vi.useFakeTimers();
    const ws = createFakeWebSocket(20);
    const nowSec = Math.floor(Date.now() / 1000);
    // Expiring within the default 60s refresh buffer
    const expiringToken = createJwt({ sub: 'u1', exp: nowSec + 30 });
    const getToken = vi.fn(() => expiringToken);
    const onAuthError = vi.fn();

    const room = connectRealtimeRoom({
      url: 'ws://localhost:1234',
      target: { type: 'file', id: 'doc-1' },
      getToken,
      WebSocketPolyfill: ws.WebSocketPolyfill,
      onAuthError,
    });

    ws.instances[0]?.open();
    await Promise.resolve();
    expect(getToken).toHaveBeenCalledTimes(1);

    // Initial refresh fires after 1s minimum delay, gets same expiring token -> skips reconnect & backs off 5s
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getToken).toHaveBeenCalledTimes(2);
    expect(ws.instances).toHaveLength(1);
    expect(ws.instances[0]?.closeCalls).toBe(0);
    expect(onAuthError).not.toHaveBeenCalled();

    // After another 4s (total 4s since backoff), should NOT have retried yet
    await vi.advanceTimersByTimeAsync(4_000);
    expect(getToken).toHaveBeenCalledTimes(2);

    // At 5s backoff mark, retries once more
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getToken).toHaveBeenCalledTimes(3);
    expect(ws.instances).toHaveLength(1);

    room.destroy();
  });

  it('emits onAuthError and skips reconnect when getToken returns the same already-expired token', async () => {
    vi.useFakeTimers();
    const ws = createFakeWebSocket(20);
    const nowSec = Math.floor(Date.now() / 1000);
    const expiredToken = createJwt({ sub: 'u1', exp: nowSec - 10 });
    const getToken = vi.fn(() => expiredToken);
    const onAuthError = vi.fn();

    const room = connectRealtimeRoom({
      url: 'ws://localhost:1234',
      target: { type: 'file', id: 'doc-2' },
      getToken,
      WebSocketPolyfill: ws.WebSocketPolyfill,
      onAuthError,
    });

    ws.instances[0]?.open();
    await Promise.resolve();

    await room.refreshToken();

    expect(onAuthError).toHaveBeenCalledTimes(1);
    expect(ws.instances).toHaveLength(1);
    expect(ws.instances[0]?.closeCalls).toBe(0);

    room.destroy();
  });

  it('cancels pending reconnects and timers on destroy(), and destroys only internally owned Y.Doc', async () => {
    vi.useFakeTimers();
    const ws1 = createFakeWebSocket(100);
    const nowSec = Math.floor(Date.now() / 1000);
    const token1 = createJwt({ sub: 'u1', exp: nowSec + 600 });
    const token2 = createJwt({ sub: 'u1', exp: nowSec + 1200 });
    let currentToken = token1;
    const getToken = vi.fn(() => currentToken);

    const ownedRoom = connectRealtimeRoom({
      url: 'ws://localhost:1234',
      target: { type: 'file', id: 'owned-doc' },
      getToken,
      WebSocketPolyfill: ws1.WebSocketPolyfill,
    });
    const ownedDocDestroySpy = vi.spyOn(ownedRoom.doc, 'destroy');

    ws1.instances[0]?.open();
    await Promise.resolve();

    currentToken = token2;
    const pendingRefresh = ownedRoom.refreshToken();
    await Promise.resolve();

    // Destroy while awaiting async disconnect
    ownedRoom.destroy();
    await pendingRefresh;

    // Advance past close delay and fallback timeout; no second socket should be created
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ws1.instances).toHaveLength(1);
    expect(ownedDocDestroySpy).toHaveBeenCalledTimes(1);

    // Caller-provided Y.Doc must NOT be destroyed by room.destroy()
    const ws2 = createFakeWebSocket(20);
    const externalDoc = new Y.Doc();
    const externalDocDestroySpy = vi.spyOn(externalDoc, 'destroy');

    const externalRoom = connectRealtimeRoom({
      url: 'ws://localhost:1234',
      target: { type: 'file', id: 'external-doc' },
      doc: externalDoc,
      getToken: () => token1,
      WebSocketPolyfill: ws2.WebSocketPolyfill,
    });

    externalRoom.destroy();
    expect(externalDocDestroySpy).not.toHaveBeenCalled();
    externalDoc.destroy();
  });
});
