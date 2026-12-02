import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";

import { useCallback, useEffect, useRef } from "react";
import {
  SideMenuExtension,
  SuggestionMenu,
  filterSuggestionItems,
} from "@blocknote/core/extensions";
import {
  createExtension,
  getBlockInfoFromTransaction,
  type PartialBlock,
} from "@blocknote/core";
import {
  SuggestionMenuController,
  getDefaultReactSlashMenuItems,
  useCreateBlockNote,
} from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import styles from "./InputBlockEditor.module.css";

const defaultContent: PartialBlock[] = [
  {
    type: "heading",
    props: { level: 2 },
    content: "Getting Started",
  },
  {
    type: "paragraph",
    content:
      "Welcome to the block editor. Each block can be dragged, reordered, or converted into different types like headings, lists, or images.",
  },
  {
    type: "bulletListItem",
    content: "Drag blocks to reorder",
  },
  {
    type: "bulletListItem",
    content: "Click + to add new blocks",
  },
  {
    type: "bulletListItem",
    content: "Use / for block type menu",
  },
];

export function canonicalBlockJson(blocks: unknown): string {
  const cleanValue = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(cleanValue);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, cleanValue(item)]),
    );
  };
  const cleanBlock = (value: unknown): unknown => {
    if (!value || typeof value !== "object") return value;
    const block = value as Record<string, unknown>;
    const children = Array.isArray(block.children)
      ? block.children.map(cleanBlock)
      : [];
    return {
      ...(block.id !== undefined ? { id: block.id } : {}),
      ...(block.type !== undefined ? { type: block.type } : {}),
      ...(block.props !== undefined
        ? { props: cleanValue(block.props) }
        : {}),
      ...(block.content !== undefined
        ? { content: cleanValue(block.content) }
        : {}),
      ...(children.length > 0 ? { children } : {}),
    };
  };
  return JSON.stringify(
    Array.isArray(blocks) ? blocks.map(cleanBlock) : [],
  );
}

const TEXT_CONVERT_MAP: Record<string, { type: string; props?: Record<string, unknown> }> = {
  "Heading 1": { type: "heading", props: { level: 1 } },
  "Heading 2": { type: "heading", props: { level: 2 } },
  "Heading 3": { type: "heading", props: { level: 3 } },
  "Heading 4": { type: "heading", props: { level: 4 } },
  "Heading 5": { type: "heading", props: { level: 5 } },
  "Heading 6": { type: "heading", props: { level: 6 } },
  "Toggle Heading 1": { type: "heading", props: { level: 1, isToggleable: true } },
  "Toggle Heading 2": { type: "heading", props: { level: 2, isToggleable: true } },
  "Toggle Heading 3": { type: "heading", props: { level: 3, isToggleable: true } },
  Quote: { type: "quote" },
  "Toggle List": { type: "toggleListItem" },
  "Numbered List": { type: "numberedListItem" },
  "Bullet List": { type: "bulletListItem" },
  "Check List": { type: "checkListItem" },
  Paragraph: { type: "paragraph" },
  "Code Block": { type: "codeBlock" },
};

export function patchSlashMenuItemsToConvertInPlace<
  T extends { title: string; onItemClick: () => void },
>(editor: any, items: T[]): T[] {
  return items.map((item) => {
    const target = TEXT_CONVERT_MAP[item.title];
    if (!target) return item;
    return {
      ...item,
      onItemClick: () => {
        const block = editor.getTextCursorPosition().block;
        if (block && Array.isArray(block.content)) {
          const updated = editor.updateBlock(block, {
            type: target.type,
            props: target.props,
          });
          editor.setTextCursorPosition(updated, "end");
          return;
        }
        item.onItemClick();
      },
    };
  });
}

const TYPE_RESETTING_BLOCKS = new Set(["paragraph", "codeBlock"]);

function getStyledTextBlock(tr: any) {
  if (!tr.selection.empty) return undefined;
  const info = getBlockInfoFromTransaction(tr);
  if (!info.isBlockContainer) return undefined;
  const content = info.blockContent.node;
  if (content.type.spec.content !== "inline*") return undefined;
  if (TYPE_RESETTING_BLOCKS.has(content.type.name)) return undefined;
  return info;
}

/**
 * Keeps headings, quotes, and list items from turning into paragraphs:
 * - Backspace at the start of a styled line deletes an empty line above, merges into
 *   a filled line above, or un-nests the line, instead of resetting it to a paragraph.
 * - Enter in the middle of a styled line keeps the text after the cursor in the same style.
 * Backspace on an empty styled line still resets it to a paragraph.
 */
export const keepBlockTypeExtension = createExtension(() => ({
  key: "keepBlockType",
  keyboardShortcuts: {
    Backspace: ({ editor }) => {
      let unnest = false;
      const handled = editor.transact((tr) => {
        const info = getStyledTextBlock(tr);
        if (!info) return false;
        const { blockContent, bnBlock } = info;
        if (tr.selection.from !== blockContent.beforePos + 1) return false;
        if (blockContent.node.childCount === 0) return false;

        const $pos = tr.doc.resolve(bnBlock.beforePos);
        const prev = $pos.nodeBefore;
        if (!prev) {
          if ($pos.depth > 1) unnest = true;
          return true;
        }
        if (prev.type.name !== "blockContainer") return false;

        let targetPos = bnBlock.beforePos - prev.nodeSize;
        let target = prev;
        while (target.childCount > 1) {
          const first = target.child(0);
          const group = target.child(1);
          const last = group.lastChild!;
          targetPos = targetPos + 2 + first.nodeSize + group.content.size - last.nodeSize;
          target = last;
        }
        const targetContent = target.child(0);
        if (targetContent.type.spec.content !== "inline*") return false;

        if (targetContent.childCount === 0) {
          if (target !== prev) return false;
          tr.delete(targetPos, targetPos + prev.nodeSize);
          return true;
        }

        if (info.childContainer) return false;
        tr.delete(targetPos + targetContent.nodeSize, blockContent.beforePos + 1);
        return true;
      });
      if (unnest) editor.unnestBlock();
      return handled;
    },
    Enter: ({ editor }) =>
      editor.transact((tr) => {
        const info = getStyledTextBlock(tr);
        if (!info) return false;
        const offset = tr.selection.$from.parentOffset;
        if (offset === 0 || offset === info.blockContent.node.content.size) return false;
        tr.split(tr.selection.from, 2, [
          { type: info.bnBlock.node.type, attrs: { ...info.bnBlock.node.attrs, id: undefined } },
          { type: info.blockContent.node.type, attrs: { ...info.blockContent.node.attrs } },
        ]);
        return true;
      }),
  },
}));

