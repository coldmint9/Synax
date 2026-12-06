import { jsonRequest } from "./jsonRequest";
import { apiRequest } from "./origin";
import { subscribeObservation } from "./realtime";
import type { ObservationNotice } from "./realtime/connection";
import {
  FLOW_API_PREFIX,
  FLOW_STREAM_EVENTS,
  type FlowCardActionRequest,
  type FlowCardActionResponse,
  type FlowChannel,
  type FlowChannelSummary,
  type FlowCreateChannelRequest,
  type FlowCreateMemberRequest,
  type FlowCreateMemberResponse,
  type FlowDirectoryEntry,
  type FlowEvent,
  type FlowEventsPage,
  type FlowLiveEvent,
  type FlowMemberSchedulesEvent,
  type FlowMember,
  type FlowMemberBoard,
  type FlowMemberConfig,
  type FlowPatchMemberRequest,
  type FlowPatchChannelRequest,
  type FlowUpsertMemberRequest,
  type FlowPostMessageRequest,
  type FlowPostMessageResponse,
  type FlowSnapshot,
  type FlowPeerReceipt, type FlowPeerPage, type FlowPeerMessage,
  type FlowThreadControlRequest,
  type FlowThreadDetail,
} from "../../../../packages/contracts/flow";

const enc = encodeURIComponent;
const channelBase = (channelId: string) => `${FLOW_API_PREFIX}/channels/${enc(channelId)}`;
const json = (body: unknown) => JSON.stringify(body);






