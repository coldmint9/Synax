








export type FlowChannelKind = "container" | "direct";





export type FlowStoredChannelKind = FlowChannelKind | "group";


export function isCollaborationFlowChannelKind(kind: FlowStoredChannelKind | string): boolean {
  return kind === "container" || kind === "group";
}

export function isUserVisibleFlowChannelKind(kind: FlowStoredChannelKind | string): boolean {
  return kind === "direct";
}






export function normalizeFlowChannelKind(kind: FlowStoredChannelKind): FlowChannelKind {
  return kind === "direct" ? "direct" : "container";
}


export function isUserVisibleFlowEvent(event: { type: string; payload?: unknown }): boolean {
  
  
  if (event.type !== "message.posted") return true;
  const payload = event.payload;
  if (!payload || typeof payload !== "object") return true;
  return !(payload as { peer?: unknown }).peer;
}








export const FLOW_PEER_PEEK_TOOL_ID = "peer.peek";
export const FLOW_PEER_PEEK_STATUS = "service" as const;

export const FLOW_PEER_PEEK_MAX_THREADS = 5;

export const FLOW_PEER_PEEK_MAX_CHARS = 2400;
export interface FlowPeerPeekRequest {
  to: { agentId: string };
  threadId?: string;
}
export interface FlowPeerPeekThread {
  threadId: string;
  title: string;
  status: FlowThreadStatus;
  brief: string;
  updatedAt: string;
  closedAt?: string;
  
  result?: { outcome: FlowThreadOutcome; conclusion: string; at: string };
}
export type FlowPeerPeekResult =
  | {
      ok: true;
      agentId: string;
      name: string;
      open: FlowPeerPeekThread[];
      recentClosed: FlowPeerPeekThread[];
      
      updatedAt?: string;
      
      empty?: string;
      
      truncated?: true;
    }
  | { ok: false; reason: string };

export interface FlowChannel {
  id: string;
  







  projectId: string;
  kind: FlowStoredChannelKind;
  name: string;
  
  memberCap: number;
  



  charter?: string;
  




  settings?: FlowChannelSettings;
  headSeq: number;
  createdAt: string;
}





export type FlowGuardrail =
  | "scope"
  | "push"
  | "history"
  | "secret"
  | "mass"
  | "network";

export const FLOW_GUARDRAILS: readonly FlowGuardrail[] = ["scope", "push", "history", "secret", "mass", "network"];


export const FLOW_DEFAULT_GUARDRAILS: Readonly<Record<FlowGuardrail, boolean>> = {
  scope: true,
  push: true,
  history: true,
  secret: true,
  mass: true,
  network: false,
};

export const FLOW_DEFAULT_CONCURRENCY = 4;

export const FLOW_DEFAULT_HOP_LIMIT = 4;

export const FLOW_DEFAULT_BUDGET = 6;


export interface FlowChannelSettings {
  
  guardrails?: Partial<Record<FlowGuardrail, boolean>>;
  
  snapshot?: boolean;
  
  worktree?: boolean;
  
  elastic?: boolean;
  
  concurrency?: number;
  
  hop?: number;
  
  budget?: number;
  
  routerModel?: string;
}

export const FLOW_SETTINGS_LIMITS = {
  concurrency: [1, 16],
  hop: [1, 12],
  budget: [1, 60],
} as const;


export function flowChannelSettings(
  channel: Pick<FlowChannel, "settings"> | null | undefined,
): Required<Omit<FlowChannelSettings, "routerModel">> & { routerModel: string } {
  const s = channel?.settings ?? {};
  const num = (value: number | undefined, range: readonly [number, number], fallback: number) =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.min(range[1], Math.max(range[0], Math.round(value)))
      : fallback;
  return {
    guardrails: { ...FLOW_DEFAULT_GUARDRAILS, ...(s.guardrails ?? {}) },
    snapshot: s.snapshot !== false,
    worktree: s.worktree !== false,
    elastic: s.elastic !== false,
    concurrency: num(s.concurrency, FLOW_SETTINGS_LIMITS.concurrency, FLOW_DEFAULT_CONCURRENCY),
    hop: num(s.hop, FLOW_SETTINGS_LIMITS.hop, FLOW_DEFAULT_HOP_LIMIT),
    budget: num(s.budget, FLOW_SETTINGS_LIMITS.budget, FLOW_DEFAULT_BUDGET),
    routerModel: s.routerModel ?? "",
  };
}

