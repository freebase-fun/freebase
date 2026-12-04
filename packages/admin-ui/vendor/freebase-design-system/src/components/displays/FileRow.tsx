import { type ReactNode } from "react";
import { ListRow } from "../primitives/ListRow";

export interface FileRowProps {
  name: string;
  type: string;
  size: string;
  modified: string;
  icon: ReactNode;
}

export function FileRow({ name, type, size, modified, icon }: FileRowProps) {
  return (
    <ListRow
      leading={icon}
      title={name}
      subtitle={`${type} · ${size} · ${modified}`}
    />
  );
}
