import Picker from "@emoji-mart/react";
import data from "@emoji-mart/data";
import styles from "./EmojiPicker.module.css";

export interface EmojiPickerProps {
  onSelect?: (emoji: { native: string; id: string; shortcodes: string }) => void;
  perLine?: number;
  theme?: "light" | "dark" | "auto";
  previewPosition?: "top" | "bottom" | "none";
}

export function EmojiPicker({
  onSelect,
  perLine = 8,
  theme = "auto",
  previewPosition = "bottom",
}: EmojiPickerProps) {
  return (
    <div className={styles.picker}>
      <Picker
        data={data}
        onEmojiSelect={onSelect}
        set="native"
        theme={theme}
        perLine={perLine}
        emojiSize={22}
        emojiButtonSize={32}
        previewPosition={previewPosition}
        skinTonePosition="search"
        maxFrequentRows={1}
        navPosition="bottom"
      />
    </div>
  );
}
