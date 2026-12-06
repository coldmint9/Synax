import { create } from "zustand";
import { isUserVisibleFlowChannelKind } from "../../../../../packages/contracts/flow";
import type { FlowDirectoryEntry } from "../../../../../packages/contracts/flow";
import { emptyChannelState } from "./flow-reducers";
import type {
  FlowChannelState,
  FlowChannelSummary,
  FlowOutboxItem,
} from "./flow-types";

export type FlowListTab = "group" | "direct";
export type FlowLoadState = "idle" | "loading" | "ready" | "error";

export type FlowDrawerTab = "members" | "threads" | "audit" | "settings" | "inbox";

export interface FlowDrawerState {
  open: boolean;
  
  threadId: string | null;
  resultRunId?: string | null;
  tab: FlowDrawerTab;
}

export interface FlowStoreState {
  summaries: Record<string, FlowChannelSummary>;
  
  busyBotIds: ReadonlySet<string> | null;
  
  hiddenChannelIds: Record<string, true>;
  listState: FlowLoadState;
  activeChannelId: string | null;
  
  channels: Record<string, FlowChannelState>;
  channelLoad: Record<string, FlowLoadState>;
  outbox: Record<string, FlowOutboxItem>;
  tab: FlowListTab;
  replyTo: string | null;
  
  scopeProjectByTarget: Record<string, string>;
  
  scopeProjectByChannel: Record<string, string>;
  drawer: FlowDrawerState;
  
  directory: FlowDirectoryEntry[] | null;

  setListState: (state: FlowLoadState) => void;
  setSummaries: (summaries: FlowChannelSummary[]) => void;
  upsertSummary: (summary: FlowChannelSummary) => void;
  setBusyBots: (agentIds: string[]) => void;
  setBotBusy: (agentId: string, busy: boolean) => void;
  setActiveChannel: (channelId: string | null) => void;
  
  removeChannel: (channelId: string) => void;
  setChannelLoad: (channelId: string, state: FlowLoadState) => void;
  



  applyReadPosition: (channelId: string, readSeq: number) => void;
  
  setChannel: (channelId: string, next: FlowChannelState) => void;
  updateChannel: (channelId: string, fn: (state: FlowChannelState) => FlowChannelState) => void;
  putOutbox: (item: FlowOutboxItem) => void;
  removeOutbox: (clientMessageId: string) => void;
  setTab: (tab: FlowListTab) => void;
  setReplyTo: (threadId: string | null) => void;
  setScopeProject: (channelId: string, projectId: string) => void;
  setWorkspaceScope: (key: string | null, projectId: string) => void;
  setDrawer: (drawer: Partial<FlowDrawerState>) => void;
  setDirectory: (directory: FlowDirectoryEntry[]) => void;
  reset: () => void;
}

export type FlowWorkspaceScope = { threadId: string } | { channelId: string; channelKind?: string };


export function flowWorkspaceScopeKey(scope: FlowWorkspaceScope): string | null {
  
  
  if ("channelId" in scope) {
    if (scope.channelKind && !isUserVisibleFlowChannelKind(scope.channelKind)) return null;
    return `direct:${scope.channelId}`;
  }
  return scope.threadId ? `thread:${scope.threadId}` : null;
}












export function rehangGroupWorkspaceMemory(
  state: Pick<FlowStoreState, "scopeProjectByChannel" | "scopeProjectByTarget">,
  input: { groupId: string; directIds?: readonly string[]; threadIds?: readonly string[] },
): Pick<FlowStoreState, "scopeProjectByChannel" | "scopeProjectByTarget"> | null {
  const projectId = state.scopeProjectByChannel[input.groupId];
  if (!projectId) return null;
  const targets = [
    ...(input.directIds ?? []).map((id) => `direct:${id}`),
    ...(input.threadIds ?? []).map((id) => `thread:${id}`),
  ];
  if (!targets.length) return null;
  let changed = false;
  const scopeProjectByTarget = { ...state.scopeProjectByTarget };
  for (const key of targets) {
    if (!scopeProjectByTarget[key]) {
      scopeProjectByTarget[key] = projectId;
      changed = true;
    }
  }
  return changed ? { scopeProjectByChannel: state.scopeProjectByChannel, scopeProjectByTarget } : null;
}

