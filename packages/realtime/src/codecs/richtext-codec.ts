import * as Y from 'yjs';
import { isPlainRecord } from '../utils.js';
import type { DocumentCodec } from './codec-types.js';

const FRAGMENT_NAME = 'default';
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

export interface ProseMirrorMark {
  readonly type: string;
  readonly attrs?: Readonly<Record<string, unknown>>;
}

export interface ProseMirrorNode {
  readonly type: string;
  readonly attrs?: Readonly<Record<string, unknown>>;
  readonly text?: string;
  readonly marks?: readonly ProseMirrorMark[];
  readonly content?: readonly ProseMirrorNode[];
}

export interface ProseMirrorDoc {
  readonly type: 'doc';
  readonly content: readonly ProseMirrorNode[];
}

type XmlAttrValue =
  string | number | boolean | null | Record<string, unknown> | unknown[];

interface DeltaOp {
  readonly insert?: unknown;
  readonly attributes?: Readonly<Record<string, unknown>>;
}

const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);

function sanitizeLinkHref(rawHref: unknown): string | null {
  if (typeof rawHref !== 'string') {
    return null;
  }
  const trimmed = rawHref.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.startsWith('#') || (trimmed.startsWith('/') && !trimmed.startsWith('//'))) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (SAFE_LINK_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}

function isProseMirrorDoc(value: unknown): value is ProseMirrorDoc {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    value.type === 'doc' && (value.content === undefined || Array.isArray(value.content))
  );
}

function toXmlAttrValue(value: unknown): XmlAttrValue | undefined {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    Array.isArray(value) ||
    isPlainRecord(value)
  ) {
    return value;
  }
  return undefined;
}

function appendProseMirrorNodes(
  parent: Y.XmlFragment,
  nodes: readonly ProseMirrorNode[],
): void {
  let pendingText: Y.XmlText | null = null;

  for (const node of nodes) {
    if (node.type === 'text') {
      const textContent = typeof node.text === 'string' ? node.text : '';
      if (textContent.length === 0) {
        continue;
      }
      if (pendingText === null) {
        pendingText = new Y.XmlText();
        parent.insert(parent.length, [pendingText]);
      }
      const markAttrs = marksToYjsAttributes(node.marks);
      if (markAttrs !== undefined) {
        pendingText.insert(pendingText.length, textContent, markAttrs);
      } else {
        pendingText.insert(pendingText.length, textContent);
      }
      continue;
    }

    pendingText = null;

    const element = new Y.XmlElement(node.type);
    parent.insert(parent.length, [element]);

    if (node.attrs !== undefined) {
      const typedElement = element as unknown as Y.XmlElement<
        Record<string, XmlAttrValue>
      >;
      for (const [key, rawVal] of Object.entries(node.attrs)) {
        const attrVal = toXmlAttrValue(rawVal);
        if (attrVal !== undefined) {
          typedElement.setAttribute(key, attrVal);
        }
      }
    }

    if (Array.isArray(node.content) && node.content.length > 0) {
      appendProseMirrorNodes(element, node.content);
    }
  }
}

function marksToYjsAttributes(
  marks: readonly ProseMirrorMark[] | undefined,
): Record<string, unknown> | undefined {
  if (marks === undefined || marks.length === 0) {
    return undefined;
  }
  const attrs: Record<string, unknown> = {};
  for (const mark of marks) {
    attrs[mark.type] = mark.attrs !== undefined ? { ...mark.attrs } : {};
  }
  return attrs;
}

function yjsAttributesToMarks(
  attributes: Readonly<Record<string, unknown>> | undefined,
): ProseMirrorMark[] | undefined {
  if (attributes === undefined) {
    return undefined;
  }
  const marks: ProseMirrorMark[] = [];
  for (const [markType, rawAttrs] of Object.entries(attributes)) {
    if (rawAttrs === false || rawAttrs === null || rawAttrs === undefined) {
      continue;
    }
    if (isPlainRecord(rawAttrs) && Object.keys(rawAttrs).length > 0) {
      marks.push({ type: markType, attrs: { ...rawAttrs } });
    } else {
      marks.push({ type: markType });
    }
  }
  return marks.length > 0 ? marks : undefined;
}

