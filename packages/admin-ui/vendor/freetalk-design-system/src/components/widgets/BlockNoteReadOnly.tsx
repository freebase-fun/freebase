import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";

import { useEffect, useState } from "react";
import { BlockNoteView } from "@blocknote/mantine";
import { useCreateBlockNote } from "@blocknote/react";

export interface BlockNoteReadOnlyProps {
  content: unknown;
}

export function BlockNoteReadOnly({ content }: BlockNoteReadOnlyProps) {
  const editor = useCreateBlockNote();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!editor || !content) return;
    try {
      const blocks = typeof content === "string" ? JSON.parse(content) : content;
      if (Array.isArray(blocks) && blocks.length > 0) {
        editor.replaceBlocks(editor.document, blocks);
      }
    } catch {
      // Content is not BlockNote JSON.
    }
    setReady(true);
  }, [editor, content]);

  if (!ready) return null;

  return <BlockNoteView editor={editor} editable={false} />;
}
