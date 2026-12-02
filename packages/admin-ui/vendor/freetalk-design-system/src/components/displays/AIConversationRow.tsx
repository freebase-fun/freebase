import { type ReactNode } from "react";
import { Icon } from "../primitives/Icon";
import { ListRow } from "../primitives/ListRow";

export interface AIConversationRowProps {
  title: string;
  active?: boolean;
  /** Prefer variant="ghost" for neutral sidebar actions */
  actionSlot?: ReactNode;
}

export function AIConversationRow({
  title,
  active = false,
  actionSlot,
}: AIConversationRowProps) {
  return (
    <ListRow
      leading={<Icon name="sparkles" size={16} />}
      title={title}
      trailing={actionSlot}
      active={active}
    />
  );
}
