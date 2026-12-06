










import {
  flowApi as defaultApi,
  subscribeFlowChannel as defaultSubscribeChannel,
  subscribeFlowSummaries as defaultSubscribeSummaries,
  type FlowChannelStreamHandlers,
  type FlowSummaryStreamHandlers,
} from "../../../adapters/transport/flow";
import { isUserVisibleFlowChannelKind, type FlowPeerReceipt } from "../../../../../packages/contracts/flow";
import { mergePeerReceipts } from "./flow-peer-history";
import { applyEvents, applyLive, applySnapshot, prependHistory } from "./flow-reducers";
import { useFlowStore, type FlowStore } from "./flow-store";
import { flowLiveKey, type FlowEvent, type FlowLiveEvent } from "./flow-types";

export interface FlowSyncDeps {
  api: Pick<typeof defaultApi, "snapshot" | "welcomeDirect" | "history" | "listChannels"> & Partial<Pick<typeof defaultApi, "olderPeerReceipts">>;
  subscribeChannel: (channelId: string, cursor: number, handlers: FlowChannelStreamHandlers) => () => void;
  subscribeSummaries: (handlers: FlowSummaryStreamHandlers) => () => void;
  
  schedule: (flush: () => void) => () => void;
  store: FlowStore;
}


export const FLOW_HISTORY_PAGE = 50;






export const flowFrame = (flush: () => void) => {
  let done = false;
  let anim: number | undefined;
  const cancel = () => {
    if (anim !== undefined) cancelAnimationFrame(anim);
    clearTimeout(timer);
  };
  const run = () => {
    if (done) return;
    done = true;
    cancel();
    flush();
  };
  const timer = setTimeout(run, 120);
  if (typeof requestAnimationFrame === "function") anim = requestAnimationFrame(run);
  return () => {
    done = true;
    cancel();
  };
};

export const defaultFlowSyncDeps: FlowSyncDeps = {
  api: defaultApi,
  subscribeChannel: defaultSubscribeChannel,
  subscribeSummaries: defaultSubscribeSummaries,
  schedule: flowFrame,
  store: useFlowStore,
};

export interface FlowChannelSync {
  start: () => Promise<void>;
  
  reload: () => Promise<void>;
  
  loadOlder: () => Promise<boolean>;
  
  flush: () => void;
  stop: () => void;
}

export function createFlowChannelSync(channelId: string, deps: FlowSyncDeps = defaultFlowSyncDeps): FlowChannelSync {
  const { api, store } = deps;
  let generation = 0;
  let release: (() => void) | undefined;
  let cancelFrame: (() => void) | undefined;
  let pending: FlowEvent[] = [];
  let peerBatch: FlowPeerReceipt[] = [];
  let live = new Map<string, FlowLiveEvent>();
  let stopped = false;
  let paging = false;

  const unsubscribe = () => {
    release?.();
    release = undefined;
  };

  const subscribe = () => {
    unsubscribe();
    if (stopped) return;
    const gen = generation;
    const cursor = store.getState().channels[channelId]?.lastSeq ?? 0;
    release = deps.subscribeChannel(channelId, cursor, {
      onEvent: (event) => {
        if (gen !== generation || event.channelId !== channelId) return;
        pending.push(event);
        request();
      },
      onLive: (event) => {
        if (gen !== generation || event.channelId !== channelId) return;
        
        if (event.type === "live.member-pool") {
          for (const [key, value] of live)
            if (value.type === "live.pool-item" || value.type === "live.schedules" || value.type === "live.member-pool") live.delete(key);
        }
        const key = flowLiveKey(event);
        const previous = live.get(key);
        if (event.type === "live.schedules" && previous?.type === "live.schedules" && previous.revision >= event.revision) return;
        live.set(key, event);
        request();
      },
      onPeerHistory: (page) => {
        if (gen !== generation || stopped) return;
        peerBatch = [];
        store.getState().updateChannel(channelId, s => mergePeerReceipts(s, page, "initial"));
      },
      onPeerReceipt: (receipt) => {
        if (gen !== generation || stopped) return;
        peerBatch.push(receipt);
        request();
      },
      onReset: () => {
        if (gen === generation) void reload();
      },
    });
  };

  const request = () => {
    if (cancelFrame) return;
    cancelFrame = deps.schedule(() => {
      cancelFrame = undefined;
      flush();
    });
  };

  const flush = () => {
    cancelFrame?.();
    cancelFrame = undefined;
    if (stopped) return;
    const events = pending;
    const peers = peerBatch;
    peerBatch = [];
    const transient = [...live.values()];
    pending = [];
    live = new Map();
    if (!events.length && !transient.length && !peers.length) return;
    const current = store.getState().channels[channelId];
    if (!current?.channel) return;
    if (!isUserVisibleFlowChannelKind(current.channel.kind)) return;
    const result = applyEvents(current, events);
    const next = applyLive(result.state, transient);
    store.getState().setChannel(channelId, peers.length ? mergePeerReceipts(next, { rows: peers }, "live") : next);
    if (result.gap) {
      generation++;
      subscribe();
    }
  };

  const load = async () => {
    const gen = ++generation;
    unsubscribe();
    cancelFrame?.();
    cancelFrame = undefined;
    pending = [];
    live = new Map();
    peerBatch = [];
    store.getState().setChannelLoad(channelId, "loading");
    try {
      let snapshot = await api.snapshot(channelId);
      if (!isUserVisibleFlowChannelKind(snapshot.channel.kind)) {
        
        store.getState().setChannelLoad(channelId, "ready");
        store.getState().setChannel(channelId, applySnapshot({ ...snapshot, events: [], projectedEvents: [], live: [], threads: [], cards: [] }));
        return;
      }
      if (snapshot.channel.kind === "direct" && !snapshot.events.some((event) => event.type === "message.posted")) {
        await api.welcomeDirect(channelId);
        if (gen !== generation || stopped) return;
        snapshot = await api.snapshot(channelId);
      }
      if (gen !== generation || stopped) return;
      store.getState().setChannel(channelId, applySnapshot(snapshot));
      store.getState().setChannelLoad(channelId, "ready");
      subscribe();
    } catch {
      if (gen !== generation || stopped) return;
      store.getState().setChannelLoad(channelId, "error");
    }
  };

  const reload = () => load();

  const loadOlder = async () => {
    const state = store.getState().channels[channelId];
    if (!state?.channel || paging) return false;
    const direct = state.hasMore && state.historyCursor > 1;
    if (!direct && !state.peerCursor) return false;
    paging = true;
    const gen = generation;
    try {
      const [page, peers] = await Promise.all([
        direct ? api.history(channelId, state.historyCursor, FLOW_HISTORY_PAGE) : undefined,
        state.peerCursor ? api.olderPeerReceipts?.(channelId, state.peerCursor) : undefined,
      ]);
      if (gen !== generation || stopped) return false;
      store.getState().updateChannel(channelId, s => {
        const next = page ? prependHistory(s, page) : s;
        return peers ? mergePeerReceipts(next, peers, "older") : next;
      });
      return Boolean(page?.events.length || peers?.rows.length);
    } catch {
      return false;
    } finally {
      paging = false;
    }
  };

  return {
    start: () => {
      stopped = false;
      return load();
    },
    reload,
    loadOlder,
    flush,
    stop: () => {
      flush();
      stopped = true;
      generation++;
      cancelFrame?.();
      cancelFrame = undefined;
      unsubscribe();
    },
  };
}