/**
 * Intercepts clicks on BlockNote's side-menu `+` button (`button[aria-label="Add block"]`)
 * so clicking `+` on a non-empty block opens the `/` menu on that block in place
 * (instead of inserting a new empty block underneath it).
 */
export function useSideMenuConvertInPlace(
  rootRef: React.RefObject<HTMLElement | null>,
  editor: any,
) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !editor) return;

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(".bn-side-menu")) {
        e.preventDefault();
      }
    };

    const handleClickCapture = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const addBtn = target?.closest('.bn-side-menu button[aria-label="Add block"]');
      if (!addBtn) return;

      e.preventDefault();
      e.stopPropagation();

      try {
        const sideMenuExt = editor.getExtension(SideMenuExtension);
        const suggestionMenuExt = editor.getExtension(SuggestionMenu);
        const hoveredBlock = sideMenuExt?.store?.state?.block ?? editor.getTextCursorPosition().block;
        if (hoveredBlock) {
          editor.focus();
          editor.setTextCursorPosition(hoveredBlock, "end");
          suggestionMenuExt?.openSuggestionMenu("/");
        }
      } catch {
        /* ignore */
      }
    };

    root.addEventListener("mousedown", handleMouseDown, true);
    root.addEventListener("click", handleClickCapture, true);
    return () => {
      root.removeEventListener("mousedown", handleMouseDown, true);
      root.removeEventListener("click", handleClickCapture, true);
    };
  }, [rootRef, editor]);
}

export interface InputBlockEditorProps {
  initialContent?: PartialBlock[];
  onChange?: (blocks: PartialBlock[]) => void;
  deferExternalUpdates?: boolean;
  onExternalContentApplied?: () => void;
}

export function InputBlockEditor({
  initialContent,
  onChange,
  deferExternalUpdates = false,
  onExternalContentApplied,
}: InputBlockEditorProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const lastJsonRef = useRef<string>(
    canonicalBlockJson(initialContent ?? defaultContent),
  );
  const isApplyingExternalRef = useRef(false);
  const pendingExternalRef = useRef<{
    json: string;
    content: PartialBlock[];
  } | null>(null);

  const editor = useCreateBlockNote({
    initialContent: (initialContent ?? defaultContent) as any,
    extensions: [keepBlockTypeExtension()],
  });

  const applyExternalContent = useCallback(
    (json: string, content: PartialBlock[]) => {
      if (json === lastJsonRef.current) return;
      lastJsonRef.current = json;
      isApplyingExternalRef.current = true;
      try {
        editor.replaceBlocks(editor.document, content as any);
        onExternalContentApplied?.();
      } catch {
        /* ignore */
      } finally {
        isApplyingExternalRef.current = false;
      }
    },
    [editor, onExternalContentApplied],
  );

  useEffect(() => {
    if (!initialContent) return;
    const nextJson = canonicalBlockJson(initialContent);
    if (nextJson === lastJsonRef.current) {
      pendingExternalRef.current = null;
      return;
    }
    if (
      deferExternalUpdates ||
      (rootRef.current &&
        typeof document !== "undefined" &&
        rootRef.current.contains(document.activeElement))
    ) {
      pendingExternalRef.current = {
        json: nextJson,
        content: initialContent,
      };
      return;
    }
    pendingExternalRef.current = null;
    applyExternalContent(nextJson, initialContent);
  }, [
    initialContent,
    applyExternalContent,
    deferExternalUpdates,
  ]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const handleFocusOut = () => {
      requestAnimationFrame(() => {
        if (
          deferExternalUpdates ||
          root.contains(document.activeElement)
        ) {
          return;
        }
        const pending = pendingExternalRef.current;
        pendingExternalRef.current = null;
        if (pending) {
          applyExternalContent(pending.json, pending.content);
        }
      });
    };
    root.addEventListener("focusout", handleFocusOut);
    return () => root.removeEventListener("focusout", handleFocusOut);
  }, [applyExternalContent, deferExternalUpdates]);

  const getSlashMenuItems = useCallback(
    async (query: string) => {
      const defaults = patchSlashMenuItemsToConvertInPlace(
        editor,
        getDefaultReactSlashMenuItems(editor),
      );
      return filterSuggestionItems(defaults, query);
    },
    [editor],
  );

  useSideMenuConvertInPlace(rootRef, editor);

  return (
    <div ref={rootRef} className={styles.editor}>
      <BlockNoteView
        editor={editor}
        theme="light"
        slashMenu={false}
        onChange={() => {
          if (isApplyingExternalRef.current) return;
          const json = canonicalBlockJson(editor.document);
          lastJsonRef.current = json;
          onChange?.(editor.document as PartialBlock[]);
        }}
      >
        <SuggestionMenuController
          triggerCharacter="/"
          getItems={getSlashMenuItems}
        />
      </BlockNoteView>
    </div>
  );
}
