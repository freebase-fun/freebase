import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createLocalStorageAdapter,
  createRealtimeStorageAdapter,
} from './index.js';

describe('local-storage', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'freebase-realtime-storage-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('returns null when state or export does not exist yet', async () => {
    const adapter = createLocalStorageAdapter({ storageDir: tempDir });
    expect(await adapter.loadState('table:posts:1:body')).toBeNull();
    expect(await adapter.loadExport('table:posts:1:body')).toBeNull();
  });

  it('atomically saves and loads Yjs state and exported bytes', async () => {
    const adapter = createLocalStorageAdapter({ storageDir: tempDir });
    const room = 'table:posts:42:body';
    const state = new Uint8Array([1, 2, 3, 4, 5]);
    const exported = new TextEncoder().encode('hello world');

    await adapter.saveState(room, state);
    await adapter.saveExport(room, exported, 'text/plain');

    expect(await adapter.loadState(room)).toEqual(state);
    expect(await adapter.loadExport(room)).toEqual(exported);

    // Overwriting should replace atomically without leaving .tmp files behind
    const updatedState = new Uint8Array([9, 8, 7]);
    await adapter.saveState(room, updatedState);
    expect(await adapter.loadState(room)).toEqual(updatedState);

    const stateFiles = await readdir(path.join(tempDir, 'state'));
    expect(stateFiles.every((name) => !name.endsWith('.tmp'))).toBe(true);
  });

  it('hashes room names so path traversal strings stay safely inside storageDir', async () => {
    const adapter = createLocalStorageAdapter({ storageDir: tempDir });
    const maliciousRoom = '../../etc/passwd';
    const state = new Uint8Array([42]);

    await adapter.saveState(maliciousRoom, state);
    expect(await adapter.loadState(maliciousRoom)).toEqual(state);

    const stateFiles = await readdir(path.join(tempDir, 'state'));
    expect(stateFiles).toHaveLength(1);
    expect(stateFiles[0]).toMatch(/^[a-f0-9]{64}\.yjs$/);
  });

  it('reports healthy when storageDir is writable', async () => {
    const adapter = createLocalStorageAdapter({ storageDir: tempDir });
    expect(await adapter.checkHealth()).toBe(true);
  });

  it('creates a local storage adapter via createRealtimeStorageAdapter factory', async () => {
    const adapter = createRealtimeStorageAdapter({
      storageDriver: 'local',
      storageDir: tempDir,
    });
    const data = new Uint8Array([7, 7, 7]);
    await adapter.saveState('file:doc-1', data);
    expect(await adapter.loadState('file:doc-1')).toEqual(data);
  });
});