export type FlowMemberShape =
  | "cloud"
  | "clover"
  | "circle"
  | "pill"
  | "teardrop"
  | "triangle"
  | "square"
  | "diamond"
  | "hexagon"
  | "bean";

export const FLOW_MEMBER_SHAPES: readonly FlowMemberShape[] = [
  "cloud",
  "clover",
  "circle",
  "pill",
  "teardrop",
  "triangle",
  "square",
  "diamond",
  "hexagon",
  "bean",
];

export const FLOW_DEFAULT_MEMBER_SHAPE: FlowMemberShape = "cloud";


export function randomFlowMemberShape(): FlowMemberShape {
  return FLOW_MEMBER_SHAPES[Math.floor(Math.random() * FLOW_MEMBER_SHAPES.length)]!;
}

export function flowMemberShape(member: { shape?: FlowMemberShape } | null | undefined): FlowMemberShape {
  return member?.shape && (FLOW_MEMBER_SHAPES as readonly string[]).includes(member.shape)
    ? member.shape
    : FLOW_DEFAULT_MEMBER_SHAPE;
}








export type FlowMemberMode = "auto" | "goal" | "super";

export const FLOW_MEMBER_MODES: readonly FlowMemberMode[] = ["auto", "goal", "super"];

export const FLOW_DEFAULT_MEMBER_MODE: FlowMemberMode = "auto";


export function flowMemberMode(member: { mode?: FlowMemberMode } | null | undefined): FlowMemberMode {
  return member?.mode && (FLOW_MEMBER_MODES as readonly string[]).includes(member.mode)
    ? member.mode
    : FLOW_DEFAULT_MEMBER_MODE;
}


export const FLOW_BUILTIN_MEMBER_AGENT_ID = "ag_builtin_flow_assistant";
export const FLOW_BUILTIN_MEMBER_NAME = "Flow 助手";

export interface FlowMember {
  agentId: string;
  
  name: string;
  
  role: string;
  
  hue: number;
  
  shape?: FlowMemberShape;
  
  capabilities?: FlowRoleCapability[];
  
  profileId?: string;
  
  model?: string;
  reasoningEffort?: string;
  
  instructions?: string;
  
  skillIds?: string[];
  mcpServerIds?: string[];
  



  permissionTier?: FlowPermissionTier;
  
  mode?: FlowMemberMode;
  
  builtin?: boolean;
  joinedSeq: number;
}


export type FlowPermissionTier = "unrestricted" | "auto";

export const FLOW_DEFAULT_PERMISSION_TIER: FlowPermissionTier = "unrestricted";

export function flowMemberPermissionTier(member: Pick<FlowMember, "permissionTier">): FlowPermissionTier {
  return member.permissionTier === "auto" ? "auto" : FLOW_DEFAULT_PERMISSION_TIER;
}


export const FLOW_MEMBER_LIMITS = {
  name: 40,
  role: 32,
  profileId: 64,
  model: 256,
  reasoningEffort: 32,
  instructions: 8_000,
  skillIds: 20,
  mcpServerIds: 32,
} as const;


export type FlowMemberConfig = Omit<FlowMember, "agentId" | "joinedSeq">;


export type FlowPatchMemberRequest = Partial<Omit<FlowMemberConfig, "builtin">> & { clear?: string[] };


export type FlowUpsertMemberRequest = FlowMemberConfig;






export interface FlowDirectoryEntry {
  member: Omit<FlowMember, "joinedSeq">;
  
  channels: Array<{ channelId: string; name: string; kind: FlowStoredChannelKind }>;
  
  directChannelId?: string;
}


export interface FlowDirectoryResponse {
  members: FlowDirectoryEntry[];
}


export interface FlowCreateMemberRequest {
  config: FlowMemberConfig;
  




  projectId?: string;
}

