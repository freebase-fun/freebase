/**
 * Storage adapter for persisting Yjs CRDT merge state and exported snapshots.
 */
export interface RealtimeStorageAdapter {
  loadState(roomName: string): Promise<Uint8Array | null>;
  saveState(roomName: string, state: Uint8Array): Promise<void>;
  saveExport(roomName: string, bytes: Uint8Array, contentType: string): Promise<void>;
  loadExport(roomName: string): Promise<Uint8Array | null>;
  checkHealth(): Promise<boolean>;
}
