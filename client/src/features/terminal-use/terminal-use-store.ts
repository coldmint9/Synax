import type { TerminalSessionView } from "../../../../packages/contracts/terminal-session";
import {
  terminalUseApi,
  type TerminalUseListItem,
} from "../../adapters/transport/terminalUse";














export const TERMINAL_TAIL_LINES = 120;
const TAIL_READ_LINES = 200;

interface ProjectEntry {
  sessions: readonly TerminalUseListItem[];
  error: string | null;
  listeners: Set<() => void>;
  loading: boolean;
  queued: boolean;
}

export interface TerminalSessionSnapshot {
  
  view: TerminalSessionView | null;
  
  lines: readonly string[];
  
  cursor: number;
  error: string | null;
}

interface SessionEntry {
  snapshot: TerminalSessionSnapshot;
  listeners: Set<() => void>;
  loading: boolean;
  queued: boolean;
}

const EMPTY_SESSIONS: readonly TerminalUseListItem[] = Object.freeze([]);
export const EMPTY_TERMINAL_SESSION: TerminalSessionSnapshot = Object.freeze({
  view: null,
  lines: Object.freeze([]) as readonly string[],
  cursor: 0,
  error: null,
});

const projects = new Map<string, ProjectEntry>();
const sessions = new Map<string, SessionEntry>();

function projectEntry(projectId: string): ProjectEntry {
  let entry = projects.get(projectId);
  if (!entry) {
    entry = {
      sessions: EMPTY_SESSIONS,
      error: null,
      listeners: new Set(),
      loading: false,
      queued: false,
    };
    projects.set(projectId, entry);
  }
  return entry;
}

function sessionEntry(sessionId: string): SessionEntry {
  let entry = sessions.get(sessionId);
  if (!entry) {
    entry = {
      snapshot: EMPTY_TERMINAL_SESSION,
      listeners: new Set(),
      loading: false,
      queued: false,
    };
    sessions.set(sessionId, entry);
  }
  return entry;
}

function notify(listeners: Set<() => void>): void {
  for (const listener of [...listeners]) listener();
}


export function terminalProjectSessions(
  projectId: string,
): readonly TerminalUseListItem[] {
  return projects.get(projectId)?.sessions ?? EMPTY_SESSIONS;
}

export function subscribeTerminalProject(
  projectId: string,
  listener: () => void,
): () => void {
  const entry = projectEntry(projectId);
  entry.listeners.add(listener);
  return () => {
    if (!entry.listeners.delete(listener)) return;
    if (!entry.listeners.size && !entry.loading) projects.delete(projectId);
  };
}


export function terminalSessionSnapshot(sessionId: string): TerminalSessionSnapshot {
  return sessions.get(sessionId)?.snapshot ?? EMPTY_TERMINAL_SESSION;
}

export function subscribeTerminalSession(
  sessionId: string,
  listener: () => void,
): () => void {
  const entry = sessionEntry(sessionId);
  entry.listeners.add(listener);
  return () => {
    if (!entry.listeners.delete(listener)) return;
    if (!entry.listeners.size && !entry.loading) sessions.delete(sessionId);
  };
}

export async function loadTerminalProject(projectId: string): Promise<void> {
  const entry = projectEntry(projectId);
  if (entry.loading) {
    entry.queued = true;
    return;
  }
  entry.loading = true;
  try {
    const result = await terminalUseApi.list(projectId);
    
    
    const same =
      entry.sessions.length === result.sessions.length &&
      entry.sessions.every(
        (item, index) => item.sessionId === result.sessions[index]?.sessionId
          && item.state === result.sessions[index]?.state
          && item.leaseOwner === result.sessions[index]?.leaseOwner
          && item.idleMs === result.sessions[index]?.idleMs,
      );
    if (!same || entry.error) {
      entry.sessions = result.sessions;
      entry.error = null;
      notify(entry.listeners);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (entry.error !== message) {
      entry.error = message;
      notify(entry.listeners);
    }
  } finally {
    entry.loading = false;
    if (entry.queued) {
      entry.queued = false;
      if (entry.listeners.size) void loadTerminalProject(projectId);
    } else if (!entry.listeners.size) projects.delete(projectId);
  }
}






export async function refreshTerminalSession(
  projectId: string,
  sessionId: string,
): Promise<void> {
  const entry = sessionEntry(sessionId);
  if (entry.loading) {
    entry.queued = true;
    return;
  }
  entry.loading = true;
  try {
    const [view, read] = await Promise.all([
      terminalUseApi.get(projectId, sessionId),
      terminalUseApi.read(projectId, sessionId, {
        cursor: entry.snapshot.cursor,
        limit: TAIL_READ_LINES,
      }),
    ]);
    const lines = read.reset
      ? read.lines
      : [...entry.snapshot.lines, ...read.lines].slice(-TERMINAL_TAIL_LINES);
    entry.snapshot = {
      view,
      lines,
      cursor: read.cursor,
      error: null,
    };
    notify(entry.listeners);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (entry.snapshot.error !== message) {
      entry.snapshot = { ...entry.snapshot, error: message };
      notify(entry.listeners);
    }
  } finally {
    entry.loading = false;
    if (entry.queued) {
      entry.queued = false;
      if (entry.listeners.size) void refreshTerminalSession(projectId, sessionId);
    } else if (!entry.listeners.size) sessions.delete(sessionId);
  }
}


export function resetTerminalUseStore(): void {
  projects.clear();
  sessions.clear();
}