export interface FlowCreateMemberResponse {
  member: FlowMember;
  
  channel: FlowChannel;
}


export interface FlowOpenDirectRequest {
  
  projectId?: string;
}


export interface FlowJoinMemberRequest {
  agentId: string;
}


export type FlowThreadStatus =
  | "blocked"
  | "failed"
  | "waiting"
  | "stopped"
  | "running"
  | "queued"
  | "completed";

export const FLOW_THREAD_STATUSES: readonly FlowThreadStatus[] = [
  "blocked", "failed", "waiting", "stopped", "running", "queued", "completed",
];







export const FLOW_ACTIVE_THREAD_STATUSES: readonly FlowThreadStatus[] = [
  "running", "queued", "waiting", "blocked",
];


export const FLOW_NEEDS_YOU_THREAD_STATUSES: readonly FlowThreadStatus[] = ["waiting", "blocked"];

const ACTIVE_THREAD_STATUSES: ReadonlySet<FlowThreadStatus> = new Set(FLOW_ACTIVE_THREAD_STATUSES);
const NEEDS_YOU_THREAD_STATUSES: ReadonlySet<FlowThreadStatus> = new Set(FLOW_NEEDS_YOU_THREAD_STATUSES);


export function flowThreadStatusActive(status: FlowThreadStatus): boolean {
  return ACTIVE_THREAD_STATUSES.has(status);
}


export function flowThreadStatusNeedsYou(status: FlowThreadStatus): boolean {
  return NEEDS_YOU_THREAD_STATUSES.has(status);
}

export interface FlowThread {
  id: string;
  channelId: string;
  
  projectId: string;
  ownerAgentId: string;
  rootSessionId: string;
  title: string;
  
  brief: string;
  
  mode?: "chat" | "goal" | "super";
  status: FlowThreadStatus;
  
  steps?: FlowStep[];
  
  reason?: string;
  
  sessionChain?: FlowSessionLink[];
  
  handoffs?: FlowHandoff[];
  
  closedAt?: string;
  latestOutcome?: FlowThreadOutcome;
  
  userIntervened?: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface FlowStep {
  text: string;
  state: "done" | "now" | "todo";
}


export type FlowActivityKind = "read" | "write" | "exec" | "high" | "net" | "tool";


export interface FlowActivityPoint {
  id: string;
  at: string;
  kind: FlowActivityKind;
  text: string;
  state: "running" | "done" | "failed";
}

export interface FlowActivityCounts {
  all: number;
  
  writes: number;
  
  risky: number;
  failed: number;
}



export type FlowCardKind =
  | "progress"
  | "approval"
  | "choice"
  | "plan"
  | "result"
  | "report"
  | "trend"
  | "digest"
  | "handoff"
  | "terminal";

export type FlowCardState = "open" | "resolved";


export interface FlowChoiceQuestion {
  id: string;
  label: string;
  
  type: string;
  required: boolean;
  options?: Array<{ value: string; label: string }>;
  recommended?: string[];
  
  min?: number;
  max?: number;
}






export type FlowCardAnswers = Record<string, string | string[] | number | boolean>;

interface FlowCardBase<K extends FlowCardKind, D> {
  cardId: string;
  kind: K;
  threadId?: string;
  
  sourceId?: string;
  revision: number;
  state: FlowCardState;
  
