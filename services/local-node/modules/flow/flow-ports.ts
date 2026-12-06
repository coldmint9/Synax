




import type {
  FlowActor,
  FlowCardActionRequest,
  FlowCardActionResponse,
  FlowChannel,
  FlowChannelKind,
  FlowEvent,
  FlowEventPayloadMap,
  FlowEventType,
  FlowLiveEvent,
  FlowMember,
  FlowPatchChannelRequest,
  FlowThread,
  FlowThreadControlRequest,
  FlowThreadDetail,
} from "../../../../packages/contracts/flow.js";


export type FlowChannelPatch = FlowPatchChannelRequest;




export type FlowAppendDraft = {
  [K in FlowEventType]: {
    type: K;
    actor: FlowActor;
    payload: FlowEventPayloadMap[K];
    




    idempotencyKey?: string;
  };
}[FlowEventType];

export interface FlowAppendResult {
  
  events: FlowEvent[];
  
  duplicates: boolean[];
  headSeq: number;
}

export interface FlowReadQuery {
  channelId: string;
  
  after?: number;
  
  before?: number;
  




  limit?: number;
}

export interface FlowReadResult {
  events: FlowEvent[];
  headSeq: number;
  
  floorSeq: number;
}


export interface FlowMetaRecord<T = unknown> {
  key: string;
  value: T;
  version: number;
}

export class FlowLedgerError extends Error {
  constructor(
    message: string,
    readonly code:
      | "NOT_FOUND"
      | "IDEMPOTENCY_CONFLICT"
      | "VERSION_CONFLICT"
      | "VALIDATION"
      
      | "PAYLOAD_TOO_LARGE"
      | "UNAVAILABLE",
  ) {
    super(message);
    this.name = "FlowLedgerError";
  }
}










export type FlowChannelDraft = Omit<FlowChannel, "headSeq" | "createdAt" | "kind"> & { kind: FlowChannelKind };

export interface FlowLedger {
  createChannel(input: { channel: FlowChannelDraft; members: FlowMember[] }): Promise<FlowChannel>;
  getChannel(channelId: string): Promise<FlowChannel>;
  
  listChannels(projectId?: string): Promise<FlowChannel[]>;
  patchChannel(channelId: string, patch: FlowChannelPatch): Promise<FlowChannel>;
  
  deleteChannel(channelId: string): Promise<void>;
  





  clearChannelHistory(channelId: string): Promise<{ headSeq: number; floorSeq: number }>;
  listMembers(channelId: string): Promise<FlowMember[]>;
  putMember(channelId: string, member: FlowMember): Promise<void>;
  removeMember(channelId: string, agentId: string): Promise<void>;

  
  append(channelId: string, drafts: FlowAppendDraft[]): Promise<FlowAppendResult>;
  read(query: FlowReadQuery): Promise<FlowReadResult>;

  
  getMeta<T>(channelId: string, key: string): Promise<FlowMetaRecord<T> | null>;
  
  listMeta<T>(channelId: string, prefix: string): Promise<Array<FlowMetaRecord<T>>>;
  



  putMeta<T>(channelId: string, key: string, value: T, expectedVersion: number): Promise<number>;
}




export interface FlowAppendSignal {
  channelId: string;
  projectId: string;
  events: FlowEvent[];
}

export interface FlowSignals {
  onDirectoryChange(listener: (projectId: string) => void): () => void;
  emitDirectoryChange(projectId: string): void;
  onAppend(listener: (signal: FlowAppendSignal) => void): () => void;
  emitAppend(signal: FlowAppendSignal): void;
  onLive(listener: (event: FlowLiveEvent) => void): () => void;
  emitLive(event: FlowLiveEvent): void;
}







export interface FlowOrchestrator {
  start(): Promise<void>;
  stop(): Promise<void>;
  handleCardAction(channelId: string, cardId: string, request: FlowCardActionRequest): Promise<FlowCardActionResponse>;
  controlThread(threadId: string, request: FlowThreadControlRequest): Promise<FlowThreadDetail>;
  



  discardChannelWork(channelId: string): Promise<number>;
  threadDetail(threadId: string, resultRunId?: string): Promise<FlowThreadDetail>;
  
  liveValues(channelId: string): FlowLiveEvent[];
}




export interface FlowRouteDecision {
  channelId: string;
  messageIds: string[];
  action: "new_thread" | "continue" | "reply" | "control" | "clarify" | "answer";
  
  capabilityId?: string;
  threadId?: string;
  
  role?: string;
  




  projectId?: string;
  



  candidateProjects?: Array<{ id: string; name: string }>;
  
  pendingMode?: NonNullable<FlowThread["mode"]>;
  
  agentId?: string;
  
  stopFirst?: boolean;
  
  correction?: boolean;
  focus?: string;
  
  control?: "pause" | "resume" | "stop";
  
  candidateThreadIds?: string[];
  
  replyKind?: "status_digest" | "smalltalk";
  
  replyText?: string;
  confidence: number;
  
  source: "fast" | "model" | "fallback";
}


export interface FlowRoutingIndex {
  
  threadIndex(channelId: string): Promise<FlowThread[]>;
}






export interface FlowDecisionApplier {
  apply(decision: FlowRouteDecision): Promise<void>;
}
