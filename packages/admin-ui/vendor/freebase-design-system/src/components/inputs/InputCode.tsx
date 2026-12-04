import { useEffect, useRef } from "react";
import { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { basicSetup } from "codemirror";
import { javascript } from "@codemirror/lang-javascript";
import styles from "./InputCode.module.css";

export interface InputCodeProps {
  value?: string;
  language?: string;
  onChange?: (value: string) => void;
}

const defaultCode = `function greet(name) {
  const message = "Hello, " + name;
  // Log the greeting
  console.log(message);
  return message;
}

greet("World");`;

export function InputCode({
  value = defaultCode,
  language = "javascript",
  onChange,
}: InputCodeProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;

    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged && onChange) {
        onChange(update.state.doc.toString());
      }
    });

    const state = EditorState.create({
      doc: value,
      extensions: [basicSetup, javascript(), updateListener],
    });

    const view = new EditorView({
      state,
      parent: containerRef.current,
    });

    viewRef.current = view;

    return () => {
      view.destroy();
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;

    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  return (
    <div className={styles.editor}>
      <div className={styles.header}>
        <span className={styles.lang}>{language}</span>
      </div>
      <div className={styles.codeArea} ref={containerRef} />
    </div>
  );
}
