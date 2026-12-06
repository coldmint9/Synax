import { useCallback, useRef, useSyncExternalStore } from "react";

type CacheEntry<T> = {
  value?: T;
  updatedAt: number;
  promise?: Promise<T>;
};

const resourceCache = new Map<string, CacheEntry<unknown>>();
const MAX_CACHE_ENTRIES = 128;

function trimCache(): void {
  if (resourceCache.size <= MAX_CACHE_ENTRIES) return;
  const candidates = [...resourceCache.entries()]
    .filter(([, entry]) => !entry.promise)
    .sort(([, left], [, right]) => left.updatedAt - right.updatedAt);
  for (const [key] of candidates) {
    if (resourceCache.size <= MAX_CACHE_ENTRIES) break;
    resourceCache.delete(key);
  }
}

export function readStaleResource<T>(key: string): T | undefined {
  return resourceCache.get(key)?.value as T | undefined;
}

export function writeStaleResource<T>(key: string, value: T): void {
  const current = resourceCache.get(key);
  resourceCache.set(key, {
    value,
    updatedAt: Date.now(),
    promise: current?.promise as Promise<T> | undefined,
  });
  trimCache();
}

export function invalidateStaleResource(key: string): void {
  const current = resourceCache.get(key);
  if (current?.promise) {
    resourceCache.set(key, { updatedAt: 0, promise: current.promise });
  } else {
    resourceCache.delete(key);
  }
}

export function clearStaleResourceCache(): void {
  resourceCache.clear();
}

export function fetchStaleResource<T>(
  key: string,
  loader: () => Promise<T>,
): Promise<T> {
  const current = resourceCache.get(key) as CacheEntry<T> | undefined;
  if (current?.promise) return current.promise;

  const promise = Promise.resolve()
    .then(loader)
    .then((value) => {
      const latest = resourceCache.get(key) as CacheEntry<T> | undefined;
      resourceCache.set(key, {
        value,
        updatedAt: Date.now(),
        promise: latest?.promise === promise ? undefined : latest?.promise,
      });
      trimCache();
      return value;
    })
    .finally(() => {
      const latest = resourceCache.get(key) as CacheEntry<T> | undefined;
      if (latest?.promise === promise) {
        resourceCache.set(key, { ...latest, promise: undefined });
      }
    });

  resourceCache.set(key, {
    value: current?.value,
    updatedAt: current?.updatedAt ?? 0,
    promise,
  });
  return promise;
}






interface ResourceView {
  data: unknown;
  loading: boolean;
  refreshing: boolean;
  error: unknown;
}

export function createResourceViews<T extends object>(seed: (key: string) => T) {
  type Entry = { snapshot: T; listeners: Set<() => void>; version: number };
  const entries = new Map<string, Entry>();

  function entry(key: string): Entry {
    const existing = entries.get(key);
    if (existing) return existing;
    const fresh: Entry = { snapshot: seed(key), listeners: new Set(), version: 0 };
    entries.set(key, fresh);
    return fresh;
  }

  return {
    getSnapshot: (key: string) => entry(key).snapshot,
    beginLoad(key: string) {
      const current = entry(key);
      const version = ++current.version;
      return () => entries.get(key) === current && current.version === version;
    },
    publish(key: string, patch: Partial<T>) {
      const current = entry(key);
      for (const field in patch) {
        if (current.snapshot[field] === patch[field]) continue;
        current.snapshot = { ...current.snapshot, ...patch };
        for (const listener of current.listeners) listener();
        break;
      }
    },
    subscribe(key: string, listener: () => void) {
      const current = entry(key);
      current.listeners.add(listener);
      return () => {
        current.listeners.delete(listener);
        if (!current.listeners.size && entries.get(key) === current) entries.delete(key);
      };
    },
  };
}

function seedView(key: string): ResourceView {
  const cached = readStaleResource<unknown>(key);
  return {
    data: cached,
    loading: cached === undefined,
    refreshing: cached !== undefined,
    error: null,
  };
}

const { beginLoad, getSnapshot: viewOf, publish: publishView, subscribe: subscribeView } = createResourceViews(seedView);

function loadView(
  key: string,
  loader: () => Promise<unknown>,
): Promise<unknown> {
  const isCurrent = beginLoad(key);
  const cached = readStaleResource<unknown>(key);
  publishView(key, {
    data: cached,
    loading: cached === undefined,
    refreshing: cached !== undefined,
    error: null,
  });
  return fetchStaleResource(key, loader).then(
    (value) => {
      if (isCurrent())
        publishView(key, {
          data: value,
          loading: false,
          refreshing: false,
          error: null,
        });
      return value;
    },
    (cause) => {
      if (isCurrent())
        publishView(key, {
          data: cached,
          loading: false,
          refreshing: false,
          error: cause,
        });
      throw cause;
    },
  );
}








export function useStaleResource<T>(
  key: string,
  loader: () => Promise<T>,
  enabled = true,
) {
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const unsubscribe = subscribeView(key, onStoreChange);
      if (enabled) void loadView(key, loaderRef.current).catch(() => {});
      return unsubscribe;
    },
    [key, enabled],
  );

  const view = useSyncExternalStore(
    subscribe,
    () => viewOf(key),
    () => viewOf(key),
  );

  const refresh = useCallback(async () => {
    if (!enabled) return;
    try {
      await loadView(key, loaderRef.current);
    } catch {
      
    }
  }, [key, enabled]);

  return {
    data: view.data as T | undefined,
    loading: view.loading,
    refreshing: view.refreshing,
    error: view.error,
    refresh,
  };
}
