import { useCallback, useRef, useSyncExternalStore } from "react";
import {
  memoryApi,
  type MemoryPatch,
  type MemoryRecord,
  type MemoryScope,
} from "../../adapters/transport/memory";
import {
  loadingCorrections,
  loadingProfile,
  messageOf,
  type CorrectionsState,
  type ProfileState,
} from "./types";

interface MemoryView {
  readonly userProfile: ProfileState;
  readonly projectProfile: ProfileState;
  readonly corrections: CorrectionsState;
}

interface MemoryStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): MemoryView;
  reload(): void;
  updateEntry(id: string, patch: MemoryPatch): Promise<void>;
  removeEntry(id: string): Promise<void>;
  settleCorrection(id: string, action: "exception" | "resolve"): Promise<void>;
}









function createMemoryStore(projectId: string | null): MemoryStore {
  let view: MemoryView = {
    userProfile: loadingProfile(),
    projectProfile: loadingProfile(),
    corrections: loadingCorrections(),
  };
  let subscribed = false;
  let generation = 0;
  const listeners = new Set<() => void>();

  function publish(patch: Partial<MemoryView>) {
    const next = { ...view, ...patch };
    if (
      next.userProfile === view.userProfile &&
      next.projectProfile === view.projectProfile &&
      next.corrections === view.corrections
    )
      return;
    view = next;
    for (const listener of [...listeners]) listener();
  }

  function applyRecord(record: MemoryRecord) {
    const replaceEntry = (state: ProfileState): ProfileState =>
      state.status === "ready"
        ? {
            ...state,
            entries: state.entries.map((entry) =>
              entry.id === record.id ? { ...entry, ...record } : entry,
            ),
          }
        : state;
    publish({
      userProfile: replaceEntry(view.userProfile),
      projectProfile: replaceEntry(view.projectProfile),
      corrections:
        view.corrections.status === "ready"
          ? {
              ...view.corrections,
              rows: view.corrections.rows.map((row) =>
                row.item.id === record.id
                  ? {
                      item: {
                        ...row.item,
                        title: record.title,
                        recordStatus: record.status,
                      },
                      detail: record,
                    }
                  : row,
              ),
            }
          : view.corrections,
    });
  }

  function load() {
    if (!subscribed) return;
    const token = ++generation;
    const isCurrent = () => subscribed && token === generation;
    publish({
      userProfile: loadingProfile(),
      projectProfile: loadingProfile(),
      corrections: loadingCorrections(),
    });

    void loadProfile("user", projectId).then(
      (state) => {
        if (isCurrent()) publish({ userProfile: state });
      },
      (error: unknown) => {
        if (isCurrent()) publish({ userProfile: failedProfile(error) });
      },
    );

    if (projectId) {
      void loadProfile("project", projectId).then(
        (state) => {
          if (isCurrent()) publish({ projectProfile: state });
        },
        (error: unknown) => {
          if (isCurrent()) publish({ projectProfile: failedProfile(error) });
        },
      );
    } else {
      publish({
        projectProfile: {
          status: "no-project",
          entries: [],
          error: null,
        },
      });
    }

    void loadCorrections(projectId).then(
      (state) => {
        if (isCurrent()) publish({ corrections: state });
      },
      (error: unknown) => {
        if (isCurrent())
          publish({
            corrections: {
              status: "error",
              rows: [],
              error: messageOf(error),
            },
          });
      },
    );
  }

  return {
    getSnapshot: () => view,
    reload: load,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size > 1) {
        return () => {
          listeners.delete(listener);
        };
      }
      subscribed = true;
      load();
      return () => {
        if (!listeners.delete(listener)) return;
        if (listeners.size > 0) return;
        subscribed = false;
        generation += 1;
      };
    },
    async updateEntry(id, patch) {
      const response = await memoryApi.patch(id, patch);
      if (!response.enabled) throw new Error("memory is off");
      if (subscribed) applyRecord(response.value);
    },
    async removeEntry(id) {
      const response = await memoryApi.remove(id);
      if (!response.enabled) throw new Error("memory is off");
      if (!subscribed) return;
      const withoutEntry = (state: ProfileState): ProfileState =>
        state.status === "ready"
          ? {
              ...state,
              entries: state.entries.filter((entry) => entry.id !== id),
            }
          : state;
      publish({
        userProfile: withoutEntry(view.userProfile),
        projectProfile: withoutEntry(view.projectProfile),
        corrections:
          view.corrections.status === "ready"
            ? {
                ...view.corrections,
                rows: view.corrections.rows.filter(
                  (row) => row.item.id !== id,
                ),
              }
            : view.corrections,
      });
    },
    async settleCorrection(id, action) {
      const response =
        action === "exception"
          ? await memoryApi.exception(id)
          : await memoryApi.resolve(id);
      if (!response.enabled) throw new Error("corrections are off");
      if (!subscribed) return;
      const item = response.value.item;
      publish({
        corrections:
          view.corrections.status === "ready"
            ? {
                ...view.corrections,
                rows: view.corrections.rows.map((row) =>
                  row.item.id === id ? { ...row, item } : row,
                ),
              }
            : view.corrections,
      });
    },
  };
}









