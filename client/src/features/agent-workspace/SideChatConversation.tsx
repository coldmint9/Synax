import { useCallback, useRef } from "react";
import type { AgentSession } from "../../adapters/transport/agentRuntime";
import { addSessionLiveListener } from "../../adapters/transport/sessionLiveClient";
import { InteractionSessionProvider } from "./AgentInteractionPanel";
import { InteractiveSubagentView } from "./InteractiveSubagentView";
import { SessionComposer } from "./SessionComposer";
import { useAgentSessionStore } from "./state/agentSessionStore";
import { getConversationController } from "./state/conversationController";
import { useConversationState } from "./state/useConversationState";


export function SideChatConversation({ session }: { session: AgentSession }) {
  const sessionId = session.id;
  const controller = getConversationController(sessionId);
  const observed = useConversationState(sessionId, state => state.session);
  
  const inheritedThrough = (observed ?? session).sessionMetadata?.sideChatContext?.inheritedThrough;
  
  
  const sessionRef = useRef(session);
  sessionRef.current = session;
  




  const attachBody = useCallback((node: HTMLDivElement | null) => {
    if (!node) return undefined;
    controller.seedSession(sessionRef.current);
    return addSessionLiveListener(sessionId, event => {
      if (event.type === "input_queue_changed")
        void useAgentSessionStore.getState().loadInputQueue(sessionId);
    });
  }, [controller, sessionId]);
  return <InteractionSessionProvider controller={controller}>
    <div ref={attachBody} className="side-chat-body">
      <InteractiveSubagentView sessionId={session.id} inheritedThrough={inheritedThrough ?? null} />
    </div>
    <div className="side-chat-composer">
      <SessionComposer projectId={session.projectId} session={observed ?? session}
        layout="footer" scopedConversation={controller} />
    </div>
  </InteractionSessionProvider>;
}
