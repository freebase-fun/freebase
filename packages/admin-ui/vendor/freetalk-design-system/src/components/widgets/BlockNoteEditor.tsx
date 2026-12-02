import { type ReactNode, isValidElement, useEffect, useMemo, useState } from "react";
import type { PartialBlock } from "@blocknote/core";
import { InputBlockEditor } from "../inputs/InputBlockEditor";
import styles from "./BlockNoteEditor.module.css";

/* ── Types ── */

type BlockType = "paragraph" | "heading2" | "bulletList" | "dialogue" | "placeholder";

export interface EditorBlock {
  type: BlockType;
  content?: ReactNode;
}

export interface BlockNoteEditorProps {
  title?: string;
  onTitleChange?: (title: string) => void;
  blocks?: EditorBlock[];
  initialBlocks?: PartialBlock[];
  onChange?: (blocks: PartialBlock[]) => void;
}

const DEFAULT_PARTIAL_BLOCKS: PartialBlock[] = [
  {
    type: "paragraph",
    content:
      "Every module in AI Canvas uses the exact same <ModuleSidebar> component inside <SideBar>.",
  },
  {
    type: "heading",
    props: { level: 2 },
    content: "Shared ModuleSidebar Features",
  },
  {
    type: "bulletListItem",
    content: "Header with title and '+' create button",
  },
  {
    type: "bulletListItem",
    content: "Search input with instant filtering",
  },
  {
    type: "bulletListItem",
    content: "Recursive collapsible tree rows with hover chevrons",
  },
  {
    type: "bulletListItem",
    content: "Drag-and-drop reordering and nesting (before / nest / after zones)",
  },
  {
    type: "bulletListItem",
    content: "Inline rename (double-click or edit button) and hover delete action",
  },
  {
    type: "paragraph",
    content: "",
  },
];

function extractText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return "";
}

function convertLegacyBlocks(blocks: EditorBlock[] | undefined): PartialBlock[] {
  if (!blocks || blocks.length === 0) return DEFAULT_PARTIAL_BLOCKS;
  const result: PartialBlock[] = [];

  for (const b of blocks) {
    if (b.type === "placeholder") {
      result.push({ type: "paragraph", content: "" });
      continue;
    }
    if (b.type === "heading2") {
      result.push({
        type: "heading",
        props: { level: 2 },
        content: extractText(b.content),
      });
      continue;
    }
    if (b.type === "bulletList") {
      if (
        isValidElement<{ children?: ReactNode }>(b.content) &&
        Array.isArray(b.content.props.children)
      ) {
        for (const li of b.content.props.children) {
          const text = extractText(li).trim();
          if (text) {
            result.push({ type: "bulletListItem", content: text });
          }
        }
      } else {
        const text = extractText(b.content).trim();
        if (text) result.push({ type: "bulletListItem", content: text });
      }
      continue;
    }
    result.push({
      type: "paragraph",
      content: extractText(b.content),
    });
  }

  return result.length > 0 ? result : DEFAULT_PARTIAL_BLOCKS;
}

/* ── Main component ── */

export function BlockNoteEditor({
  title = "Untitled",
  onTitleChange,
  blocks,
  initialBlocks,
  onChange,
}: BlockNoteEditorProps) {
  const [localTitle, setLocalTitle] = useState(title);
  const [isEditingTitle, setIsEditingTitle] = useState(false);

  useEffect(() => {
    if (!isEditingTitle) {
      setLocalTitle(title);
    }
  }, [title, isEditingTitle]);

  const resolvedInitialBlocks = useMemo(
    () => initialBlocks ?? convertLegacyBlocks(blocks),
    [],
  );

  return (
    <div className={styles.root}>
      <div className={styles.surface}>
        <div className={styles.content}>
          <div className={styles.titleBlock}>
            <input
              type="text"
              className={styles.titleText}
              value={localTitle}
              placeholder="Untitled"
              onFocus={() => setIsEditingTitle(true)}
              onBlur={() => setIsEditingTitle(false)}
              onChange={(e) => {
                setLocalTitle(e.target.value);
                onTitleChange?.(e.target.value);
              }}
            />
          </div>
          <div className={styles.editorWrap}>
            <InputBlockEditor
              initialContent={resolvedInitialBlocks}
              onChange={onChange}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
