import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RealtimeStorageAdapter } from './storage-types.js';

export interface LocalStorageOptions {
  readonly storageDir: string;
}

function hashRoomName(roomName: string): string {
  return createHash('sha256').update(roomName, 'utf8').digest('hex');
}

function isEnoentError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

async function writeFileAtomically(filePath: string, data: Uint8Array): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true });

  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, data, { mode: 0o600 });
    await rename(tmpPath, filePath);
  } catch (err) {
    await unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

async function readOptionalFile(filePath: string): Promise<Uint8Array | null> {
  try {
    const buffer = await readFile(filePath);
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  } catch (err) {
    if (isEnoentError(err)) {
      return null;
    }
    throw err;
  }
}

export function createLocalStorageAdapter(
  options: LocalStorageOptions,
): RealtimeStorageAdapter {
  const rootDir = path.resolve(options.storageDir);
  const stateDir = path.join(rootDir, 'state');
  const exportDir = path.join(rootDir, 'exports');

  const getStatePath = (roomName: string): string =>
    path.join(stateDir, `${hashRoomName(roomName)}.yjs`);

  const getExportPath = (roomName: string): string =>
    path.join(exportDir, `${hashRoomName(roomName)}.bin`);

  return {
    async loadState(roomName: string): Promise<Uint8Array | null> {
      return readOptionalFile(getStatePath(roomName));
    },

    async saveState(roomName: string, state: Uint8Array): Promise<void> {
      await writeFileAtomically(getStatePath(roomName), state);
    },

    async saveExport(
      roomName: string,
      bytes: Uint8Array,
      _contentType: string,
    ): Promise<void> {
      await writeFileAtomically(getExportPath(roomName), bytes);
    },

    async loadExport(roomName: string): Promise<Uint8Array | null> {
      return readOptionalFile(getExportPath(roomName));
    },

    async checkHealth(): Promise<boolean> {
      const probePath = path.join(rootDir, `.health-${randomUUID()}.tmp`);
      try {
        await mkdir(rootDir, { recursive: true });
        await writeFile(probePath, 'ok', { mode: 0o600 });
        await unlink(probePath);
        return true;
      } catch {
        await unlink(probePath).catch(() => undefined);
        return false;
      }
    },
  };
}
