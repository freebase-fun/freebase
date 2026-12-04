import { ChatBubble } from "../displays/ChatBubble";
import { Prose } from "../displays/Prose";
import { VoiceMessageBubble } from "../displays/VoiceMessageBubble";
import {
  ChatInputBar,
  type ChatInputBarProps,
  type ModelOption,
  type PendingFile,
} from "../inputs/ChatInputBar";
import { Button } from "../primitives/Button";
import styles from "./ChatWidget.module.css";

export type { ModelOption, PendingFile };

export interface ChatMessage {
  id?: string;
  role: "assistant" | "ai" | "user";
  avatar?: string;
  avatarUrl?: string;
  avatarAlt?: string;
  content: string;
  audioUrl?: string;
  isVoice?: boolean;
}

export interface ChatRequestBanner {
  message: string;
  isRecipient: boolean;
  responding?: boolean;
  onAccept?: () => void;
  onDecline?: () => void;
}

export interface ChatWidgetProps
  extends Omit<ChatInputBarProps, "onSubmit" | "onInput"> {
  messages: ChatMessage[];
  onSend?: (text: string, voiceBlob?: Blob) => void;
  loading?: boolean;
  isAI?: boolean;
  isStreaming?: boolean;
  error?: string | null;
  request?: ChatRequestBanner;
  canLoadEarlier?: boolean;
  onLoadEarlier?: () => void;
  loadEarlierLabel?: string;
  assistantName?: string;
  assistantAvatar?: string;
  userName?: string;
  userAvatar?: string;
}

export function ChatWidget({
  messages,
  onSend,
  loading = false,
  isAI = true,
  isStreaming = false,
  error,
  request,
  canLoadEarlier = false,
  onLoadEarlier,
  loadEarlierLabel = "Load earlier",
  assistantName = "Study Buddy",
  assistantAvatar = "SB",
  userName = "You",
  userAvatar = "You",
  placeholder,
  disabled,
  isLoading,
  models,
  selectedModel,
  onModelChange,
  onCancelStreaming,
  cancelLabel,
  isAtLimit,
  limitText,
  pendingFiles,
  onFilesSelected,
  onRemoveFile,
  enableVoice,
}: ChatWidgetProps) {
  if (loading) {
    return (
      <div className={styles.root}>
        <div className={styles.loadingState}>
          <div className={styles.spinner} />
        </div>
      </div>
    );
  }

  return (
    <div className={styles.root}>
      {request?.isRecipient && (
        <div className={styles.requestBanner}>
          <span className={styles.requestText}>{request.message}</span>
          <div className={styles.requestActions}>
            <Button
              small
              kind="danger"
              outlined
              disabled={request.responding || !request.onDecline}
              onClick={request.onDecline}
            >
              Decline
            </Button>
            <Button
              small
              disabled={request.responding || !request.onAccept}
              onClick={request.onAccept}
            >
              Accept
            </Button>
          </div>
        </div>
      )}

      <div className={styles.messages} role="log" aria-live="polite">
        {canLoadEarlier && onLoadEarlier && (
          <div className={styles.loadMore}>
            <Button small outlined onClick={onLoadEarlier}>
              {loadEarlierLabel}
            </Button>
          </div>
        )}
        {messages.map((m, i) => (
          <ChatBubble
            key={m.id ?? i}
            role={m.role === "user" ? "user" : "ai"}
            avatar={
              m.avatar ??
              (m.role === "user" ? userAvatar : assistantAvatar)
            }
            avatarUrl={m.avatarUrl}
            avatarAlt={
              m.avatarAlt ??
              (m.role === "user" ? userName : assistantName)
            }
          >
            {m.role !== "user" ? (
              <Prose variant="compact">{m.content}</Prose>
            ) : m.isVoice ? (
              <VoiceMessageBubble
                audioUrl={m.audioUrl}
                transcription={m.content}
              />
            ) : (
              m.content
            )}
            {isStreaming &&
              m.role !== "user" &&
              i === messages.length - 1 && (
                <span className={styles.streamingDot} />
              )}
          </ChatBubble>
        ))}
        {error && <div className={styles.errorBubble}>{error}</div>}
      </div>
      <div className={styles.footer}>
        <ChatInputBar
          placeholder={placeholder}
          onSubmit={(text, voiceBlob) => onSend?.(text, voiceBlob)}
          disabled={disabled}
          isLoading={isLoading}
          models={isAI ? models : undefined}
          selectedModel={isAI ? selectedModel : undefined}
          onModelChange={isAI ? onModelChange : undefined}
          onCancelStreaming={isAI ? onCancelStreaming : undefined}
          cancelLabel={cancelLabel}
          isAtLimit={isAtLimit}
          limitText={limitText}
          pendingFiles={pendingFiles}
          onFilesSelected={onFilesSelected}
          onRemoveFile={onRemoveFile}
          enableVoice={isAI && enableVoice}
        />
      </div>
    </div>
  );
}