function xmlFragmentToProseMirrorNodes(fragment: Y.XmlFragment): ProseMirrorNode[] {
  const nodes: ProseMirrorNode[] = [];
  const children = fragment.toArray();

  for (const child of children) {
    if (child instanceof Y.XmlText) {
      const delta = child.toDelta() as readonly DeltaOp[];
      for (const op of delta) {
        if (typeof op.insert === 'string' && op.insert.length > 0) {
          const marks = yjsAttributesToMarks(op.attributes);
          nodes.push(
            marks !== undefined
              ? { type: 'text', text: op.insert, marks }
              : { type: 'text', text: op.insert },
          );
        }
      }
      continue;
    }

    if (child instanceof Y.XmlElement) {
      const rawAttrs = child.getAttributes();
      const attrs: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(rawAttrs)) {
        if (val !== undefined) {
          attrs[key] = val;
        }
      }
      const content = xmlFragmentToProseMirrorNodes(child);
      const node: ProseMirrorNode = {
        type: child.nodeName,
        ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
        ...(content.length > 0 ? { content } : {}),
      };
      nodes.push(node);
    }
  }

  return nodes;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseSimpleHtmlToProseMirrorDoc(html: string): ProseMirrorDoc {
  const content: ProseMirrorNode[] = [];
  const blockPattern = /<(h[1-6]|p|blockquote|pre|li)\b[^>]*>([\s\S]*?)<\/\1>/gi;

  let match = blockPattern.exec(html);
  while (match !== null) {
    const rawTag = match[1];
    const rawInner = match[2];
    if (rawTag !== undefined && rawInner !== undefined) {
      const tag = rawTag.toLowerCase();
      const plainText = decodeHtmlEntities(
        rawInner.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''),
      );
      const textChildren: ProseMirrorNode[] =
        plainText.length > 0 ? [{ type: 'text', text: plainText }] : [];

      if (tag.startsWith('h') && tag.length === 2) {
        const level = Number.parseInt(tag.charAt(1), 10);
        content.push({
          type: 'heading',
          attrs: { level },
          ...(textChildren.length > 0 ? { content: textChildren } : {}),
        });
      } else if (tag === 'blockquote') {
        content.push({
          type: 'blockquote',
          content: [
            {
              type: 'paragraph',
              ...(textChildren.length > 0 ? { content: textChildren } : {}),
            },
          ],
        });
      } else if (tag === 'pre') {
        content.push({
          type: 'codeBlock',
          ...(textChildren.length > 0 ? { content: textChildren } : {}),
        });
      } else if (tag === 'li') {
        content.push({
          type: 'listItem',
          content: [
            {
              type: 'paragraph',
              ...(textChildren.length > 0 ? { content: textChildren } : {}),
            },
          ],
        });
      } else {
        content.push({
          type: 'paragraph',
          ...(textChildren.length > 0 ? { content: textChildren } : {}),
        });
      }
    }
    match = blockPattern.exec(html);
  }

  if (content.length === 0) {
    const stripped = decodeHtmlEntities(html.replace(/<[^>]+>/g, '')).trim();
    if (stripped.length > 0) {
      content.push({
        type: 'paragraph',
        content: [{ type: 'text', text: stripped }],
      });
    }
  }

  return { type: 'doc', content };
}

function plainTextToProseMirrorDoc(text: string): ProseMirrorDoc {
  if (text.length === 0) {
    return { type: 'doc', content: [] };
  }
  const paragraphs = text.split(/\r?\n\r?\n/);
  const content: ProseMirrorNode[] = paragraphs.map((paragraph) =>
    paragraph.length > 0
      ? { type: 'paragraph', content: [{ type: 'text', text: paragraph }] }
      : { type: 'paragraph' },
  );
  return { type: 'doc', content };
}

function normalizeExternalRichText(value: unknown): ProseMirrorDoc {
  if (value === null || value === undefined) {
    return { type: 'doc', content: [] };
  }

  if (isProseMirrorDoc(value)) {
    return {
      type: 'doc',
      content: Array.isArray(value.content) ? value.content : [],
    };
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return { type: 'doc', content: [] };
    }
    if (trimmed.startsWith('{')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (isProseMirrorDoc(parsed)) {
          return {
            type: 'doc',
            content: Array.isArray(parsed.content) ? parsed.content : [],
          };
        }
      } catch {
        // Fall through to plain text if not valid JSON.
      }
    }
    if (/<(p|h[1-6]|blockquote|pre|li|ul|ol|div|br)\b/i.test(trimmed)) {
      return parseSimpleHtmlToProseMirrorDoc(trimmed);
    }
    return plainTextToProseMirrorDoc(value);
  }

  return plainTextToProseMirrorDoc(JSON.stringify(value));
}

