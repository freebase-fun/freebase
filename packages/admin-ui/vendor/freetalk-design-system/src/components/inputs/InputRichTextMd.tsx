import { useCallback, useEffect, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { basicSetup } from "codemirror";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import styles from "./InputRichTextMd.module.css";

const DEFAULT_CONTENT = `# Getting Started

Welcome to **FreeTalk**. This is a _markdown_ editor.

## Features

- Real-time preview
- Full markdown support
- [Link example](https://example.com)

> Blockquotes work too!

\`inline code\` and more.`;

const cmTheme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "var(--font-size-sm)",
  },
  ".cm-scroller": {
    fontFamily: "var(--font-mono)",
    lineHeight: "1.6",
    overflow: "auto",
  },
  ".cm-content": {
    padding: "12px",
    caretColor: "var(--fg-default)",
  },
  ".cm-gutters": {
    display: "none",
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
    background: "var(--bg-highlight, #d7d4f0)",
  },
  "&.cm-focused": {
    outline: "none",
  },
});

export interface InputRichTextMdProps {
  value?: string;
  onChange?: (value: string) => void;
}

export function InputRichTextMd({
  value,
  onChange,
}: InputRichTextMdProps) {
  const [content, setContent] = useState(value ?? DEFAULT_CONTENT);
  const editorRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);

  const handleChange = useCallback(
    (val: string) => {
      setContent(val);
      onChange?.(val);
    },
    [onChange],
  );

  useEffect(() => {
    if (!editorRef.current) return;

    const state = EditorState.create({
      doc: content,
      extensions: [
        basicSetup,
        markdown(),
        cmTheme,
        EditorView.lineWrapping,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            handleChange(update.state.doc.toString());
          }
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: editorRef.current,
    });

    viewRef.current = view;
    return () => view.destroy();
    // Mount once — content is the initial value only
  }, []);

  return (
    <div className={styles.editor}>
      <div className={styles.pane}>
        <div className={styles.paneHeader}>Markdown</div>
        <div className={styles.editorContent} ref={editorRef} />
      </div>
      <div className={styles.separator} />
      <div className={styles.pane}>
        <div className={styles.paneHeader}>Preview</div>
        <div className={styles.previewContent}>
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
        </div>
      </div>
    </div>
  );
}
