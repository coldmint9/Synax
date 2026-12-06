import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useAgentSessionStore } from "./state/agentSessionStore";
import type { ConversationController } from "./state/conversationController";
import { useScopedConversationValue } from "./state/useConversationState";
import type { LiveStreamPending } from "./streamingLiveBlocks";

const LiveStreamContentContext = createContext<LiveStreamPending | null>(null);





export function LiveStreamContentProvider({
  liveId,
  scopedConversation,
  children,
}: {
  liveId?: string | null;
  scopedConversation?: ConversationController;
  children: ReactNode;
}) {
  const subscribeGlobal = Boolean(!scopedConversation && liveId);
  const globalThinking = useAgentSessionStore((s) =>
    subscribeGlobal ? s.streamingLive.pendingThinking : "",
  );
  const globalText = useAgentSessionStore((s) =>
    subscribeGlobal ? s.streamingLive.pendingText : "",
  );
  const scopedThinking = useScopedConversationValue(
    scopedConversation,
    (s) => s.streamingLive.pendingThinking,
  );
  const scopedText = useScopedConversationValue(
    scopedConversation,
    (s) => s.streamingLive.pendingText,
  );
  const value = useMemo(() => {
    if (!liveId) return null;
    return scopedConversation
      ? {
          pendingThinking: scopedThinking ?? "",
          pendingText: scopedText ?? "",
        }
      : { pendingThinking: globalThinking, pendingText: globalText };
  }, [liveId, scopedConversation, scopedThinking, scopedText, globalThinking, globalText]);
  return (
    <LiveStreamContentContext.Provider value={value}>
      {children}
    </LiveStreamContentContext.Provider>
  );
}

export function useLiveStreamContent(): LiveStreamPending | null {
  return useContext(LiveStreamContentContext);
}