export function unmigratableWorkspaceScopes(state: Pick<FlowStoreState, "scopeProjectByChannel" | "scopeProjectByTarget" | "hiddenChannelIds">): string[] {
  return Object.keys(state.scopeProjectByChannel).filter((channelId) => {
    if (!state.hiddenChannelIds[channelId]) return false;
    const projectId = state.scopeProjectByChannel[channelId];
    return !Object.values(state.scopeProjectByTarget).includes(projectId);
  });
}

function visibleSummaries(list: FlowChannelSummary[]): Record<string, FlowChannelSummary> {
  const summaries: Record<string, FlowChannelSummary> = {};
  for (const item of list) {
    if (isUserVisibleFlowChannelKind(item.kind)) summaries[item.channelId] = item;
  }
  return summaries;
}





function discoverHiddenGroupIds(
  state: Pick<FlowStoreState, "hiddenChannelIds" | "directory">,
  list: readonly FlowChannelSummary[] = [],
): Record<string, true> {
  const hidden = { ...state.hiddenChannelIds };
  for (const item of list) {
    if (isUserVisibleFlowChannelKind(item.kind)) delete hidden[item.channelId];
    else hidden[item.channelId] = true;
  }
  for (const entry of state.directory ?? []) {
    for (const channel of entry.channels) {
      if (!isUserVisibleFlowChannelKind(channel.kind)) hidden[channel.channelId] = true;
    }
  }
  return hidden;
}

function directIdsForGroup(directory: FlowDirectoryEntry[] | null | undefined, groupId: string): string[] {
  return (directory ?? []).flatMap((entry) =>
    entry.channels.some((channel) => channel.channelId === groupId) && entry.directChannelId
      ? [entry.directChannelId]
      : [],
  );
}

function threadIdsForGroup(channels: FlowStoreState["channels"] | undefined, groupId: string): string[] {
  const ids: string[] = [];
  for (const channel of Object.values(channels ?? {})) {
    for (const thread of Object.values(channel.threads ?? {})) {
      if (thread.channelId === groupId) ids.push(thread.id);
    }
  }
  return ids;
}

function rehangHiddenGroups(
  state: Pick<FlowStoreState, "scopeProjectByChannel" | "scopeProjectByTarget" | "directory" | "channels">,
  hiddenChannelIds: Record<string, true>,
): Pick<FlowStoreState, "scopeProjectByChannel" | "scopeProjectByTarget"> {
  let scopeProjectByTarget = state.scopeProjectByTarget;
  let scopeProjectByChannel = state.scopeProjectByChannel;
  for (const groupId of Object.keys(hiddenChannelIds)) {
    const hung = rehangGroupWorkspaceMemory(
      { scopeProjectByChannel, scopeProjectByTarget },
      {
        groupId,
        directIds: directIdsForGroup(state.directory, groupId),
        threadIds: threadIdsForGroup(state.channels, groupId),
      },
    );
    if (hung) {
      scopeProjectByTarget = hung.scopeProjectByTarget;
      scopeProjectByChannel = hung.scopeProjectByChannel;
    }
  }
  return { scopeProjectByChannel, scopeProjectByTarget };
}

export function isHiddenFlowChannel(channelId: string, state: Pick<FlowStoreState, "summaries" | "hiddenChannelIds"> = useFlowStore.getState()): boolean {
  if (state.hiddenChannelIds[channelId]) return true;
  const summary = state.summaries[channelId];
  return Boolean(summary && !isUserVisibleFlowChannelKind(summary.kind));
}

