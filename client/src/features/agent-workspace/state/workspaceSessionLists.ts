import {
  agentRuntimeApi,
  type AgentSession,
} from "../../../adapters/transport/agentRuntime";
import { isRuntimeResourceGone } from "../../../shared/lib/runtimeResourceRegistry";
import { peekSessionList, rememberSessionList } from "./sessionListCache";










export const WORKSPACE_SESSION_PAGE_SIZE = 30;

const inFlight = new Map<string, Promise<void>>();

function mergeRows(
  existing: readonly AgentSession[],
  incoming: readonly AgentSession[],
): AgentSession[] {
  const seen = new Set(existing.map((session) => session.id));
  return [...existing, ...incoming.filter((session) => !seen.has(session.id))];
}







export function loadWorkspaceSessions(
  projectId: string,
  offset = 0,
): Promise<void> {
  if (!projectId) return Promise.resolve();
  const key = `${projectId}:${offset}`;
  const pending = inFlight.get(key);
  if (pending) return pending;
  const previous = offset > 0 ? peekSessionList(projectId) : null;
  const run = agentRuntimeApi
    .listSessions({ projectId, limit: WORKSPACE_SESSION_PAGE_SIZE, offset })
    .then(({ items, totalCount }) => {
      const fresh = items.filter((session) => !isRuntimeResourceGone(session.id));
      const sessions = previous ? mergeRows(previous.sessions, fresh) : fresh;
      rememberSessionList(projectId, {
        sessions,
        total: totalCount,
        offset: sessions.length,
        loadedAt: Date.now(),
      });
    })
    .finally(() => {
      inFlight.delete(key);
    });
  inFlight.set(key, run);
  return run;
}