export function useMemoryData(projectId: string | null) {
  const storeRef = useRef<{
    projectId: string | null;
    store: MemoryStore;
  } | null>(null);
  if (storeRef.current === null || storeRef.current.projectId !== projectId) {
    storeRef.current = { projectId, store: createMemoryStore(projectId) };
  }
  const store = storeRef.current.store;
  const { userProfile, projectProfile, corrections } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );

  const reload = useCallback(() => store.reload(), [store]);
  const updateEntry = useCallback(
    (id: string, patch: MemoryPatch) => store.updateEntry(id, patch),
    [store],
  );
  const removeEntry = useCallback(
    (id: string) => store.removeEntry(id),
    [store],
  );
  const togglePin = useCallback(
    (record: MemoryRecord) =>
      updateEntry(record.id, { pinned: record.pinned !== true }),
    [updateEntry],
  );
  const settleCorrection = useCallback(
    (id: string, action: "exception" | "resolve") =>
      store.settleCorrection(id, action),
    [store],
  );

  return {
    userProfile,
    projectProfile,
    corrections,
    disabled: userProfile.status === "disabled",
    reload,
    updateEntry,
    removeEntry,
    togglePin,
    settleCorrection,
  };
}

function failedProfile(error: unknown): ProfileState {
  return {
    status: "error",
    entries: [],
    error: messageOf(error),
  };
}

async function loadProfile(
  scope: MemoryScope,
  projectId: string | null,
): Promise<ProfileState> {
  if (scope === "project" && !projectId) {
    return { status: "no-project", entries: [], error: null };
  }
  const response = await memoryApi.profile({
    scope,
    ...(projectId ? { projectId } : {}),
  });
  if (!response.enabled) {
    return { status: "disabled", entries: [], error: null };
  }
  const section = response.value.section;
  if (!section) {
    return { status: "ready", entries: [], error: null };
  }
  const records = await Promise.all(
    section.ids.map(async (id) => {
      try {
        const record = await memoryApi.get(id);
        return record.enabled ? record.value : null;
      } catch {
        return null;
      }
    }),
  );
  return {
    status: "ready",
    entries: records.filter(
      (record): record is MemoryRecord => record !== null,
    ),
    error: null,
  };
}

async function loadCorrections(
  projectId: string | null,
): Promise<CorrectionsState> {
  const response = await memoryApi.corrections({
    ...(projectId ? { projectId } : {}),
    
    status: "any",
    limit: 50,
  });
  if (!response.enabled) {
    return { status: "disabled", rows: [], error: null };
  }
  const items = response.value.items;
  const details = await Promise.all(
    items.map(async (item) => {
      try {
        const record = await memoryApi.get(item.id);
        return record.enabled ? record.value : null;
      } catch {
        return null;
      }
    }),
  );
  return {
    status: "ready",
    rows: items.map((item, index) => ({
      item,
      detail: details[index] ?? null,
    })),
    error: null,
  };
}
