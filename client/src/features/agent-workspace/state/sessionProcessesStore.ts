import { useCallback, useSyncExternalStore } from "react";

import {
  agentRuntimeApi,
  type SessionBackgroundProcess,
} from "../../../adapters/transport/agentRuntime";
import { subscribe } from "../../../adapters/transport/runtimeEventBus";
import { acquirePoller } from "../../../shared/core/scheduler";
import { handleError } from "../../../shared/lib/errors";











const PROCESS_POLL_MS = 30_000;

export interface SessionProcessSnapshot {
  items: SessionBackgroundProcess[];
  loadError: string | null;
}

interface SessionProcessEntry {
  snapshot: SessionProcessSnapshot;
  listeners: Set<() => void>;
  
  revision: number;
  loading: boolean;
  queued: boolean;
  disposed: boolean;
  release: () => void;
}

export const EMPTY_PROCESSES: SessionProcessSnapshot = Object.freeze({
  items: [],
  loadError: null,
});









const processEntries = new Map<string, SessionProcessEntry>();

export function publishProcesses(
  entry: SessionProcessEntry,
  snapshot: SessionProcessSnapshot,
) {
  const previous = entry.snapshot;
  if (previous.loadError === snapshot.loadError && previous.items.length === snapshot.items.length &&
      (previous.items === snapshot.items || JSON.stringify(previous.items) === JSON.stringify(snapshot.items))) return;
  entry.snapshot = snapshot;
  for (const listener of [...entry.listeners]) listener();
}

export async function reloadProcesses(
  sessionId: string,
  entry: SessionProcessEntry,
) {
  if (entry.disposed) return;
  if (entry.loading) {
    entry.queued = true;
    return;
  }
  entry.loading = true;
  const requestRevision = entry.revision;
  try {
    const result = await agentRuntimeApi.listSessionProcesses(sessionId);
    if (!entry.disposed && requestRevision === entry.revision) {
      publishProcesses(entry, { items: result.items, loadError: null });
    }
  } catch (error) {
    if (!entry.disposed) {
      const loadError =
        error instanceof Error ? error.message : String(error);
      
      
      if (loadError !== entry.snapshot.loadError) handleError(error);
      publishProcesses(entry, { items: entry.snapshot.items, loadError });
    }
  } finally {
    entry.loading = false;
    if (entry.queued && !entry.disposed) {
      entry.queued = false;
      void reloadProcesses(sessionId, entry);
    }
  }
}

export function subscribeSessionProcesses(
  sessionId: string,
  listener: () => void,
): () => void {
  let entry = processEntries.get(sessionId);
  if (!entry) {
    const created: SessionProcessEntry = {
      snapshot: EMPTY_PROCESSES,
      listeners: new Set(),
      revision: 0,
      loading: false,
      queued: false,
      disposed: false,
      release: () => {},
    };
    processEntries.set(sessionId, created);
    const reload = () => void reloadProcesses(sessionId, created);
    const unsubscribeEvents = subscribe({
      events: {
        session_process_changed: (event) => {
          try {
            if (JSON.parse(event.data).sessionId === sessionId) reload();
          } catch {
          }
        },
      },
    });
    const releasePoller = acquirePoller(
      `session-processes:${sessionId}`,
      PROCESS_POLL_MS,
      reload,
    );
    created.release = () => {
      unsubscribeEvents();
      releasePoller();
    };
    entry = created;
    reload();
  }
  const current = entry;
  current.listeners.add(listener);
  return () => {
    current.listeners.delete(listener);
    if (current.listeners.size > 0) return;
    current.disposed = true;
    current.release();
    if (processEntries.get(sessionId) === current)
      processEntries.delete(sessionId);
  };
}

export function sessionProcessSnapshot(sessionId: string): SessionProcessSnapshot {
  return processEntries.get(sessionId)?.snapshot ?? EMPTY_PROCESSES;
}


export function applySessionProcessItems(
  sessionId: string,
  items: SessionBackgroundProcess[],
) {
  const entry = processEntries.get(sessionId);
  if (!entry || entry.disposed) return;
  entry.revision += 1;
  publishProcesses(entry, { items, loadError: entry.snapshot.loadError });
}


export function invalidateSessionProcessReads(sessionId: string) {
  const entry = processEntries.get(sessionId);
  if (entry) entry.revision += 1;
}



export function useSessionProcesses(sessionId: string | null): SessionProcessSnapshot {
  const subscribeToSession = useCallback(
    (listener: () => void) =>
      sessionId ? subscribeSessionProcesses(sessionId, listener) : () => {},
    [sessionId],
  );
  const read = useCallback(
    () => (sessionId ? sessionProcessSnapshot(sessionId) : EMPTY_PROCESSES),
    [sessionId],
  );
  return useSyncExternalStore(subscribeToSession, read, read);
}


export function isProcessRunning(item: SessionBackgroundProcess): boolean {
  return item.state !== "closed" && item.exitCode === null && !item.endedAt;
}


export async function stopSessionProcess(
  sessionId: string,
  processId: string,
): Promise<string | null> {
  invalidateSessionProcessReads(sessionId);
  try {
    const result = await agentRuntimeApi.stopSessionProcess(sessionId, processId);
    applySessionProcessItems(sessionId, result.items);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