  resolution?: string;
  data: D;
}

export type FlowCard =
  | FlowCardBase<"progress", { title: string }>
  | FlowCardBase<"approval", { why: string; command?: string; interactionId: string }>
  | FlowCardBase<"choice", {
      
      question: string;
      options: string[];
      
      questions?: FlowChoiceQuestion[];
      interactionId?: string;
      messageIds?: string[];
      candidateThreadIds?: string[];
      
      candidateProjectIds?: string[];
      
      route?: { agentId?: string; role?: string; focus?: string; mode?: NonNullable<FlowThread["mode"]> };
      
      fromAgentId?: string;
    }>
  | FlowCardBase<"plan", { title: string; items: string[]; interactionId: string }>
  | FlowCardBase<"result", {
      title: string;
      summary: string;
      
      body?: string;
      files: Array<{ path: string; added: number; deleted: number }>;
      






      workspace?: {
        workDir: string;
        branch?: string;
        head?: string;
        
        dirty?: boolean;
        
        mergesInto?: string;
      };
      
      result?: FlowThreadResult;
      sessionChain?: FlowSessionLink[];
      handoffs?: FlowHandoff[];
    }>
  | FlowCardBase<"report", { title: string; pass: number; fail: number }>
  | FlowCardBase<"trend", { title: string; points: number[]; caption?: string }>
  | FlowCardBase<"digest", { threadIds: string[] }>
  | FlowCardBase<"handoff", {
      title: string;
      from: string;
      to: string;
      reason: string;
      
      summary: string;
      state: FlowHandoff["state"];
      auto: boolean;
      handoffId: string;
    }>
  




  | FlowCardBase<"terminal", {
      
      projectId: string;
      
      sessionId: string;
      
      terminalId: string;
      title: string;
      subtitle: string;
      transport: "local-shell" | "program" | "container" | "wsl" | "ssh" | "service";
      
      state: string;
      
      leaseOwner: "agent" | "human" | "none";
      lastCommand?: { command: string; exitCode: number | null; durationMs: number };
      
      pendingKind?: "credential" | "prompt" | null;
    }>;


export function flowCardBelongsInThread(card: FlowCard, thread?: FlowThread): boolean {
  if (card.kind === "handoff") return true;
  
  
  if (card.kind === "terminal") return true;
  const memberThread = Boolean(thread?.sessionChain?.length);
  if (card.kind === "result")
    return memberThread || Boolean(card.data.result || card.data.sessionChain?.length || card.data.workspace);
  return memberThread && (card.kind === "report" || (card.kind === "progress" && thread?.status !== "blocked"));
}


export function flowCardSummary(card: { kind: string; data?: unknown }): string {
  const data = (card.data ?? {}) as Record<string, unknown>;
  const text = data.title ?? data.question ?? data.why ?? data.summary;
  return typeof text === "string" ? text : card.kind;
}



export type FlowActor =
  | { kind: "user" }
  | { kind: "agent"; agentId: string; threadId?: string }
  | { kind: "system" };

export type FlowRouteAction = "new_thread" | "continue" | "reply" | "control" | "clarify" | "answer";






export interface FlowMessageAttachment {
  
  projectId?: string;
  assetId: string;
  name: string;
  mediaType: string;
  
  size: number;
}


export const FLOW_MESSAGE_MAX_ATTACHMENTS = 10;









export interface FlowNarrationMark {
  
  runId: string;
  
  paragraphId: string;
}


export const FLOW_POST_VISUALIZATION_MAX_BYTES = 32 * 1024;

export const FLOW_POST_TEXT_INPUT_MAX_CHARS = 100_000;

export interface FlowPostVisualization {
  title: string;
  html: string;
  mode?: "wide";
}

export interface FlowEventPayloadMap {
  "message.posted": {
    messageId: string;
    clientMessageId?: string;
    
    text: string;
    
    projectId?: string;
    
    attachments?: FlowMessageAttachment[];
    
    replyToThreadId?: string;
    
    options?: FlowMessageOptions;
    
    to?: { agentId?: string; threadId?: string; role?: string };
    




    hop?: number;
    
    correlationId?: string;
    
    mergedCount?: number;
    
    replyTo?: string[];
    
    evidence?: FlowEvidenceRef[];
    
    authoredBy?: { memberSessionId: string; runId: string };
    



    narration?: FlowNarrationMark;
    
    peer?: {
      kind: "request" | "reply" | "inform";
      correlationId: string;
      to: string;
      threadId?: string;
      outcome?: "answered" | "declined";
    };
    
    ask?: FlowChoiceQuestion[];
    
    threadId?: string;
    
    fromAgentId?: string;
    




    detail?: { title: string; body: string };
    
    visualization?: FlowPostVisualization;
    
    relay?: { chainId: string; round: number; rounds: number; next?: string };
  };
  "route.decided": {
    messageIds: string[];
    action: FlowRouteAction;
    threadId?: string;
    agentId?: string;
    focus?: string;
    deliveryTarget?: "member" | "executor";
    
    label: string;
  };
  "thread.created": { thread: FlowThread };
  "thread.updated": { thread: FlowThread };
  "card.posted": { card: FlowCard };
  "card.updated": { card: FlowCard };
  "member.joined": { member: FlowMember };
  
