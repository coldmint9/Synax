import { useCallback, useSyncExternalStore } from "react";







const listeners = new Map<string, Set<() => void>>();

function read(storageKey: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(storageKey) === "1";
  } catch {
    return false;
  }
}

function subscribe(storageKey: string, listener: () => void): () => void {
  const set = listeners.get(storageKey) ?? new Set<() => void>();
  set.add(listener);
  listeners.set(storageKey, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(storageKey);
  };
}

export function useSeatCollapsed(
  storageKey: string,
): [boolean, (collapsed: boolean) => void] {
  const collapsed = useSyncExternalStore(
    (listener) => subscribe(storageKey, listener),
    () => read(storageKey),
  );
  const set = useCallback(
    (next: boolean) => {
      try {
        window.localStorage.setItem(storageKey, next ? "1" : "0");
      } catch {
      }
      for (const listener of listeners.get(storageKey) ?? []) listener();
    },
    [storageKey],
  );
  return [collapsed, set];
}
