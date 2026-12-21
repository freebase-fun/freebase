import type * as Y from 'yjs';

/**
 * Pluggable codec interface for converting between external Freebase values/bytes
 * and a Yjs document's shared CRDT types.
 */
export interface DocumentCodec {
  readonly format: string;
  seedFromExternal(doc: Y.Doc, value: unknown): void;
  exportToExternal(doc: Y.Doc): unknown;
  seedFromBytes(doc: Y.Doc, bytes: Uint8Array): void;
  exportToBytes(doc: Y.Doc): Uint8Array;
}