  "member.updated": { member: FlowMember };
  "member.left": { agentId: string };
  "delivery.accepted": { batchId: string; runId: string; messageIds: string[] } & (
    | { threadId: string; agentId?: never }
    | { agentId: string; forThreadId?: string; threadId?: never }
  );
}

export type FlowEventType = keyof FlowEventPayloadMap;

export const FLOW_EVENT_TYPES: readonly FlowEventType[] = [
  "message.posted", "route.decided", "thread.created", "thread.updated",
  "card.posted", "card.updated", "member.joined", "member.updated", "member.left", "delivery.accepted",
];

export type FlowEvent = {
  [K in FlowEventType]: {
    seq: number;
    channelId: string;
    type: K;
    at: string;
    actor: FlowActor;
    payload: FlowEventPayloadMap[K];
  };
}[FlowEventType];

export type FlowEventOf<K extends FlowEventType> = Extract<FlowEvent, { type: K }>;


export interface FlowMemberSchedule {
  enabled?: boolean;
  instruction?: string;
  repeat?: "daily" | "weekly";
  key: string;
  threadIds: string[];
  until: string;
  predicate?: string;
  deadlineAt?: string;
  intervalSec?: number;
}

export interface FlowMemberSchedulesEvent {
  type: "live.schedules";
  channelId: string;
  sourceChannelId: string;
  agentId: string;
  revision: number;
  tasks: FlowMemberSchedule[];
}


export type FlowLiveEvent =
  | { type: "live.member-pool"; channelId: string; threads: FlowThread[]; schedules: FlowMemberSchedulesEvent[] }
  | { type: "live.pool-item"; channelId: string; threadId: string; thread: FlowThread | null }
  | FlowMemberSchedulesEvent
  | {
      type: "live.card";
      channelId: string;
      cardId: string;
      
      percent?: number;
      activity?: string;
      
      points?: FlowActivityPoint[];
      counts?: FlowActivityCounts;
    }
  | { type: "live.typing"; channelId: string; agentId: string; typing: boolean }
  | { type: "live.presence"; channelId: string; agentId: string; busy: boolean }
  





  | {
      type: "terminal.tail";
      channelId: string;
      cardId: string;
      
      lines: string[];
      
      cursor: number;
      
      truncated: boolean;
    }
  





  | {
      type: "live.work";
      channelId: string;
      agentId: string;
      
      sessionId: string;
      
      status: FlowMemberWorkStatus;
      
      stage?: FlowWorkStage;
      
      activity?: string;
      
      points?: FlowActivityPoint[];
      counts?: FlowActivityCounts;
      
      since?: string;
    };


export type FlowMemberWorkStatus = "working" | "waiting" | "idle";
export type FlowWorkStage = "analyzing" | "replying" | "reading" | "editing" | "running" | "searching" | "delegating" | "checking" | "working";

export function flowLiveKey(event: FlowLiveEvent): string {
  if (event.type === "live.member-pool") return "member-pool";
  if (event.type === "live.pool-item") return `pool:${event.threadId}`;
  if (event.type === "live.schedules") return `schedules:${event.agentId}:${event.sourceChannelId}`;
  if (event.type === "live.card") return `card:${event.cardId}`;
  
  if (event.type === "terminal.tail") return `tail:${event.cardId}`;
  if (event.type === "live.work") return `work:${event.agentId}`;
  return `${event.type}:${event.agentId}`;
}



export type FlowSessionRole = "member" | "executor";

export interface FlowRoleCapability {
  id: string;
  description: string;
  examples?: string[];
}

export type FlowThreadOutcome = "done" | "partial" | "need_input" | "blocked" | "failed" | "unknown";

export interface FlowEvidenceRef {
  threadId: string;
  runId?: string;
  kind: "result" | "check" | "change";
  ref?: string;
}

export interface FlowResultCheck {
  id: string;
  command: string;
  status: "passed" | "failed" | "skipped";
  outputTail?: string;
}

export interface FlowThreadResult {
  threadId: string;
  runId: string;
  sessionId: string;
  outcome: FlowThreadOutcome;
  conclusion: string;
  changes: Array<{ path: string; summary: string }>;
  checks: FlowResultCheck[];
  risks: string[];
  questions: string[];
  
