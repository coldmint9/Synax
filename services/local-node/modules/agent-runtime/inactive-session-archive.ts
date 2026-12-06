import type { AgentSession } from "./contracts.js";
import { sessionListActivityAt } from "./session-order.js";
import { projectSessionState } from "./session-projection.js";






const ACTIVE_STATUSES: ReadonlySet<string> = new Set([
  "running",
  "stopping",
  "waiting_permission",
  "waiting_input",
  "queued",
]);

export type SessionRunProbe = (sessionId: string) => boolean;

export interface InactiveArchiveCandidate {
  
  root: AgentSession;
  
  sessionIds: string[];
  
  lastActivityAt: string;
}

export interface InactiveArchiveFilter {
  
  before?: string;
  
  after?: string;
  
  sessionIds?: readonly string[];
}


export function isSessionActive(
  session: AgentSession,
  isRunActive: SessionRunProbe,
): boolean {
  if (session.sessionMetadata?.runtimeControl) return true;
  if (isRunActive(session.id)) return true;
  return ACTIVE_STATUSES.has(projectSessionState(session).status as string);
}


function groupByParent(
  sessions: readonly AgentSession[],
): Map<string, AgentSession[]> {
  const children = new Map<string, AgentSession[]>();
  for (const session of sessions) {
    const parentId = session.parentSessionId;
    if (!parentId) continue;
    const siblings = children.get(parentId);
    if (siblings) siblings.push(session);
    else children.set(parentId, [session]);
  }
  return children;
}

function collectSubtree(
  root: AgentSession,
  childrenByParent: Map<string, AgentSession[]>,
): AgentSession[] {
  const collected: AgentSession[] = [];
  const seen = new Set<string>();
  const pending = [root];
  while (pending.length) {
    const session = pending.pop() as AgentSession;
    if (seen.has(session.id)) continue;
    seen.add(session.id);
    collected.push(session);
    pending.push(...(childrenByParent.get(session.id) ?? []));
  }
  return collected;
}







export function planInactiveArchive(
  sessions: readonly AgentSession[],
  isRunActive: SessionRunProbe,
): InactiveArchiveCandidate[] {
  const knownIds = new Set(sessions.map((session) => session.id));
  const childrenByParent = groupByParent(sessions);
  const candidates: InactiveArchiveCandidate[] = [];
  for (const session of sessions) {
    const parentId = session.parentSessionId;
    if (parentId && knownIds.has(parentId)) continue;
    const subtree = collectSubtree(session, childrenByParent);
    if (subtree.some((item) => isSessionActive(item, isRunActive))) continue;
    candidates.push({
      root: session,
      sessionIds: subtree.map((item) => item.id),
      lastActivityAt: sessionListActivityAt(session),
    });
  }
  return candidates.sort(
    (a, b) =>
      b.lastActivityAt.localeCompare(a.lastActivityAt) ||
      b.root.id.localeCompare(a.root.id),
  );
}

function parseBound(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}


export function filterInactiveArchiveCandidates(
  candidates: readonly InactiveArchiveCandidate[],
  filter: InactiveArchiveFilter,
): InactiveArchiveCandidate[] {
  const selected = filter.sessionIds ? new Set(filter.sessionIds) : null;
  const before = parseBound(filter.before);
  const after = parseBound(filter.after);
  return candidates.filter((candidate) => {
    if (selected && !selected.has(candidate.root.id)) return false;
    const activity = Date.parse(candidate.lastActivityAt);
    if (!Number.isFinite(activity)) return false;
    if (before !== null && activity >= before) return false;
    if (after !== null && activity < after) return false;
    return true;
  });
}
