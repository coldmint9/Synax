










import { flowApi as defaultApi } from "../../../adapters/transport/flow";
import { useFlowStore, type FlowStore } from "./flow-store";
import type { FlowMessageAttachment, FlowMessageOptions } from "../../../../../packages/contracts/flow";
import type { FlowOutboxItem } from "./flow-types";

export const FLOW_OUTBOX_STORAGE_KEY = "synax.flow.outbox.v1";
const MAX_AUTO_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 10_000;

const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface FlowOutboxDeps {
  api: Pick<typeof defaultApi, "postMessage">;
  store: FlowStore;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  now: () => number;
  id: () => string;
  
  backoff: (attempt: number) => number;
  timeoutMs: number;
}

const randomId = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const defaultFlowOutboxDeps: FlowOutboxDeps = {
  api: defaultApi,
  store: useFlowStore,
  storage: typeof localStorage !== "undefined" ? localStorage : null,
  now: () => Date.now(),
  id: randomId,
  backoff: (attempt) => Math.min(8000, 500 * 2 ** (attempt - 1)),
  timeoutMs: REQUEST_TIMEOUT_MS,
};


function permanent(error: unknown): boolean {
  const status = (error as { statusCode?: number })?.statusCode;
  return typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

export interface FlowOutbox {
  send: (input: {
    channelId: string;
    
    projectId?: string;
    text: string;
    attachments?: FlowMessageAttachment[];
    replyToThreadId?: string;
    options?: FlowMessageOptions;
  }) => FlowOutboxItem;
  retry: (clientMessageId: string) => void;
  discard: (clientMessageId: string) => void;
  
  resume: () => void;
  dispose: () => void;
}

export function createFlowOutbox(deps: FlowOutboxDeps = defaultFlowOutboxDeps): FlowOutbox {
  const { store } = deps;
  const inflight = new Set<string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let disposed = false;

  const persist = () => {
    if (!deps.storage) return;
    const unsent = Object.values(store.getState().outbox).filter((item) => item.status !== "settled");
    try {
      if (unsent.length) deps.storage.setItem(FLOW_OUTBOX_STORAGE_KEY, JSON.stringify(unsent));
      else deps.storage.removeItem(FLOW_OUTBOX_STORAGE_KEY);
    } catch {
      
    }
  };

  const update = (id: string, patch: Partial<FlowOutboxItem>) => {
    const current = store.getState().outbox[id];
    if (!current) return undefined;
    const next = { ...current, ...patch };
    store.getState().putOutbox(next);
    persist();
    return next;
  };

  const attempt = async (id: string) => {
    if (disposed || inflight.has(id)) return;
    const item = store.getState().outbox[id];
    if (!item || item.status === "settled") return;
    inflight.add(id);
    const attempts = item.attempts + 1;
    update(id, { attempts, status: "sending" });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deps.timeoutMs);
    try {
      const response = await deps.api.postMessage(
        item.channelId,
        {
          clientMessageId: item.clientMessageId,
          text: item.text,
          
          ...(item.projectId ? { projectId: item.projectId } : {}),
          ...(item.attachments?.length ? { attachments: item.attachments } : {}),
          ...(item.replyToThreadId ? { replyToThreadId: item.replyToThreadId } : {}),
          
          ...(item.options ? { options: item.options } : {}),
        },
        { signal: controller.signal },
      );
      clearTimeout(timer);
      inflight.delete(id);
      if (disposed) return;
      update(id, { status: "settled", seq: response.seq });
      
      store.getState().updateChannel(item.channelId, (s) => (s.lastSeq >= response.seq ? { ...s } : s));
    } catch (error) {
      clearTimeout(timer);
      inflight.delete(id);
      if (disposed) return;
      if (permanent(error) || attempts >= MAX_AUTO_ATTEMPTS) {
        update(id, { status: "failed" });
        return;
      }
      timers.set(id, setTimeout(() => {
        timers.delete(id);
        void attempt(id);
      }, deps.backoff(attempts)));
    }
  };

  return {
    send: ({ channelId, projectId, text, attachments, replyToThreadId, options }) => {
      const item: FlowOutboxItem = {
        clientMessageId: deps.id(),
        channelId,
        ...(projectId ? { projectId } : {}),
        text,
        ...(attachments?.length ? { attachments } : {}),
        ...(replyToThreadId ? { replyToThreadId } : {}),
        ...(options ? { options } : {}),
        createdAt: deps.now(),
        attempts: 0,
        status: "sending",
      };
      store.getState().putOutbox(item);
      persist();
      void attempt(item.clientMessageId);
      return item;
    },
    retry: (id) => {
      const item = store.getState().outbox[id];
      if (!item || item.status !== "failed") return;
      clearTimeout(timers.get(id));
      timers.delete(id);
      update(id, { attempts: 0, status: "sending" });
      void attempt(id);
    },
    discard: (id) => {
      clearTimeout(timers.get(id));
      timers.delete(id);
      store.getState().removeOutbox(id);
      persist();
    },
    resume: () => {
      if (!deps.storage) return;
      let saved: FlowOutboxItem[] = [];
      try {
        const raw = deps.storage.getItem(FLOW_OUTBOX_STORAGE_KEY);
        saved = raw ? (JSON.parse(raw) as FlowOutboxItem[]) : [];
      } catch {
        saved = [];
      }
      
      const fresh = saved.filter(
        (item) => item && typeof item.clientMessageId === "string" && typeof item.channelId === "string"
          && typeof item.text === "string" && (item.text.trim() !== "" || Boolean(item.attachments?.length))
          && deps.now() - item.createdAt < MAX_AGE_MS,
      );
      for (const item of fresh) {
        if (store.getState().outbox[item.clientMessageId]) continue;
        store.getState().putOutbox({ ...item, attempts: 0, status: item.status === "failed" ? "failed" : "sending" });
      }
      persist();
      for (const item of fresh) if (item.status !== "failed") void attempt(item.clientMessageId);
    },
    dispose: () => {
      disposed = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}

let shared: FlowOutbox | undefined;


export function getFlowOutbox(): FlowOutbox {
  if (!shared) {
    shared = createFlowOutbox();
    shared.resume();
  }
  return shared;
}
