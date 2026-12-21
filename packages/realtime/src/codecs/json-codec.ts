import * as Y from 'yjs';
import { isPlainRecord } from '../utils.js';
import type { DocumentCodec } from './codec-types.js';

const CONTENT_KEY = 'content';
const ROOT_VALUE_KEY = '__freebase_json_root__';
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

function toYValue(value: unknown): unknown {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    const yArray = new Y.Array<unknown>();
    const items: unknown[] = [];
    for (const item of value) {
      items.push(item === undefined ? null : toYValue(item));
    }
    if (items.length > 0) {
      yArray.push(items);
    }
    return yArray;
  }

  if (isPlainRecord(value)) {
    const yMap = new Y.Map<unknown>();
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) {
        yMap.set(key, toYValue(entry));
      }
    }
    return yMap;
  }

  // Fallback for JSON-serializable objects (e.g. Date with toJSON)
  const serialized = JSON.stringify(value) as string | undefined;
  if (serialized === undefined) {
    return null;
  }
  return toYValue(JSON.parse(serialized) as unknown);
}

function fromYValue(value: unknown): unknown {
  if (value instanceof Y.Map) {
    const result: Record<string, unknown> = {};
    value.forEach((entry, key) => {
      result[key] = fromYValue(entry);
    });
    return result;
  }

  if (value instanceof Y.Array) {
    return value.toArray().map((item) => fromYValue(item));
  }

  if (value instanceof Y.Text) {
    return value.toJSON();
  }

  return value;
}

function normalizeExternalJson(value: unknown): unknown {
  if (value === null || value === undefined) {
    return {};
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return {};
    }
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return {};
    }
  }
  return value;
}

/**
 * JSON document codec using `doc.getMap('content')`.
 * Recursively converts nested objects/arrays to Y.Map/Y.Array so concurrent
 * key and element edits merge cleanly.
 */
export const jsonCodec: DocumentCodec = {
  format: 'json',

  seedFromExternal(doc: Y.Doc, value: unknown): void {
    const normalized = normalizeExternalJson(value);
    doc.transact(() => {
      const yMap = doc.getMap<unknown>(CONTENT_KEY);
      for (const key of Array.from(yMap.keys())) {
        yMap.delete(key);
      }

      if (isPlainRecord(normalized)) {
        for (const [key, entry] of Object.entries(normalized)) {
          if (entry !== undefined) {
            yMap.set(key, toYValue(entry));
          }
        }
      } else {
        yMap.set(ROOT_VALUE_KEY, toYValue(normalized));
      }
    });
  },

  exportToExternal(doc: Y.Doc): unknown {
    const yMap = doc.getMap<unknown>(CONTENT_KEY);
    if (yMap.size === 1 && yMap.has(ROOT_VALUE_KEY)) {
      return fromYValue(yMap.get(ROOT_VALUE_KEY));
    }
    return fromYValue(yMap);
  },

  seedFromBytes(doc: Y.Doc, bytes: Uint8Array): void {
    const raw = textDecoder.decode(bytes);
    this.seedFromExternal(doc, raw);
  },

  exportToBytes(doc: Y.Doc): Uint8Array {
    const exported = this.exportToExternal(doc);
    return textEncoder.encode(JSON.stringify(exported));
  },
};
