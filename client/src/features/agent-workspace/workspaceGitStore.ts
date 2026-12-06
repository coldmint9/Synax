import { useCallback, useState, useSyncExternalStore } from "react";
import {
  agentRuntimeApi,
  type WorkspaceRepositoryGit,
} from "../../adapters/transport/agentRuntime";
import { subscribe } from "../../adapters/transport/runtimeEventBus";
import { listen } from "../../shared/core/dom";
import { acquirePoller } from "../../shared/core/scheduler";
import { onApiRecovery } from "../../shared/lib/apiConnectivity";
import { useWorkbenchPageActive } from "../../app/layouts/CachedWorkbenchPage";











const SLOW_REFRESH_MS = 120_000;

const RETRY_DELAYS_MS = [1_000, 2_000, 5_000];
const EVENT_BATCH_MS = 250;
const RESUME_STALE_MS = 30_000;
const MAX_WORKSPACES = 8;

export interface WorkspaceGitSnapshot {
  projectId: string;
  revision: string;
  repositories: WorkspaceRepositoryGit[];
  refreshedAt: string;
}


const retryState = new Map<string, { timer: ReturnType<typeof setTimeout> }>();
const retryAttempts = new Map<string, number>();

const snapshots = new Map<string, WorkspaceGitSnapshot>();


const checkedAt = new Map<string, number>();
const inFlight = new Map<string, Promise<WorkspaceGitSnapshot | null>>();
const listeners = new Set<() => void>();

function workspaceKey(projectId: string, sessionId?: string): string {
  return sessionId ? JSON.stringify([projectId, sessionId]) : projectId;
}

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeWorkspaceGit(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getWorkspaceGitSnapshot(
  projectId: string | null | undefined,
  sessionId?: string,
): WorkspaceGitSnapshot | null {
  if (!projectId) return null;
  
  const bound = sessionId
    ? snapshots.get(workspaceKey(projectId, sessionId))
    : undefined;
  return bound ?? snapshots.get(projectId) ?? null;
}





function mergeRepositories(
  previous: WorkspaceRepositoryGit[] | undefined,
  next: WorkspaceRepositoryGit[],
): WorkspaceRepositoryGit[] {
  if (!previous || previous.length === 0) return next;
  const byRoot = new Map(previous.map((item) => [item.rootId, item]));
  let changed = previous.length !== next.length;
  const merged = next.map((item) => {
    const old = byRoot.get(item.rootId);
    if (old && old.revision === item.revision && old.workspacePath === item.workspacePath) return old;
    changed = true;
    return item;
  });
  return changed ? merged : previous;
}

function storeSnapshot(key: string, snapshot: WorkspaceGitSnapshot): WorkspaceGitSnapshot {
  const previous = snapshots.get(key);
  checkedAt.set(key, Date.now());
  if (
    previous &&
    previous.revision === snapshot.revision &&
    previous.repositories === snapshot.repositories
  )
    return previous;
  snapshots.delete(key);
  snapshots.set(key, snapshot);
  while (snapshots.size > MAX_WORKSPACES) {
    const oldest = snapshots.keys().next().value!;
    if (oldest === key) break;
    snapshots.delete(oldest);
    checkedAt.delete(oldest);
  }
  emit();
  return snapshot;
}





export function loadWorkspaceGit(
  projectId: string | null | undefined,
  options?: { maxAgeMs?: number; force?: boolean; sessionId?: string },
): Promise<WorkspaceGitSnapshot | null> {
  if (!projectId) return Promise.resolve(null);
  const key = workspaceKey(projectId, options?.sessionId);
  const maxAge = options?.maxAgeMs ?? 0;
  const checked = checkedAt.get(key);
  if (!options?.force && checked !== undefined && Date.now() - checked < maxAge)
    return Promise.resolve(snapshots.get(key) ?? null);
  const pending = inFlight.get(key);
  if (pending) return pending;

  
  const held =
    snapshots.get(key) ??
    (options?.sessionId ? snapshots.get(projectId) : undefined);
  const request = agentRuntimeApi
    .getWorkspaceGitChanges(projectId, {
      sessionId: options?.sessionId,
      revision: held?.revision,
    })
    .then((next) => {
      if (inFlight.get(key) !== request) return snapshots.get(key) ?? null;
      const previous = snapshots.get(key) ?? held;
      const repositories = next.unchanged
        ? (previous?.repositories ?? [])
        : mergeRepositories(previous?.repositories, next.repositories);
      return storeSnapshot(key, {
        projectId,
        revision: next.revision,
        repositories,
        refreshedAt: next.refreshedAt,
      });
    })
    .finally(() => {
      if (inFlight.get(key) === request) inFlight.delete(key);
    });
  inFlight.set(key, request);
  return request;
}


export function invalidateWorkspaceGit(projectId?: string | null): void {
  if (!projectId) {
    checkedAt.clear();
    for (const state of retryState.values()) clearTimeout(state.timer);
    retryState.clear();
    retryAttempts.clear();
    return;
  }
  for (const [key, state] of retryState) {
    if (!key.includes(projectId)) continue;
    clearTimeout(state.timer);
    retryState.delete(key);
    retryAttempts.delete(key);
  }
  checkedAt.delete(projectId);
  for (const [key, snapshot] of snapshots) {
    if (snapshot.projectId === projectId) checkedAt.delete(key);
  }
}






export function scheduleWorkspaceGitRetry(
  projectId: string,
  sessionId?: string,
): void {
  const key = workspaceKey(projectId, sessionId);
  if (retryState.has(key)) return;
  const attempts = retryAttempts.get(key) ?? 0;
  const delay = RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length - 1)];
  retryAttempts.set(key, attempts + 1);
  const timer = setTimeout(() => {
    retryState.delete(key);
    void loadWorkspaceGit(projectId, { force: true, sessionId }).then(
      () => clearWorkspaceGitRetry(projectId, sessionId),
      () => scheduleWorkspaceGitRetry(projectId, sessionId),
    );
  }, delay);
  retryState.set(key, { timer });
}

