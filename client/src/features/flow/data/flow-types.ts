



import type {
  FlowActivityCounts,
  FlowActivityPoint,
  FlowCard,
  FlowChannel,
  FlowChannelSummary,
  FlowEvent,
  FlowEventOf,
  FlowMember,
  FlowPeerReceipt,
  FlowMemberWorkStatus,
  FlowMemberSchedulesEvent,
  FlowMessageAttachment,
  FlowThread,
  FlowWorkStage,
} from "../../../../../packages/contracts/flow";

export type {
  FlowActivityCounts,
  FlowActivityKind,
  FlowActivityPoint,
  FlowActor,
  FlowCard,
  FlowCardActionKind,
  FlowCardAnswers,
  FlowCardKind,
  FlowChannel,
  FlowChannelKind,
  FlowChannelSummary,
  FlowChoiceQuestion,
  FlowCreateChannelRequest,
  FlowEvent,
  FlowEventOf,
  FlowEventsPage,
  FlowLiveEvent,
  FlowMember,
  FlowMemberWorkStatus,
  FlowMessageAttachment,
  FlowSnapshot,
  FlowStep,
  FlowThread,
  FlowThreadControl,
  FlowThreadDetail,
  FlowThreadStatus,
  FlowWorkStage,
} from "../../../../../packages/contracts/flow";
export { flowCardSummary, flowLiveKey } from "../../../../../packages/contracts/flow";








export type FlowRowEvent =
  | FlowEventOf<"message.posted">
  | FlowEventOf<"card.posted">
  | FlowEventOf<"member.joined">
  | FlowEventOf<"member.left">;

export const FLOW_ROW_EVENT_TYPES: ReadonlySet<FlowEvent["type"]> = new Set([
  "message.posted",
  "card.posted",
  "member.joined",
  "member.left",
]);


export const FLOW_WINDOW_MAX = 400;

export const memberDeliveryKey = (agentId: string, threadId?: string) => JSON.stringify([agentId, threadId]);

export interface FlowRouteReceipt {
  label: string;
  deliveryTarget?: FlowEventOf<"route.decided">["payload"]["deliveryTarget"];
  action: FlowEventOf<"route.decided">["payload"]["action"];
  threadId?: string;
  agentId?: string;
}

export interface FlowLiveCard {
  
  percent?: number;
  activity?: string;
  points?: FlowActivityPoint[];
  counts?: FlowActivityCounts;
}


export interface FlowMemberWork {
  agentId: string;
  sessionId: string;
  status: Exclude<FlowMemberWorkStatus, "idle">;
  stage?: FlowWorkStage;
  activity?: string;
  points?: FlowActivityPoint[];
  counts?: FlowActivityCounts;
  since?: string;
}


export interface FlowChannelState {
  channelId: string;
  channel: FlowChannel | null;
  members: FlowMember[];
  
  people: Record<string, FlowMember>;
  
  window: FlowRowEvent[];
  
  projectedWindow: FlowRowEvent[];
  peerReceipts: FlowPeerReceipt[];
  peerCursor?: string;
  
  lastSeq: number;
  
  hasMore: boolean;
  




  historyCursor: number;
  
  tailTrimmed: boolean;
  cards: Record<string, FlowCard>;
  threads: Record<string, FlowThread>;
  
  receipts: Record<string, FlowRouteReceipt[]>;
  
  delivered: Record<string, readonly string[]>;
  
  clientIds: Record<string, string>;
  liveCards: Record<string, FlowLiveCard>;
  
  memberWork: Record<string, FlowMemberWork>;
  memberSchedules?: Record<string, FlowMemberSchedulesEvent>;
  




  settled: Record<string, number>;
  typing: Record<string, true>;
  busy: Record<string, true>;
  readSeq: number;
}

export type FlowOutboxStatus = "sending" | "failed" | "settled";

import type { FlowMessageOptions } from "../../../../../packages/contracts/flow";

export interface FlowOutboxItem {
  clientMessageId: string;
  channelId: string;
  
  projectId?: string;
  
  text: string;
  
  attachments?: FlowMessageAttachment[];
  replyToThreadId?: string;
  
  options?: FlowMessageOptions;
  createdAt: number;
  attempts: number;
  status: FlowOutboxStatus;
  seq?: number;
}


export function flowSummaryFromChannel(channel: FlowChannel): FlowChannelSummary {
  return {
    channelId: channel.id,
    projectId: channel.projectId,
    name: channel.name,
    kind: channel.kind,
    headSeq: channel.headSeq,
    lastPreview: "",
    unread: 0,
    activeThreads: 0,
  };
}
