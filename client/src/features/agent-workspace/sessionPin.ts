import {
  agentRuntimeApi,
  type AgentSession,
} from "../../adapters/transport/agentRuntime";
import { updateSessionListRows } from "./state/sessionListCache";
import { useAgentSessionStore } from "./state/agentSessionStore";







const listeners = new Set<() => void>();

export function subscribePinnedChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyPinnedChange(): void {
  for (const listener of [...listeners]) listener();
}







export async function writeSessionPinned(
  sessionId: string,
  pinned: boolean,
): Promise<boolean> {
  const { session: updated } = await agentRuntimeApi.setSessionPinned(
    sessionId,
    pinned,
  );
  const next = updated.sessionMetadata?.pinned === true;
  const apply = (row: AgentSession): AgentSession =>
    row.id === sessionId
      ? { ...row, sessionMetadata: { ...row.sessionMetadata, pinned: next } }
      : row;

  const store = useAgentSessionStore.getState();
  if (store.sessions.some((session) => session.id === sessionId)) {
    useAgentSessionStore.setState((state) => ({
      sessionListOffset: 0,
      sessions: state.sessions.map(apply),
    }));
  }
  updateSessionListRows(apply);
  notifyPinnedChange();
  return next;
}
