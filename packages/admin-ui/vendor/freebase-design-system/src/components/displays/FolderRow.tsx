import { type ReactNode } from "react";
import { ListRow } from "../primitives/ListRow";

export interface FolderRowProps {
  name: string;
  icon: ReactNode;
}

export function FolderRow({ name, icon }: FolderRowProps) {
  return <ListRow leading={icon} title={name} />;
}
