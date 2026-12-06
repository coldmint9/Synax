import { create } from "zustand";
import {
  agentRuntimeApi,
  type AutoResumeItem,
  type AutoResumePhase,
} from "../../../adapters/transport/agentRuntime";

export interface AutoResumeStoreState {
  
  online: boolean;
  loaded: boolean;
  
  items: Record<string, AutoResumeItem>;
  refresh: () => Promise<void>;
  
  applyChange: (change: {
    sessionId: string;
    patch?: Record<string, unknown> | null;
  }) => void;
  
  dismiss: (sessionId: string) => Promise<void>;
  reset: () => void;
}

const EMPTY = { online: true, loaded: false, items: {} as Record<string, AutoResumeItem> };

let refreshing: Promise<void> | null = null;

function phaseOf(value: unknown): AutoResumePhase | null {
  return value === "queued" || value === "retrying" || value === "waiting_network"
    ? value
    : null;
}








export const useAutoResumeStore = create<AutoResumeStoreState>((set, get) => ({
  ...EMPTY,

  refresh: () => {
    refreshing ??= agentRuntimeApi
      .getAutoResumeState()
      .then((snapshot) => {
        const items: Record<string, AutoResumeItem> = {};
        for (const item of snapshot.items) items[item.sessionId] = item;
        set({ online: snapshot.online, items, loaded: true });
      })
      .catch(() => {
      })
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  },

  applyChange: ({ sessionId, patch }) => {
    if (!sessionId) return;
    const online = typeof patch?.online === "boolean" ? patch.online : get().online;
    const phase = phaseOf(patch?.phase);
    const items = { ...get().items };
    if (!phase || patch?.removed === true) {
      if (!(sessionId in items)) {
        if (online !== get().online) set({ online });
        return;
      }
      delete items[sessionId];
      set({ online, items });
      return;
    }
    const previous = items[sessionId];
    items[sessionId] = {
      sessionId,
      projectId: previous?.projectId ?? "",
      title: previous?.title ?? null,
      cause: previous?.cause ?? "restart",
      phase,
      attempts:
        typeof patch?.attempts === "number" ? patch.attempts : (previous?.attempts ?? 0),
      enqueuedAt: previous?.enqueuedAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      nextAttemptAt:
        typeof patch?.nextAttemptAt === "string" ? patch.nextAttemptAt : null,
      lastError: previous?.lastError ?? null,
    };
    set({ online, items });
  },

  dismiss: async (sessionId) => {
    const items = { ...get().items };
    delete items[sessionId];
    set({ items });
    try {
      await agentRuntimeApi.dismissAutoResume(sessionId);
    } catch {
    }
  },

  reset: () => set({ ...EMPTY, items: {} }),
}));


export function useSessionAutoResume(sessionId: string): AutoResumeItem | undefined {
  return useAutoResumeStore((state) => state.items[sessionId]);
}
