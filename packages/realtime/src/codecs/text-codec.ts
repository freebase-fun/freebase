import type * as Y from 'yjs';
import type { DocumentCodec } from './codec-types.js';

const CONTENT_KEY = 'content';
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

function coerceExternalToString(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value === null || value === undefined) {
    return '';
  }
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  return JSON.stringify(value);
}

/**
 * Text document codec using `doc.getText('content')`.
 * Supports plain text, Markdown, YAML, HTML, code, and UTF-8 files.
 */
export const textCodec: DocumentCodec = {
  format: 'text',

  seedFromExternal(doc: Y.Doc, value: unknown): void {
    const nextText = coerceExternalToString(value);
    doc.transact(() => {
      const yText = doc.getText(CONTENT_KEY);
      if (yText.length > 0) {
        yText.delete(0, yText.length);
      }
      if (nextText.length > 0) {
        yText.insert(0, nextText);
      }
    });
  },

  exportToExternal(doc: Y.Doc): string {
    return doc.getText(CONTENT_KEY).toJSON();
  },

  seedFromBytes(doc: Y.Doc, bytes: Uint8Array): void {
    const text = textDecoder.decode(bytes);
    this.seedFromExternal(doc, text);
  },

  exportToBytes(doc: Y.Doc): Uint8Array {
    return textEncoder.encode(doc.getText(CONTENT_KEY).toJSON());
  },
};
