import styles from "./DisplayFormattedJsonValue.module.css";

export interface DisplayFormattedJsonValueProps {
  value: unknown;
}

function tokenize(json: string): { type: "key" | "string" | "number" | "boolean" | "null" | "punct"; text: string }[] {
  const tokens: { type: "key" | "string" | "number" | "boolean" | "null" | "punct"; text: string }[] = [];
  const re = /("(?:\\.|[^"\\])*")\s*:|("(?:\\.|[^"\\])*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(\btrue\b|\bfalse\b)|(\bnull\b)|([{}[\]:,])/g;
  let match: RegExpExecArray | null;

  while ((match = re.exec(json)) !== null) {
    if (match[1] !== undefined) {
      tokens.push({ type: "key", text: match[1] });
      tokens.push({ type: "punct", text: ":" });
    } else if (match[2] !== undefined) {
      tokens.push({ type: "string", text: match[2] });
    } else if (match[3] !== undefined) {
      tokens.push({ type: "number", text: match[3] });
    } else if (match[4] !== undefined) {
      tokens.push({ type: "boolean", text: match[4] });
    } else if (match[5] !== undefined) {
      tokens.push({ type: "null", text: match[5] });
    } else if (match[6] !== undefined) {
      tokens.push({ type: "punct", text: match[6] });
    }
  }

  return tokens;
}

export function DisplayFormattedJsonValue({ value }: DisplayFormattedJsonValueProps) {
  const json = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  const tokens = tokenize(json);

  return (
    <pre className={styles.json}>
      <code>
        {tokens.map((t, i) => (
          <span key={i} className={styles[t.type]}>
            {t.text}
            {t.type === "punct" && t.text === ":" ? " " : ""}
          </span>
        ))}
      </code>
    </pre>
  );
}
