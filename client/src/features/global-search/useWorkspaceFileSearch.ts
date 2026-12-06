import { useCallback, useSyncExternalStore } from "react";
import {
  workspaceSearchApi,
  type WorkspaceFileMatch,
  type WorkspaceNameMatch,
} from "../../adapters/transport/workspaceSearch";

interface GroupState<T> {
  items: T[];
  truncated: boolean;
}

interface FileSearchState {
  key: string;
  names: GroupState<WorkspaceNameMatch>;
  contents: GroupState<WorkspaceFileMatch>;
  loading: boolean;
  error: string | null;
}

const EMPTY_GROUP: GroupState<never> = { items: [], truncated: false };


const DEBOUNCE_MS = 180;

const states = new Map<string, FileSearchState>();
const listeners = new Map<string, Set<() => void>>();

const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

const inFlight = new Map<string, AbortController>();

function emptyState(key: string, loading: boolean): FileSearchState {
  return { key, names: EMPTY_GROUP, contents: EMPTY_GROUP, loading, error: null };
}


function stateOf(key: string, loading: boolean): FileSearchState {
  let state = states.get(key);
  if (!state) {
    state = emptyState(key, loading);
    states.set(key, state);
  }
  return state;
}

function publish(key: string, next: FileSearchState): void {
  if (states.get(key) === next) return;
  states.set(key, next);
  for (const listener of listeners.get(key) ?? []) listener();
}

function stopPending(key: string): void {
  const timer = debounceTimers.get(key);
  if (timer !== undefined) {
    clearTimeout(timer);
    debounceTimers.delete(key);
  }
  const controller = inFlight.get(key);
  if (controller) {
    controller.abort();
    inFlight.delete(key);
  }
}

async function scan(
  key: string,
  projectId: string,
  query: string,
): Promise<void> {
  const controller = new AbortController();
  inFlight.set(key, controller);
  try {
    const [names, contents] = await Promise.all([
      workspaceSearchApi.searchFileNames(projectId, query, controller.signal),
      workspaceSearchApi.searchFiles(projectId, query, controller.signal),
    ]);
    if (controller.signal.aborted) return;
    if (inFlight.get(key) === controller) inFlight.delete(key);
    publish(key, {
      key,
      names: { items: names.items, truncated: names.truncated },
      contents: { items: contents.items, truncated: contents.truncated },
      loading: false,
      error: null,
    });
  } catch (error) {
    if (controller.signal.aborted) return;
    if (inFlight.get(key) === controller) inFlight.delete(key);
    publish(key, {
      ...emptyState(key, false),
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function beginScan(key: string, projectId: string, query: string): void {
  const current = stateOf(key, true);
  
  
  if (!current.loading || current.error !== null)
    publish(key, { ...current, loading: true, error: null });
  stopPending(key);
  debounceTimers.set(
    key,
    setTimeout(() => {
      debounceTimers.delete(key);
      void scan(key, projectId, query);
    }, DEBOUNCE_MS),
  );
}













export function useWorkspaceFileSearch(projectId: string, query: string) {
  const q = query.trim();
  const key = JSON.stringify([projectId, q]);
  const enabled = Boolean(projectId && q);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      let keyListeners = listeners.get(key);
      if (!keyListeners) {
        keyListeners = new Set();
        listeners.set(key, keyListeners);
      }
      keyListeners.add(onStoreChange);
      
      
      if (keyListeners.size === 1 && enabled) beginScan(key, projectId, q);
      return () => {
        keyListeners.delete(onStoreChange);
        if (keyListeners.size > 0) return;
        listeners.delete(key);
        states.delete(key);
        stopPending(key);
      };
    },
    [enabled, key, projectId, q],
  );

  const state = useSyncExternalStore(
    subscribe,
    () => stateOf(key, enabled),
    () => stateOf(key, enabled),
  );

  const refresh = useCallback(() => {
    if (enabled) beginScan(key, projectId, q);
  }, [enabled, key, projectId, q]);

  return {
    ...state,
    enabled,
    query: q,
    refresh,
  };
}
