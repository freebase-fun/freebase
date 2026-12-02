import { type KeyboardEvent, useState, useRef } from "react";
import { Chip } from "../primitives/Chip";
import styles from "./InputTags.module.css";

export interface InputTagsProps {
  tags?: string[];
  placeholder?: string;
}

export function InputTags({
  tags: initialTags = [],
  placeholder = "Add tag…",
}: InputTagsProps) {
  const [tags, setTags] = useState(initialTags);
  const [inputValue, setInputValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const addTag = (value: string) => {
    const trimmed = value.trim();
    if (trimmed && !tags.includes(trimmed)) {
      setTags((prev) => [...prev, trimmed]);
    }
    setInputValue("");
  };

  const removeTag = (tag: string) => {
    setTags((prev) => prev.filter((t) => t !== tag));
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addTag(inputValue);
    } else if (e.key === "Backspace" && inputValue === "" && tags.length > 0) {
      removeTag(tags[tags.length - 1]);
    }
  };

  return (
    <div className={styles.wrapper} onClick={() => inputRef.current?.focus()}>
      {tags.map((tag) => (
        <Chip key={tag} label={tag} small onClose={() => removeTag(tag)} />
      ))}
      <input
        ref={inputRef}
        className={styles.input}
        value={inputValue}
        placeholder={tags.length === 0 ? placeholder : ""}
        onChange={(e) => setInputValue(e.target.value)}
        onKeyDown={handleKeyDown}
      />
    </div>
  );
}
