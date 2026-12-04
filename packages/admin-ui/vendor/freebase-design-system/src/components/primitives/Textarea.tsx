import { type TextareaHTMLAttributes, forwardRef } from "react";
import styles from "./Textarea.module.css";

export interface TextareaProps
  extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  disabled?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  function Textarea({ className, ...rest }, ref) {
    const cls = [styles.textarea, className].filter(Boolean).join(" ");
    return <textarea ref={ref} className={cls} {...rest} />;
  },
);
