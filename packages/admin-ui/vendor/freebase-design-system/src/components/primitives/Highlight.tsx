export interface HighlightProps {
  text: string;
  query: string;
}

const hitStyle: React.CSSProperties = {
  background: "var(--tint-primary)",
  fontWeight: "var(--font-weight-semibold)" as string,
  borderRadius: 2,
  padding: "1px 2px",
};

export function Highlight({ text, query }: HighlightProps) {
  if (!query) return <>{text}</>;

  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));

  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === query.toLowerCase() ? (
          <span key={i} style={hitStyle}>{part}</span>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}