export const flowApi = {
  
  listChannels: (init?: { signal?: AbortSignal }) =>
    apiRequest<{ channels: FlowChannelSummary[] }>(`${FLOW_API_PREFIX}/channels`, {
      silent: true,
      signal: init?.signal,
    }).then((body) => body.channels ?? []),

  createChannel: (request: FlowCreateChannelRequest) =>
    apiRequest<FlowChannel>(`${FLOW_API_PREFIX}/channels`, jsonRequest("POST", request, { silent: true })),

  listMembers: (channelId: string) =>
    apiRequest<{ members: FlowMember[] }>(`${channelBase(channelId)}/members`, { silent: true }).then((body) => body.members ?? []),

  
  upsertMember: (channelId: string, agentId: string, config: FlowUpsertMemberRequest) =>
    apiRequest<FlowMember>(`${channelBase(channelId)}/members/${enc(agentId)}`, jsonRequest("PUT", config, { silent: true })),

  
  joinMember: (channelId: string, agentId: string) =>
    apiRequest<FlowMember>(`${channelBase(channelId)}/members`, jsonRequest("POST", { agentId }, { silent: true })),

  
  directory: () =>
    apiRequest<{ members: FlowDirectoryEntry[] }>(`${FLOW_API_PREFIX}/members`, { silent: true }).then((body) => body.members ?? []),

  
  createMember: (request: FlowCreateMemberRequest) =>
    apiRequest<FlowCreateMemberResponse>(`${FLOW_API_PREFIX}/members`, jsonRequest("POST", request, { silent: true })),

  
  updateMember: (agentId: string, config: FlowMemberConfig) =>
    apiRequest<FlowMember>(`${FLOW_API_PREFIX}/members/${enc(agentId)}`, jsonRequest("PUT", config, { silent: true })),

  patchMember: (agentId: string, changes: FlowPatchMemberRequest) =>
    apiRequest<FlowMember>(`${FLOW_API_PREFIX}/members/${enc(agentId)}`, jsonRequest("PATCH", changes, { silent: true })),

  
  deleteMember: (agentId: string) =>
    apiRequest<{ removed: string }>(`${FLOW_API_PREFIX}/members/${enc(agentId)}`, { method: "DELETE", silent: true }),

  




  openDirect: (agentId: string, projectId?: string) =>
    apiRequest<FlowChannel>(`${FLOW_API_PREFIX}/members/${enc(agentId)}/direct`, jsonRequest("POST", projectId ? { projectId } : {})),

  removeMember: (channelId: string, agentId: string) =>
    apiRequest<{ removed: string }>(`${channelBase(channelId)}/members/${enc(agentId)}`, {
      method: "DELETE",
      silent: true,
    }),

  patchChannel: (channelId: string, patch: FlowPatchChannelRequest) =>
    apiRequest<FlowChannel>(channelBase(channelId), jsonRequest("PATCH", patch, { silent: true })),

  
  deleteChannel: (channelId: string, options: { force?: boolean } = {}) =>
    apiRequest<{ removed: string }>(`${channelBase(channelId)}${options.force ? "?force=1" : ""}`, {
      method: "DELETE",
      silent: true,
    }),

  



  clearChannelHistory: (channelId: string) =>
    apiRequest<{ headSeq: number; floorSeq: number }>(`${channelBase(channelId)}/clear-history`, {
      method: "POST",
    }),

  snapshot: (channelId: string, init?: { signal?: AbortSignal }) =>
    apiRequest<FlowSnapshot>(`${channelBase(channelId)}/snapshot`, { silent: true, signal: init?.signal }),

  olderPeerReceipts: (channelId: string, before: string) =>
    apiRequest<FlowPeerPage>(`${channelBase(channelId)}/peer-history?before=${enc(before)}`, { silent: true }),

  peerConversation: (channelId: string, peer: string, before?: string) => {
    const query = new URLSearchParams();
    query.set("peer", peer);
    if (before) query.set("before", before);
    return apiRequest<FlowPeerPage<FlowPeerMessage>>(`${channelBase(channelId)}/peer-history?${query}`, { silent: true });
  },

  welcomeDirect: (channelId: string) =>
    apiRequest<{ ok: true }>(`${channelBase(channelId)}/welcome`, { method: "POST", silent: true }),

  history: (channelId: string, before: number, limit = 50) =>
    apiRequest<FlowEventsPage>(`${channelBase(channelId)}/events?before=${before}&limit=${limit}`, { silent: true }),

  postMessage: (channelId: string, request: FlowPostMessageRequest, init?: { signal?: AbortSignal }) =>
    apiRequest<FlowPostMessageResponse>(`${channelBase(channelId)}/messages`, {
      method: "POST",
      body: json(request),
      silent: true,
      signal: init?.signal,
    }),

  cardAction: (channelId: string, cardId: string, request: FlowCardActionRequest) =>
    apiRequest<FlowCardActionResponse>(`${channelBase(channelId)}/cards/${enc(cardId)}/actions`, jsonRequest("POST", request, { silent: true })),

  markRead: (channelId: string, seq: number) =>
    apiRequest<{ readSeq: number }>(`${channelBase(channelId)}/read`, jsonRequest("POST", { seq }, { silent: true })),

  thread: (threadId: string, resultRunId?: string) =>
    apiRequest<FlowThreadDetail>(`${FLOW_API_PREFIX}/threads/${enc(threadId)}${resultRunId ? `?resultRunId=${enc(resultRunId)}` : ""}`, { silent: true }),

  controlThread: (threadId: string, request: FlowThreadControlRequest) =>
    apiRequest<FlowThreadDetail>(`${FLOW_API_PREFIX}/threads/${enc(threadId)}/control`, jsonRequest("POST", request, { silent: true })),

  

  setScheduleEnabled: (channelId: string, source: string, key: string, enabled: boolean) =>
    apiRequest<FlowMemberSchedulesEvent>(`${channelBase(channelId)}/schedules/${enc(source)}/${enc(key)}`, jsonRequest("PATCH", { enabled }, { silent: true })),

  board: (channelId: string, agentId: string) =>
    apiRequest<FlowMemberBoard>(`${channelBase(channelId)}/members/${enc(agentId)}/board`, { silent: true }),
};

export type FlowApi = typeof flowApi;



