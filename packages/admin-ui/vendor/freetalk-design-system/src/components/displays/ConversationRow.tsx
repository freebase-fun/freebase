import { Avatar } from "../primitives/Avatar";
import { StatusIndicator } from "../primitives/StatusIndicator";
import { ListRow } from "../primitives/ListRow";

export interface ConversationRowProps {
  name: string;
  preview: string;
  timestamp: string;
  unread: boolean;
  avatarLabel: string;
  avatarColor?: string;
}

export function ConversationRow({
  name,
  preview,
  timestamp,
  unread,
  avatarLabel,
  avatarColor,
}: ConversationRowProps) {
  return (
    <ListRow
      leading={
        <Avatar size="sm" shape="round" color={avatarColor}>
          {avatarLabel}
        </Avatar>
      }
      title={name}
      subtitle={preview}
      trailing={
        <>
          <span>{timestamp}</span>
          {unread ? <StatusIndicator variant="active" size="sm" label="Unread" /> : null}
        </>
      }
      emphasis={unread}
    />
  );
}