export interface FlowSync {
  start: () => Promise<void>;
  
  reload: () => Promise<void>;
  stop: () => void;
}


const LIST_RETRY_DELAYS_MS = [500, 1_000, 2_000, 5_000, 10_000];


export function createFlowSync(deps: FlowSyncDeps = defaultFlowSyncDeps, onDirectoryChange?: () => void): FlowSync {
  const { store } = deps;
  let release: (() => void) | undefined;
  let stopped = false;
  let attempt = 0;
  let pendingRead: Set<string> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const clearRetry = () => {
    if (retry === undefined) return;
    clearTimeout(retry);
    retry = undefined;
  };

  
  
  const scheduleRetry = () => {
    if (stopped || retry !== undefined) return;
    const delay =
      LIST_RETRY_DELAYS_MS[Math.min(attempt, LIST_RETRY_DELAYS_MS.length - 1)];
    attempt += 1;
    retry = setTimeout(() => {
      retry = undefined;
      void readList();
    }, delay);
  };

  async function readList() {
    const received = new Set<string>();
    pendingRead = received;
    try {
      const list = await deps.api.listChannels();
      if (received !== pendingRead) return;
      const live = store.getState().summaries;
      const merged = list.map((item) => {
        const streamed = live[item.channelId];
        const updatedDuringRead = received.delete(item.channelId);
        return streamed && (streamed.headSeq > item.headSeq || (updatedDuringRead && streamed.headSeq === item.headSeq))
          ? streamed : item;
      });
      for (const id of received) {
        if (live[id]) merged.push(live[id]);
      }
      store.getState().setSummaries(merged);
      store.getState().setListState("ready");
      attempt = 0;
    } catch {
      if (received !== pendingRead) return;
      store.getState().setListState("error");
      scheduleRetry();
    } finally {
      if (received === pendingRead) pendingRead = undefined;
    }
  }

  return {
    start: async () => {
      stopped = false;
      attempt = 0;
      store.getState().setListState("loading");
      
      release = deps.subscribeSummaries({
        onSummary: (summary) => {
          if (stopped) return;
          pendingRead?.add(summary.channelId);
          store.getState().upsertSummary(summary);
        },
        onDirectoryChange,
        onBotWorkSnapshot: (agentIds) => {
          if (!stopped) store.getState().setBusyBots(agentIds);
        },
        onBotWorkChanged: (agentId, busy) => {
          if (!stopped) store.getState().setBotBusy(agentId, busy);
        },
        onReset: () => {
          if (!stopped) void readList();
        },
      });
      await readList();
    },
    reload: async () => {
      if (stopped) return;
      clearRetry();
      attempt = 0;
      await readList();
    },
    stop: () => {
      stopped = true;
      pendingRead = undefined;
      clearRetry();
      release?.();
      release = undefined;
    },
  };
}