function renderNodeToHtml(node: ProseMirrorNode): string {
  if (node.type === 'text') {
    let html = escapeHtml(node.text ?? '');
    if (node.marks !== undefined) {
      for (const mark of node.marks) {
        if (mark.type === 'bold' || mark.type === 'strong') {
          html = `<strong>${html}</strong>`;
        } else if (mark.type === 'italic' || mark.type === 'em') {
          html = `<em>${html}</em>`;
        } else if (mark.type === 'code') {
          html = `<code>${html}</code>`;
        } else if (mark.type === 'underline') {
          html = `<u>${html}</u>`;
        } else if (mark.type === 'strike') {
          html = `<s>${html}</s>`;
        } else if (mark.type === 'link') {
          const safeHref = sanitizeLinkHref(mark.attrs?.href);
          if (safeHref !== null) {
            html = `<a href="${escapeHtml(safeHref)}">${html}</a>`;
          }
        }
      }
    }
    return html;
  }

  const inner =
    node.content !== undefined
      ? node.content.map((child) => renderNodeToHtml(child)).join('')
      : '';

  if (node.type === 'paragraph') {
    return `<p>${inner}</p>`;
  }
  if (node.type === 'heading') {
    const rawLevel = node.attrs?.level;
    const level =
      typeof rawLevel === 'number' && rawLevel >= 1 && rawLevel <= 6
        ? Math.trunc(rawLevel)
        : 1;
    return `<h${level}>${inner}</h${level}>`;
  }
  if (node.type === 'blockquote') {
    return `<blockquote>${inner}</blockquote>`;
  }
  if (node.type === 'codeBlock') {
    return `<pre><code>${inner}</code></pre>`;
  }
  if (node.type === 'bulletList') {
    return `<ul>${inner}</ul>`;
  }
  if (node.type === 'orderedList') {
    return `<ol>${inner}</ol>`;
  }
  if (node.type === 'listItem') {
    return `<li>${inner}</li>`;
  }
  if (node.type === 'hardBreak') {
    return '<br />';
  }
  return `<div>${inner}</div>`;
}

/**
 * Render the rich text Y.XmlFragment('default') to clean HTML without DOM deps.
 */
export function exportRichTextToHtml(doc: Y.Doc): string {
  const pmDoc = richtextCodec.exportToExternal(doc) as ProseMirrorDoc;
  return pmDoc.content.map((node) => renderNodeToHtml(node)).join('');
}

/**
 * Rich text document codec using `doc.getXmlFragment('default')`
 * (compatible with Tiptap and ProseMirror y-prosemirror bindings).
 */
export const richtextCodec: DocumentCodec = {
  format: 'richtext',

  seedFromExternal(doc: Y.Doc, value: unknown): void {
    const pmDoc = normalizeExternalRichText(value);
    doc.transact(() => {
      const fragment = doc.getXmlFragment(FRAGMENT_NAME);
      if (fragment.length > 0) {
        fragment.delete(0, fragment.length);
      }
      if (pmDoc.content.length > 0) {
        appendProseMirrorNodes(fragment, pmDoc.content);
      }
    });
  },

  exportToExternal(doc: Y.Doc): ProseMirrorDoc {
    const fragment = doc.getXmlFragment(FRAGMENT_NAME);
    return {
      type: 'doc',
      content: xmlFragmentToProseMirrorNodes(fragment),
    };
  },

  seedFromBytes(doc: Y.Doc, bytes: Uint8Array): void {
    const decoded = textDecoder.decode(bytes);
    this.seedFromExternal(doc, decoded);
  },

  exportToBytes(doc: Y.Doc): Uint8Array {
    const exported = this.exportToExternal(doc);
    return textEncoder.encode(JSON.stringify(exported));
  },
};