export function clearWorkspaceGitRetry(
  projectId: string,
  sessionId?: string,
): void {
  const key = workspaceKey(projectId, sessionId);
  const state = retryState.get(key);
  if (state) clearTimeout(state.timer);
  retryState.delete(key);
  retryAttempts.delete(key);
}

export function resetSessionWorkspaceGit(projectId: string, sessionId: string): void {
  const key = workspaceKey(projectId, sessionId);
  snapshots.delete(key);
  checkedAt.delete(key);
  inFlight.delete(key);
  emit();
}


const noSnapshot = () => null;
const noop = () => {};


let readerSequence = 0;

export function useWorkspaceGit(projectId: string | null, sessionId?: string) {
  const active = useWorkbenchPageActive();
  const snapshot = useSyncExternalStore(
    subscribeWorkspaceGit,
    () => getWorkspaceGitSnapshot(projectId, sessionId),
    () => null,
  );
  const [loading, setLoading] = useState(false);

  const reload = useCallback(async () => {
    if (!projectId) return;
    try {
      await loadWorkspaceGit(projectId, { force: true, sessionId });
    } catch {
    }
  }, [projectId, sessionId]);

  
  
  
  const subscribeGit = useCallback(() => {
    if (!projectId || !active) return noop;
    const key = workspaceKey(projectId, sessionId);
    let cancelled = false;
    let batchTimer: ReturnType<typeof setTimeout> | undefined;
    let inFlightLocal: Promise<unknown> | undefined;

    const run = (): Promise<void> => {
      if (cancelled || document.hidden) return Promise.resolve();
      if (inFlightLocal) return inFlightLocal.then(() => undefined);
      clearTimeout(batchTimer);
      batchTimer = undefined;
      setLoading(!getWorkspaceGitSnapshot(projectId, sessionId));
      inFlightLocal = loadWorkspaceGit(projectId, { force: true, sessionId }).then(
        () => true,
        () => false,
      ).then((loaded) => {
        inFlightLocal = undefined;
        if (cancelled) return;
        setLoading(false);
        
        
        if (loaded) {
          clearWorkspaceGitRetry(projectId, sessionId);
        } else {
          scheduleWorkspaceGitRetry(projectId, sessionId);
        }
      });
      return inFlightLocal.then(() => undefined);
    };

    
    const markDirty = () => {
      if (cancelled) return;
      clearTimeout(batchTimer);
      batchTimer = undefined;
      if (document.hidden) return;
      batchTimer = setTimeout(() => void run(), EVENT_BATCH_MS);
    };

    const stopRecovery = onApiRecovery(() => markDirty());

    const onRuntimeEvent = (event: MessageEvent) => {
      let payload: { projectId?: string } | null;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!payload || typeof payload !== "object") return;
      if (payload.projectId && payload.projectId !== projectId) return;
      markDirty();
    };

    const unsubscribe = subscribe({
      events: {
        session_changed: onRuntimeEvent,
        session_step_completed: onRuntimeEvent,
        session_process_changed: onRuntimeEvent,
        session_deleted: onRuntimeEvent,
        session_archived: onRuntimeEvent,
      },
      onConnect: () => {
        if (checkedAt.has(key)) markDirty();
      },
    });
    const stopWorkspaceRefresh = listen(document, "workspace:refresh", () =>
      markDirty(),
    );

    
    
    
    const releaseSlow = acquirePoller(
      `workspace-git:${key}:${++readerSequence}`,
      SLOW_REFRESH_MS,
      () => void run(),
      {
        onResume: () => {
          const checked = checkedAt.get(key);
          if (checked === undefined || Date.now() - checked >= RESUME_STALE_MS)
            void run();
        },
      },
    );

    
    
    const checked = checkedAt.get(key);
    if (checked === undefined) {
      
      
      if (!checkedAt.has(projectId)) void run();
    } else if (Date.now() - checked >= SLOW_REFRESH_MS) void run();

    return () => {
      cancelled = true;
      clearTimeout(batchTimer);
      batchTimer = undefined;
      stopRecovery();
      stopWorkspaceRefresh?.();
      unsubscribe();
      releaseSlow();
    };
  }, [projectId, sessionId, active]);

  useSyncExternalStore(subscribeGit, noSnapshot, noSnapshot);

  return { snapshot, repositories: snapshot?.repositories ?? [], loading, reload };
}
