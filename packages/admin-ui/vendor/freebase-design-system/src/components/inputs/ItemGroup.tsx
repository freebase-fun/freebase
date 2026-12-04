import { type ReactNode, useState, Children, cloneElement, isValidElement } from "react";

export interface ItemGroupProps {
  multiple?: boolean;
  children: ReactNode;
}

export function ItemGroup({ multiple, children }: ItemGroupProps) {
  const [singleIdx, setSingleIdx] = useState(0);
  const [multiSet, setMultiSet] = useState<Set<number>>(() => new Set());

  const toggle = (i: number) => {
    if (multiple) {
      setMultiSet((prev) => {
        const next = new Set(prev);
        if (next.has(i)) next.delete(i);
        else next.add(i);
        return next;
      });
    } else {
      setSingleIdx(i);
    }
  };

  const isSelected = (i: number) =>
    multiple ? multiSet.has(i) : singleIdx === i;

  return (
    <div style={{ display: "flex", flexDirection: "row", gap: 8 }}>
      {Children.map(children, (child, i) => {
        if (isValidElement<{ selected?: boolean; onClick?: () => void }>(child)) {
          return cloneElement(child, {
            selected: isSelected(i),
            onClick: () => toggle(i),
          });
        }
        return child;
      })}
    </div>
  );
}
