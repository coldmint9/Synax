import type { RuntimeContentPart } from "../../adapters/transport/runtimeMedia";
import type { TurnReference } from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";
import { ThinkingIndicator } from "./ThinkingIndicator";
import { UserMessageBlock } from "./UserMessageBlock";

export interface StartingMessage {
  content: string;
  contentParts: RuntimeContentPart[];
  references: TurnReference[];
  uploadingFiles: string[];
}


export function StartingSessionTranscript({ message }: { message: StartingMessage }) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  return (
    <div className="session-chat flex min-h-0 flex-1 flex-col">
      <section aria-label={zh ? "对话记录" : "Conversation history"}
        className="session-chat-scroll scrollbar-none flex min-h-0 flex-1 flex-col-reverse overflow-y-auto">
        <div className="session-transcript-body shrink-0">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-[1.2rem] py-4">
            <UserMessageBlock content={message.content} contentParts={message.contentParts} references={message.references} />
            {message.uploadingFiles.length > 0 && (
              <div className="self-end break-all text-sm text-muted-foreground">{message.uploadingFiles.join(zh ? "、" : ", ")}</div>
            )}
            <ThinkingIndicator label={zh ? "正在发送" : "Sending"} />
          </div>
        </div>
      </section>
    </div>
  );
}
