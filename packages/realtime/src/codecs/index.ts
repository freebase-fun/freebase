import type { DocumentCodec } from './codec-types.js';
import { jsonCodec } from './json-codec.js';
import { richtextCodec } from './richtext-codec.js';
import { textCodec } from './text-codec.js';

export type { DocumentCodec } from './codec-types.js';
export { textCodec } from './text-codec.js';
export { jsonCodec } from './json-codec.js';
export {
  richtextCodec,
  exportRichTextToHtml,
  type ProseMirrorDoc,
  type ProseMirrorNode,
  type ProseMirrorMark,
} from './richtext-codec.js';

export interface CodecRegistry {
  register(codec: DocumentCodec): void;
  get(format: string): DocumentCodec | undefined;
  has(format: string): boolean;
  list(): readonly string[];
}

export function createDefaultCodecRegistry(): CodecRegistry {
  const codecs = new Map<string, DocumentCodec>();

  const registry: CodecRegistry = {
    register(codec: DocumentCodec): void {
      if (codec.format.trim().length === 0) {
        throw new Error('Codec format must be a non-empty string');
      }
      codecs.set(codec.format, codec);
    },
    get(format: string): DocumentCodec | undefined {
      return codecs.get(format);
    },
    has(format: string): boolean {
      return codecs.has(format);
    },
    list(): readonly string[] {
      return Array.from(codecs.keys());
    },
  };

  registry.register(textCodec);
  registry.register(jsonCodec);
  registry.register(richtextCodec);

  return registry;
}

const defaultRegistry = createDefaultCodecRegistry();

export function registerCodec(codec: DocumentCodec): void {
  defaultRegistry.register(codec);
}

export function getCodec(format: string): DocumentCodec | undefined {
  return defaultRegistry.get(format);
}
