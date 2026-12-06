import type { AgentSession } from "../../../adapters/transport/agentRuntime";























export interface SessionListSnapshot {
  sessions: AgentSession[];
  total: number | null;
  offset: number;
  
  loadedAt: number;
}


export const REMEMBERED_SESSION_LISTS = 8;

const snapshots = new Map<string, SessionListSnapshot>();





const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

export function subscribeSessionList(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}





const purged = new Set<string>();

export function rememberSessionList(
  projectId: string | null | undefined,
  snapshot: SessionListSnapshot,
): void {
  if (!projectId) return;
  if (!Number.isFinite(snapshot.loadedAt) || snapshot.loadedAt <= 0) return;
  if (purged.delete(projectId)) return;
  
  snapshots.delete(projectId);
  snapshots.set(projectId, snapshot);
  while (snapshots.size > REMEMBERED_SESSION_LISTS) {
    const oldest = snapshots.keys().next().value;
    if (oldest === undefined) break;
    snapshots.delete(oldest);
  }
  notify();
}


export function peekSessionList(
  projectId: string | null | undefined,
): SessionListSnapshot | null {
  if (!projectId) return null;
  return snapshots.get(projectId) ?? null;
}


export function recallSessionList(
  projectId: string | null | undefined,
): SessionListSnapshot | null {
  const snapshot = peekSessionList(projectId);
  if (snapshot && projectId) {
    snapshots.delete(projectId);
    snapshots.set(projectId, snapshot);
  }
  return snapshot;
}

export function forgetSessionList(projectId: string | null | undefined): void {
  if (!projectId) return;
  snapshots.delete(projectId);
  purged.add(projectId);
  notify();
}

function replaceRows(
  projectId: string,
  snapshot: SessionListSnapshot,
  sessions: AgentSession[],
): void {
  snapshots.set(projectId, { ...snapshot, sessions });
  notify();
}


export function updateSessionListRows(
  update: (session: AgentSession) => AgentSession | null,
): void {
  for (const [projectId, snapshot] of [...snapshots]) {
    let changed = false;
    const sessions = snapshot.sessions.map((session) => {
      const next = update(session);
      if (!next || next === session) return session;
      changed = true;
      return next;
    });
    if (changed) replaceRows(projectId, snapshot, sessions);
  }
}


export function forgetSessionsFromLists(sessionIds: readonly string[]): void {
  if (sessionIds.length === 0) return;
  const removed = new Set(sessionIds);
  for (const [projectId, snapshot] of [...snapshots]) {
    const sessions = snapshot.sessions.filter(
      (session) => !removed.has(session.id),
    );
    if (sessions.length === snapshot.sessions.length) continue;
    replaceRows(projectId, snapshot, sessions);
  }
}


export function resetSessionListCache(): void {
  snapshots.clear();
  purged.clear();
  notify();
}


export function rememberedSessionListIds(): string[] {
  return [...snapshots.keys()];
}