const initial = {
  summaries: {},
  busyBotIds: null,
  hiddenChannelIds: {} as Record<string, true>,
  listState: "idle" as FlowLoadState,
  activeChannelId: null,
  channels: {},
  channelLoad: {},
  outbox: {},
  tab: "direct" as FlowListTab,
  replyTo: null,
  scopeProjectByTarget: {} as Record<string, string>,
  scopeProjectByChannel: {} as Record<string, string>,
  drawer: { open: false, threadId: null, tab: "members" as FlowDrawerTab },
  directory: null,
};

function pruneOutbox(outbox: Record<string, FlowOutboxItem>, channel: FlowChannelState): Record<string, FlowOutboxItem> {
  let next = outbox;
  for (const id of Object.keys(outbox)) {
    const item = outbox[id];
    if (item.channelId !== channel.channelId) continue;
    
    const echoed = Boolean(channel.clientIds[id]);
    const passed = item.status === "settled" && item.seq !== undefined && channel.lastSeq >= item.seq;
    if (!echoed && !passed) continue;
    if (next === outbox) next = { ...outbox };
    delete next[id];
  }
  return next;
}

export const useFlowStore = create<FlowStoreState>((set) => ({
  ...initial,

  setListState: (listState) => set({ listState }),
  setSummaries: (list) =>
    set((s) => {
      const hiddenChannelIds = discoverHiddenGroupIds(s, list);
      const hung = rehangHiddenGroups(s, hiddenChannelIds);
      return { summaries: visibleSummaries(list), hiddenChannelIds, ...hung };
    }),
  upsertSummary: (summary) =>
    set((s) => {
      if (!isUserVisibleFlowChannelKind(summary.kind)) {
        const summaries = { ...s.summaries };
        delete summaries[summary.channelId];
        const hiddenChannelIds: Record<string, true> = { ...s.hiddenChannelIds, [summary.channelId]: true };
        return { summaries, hiddenChannelIds, ...rehangHiddenGroups(s, hiddenChannelIds) };
      }
      const prev = s.summaries[summary.channelId];
      if (prev && prev.headSeq > summary.headSeq) return s;
      const hiddenChannelIds = { ...s.hiddenChannelIds };
      delete hiddenChannelIds[summary.channelId];
      return { summaries: { ...s.summaries, [summary.channelId]: summary }, hiddenChannelIds };
    }),
  applyReadPosition: (channelId, readSeq) =>
    set((s) => {
      const summary = s.summaries[channelId];
      const channel = s.channels[channelId];
      
      const summaries =
        summary && summary.unread > 0 && summary.headSeq <= readSeq
          ? { ...s.summaries, [channelId]: { ...summary, unread: 0 } }
          : s.summaries;
      const channels =
        channel && channel.readSeq < readSeq
          ? { ...s.channels, [channelId]: { ...channel, readSeq } }
          : s.channels;
      return summaries === s.summaries && channels === s.channels ? s : { summaries, channels };
    }),
  setBusyBots: (agentIds) => set({ busyBotIds: new Set(agentIds) }),
  setBotBusy: (agentId, busy) =>
    set((s) => {
      if (!s.busyBotIds || s.busyBotIds.has(agentId) === busy) return s;
      const busyBotIds = new Set(s.busyBotIds);
      if (busy) busyBotIds.add(agentId);
      else busyBotIds.delete(agentId);
      return { busyBotIds };
    }),
  setActiveChannel: (activeChannelId) =>
    set((s) => ({
      activeChannelId,
      replyTo: null,
      drawer: { ...s.drawer, threadId: null, resultRunId: null },
    })),
  removeChannel: (channelId) =>
    set((s) => {
      const summaries = { ...s.summaries };
      const hiddenChannelIds = { ...s.hiddenChannelIds };
      const channels = { ...s.channels };
      const channelLoad = { ...s.channelLoad };
      delete summaries[channelId];
      delete hiddenChannelIds[channelId];
      delete channels[channelId];
      delete channelLoad[channelId];
      const outbox: Record<string, FlowOutboxItem> = {};
      for (const [id, item] of Object.entries(s.outbox)) if (item.channelId !== channelId) outbox[id] = item;
      
      const scopeProjectByChannel = { ...s.scopeProjectByChannel };
      delete scopeProjectByChannel[channelId];
      const scopeProjectByTarget = { ...s.scopeProjectByTarget };
      delete scopeProjectByTarget[`direct:${channelId}`];
      
      const wasActive = s.activeChannelId === channelId;
      return {
        summaries,
        hiddenChannelIds,
        channels,
        channelLoad,
        outbox,
        scopeProjectByChannel,
        scopeProjectByTarget,
        activeChannelId: wasActive ? null : s.activeChannelId,
        replyTo: wasActive ? null : s.replyTo,
        drawer: wasActive ? { ...s.drawer, open: false, threadId: null, resultRunId: null } : s.drawer,
      };
    }),
  setChannelLoad: (channelId, state) =>
    set((s) => (s.channelLoad[channelId] === state ? s : { channelLoad: { ...s.channelLoad, [channelId]: state } })),
  setChannel: (channelId, next) =>
    set((s) => {
      if (next.channel && !isUserVisibleFlowChannelKind(next.channel.kind)) {
        const channels = { ...s.channels };
        delete channels[channelId];
        const hiddenChannelIds: Record<string, true> = { ...s.hiddenChannelIds, [channelId]: true };
        return { channels, hiddenChannelIds, ...rehangHiddenGroups({ ...s, channels }, hiddenChannelIds) };
      }
      return s.channels[channelId] === next
        ? s
        : { channels: { ...s.channels, [channelId]: next }, outbox: pruneOutbox(s.outbox, next) };
    }),
  updateChannel: (channelId, fn) =>
    set((s) => {
      const prev = s.channels[channelId] ?? emptyChannelState(channelId);
      const next = fn(prev);
      if (next === prev) return s;
      return { channels: { ...s.channels, [channelId]: next }, outbox: pruneOutbox(s.outbox, next) };
    }),
  putOutbox: (item) => set((s) => ({ outbox: { ...s.outbox, [item.clientMessageId]: item } })),
  removeOutbox: (id) =>
    set((s) => {
      if (!s.outbox[id]) return s;
      const outbox = { ...s.outbox };
      delete outbox[id];
      return { outbox };
    }),
  setTab: (tab) => set({ tab }),
  setReplyTo: (replyTo) => set({ replyTo }),
  setScopeProject: (channelId, projectId) =>
    set((s) => {
      if (s.hiddenChannelIds[channelId]) return s;
      const kind = s.summaries[channelId]?.kind ?? s.channels[channelId]?.channel?.kind;
      const key = flowWorkspaceScopeKey({ channelId, channelKind: kind });
      if (!key) return s;
      const already = (s.scopeProjectByTarget[key] ?? s.scopeProjectByChannel[channelId]) === projectId;
      if (already) return s;
      return {
        scopeProjectByTarget: { ...s.scopeProjectByTarget, [key]: projectId },
        scopeProjectByChannel: { ...s.scopeProjectByChannel, [channelId]: projectId },
      };
    }),
  setWorkspaceScope: (key, projectId) =>
    set((s) => {
      if (!key) return s;
      if (s.scopeProjectByTarget[key] === projectId) return s;
      return { scopeProjectByTarget: { ...s.scopeProjectByTarget, [key]: projectId } };
    }),
  setDrawer: (drawer) => set((s) => ({
    drawer: { ...s.drawer, ...(drawer.threadId !== undefined ? { resultRunId: null } : {}), ...drawer },
  })),
  setDirectory: (directory) =>
    set((s) => {
      const hiddenChannelIds = discoverHiddenGroupIds({ ...s, directory });
      const hung = rehangHiddenGroups({ ...s, directory }, hiddenChannelIds);
      return { directory, hiddenChannelIds, ...hung };
    }),
  reset: () => set({ ...initial }),
}));

export type FlowStore = typeof useFlowStore;
