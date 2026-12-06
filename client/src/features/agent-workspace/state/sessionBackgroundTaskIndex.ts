import { useCallback, useSyncExternalStore } from "react";

import { agentRuntimeApi } from "../../../adapters/transport/agentRuntime";
import { subscribe } from "../../../adapters/transport/runtimeEventBus";
import { acquirePoller } from "../../../shared/core/scheduler";





















const POLL_MS = 15_000;
const EMPTY: ReadonlySet<string> = new Set();

let sessionIds: ReadonlySet<string> = EMPTY;
let superSessionIds: ReadonlySet<string> = EMPTY;
const listeners = new Set<() => void>();
let release: (() => void) | null = null;
let inFlight: Promise<void> | null = null;
let dirty = false;

function sameSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return (
    left.size === right.size && [...right].every((sessionId) => left.has(sessionId))
  );
}

function publish(next: Set<string>, nextSuper: Set<string>): void {
  if (sameSet(next, sessionIds) && sameSet(nextSuper, superSessionIds)) return;
  sessionIds = next;
  superSessionIds = nextSuper;
  for (const listener of [...listeners]) listener();
}


async function load(): Promise<void> {
  if (inFlight) {
    dirty = true;
    return;
  }
  const run = (async () => {
    try {
      const result = await agentRuntimeApi.listLiveBackgroundTaskSessions();
      publish(
        new Set(result.sessionIds),
        new Set(result.superSessionIds ?? []),
      );
    } catch {
      
    }
  })();
  inFlight = run;
  try {
    await run;
  } finally {
    inFlight = null;
    if (dirty) {
      dirty = false;
      void load();
    }
  }
}

function start(): void {
  const stopEvents = subscribe({
    events: { session_process_changed: () => void load() },
    onConnect: () => void load(),
  });
  const stopPoller = acquirePoller(
    "session-background-task-index",
    POLL_MS,
    () => void load(),
    { immediate: true },
  );
  release = () => {
    stopEvents();
    stopPoller();
  };
}

export function subscribeLiveBackgroundTasks(listener: () => void): () => void {
  listeners.add(listener);
  if (!release) start();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    release?.();
    release = null;
  };
}

export function sessionHasLiveBackgroundTasks(sessionId: string): boolean {
  return sessionIds.has(sessionId);
}


export function sessionHasLiveSuperRun(sessionId: string): boolean {
  return superSessionIds.has(sessionId);
}


export function useLiveBackgroundTasks(sessionId: string): boolean {
  const read = useCallback(
    () => sessionIds.has(sessionId),
    [sessionId],
  );
  return useSyncExternalStore(subscribeLiveBackgroundTasks, read, read);
}


export function useLiveSuperRun(sessionId: string): boolean {
  const read = useCallback(
    () => superSessionIds.has(sessionId),
    [sessionId],
  );
  return useSyncExternalStore(subscribeLiveBackgroundTasks, read, read);
}
