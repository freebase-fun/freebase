export interface TableRoom {
  readonly type: 'table';
  readonly table: string;
  readonly id: string;
  readonly column: string;
  readonly raw: string;
}

export interface FileRoom {
  readonly type: 'file';
  readonly id: string;
  readonly raw: string;
}

/**
 * Discriminated union of parsed V1 realtime room targets.
 * Extensible for future multi-column row rooms (e.g. type: 'row').
 */
export type ParsedRoom = TableRoom | FileRoom;

export type RoomInput = Omit<TableRoom, 'raw'> | Omit<FileRoom, 'raw'>;

const MAX_SEGMENT_LENGTH = 256;

export function isSafeRoomSegment(segment: string): boolean {
  if (segment.length === 0 || segment.length > MAX_SEGMENT_LENGTH) {
    return false;
  }
  if (segment === '.' || segment === '..' || segment.includes('..')) {
    return false;
  }
  if (
    segment.includes('/') ||
    segment.includes('\\') ||
    segment.includes('\0') ||
    segment.includes(':')
  ) {
    return false;
  }
  if (/[\s\p{Cc}]/u.test(segment)) {
    return false;
  }
  return true;
}

/**
 * Parse a V1 room name:
 * - `table:<table_name>:<row_id>:<column_name>`
 * - `file:<file_id>`
 *
 * Returns `null` if the room name is malformed or contains unsafe segments.
 */
export function parseRoomName(roomName: string): ParsedRoom | null {
  if (roomName.length === 0 || roomName.includes('\0')) {
    return null;
  }

  const parts = roomName.split(':');
  const kind = parts[0];

  if (kind === 'table' && parts.length === 4) {
    const table = parts[1];
    const id = parts[2];
    const column = parts[3];
    if (
      table === undefined ||
      id === undefined ||
      column === undefined ||
      !isSafeRoomSegment(table) ||
      !isSafeRoomSegment(id) ||
      !isSafeRoomSegment(column)
    ) {
      return null;
    }
    return {
      type: 'table',
      table,
      id,
      column,
      raw: roomName,
    };
  }

  if (kind === 'file' && parts.length === 2) {
    const id = parts[1];
    if (id === undefined || !isSafeRoomSegment(id)) {
      return null;
    }
    return {
      type: 'file',
      id,
      raw: roomName,
    };
  }

  return null;
}

/**
 * Format a structured room descriptor into its canonical V1 room string.
 * Throws if any identifier segment is unsafe.
 */
export function formatRoomName(room: RoomInput): string {
  if (room.type === 'table') {
    if (
      !isSafeRoomSegment(room.table) ||
      !isSafeRoomSegment(room.id) ||
      !isSafeRoomSegment(room.column)
    ) {
      throw new Error('Invalid table room identifier segment');
    }
    return `table:${room.table}:${room.id}:${room.column}`;
  }

  if (!isSafeRoomSegment(room.id)) {
    throw new Error('Invalid file room identifier segment');
  }
  return `file:${room.id}`;
}

/**
 * Convert a parsed room into its target key for allowlist matching:
 * - Table room: `<table_name>:<column_name>`
 * - File room: `file:<file_id>`
 */
export function toTargetKey(room: ParsedRoom): string {
  if (room.type === 'table') {
    return `${room.table}:${room.column}`;
  }
  return `file:${room.id}`;
}
