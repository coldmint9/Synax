







import { useSyncExternalStore } from "react";

const STORAGE_KEY = "synax-flow-pinned-channels";

const EMPTY: ReadonlySet<string> = new Set();

function readPins(): ReadonlySet<string> {
  if (typeof window === "undefined") return EMPTY;
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(STORAGE_KEY) ?? "[]",
    );
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((id): id is string => typeof id === "string")
        : [],
    );
  } catch {
    return EMPTY;
  }
}

let snapshot: ReadonlySet<string> = readPins();
const listeners = new Set<() => void>();


export function flowPinnedChannels(): ReadonlySet<string> {
  return snapshot;
}

export function subscribeFlowPins(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}


export function setFlowPinned(pinKey: string, pinned: boolean): void {
  if (snapshot.has(pinKey) === pinned) return;
  const next = new Set(snapshot);
  if (pinned) next.add(pinKey);
  else next.delete(pinKey);
  snapshot = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...next]));
  } catch {
  }
  for (const listener of [...listeners]) listener();
}

export function useFlowPins(): ReadonlySet<string> {
  return useSyncExternalStore(
    subscribeFlowPins,
    flowPinnedChannels,
    flowPinnedChannels,
  );
}