export interface FlowChannelStreamHandlers {
  onPeerHistory?: (page: FlowPeerPage) => void;
  onPeerReceipt?: (receipt: FlowPeerReceipt) => void;
  onEvent: (event: FlowEvent) => void;
  onLive: (event: FlowLiveEvent) => void;
  onReset: () => void;
  onOpen?: () => void;
  
  onError?: (fatal: boolean) => void;
}

export interface FlowSummaryStreamHandlers {
  onDirectoryChange?: () => void;
  onSummary: (summary: FlowChannelSummary) => void;
  onBotWorkSnapshot?: (agentIds: string[]) => void;
  onBotWorkChanged?: (agentId: string, busy: boolean) => void;
  
  onReset?: () => void;
  onError?: (fatal: boolean) => void;
}

export type FlowSubscribe = (path: string, notify: (notice: ObservationNotice) => void, cursor?: string) => () => void;

function parse<T>(data: string): T | undefined {
  try {
    return JSON.parse(data) as T;
  } catch {
    return undefined;
  }
}






export function subscribeFlowChannel(
  channelId: string,
  cursor: number,
  handlers: FlowChannelStreamHandlers,
  subscribe: FlowSubscribe = subscribeObservation,
): () => void {
  return subscribe(
    `${channelBase(channelId)}/stream`,
    (notice) => {
      if (notice.type === "open") return handlers.onOpen?.();
      if (notice.type === "error") return handlers.onError?.(!notice.retryable);
      if (notice.type !== "event") return;
      if (notice.event === FLOW_STREAM_EVENTS.event) {
        const event = parse<FlowEvent>(notice.data);
        if (event && typeof event.seq === "number") handlers.onEvent(event);
      } else if (notice.event === FLOW_STREAM_EVENTS.peerHistory) {
        const page = parse<FlowPeerPage>(notice.data);
        if (page && Array.isArray(page.rows)) handlers.onPeerHistory?.(page);
      } else if (notice.event === FLOW_STREAM_EVENTS.peerReceipt) {
        const receipt = parse<FlowPeerReceipt>(notice.data);
        if (receipt) handlers.onPeerReceipt?.(receipt);
      } else if (notice.event === FLOW_STREAM_EVENTS.live) {
        const event = parse<FlowLiveEvent>(notice.data);
        if (event) handlers.onLive(event);
      } else if (notice.event === FLOW_STREAM_EVENTS.reset) {
        handlers.onReset();
      }
    },
    String(cursor),
  );
}


export function subscribeFlowSummaries(
  handlers: FlowSummaryStreamHandlers,
  subscribe: FlowSubscribe = subscribeObservation,
): () => void {
  return subscribe(`${FLOW_API_PREFIX}/stream`, (notice) => {
    if (notice.type === "open") return handlers.onDirectoryChange?.();
    if (notice.type === "error") return handlers.onError?.(!notice.retryable);
    if (notice.type !== "event") return;
    if (notice.event === FLOW_STREAM_EVENTS.directoryChanged) return handlers.onDirectoryChange?.();
    if (notice.event === FLOW_STREAM_EVENTS.reset) return handlers.onReset?.();
    if (notice.event === FLOW_STREAM_EVENTS.botWorkSnapshot) {
      const ids = parse<unknown>(notice.data);
      if (Array.isArray(ids) && ids.every((id) => typeof id === "string")) handlers.onBotWorkSnapshot?.(ids);
      return;
    }
    if (notice.event === FLOW_STREAM_EVENTS.botWorkChanged) {
      const change = parse<{ agentId?: unknown; busy?: unknown }>(notice.data);
      if (typeof change?.agentId === "string" && typeof change.busy === "boolean")
        handlers.onBotWorkChanged?.(change.agentId, change.busy);
      return;
    }
    if (notice.event !== FLOW_STREAM_EVENTS.summary) return;
    const summary = parse<FlowChannelSummary>(notice.data);
    if (summary && typeof summary.channelId === "string") handlers.onSummary(summary);
  });
}