  requiredChecks?: string[];
  
  missingChecks?: string[];
  
  unpassedChecks?: string[];
  at: string;
}


export function flowResultSupportsCompletion(result: FlowThreadResult): boolean {
  if (result.outcome !== "done" || result.missingChecks?.length || result.unpassedChecks?.length) return false;
  if (!result.requiredChecks) return result.checks.every((check) => check.status === "passed");
  return result.requiredChecks.every((id) => {
    const matches = result.checks.filter((check) => check.id === id);
    return matches.length > 0 && matches.every((check) => check.status === "passed");
  });
}

export interface FlowCommitment {
  id: string;
  text: string;
  messageId?: string;
  threadIds: string[];
  state: "open" | "done" | "dropped" | "transferred";
  reason?: string;
  at: string;
}

export interface FlowHandoff {
  id: string;
  threadId: string;
  
  from: string;
  
  to: string;
  reason: string;
  note: string;
  auto: boolean;
  state: "offered" | "accepted" | "declined" | "expired" | "withdrawn";
  continueSession: boolean;
  at: string;
  settledAt?: string;
}

export interface FlowSessionLink {
  sessionId: string;
  from?: string;
  reason: string;
  state: "preparing" | "active" | "superseded";
  at: string;
}


export interface FlowMemberBoard {
  agentId: string;
  threads: Array<{
    threadId: string;
    title: string;
    status: FlowThreadStatus;
    outcome?: FlowThreadOutcome;
    conclusion?: string;
    userIntervened?: boolean;
    handoff?: FlowHandoff["state"];
    closed?: boolean;
  }>;
  
  unanswered: Array<{ messageId: string; text: string; at: string }>;
  
  pendingRequests: Array<{ correlationId: string; from: string; question: string; threadId?: string; at: string }>;
  
  awaiting: Array<{ correlationId: string; to: string; question: string; deadlineAt: string }>;
  commitments: FlowCommitment[];
  
  openQuestions: Array<{ threadId: string; questions: string[] }>;
  note: string;
}




export const FLOW_STREAM_EVENTS = {
  
  event: "flow.event",
  
  live: "flow.live",
  peerReceipt: "flow.peer-receipt",
  peerHistory: "flow.peer-history",
  
  reset: "flow.reset",
  
  summary: "flow.summary",
  directoryChanged: "flow.directory.changed",
  
  botWorkSnapshot: "flow.bot-work.snapshot",
  botWorkChanged: "flow.bot-work.changed",
  ping: "ping",
} as const;

export interface FlowChannelSummary {
  channelId: string;
  projectId: string;
  name: string;
  kind: FlowStoredChannelKind;
  headSeq: number;
  lastPreview: string;
  




  lastAuthor?: string;
  lastAt?: string;
  unread: number;
  activeThreads: number;
  /** Threads actually running (not queued or waiting): the only thread state that lights the live dot. */
  runningThreads?: number;
  
  workingMembers?: number;
  
  waitingThreads?: number;
}








export interface FlowRouterSettings {
  
  model?: string | null;
  
  reasoningEffort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
}

export interface FlowConfig {
  





  enabled?: boolean;
  router?: FlowRouterSettings;
  




