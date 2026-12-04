import { type ReactNode } from "react";
import { Chip } from "../primitives/Chip";
import { ListRow } from "../primitives/ListRow";

export interface CategoryItemProps {
  label: string;
  icon?: ReactNode;
  count?: number;
  active?: boolean;
}

export function CategoryItem({ label, icon, count, active = false }: CategoryItemProps) {
  return (
    <ListRow
      leading={icon}
      title={label}
      trailing={count != null ? <Chip label={String(count)} small outlined /> : undefined}
      active={active}
    />
  );
}
