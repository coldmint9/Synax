import type { AgentSession } from "../../adapters/transport/agentRuntime";
import { useAgentSessionStore } from "./state/agentSessionStore";








const UNSETTLED_STATUSES = new Set<AgentSession["status"]>([
  "running",
  "stopping",
  "queued",
]);


const MAX_ROWS_PER_PASS = 8;

const RECONCILE_INTERVAL_MS = 2_000;

const REMEMBERED_ROWS = 256;

const inFlight = new Set<string>();

const lastReadAt = new Map<string, number>();

function isDue(sessionId: string, now: number): boolean {
  return now - (lastReadAt.get(sessionId) ?? 0) >= RECONCILE_INTERVAL_MS;
}















export function reconcileUnsettledSessionRows(
  options: { force?: boolean } = {},
): void {
  const now = Date.now();
  const store = useAgentSessionStore.getState();
  const { projectId } = store;
  if (!projectId) return;
  const unsettled = [
    ...new Map(
      [...store.sessions, ...Object.values(store.childSessions).flat()].map(
        (session) => [session.id, session],
      ),
    ).values(),
  ].filter(
    (session) =>
      session.projectId === projectId &&
      UNSETTLED_STATUSES.has(session.status),
  );
  if (unsettled.length === 0) {
    
    lastReadAt.clear();
    return;
  }
  const candidates = unsettled.filter(
    (session) =>
      !inFlight.has(session.id) && (options.force || isDue(session.id, now)),
  );
  if (candidates.length === 0) return;
  if (lastReadAt.size > REMEMBERED_ROWS) lastReadAt.clear();
  candidates.sort(
    (a, b) => (lastReadAt.get(a.id) ?? 0) - (lastReadAt.get(b.id) ?? 0),
  );
  for (const session of candidates.slice(0, MAX_ROWS_PER_PASS)) {
    const settleRead = () => {
      inFlight.delete(session.id);
    };
    inFlight.add(session.id);
    lastReadAt.set(session.id, now);
    void store.syncSessionSummary(session.id).then(settleRead, settleRead);
  }
}


export function resetSessionStatusReconcile(): void {
  inFlight.clear();
  lastReadAt.clear();
}
