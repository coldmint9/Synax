import { agentRuntimeApi } from "../../adapters/transport/agentRuntime";
import { useSessionWorkspaceStore } from "./state/sessionWorkspaceStore";


const inFlight = new Set<string>();








export function discoverSideChatSession(parentSessionId: string): void {
  if (!parentSessionId || inFlight.has(parentSessionId)) return;
  inFlight.add(parentSessionId);
  void agentRuntimeApi
    .readSideChat(parentSessionId)
    .then(({ session }) => {
      if (session)
        useSessionWorkspaceStore
          .getState()
          .discoverSideChat(parentSessionId, session.id);
    })
    .catch(() => {
      
    })
    .finally(() => inFlight.delete(parentSessionId));
}
