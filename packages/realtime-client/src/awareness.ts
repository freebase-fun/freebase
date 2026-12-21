export type RealtimeUserKind = 'human' | 'ai';

export interface RealtimePresenceUser {
  id?: string;
  name: string;
  color: string;
  kind: RealtimeUserKind;
  avatarUrl?: string;
}

export interface RealtimePeerState {
  clientId: number;
  user: RealtimePresenceUser;
  cursor?: unknown;
}

export interface RealtimeAwareness {
  getStates(): Map<number, Record<string, unknown>>;
  setLocalStateField(field: string, value: unknown): void;
  on(event: 'change', listener: () => void): void;
  off(event: 'change', listener: () => void): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parsePresenceUser(value: unknown): RealtimePresenceUser | null {
  if (!isRecord(value)) {
    return null;
  }

  const name = value['name'];
  const color = value['color'];
  const kind = value['kind'];

  if (typeof name !== 'string' || typeof color !== 'string') {
    return null;
  }

  if (kind !== 'human' && kind !== 'ai') {
    return null;
  }

  const user: RealtimePresenceUser = { name, color, kind };

  if (typeof value['id'] === 'string') {
    user.id = value['id'];
  }

  if (typeof value['avatarUrl'] === 'string') {
    user.avatarUrl = value['avatarUrl'];
  }

  return user;
}

export function setLocalPresence(
  awareness: RealtimeAwareness | null | undefined,
  user: RealtimePresenceUser,
): void {
  if (!awareness) {
    return;
  }

  awareness.setLocalStateField('user', user);
}

export function getConnectedPeers(
  awareness: RealtimeAwareness | null | undefined,
): RealtimePeerState[] {
  if (!awareness) {
    return [];
  }

  const peers: RealtimePeerState[] = [];

  for (const [clientId, state] of awareness.getStates().entries()) {
    const user = parsePresenceUser(state['user']);
    if (!user) {
      continue;
    }

    const peer: RealtimePeerState = { clientId, user };
    if (state['cursor'] !== undefined) {
      peer.cursor = state['cursor'];
    }
    peers.push(peer);
  }

  return peers;
}

export function subscribeToPeers(
  awareness: RealtimeAwareness | null | undefined,
  onChange: (peers: RealtimePeerState[]) => void,
): () => void {
  if (!awareness) {
    return () => {};
  }

  const handleChange = (): void => {
    onChange(getConnectedPeers(awareness));
  };

  awareness.on('change', handleChange);

  return () => {
    awareness.off('change', handleChange);
  };
}