  memberAgent?: boolean;
}





export function flowMemberAgentEnabled(flow: Pick<FlowConfig, "memberAgent"> | null | undefined): boolean {
  return flow?.memberAgent !== false;
}





export function flowEntryEnabled(flow: Pick<FlowConfig, "enabled"> | null | undefined): boolean {
  return flow?.enabled !== false;
}


export const FLOW_ROUTER_DEFAULT_MODEL = "deepseek-flash";

export const FLOW_ROUTER_DEFAULT_REASONING_EFFORT = "none" as const;

export const FLOW_ROUTER_REASONING_EFFORTS: readonly NonNullable<FlowRouterSettings["reasoningEffort"]>[] = [
  "none", "low", "medium", "high", "xhigh", "max",
];




export const FLOW_API_PREFIX = "/api/flow";


export interface FlowPeerReceipt {
  channelId: string;
  seq: number;
  at: string;
  from: string;
  to: string;
}

export function flowPeerCursor(row: FlowPeerReceipt): string {
  return [row.at, row.channelId, String(row.seq).padStart(16, "0")].join("|");
}

export function compareFlowPeers(a: FlowPeerReceipt, b: FlowPeerReceipt): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.channelId !== b.channelId) return flowPeerCursor(a) < flowPeerCursor(b) ? -1 : 1;
  return a.seq - b.seq;
}

export interface FlowPeerMessage extends FlowPeerReceipt { text: string }
export interface FlowPeerPage<T extends FlowPeerReceipt = FlowPeerReceipt> {
  rows: T[];
  next?: string;
}

export interface FlowSnapshot {
  channel: FlowChannel;
  members: FlowMember[];
  
  threads: FlowThread[];
  
  cards: FlowCard[];
  
  events: FlowEvent[];
  




  projectedEvents?: FlowEvent[];
  headSeq: number;
  
  live: FlowLiveEvent[];
  readSeq: number;
}

export interface FlowEventsPage {
  events: FlowEvent[];
  
  hasMore: boolean;
}

export interface FlowCreateChannelRequest {
  kind: FlowChannelKind;
  name: string;
  
  projectId: string;
  memberCap?: number;
  charter?: string;
  members?: Array<Omit<FlowMember, "joinedSeq">>;
  settings?: FlowChannelSettings;
}


export interface FlowMessageOptions {
  
  mentionAgentIds?: string[];
  skillIds?: string[];
  mcpServerIds?: string[];
  
  model?: string;
  reasoningEffort?: string;
}

export interface FlowPostMessageRequest {
  clientMessageId: string;
  
  text: string;
  



  projectId?: string;
  attachments?: FlowMessageAttachment[];
  replyToThreadId?: string;
  options?: FlowMessageOptions;
}

export interface FlowPostMessageResponse {
  seq: number;
  messageId: string;
  duplicate: boolean;
}

export type FlowCardActionKind =
  | "allow"
  | "deny"
  | "pick"
  | "answer"
  | "skip"
  | "approve"
  | "retry"
  | "merge"
  
  | "takeover"
  
  | "handback"
  
  | "reply-secret";






export interface FlowSealedSecret {
  formId: string;
  
  ivB64: string;
  
  ctB64: string;
}

export interface FlowCardActionRequest {
  action: FlowCardActionKind;
  
  option?: number;
  
  answers?: FlowCardAnswers;
  
  secret?: FlowSealedSecret;
  expectedRevision: number;
  
  actionId: string;
}

export interface FlowCardActionResponse {
  card: FlowCard;
  duplicate: boolean;
}

export type FlowThreadControl = "pause" | "resume" | "stop";

export interface FlowThreadControlRequest {
  control: FlowThreadControl;
  actionId: string;
}

export interface FlowThreadDetail {
  thread: FlowThread;
  
  activity: Array<{ at: string; text: string; kind?: FlowActivityKind; state?: FlowActivityPoint["state"] }>;
  resultSessionId?: string;
  resultCard?: Extract<FlowCard, { kind: "result" }>;
}

export interface FlowReadRequest {
  seq: number;
}

export interface FlowPatchChannelRequest {
  name?: string;
  memberCap?: number;
  
  charter?: string;
  
  settings?: FlowChannelSettings;
}


export interface FlowErrorBody {
  error: string;
  code:
    | "VALIDATION"
    | "NOT_FOUND"
    | "IDEMPOTENCY_CONFLICT"
    | "REVISION_CONFLICT"
    | "FORBIDDEN"
    
    | "PAYLOAD_TOO_LARGE"
    | "UNAVAILABLE";
}
