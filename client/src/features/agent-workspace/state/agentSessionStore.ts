import {
  SESSION_INITIAL_PAGE_SIZE,
  SESSION_PAGE_SIZE,
} from "../../../shared/lib/sessionListPaging";
import { captureRunRealtimeCheckpoint, type RunRealtimeCheckpoint } from "../../../adapters/transport/runRealtime";
import type {
  HistoryWindowResponse,
  HistoryWindowState,
} from "../../../adapters/transport/agentRuntime";
import type { RuntimeContentPart } from "../../../adapters/transport/runtimeMedia";
import type { TurnReference } from "../../../adapters/transport/agentRuntime";
import type { BackendId } from "../../../adapters/transport/agentRuntime";
import { create } from "zustand";
import {
  discardQueuedLiveEvents,
  enqueueLiveEvent,
  flushLiveEvents,
  type LiveEventInput,
  setLiveEventDispatcher,
} from "./liveEventQueue";
import { compactSessionTail, isSessionHistoryReading, SESSION_TAIL_RETAIN } from "./sessionTailWindow";
import {
  compactionRowState,
  hasRunningCompactionRow,
  isStaleCompactionState,
  sessionCompaction,
  withoutRunningCompactionRows,
} from "../sessionCompaction";
import { upsertToolCallRecord } from "../toolCallUtils";
import { mergeRefreshedHistory, prependHistory } from "./historyWindowMerge";
import { hydrateHistoryMessageContent } from "./hydrateHistoryMessageContent";
import {
  detailEntryBytes,
  readPersistedDetail,
  scheduleDeletePersistedDetail,
  schedulePersistDetail,
} from "./sessionCache";
import {
  forgetSessionList,
  forgetSessionsFromLists,
  recallSessionList,
  rememberSessionList,
  resetSessionListCache,
  updateSessionListRows,
} from "./sessionListCache";
import {
  extendTimelineIndex,
  previewTimelineMessage,
  seedTimelineIndex,
  timelineContainsEntry,
} from "./timelineHistoryIndex";
import { usePendingSubmissionStore } from "./pendingSubmissionStore";
import { SessionRunStopFence, stoppedSessionPatch } from "./sessionRunStop";
import { beginPendingMessage, cancelSessionRunRequest, conversationTurnMode, submitConversationMessage, submitSessionRun } from "./submitConversationMessage";
import { markPermissionSettled, submitPermissionReply } from "./permissionReply";
import {
  agentRuntimeApi,
  type AgentGoalAction,
  type AgentInteraction,
  type AgentInteractionReply,
  type AgentSessionMode,
  type AgentRun,
  type AgentRunStep,
  type AgentRuntimeMessage,
  type AgentSession,
  type GitWorkspaceSelection,
  type PermissionDecision,
  type QueuedInput,
  type QueuedMoveTarget,
  type ReasoningEffort,
  type RuntimeEvent,
  type SessionStats,
  type SessionInvocationUsageResponse,
  type TodoItem,
  type ToolCallRecord,
} from "../../../adapters/transport/agentRuntime";
import type {
  LlmRetryState,
  SessionLiveEvent,
} from "../../../adapters/transport/sessionLive";
import {
  ensureSessionLiveSubscription,
  releaseSessionLiveSubscription,
} from "../../../adapters/transport/sessionLiveClient";
import { AppError, handleError } from "../../../shared/lib/errors";
import {
  clearRuntimeResourcePendingRemoval,
  isRuntimeResourceGone,
  isRuntimeResourceRemoved,
  markRuntimeResourcePendingRemoval,
  markRuntimeResourcesRemoved,
  markRuntimeResourcesRestored,
} from "../../../shared/lib/runtimeResourceRegistry";
import {
  SYNAX_PROFILE_ID,
  createSynaxSessionMetadata,
  readSynaxPermissionTier,
  type SynaxPermissionTier,
} from "../synaxSessionTypes";
import { useNotificationStore } from "../../../shared/state/notificationStore";
import { useShellStore } from "../../../shared/state/shellStore";
import {
  patchAgentSession,
  canEnqueueSessionInput,
  canSwitchSessionMode,
} from "../sessionComposerState";
import { useSessionWorkspaceStore } from "./sessionWorkspaceStore";
import {
  EMPTY_STREAMING_BUFFERS,
  applyMessageDelta,
  applyThoughtDelta,
  applyToolCall,
  applyToolResult,
  hasStreamingContent,
  snapshotStreamingBuffers,
  hasStreamingText,
  type StreamingLiveBuffers,
} from "../streamingLiveBlocks";
import {
  clearSessionLastVisit,
  loadSessionLastVisit,
} from "../sessionLastVisit";
import {
  attachSnapshotRunIds,
  retirePersistedSnapshots,
  type CompletedLiveStep,
} from "./liveStepRetirement";


function isMissingSession(error: unknown, sessionId: string): boolean {
  return (
    error instanceof AppError &&
    error.statusCode === 404 &&
    error.code === "NOT_FOUND" &&
    error.message === `Agent runtime resource not found: ${sessionId}`
  );
}

async function readLatestHistoryWindow(
  sessionId: string,
  since?: string,
): Promise<HistoryWindowResponse> {
  try {
    return since ? await agentRuntimeApi.historyWindow(sessionId, undefined, since)
      : await agentRuntimeApi.historyWindow(sessionId);
  } catch (error) {
    if ((error as { code?: string }).code !== "HISTORY_STALE") throw error;
    
    return agentRuntimeApi.historyWindow(sessionId);
  }
}

const READ_MARKERS_KEY = "synax-session-read-markers";

export type ContextCompactionNotice =
  | { status: "running"; progress?: number }
  | {
      status: "completed";
      compacted?: boolean;
      originalTokens?: number;
      compressedTokens?: number;
      messageCount?: number;
    }
  | { status: "failed"; error: string };

export type StoredContextCompaction = {
  status: "running" | "completed" | "failed";
  originalTokens?: number;
  compressedTokens?: number;
  messageCount?: number;
  compacted?: boolean;
  error?: string;
  progress?: number;
};
function contextCompactionNotice(
  state?: StoredContextCompaction,
): ContextCompactionNotice | null {
  if (!state) return null;
  if (state.status === "running")
    return {
      status: "running",
      ...(typeof state.progress === "number" ? { progress: state.progress } : {}),
    };
  if (state.status === "failed")
    return { status: "failed", error: state.error ?? "上下文压缩失败" };
  return {
    status: "completed",
    compacted: state.compacted,
    originalTokens: state.originalTokens,
    compressedTokens: state.compressedTokens,
    messageCount: state.messageCount,
  };
}





export function reconcileCompactionNotice(
  notice: ContextCompactionNotice | null,
  stored: StoredContextCompaction | undefined,
): ContextCompactionNotice | null {
  if (notice?.status !== "running") return notice;
  return stored?.status === "running" ? notice : null;
}




function settleCompactionMetadata(
  sessionId: string | undefined,
  status: "completed" | "failed",
  error?: string,
): void {
  if (!sessionId) return;
  const store = useAgentSessionStore.getState();
  const session = store.sessions.find(item => item.id === sessionId);
  const current = session?.sessionMetadata?.contextCompaction as
    | StoredContextCompaction
    | undefined;
  if (current?.status !== "running") return;
  store.patchSession(sessionId, {
    sessionMetadata: {
      ...session?.sessionMetadata,
      contextCompaction: {
        ...current,
        status,
        completedAt: new Date().toISOString(),
        ...(error ? { error } : {}),
      },
    },
  });
}

export type SessionInputBody = {
  contentParts?: RuntimeContentPart[];
  references?: TurnReference[];
  backendId?: BackendId;
  message: string;
  mode?: AgentSessionMode;
  

  messageSource?: "user" | "system_injection";
  
  prompt?: string;
  model?: string | null;
  mediaGeneration?: { providerId: string; modelId: string; capability?: "image_generation" | "video_generation" };
  reasoningEffort?: ReasoningEffort | null;
  permissionTier?: SynaxPermissionTier;
  permissionOverrides?: Partial<Record<"read" | "write" | "delete" | "shell" | "task", "allow" | "ask" | "deny">>;
  skillIds?: string[];
  mcpServerIds?: string[];
  gitWorkspace?: GitWorkspaceSelection;
  
  sessionMetadata?: Record<string, unknown>;
};





function withSkillReferences(body: SessionInputBody): SessionInputBody {
  if (!body.skillIds?.length) return body;
  const references: TurnReference[] = [...(body.references ?? [])];
  for (const skillId of body.skillIds) {
    if (!references.some((reference) => reference.kind === "skill" && reference.id === skillId))
      references.push({ kind: "skill", id: skillId });
  }
  return { ...body, references };
}


export const EMPTY_INPUT_QUEUE: QueuedInput[] = [];

function readMarkersStorageKey(projectId: string): string {
  return `${READ_MARKERS_KEY}:${projectId}`;
}

export function loadReadMarkers(projectId: string | null): Record<string, string> {
  if (!projectId || typeof localStorage === "undefined") return {};
  const key = readMarkersStorageKey(projectId);
  try {
    const raw = localStorage.getItem(key);
    if (raw) return JSON.parse(raw) as Record<string, string>;
    if (typeof sessionStorage !== "undefined") {
      const legacy = sessionStorage.getItem(`${READ_MARKERS_KEY}:${projectId}`);
      if (legacy) {
        localStorage.setItem(key, legacy);
        sessionStorage.removeItem(`${READ_MARKERS_KEY}:${projectId}`);
        return JSON.parse(legacy) as Record<string, string>;
      }
    }
  } catch {
    return {};
  }
  return {};
}

function saveReadMarkers(
  projectId: string | null,
  markers: Record<string, string>,
): void {
  if (!projectId || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      readMarkersStorageKey(projectId),
      JSON.stringify(markers),
    );
  } catch {
  }
}


const ATTENTION_SESSION_STATUSES = new Set<AgentSession["status"]>([
  "running",
  "waiting_permission",
  "waiting_input",
  "queued",
]);





type ReadStateSession = Pick<AgentSession, "id" | "status" | "updatedAt">;

export function isSessionUnread(
  session: ReadStateSession,
  readMarkers: Record<string, string>,
): boolean {
  const readUpdatedAt = readMarkers[session.id];
  if (!readUpdatedAt) {
    return ATTENTION_SESSION_STATUSES.has(session.status);
  }
  return (
    new Date(session.updatedAt).getTime() > new Date(readUpdatedAt).getTime()
  );
}


const SESSION_INACTIVE_PAGE_CACHE_LIMIT = 8;

function isReusableInactivePageCache(cache: SessionDetailCacheEntry | undefined): boolean {
  return Boolean(
    cache?.cachedAt && !cache.invalidated && cache.restored !== "active" &&
      !cache.historyWindow?.hasMoreChanges,
  );
}

export interface SessionDetailCacheEntry {
  runs: AgentRun[];
  steps: AgentRunStep[];
  events: RuntimeEvent[];
  messages: AgentRuntimeMessage[];
  toolCalls: ToolCallRecord[];
  permissions: PermissionDecision[];
  sessionStats: SessionStats | null;
  sessionTodos: TodoItem[];
  sessionInvocationUsage: SessionInvocationUsageResponse | null;
  cachedAt: number;
  
  invalidated?: boolean;
  lastVisitedAt?: number;
  
  live?: {
    runId: string;
    checkpoint?: RunRealtimeCheckpoint;
    streamingStepId: string | null;
    streamingLive: StreamingLiveBuffers;
    streamingCompletedSteps: CompletedLiveStep[];
    streamingRetry: LlmRetryState | null;
  };
  





  restored?: "active" | "terminal";
  historyWindow?: HistoryWindowState;
  historyPagesLoaded?: boolean;
  
  historyViewportRetain?: Partial<Record<"messages" | "runs" | "steps" | "toolCalls" | "events" | "permissions", number>>;
  timelineMessages?: AgentRuntimeMessage[];
  timelineRuns?: AgentRun[];
  timelineSteps?: AgentRunStep[];
  timelineToolCalls?: ToolCallRecord[];
  timelineIndexLoaded?: boolean;
  timelineIndexError?: string;
  timelineIndexCursor?: string;
  removed?: HistoryWindowResponse["removed"];
  historyDeleted?: Record<string, string[]>;
}

let activeSessionsRefresh: {
  projectId: string;
  again: boolean;
  promise: Promise<void>;
} | null = null;








const hydratedChildSessions = new Set<string>();

let activeSessionsPage: { projectId: string; promise: Promise<void> } | null =
  null;

const compactionRepairs = new Set<string>();


function paintsRunningCompaction(sessionId: string): boolean {
  const state = useAgentSessionStore.getState();
  return hasRunningCompactionRow(
    state.selectedSessionId === sessionId
      ? state.messages
      : state.sessionDetailCache[sessionId]?.messages,
  );
}

function sameSessionSummary(live: AgentSession, read: AgentSession): boolean {
  return live === read || (live.updatedAt === read.updatedAt && JSON.stringify(live) === JSON.stringify(read));
}









function withSettledCompaction(
  live: AgentSession | undefined,
  read: AgentSession,
): AgentSession | undefined {
  if (!live || live.sessionMetadata?.contextCompaction === undefined) return live;
  if (read.sessionMetadata?.contextCompaction !== undefined) return live;
  const { contextCompaction: _settled, ...metadata } = live.sessionMetadata;
  return { ...live, sessionMetadata: metadata };
}


function dropRunningCompactionRows(sessionId: string): void {
  const state = useAgentSessionStore.getState();
  if (state.selectedSessionId === sessionId) {
    const messages = withoutRunningCompactionRows(state.messages);
    if (messages !== state.messages)
      useAgentSessionStore.setState({ messages });
  }
  const cached = state.sessionDetailCache[sessionId];
  if (!cached) return;
  const messages = withoutRunningCompactionRows(cached.messages);
  if (messages !== cached.messages)
    patchSessionDetailCache(sessionId, { messages });
}

let activeDetailRefresh: {
  sessionId: string;
  promise: Promise<void>;
  again: boolean;
} | null = null;


const inputQueueLoads = new Map<string, { again: boolean; promise: Promise<void> }>();

let activeOlderHistory: { sessionId: string; promise: Promise<void> } | null =
  null;
let activeTimelineIndex: { sessionId: string; promise: Promise<void> } | null =
  null;

let activeTranscriptRefresh: {
  sessionId: string;
  promise: Promise<void>;
} | null = null;
let queuedTranscriptReconcile: Promise<void> | undefined;

function reconcileSelectedTranscript(sessionId: string): void {
  const state = useAgentSessionStore.getState();
  if (state.selectedSessionId !== sessionId) return;
  const pending = [activeTranscriptRefresh, activeDetailRefresh].find(
    (refresh) => refresh?.sessionId === sessionId,
  )?.promise;
  if (!pending) {
    void state.refreshDetail({ background: true, transcript: true });
    return;
  }
  if (queuedTranscriptReconcile === pending) return;
  queuedTranscriptReconcile = pending;
  const resume = () => {
    if (queuedTranscriptReconcile !== pending) return;
    queuedTranscriptReconcile = undefined;
    reconcileSelectedTranscript(sessionId);
  };
  void pending.then(resume, resume);
}
let detailRefreshEpoch = 0;
const terminalHistoryErrors = new Map<string, string>();





const PROFILE_REFRESH_MS = 60_000;
const profileFetchedAt = new Map<string, number>();
const visibleProfiles = new Map<string, number>();

export function observeSessionProfile(sessionId: string): () => void {
  visibleProfiles.set(sessionId, (visibleProfiles.get(sessionId) ?? 0) + 1);
  return () => {
    const count = (visibleProfiles.get(sessionId) ?? 1) - 1;
    if (count > 0) visibleProfiles.set(sessionId, count);
    else visibleProfiles.delete(sessionId);
  };
}
function isPermanentHistoryError(error: unknown): boolean {
  const value = error as { code?: string; statusCode?: number } | null;
  return value?.code === "HISTORY_ENTITY_TOO_LARGE" || value?.code === "HISTORY_PAGE_REQUIRED" ||
    (value?.statusCode !== undefined && [400, 401, 403, 413, 422].includes(value.statusCode));
}
let interactionRefreshVersion = 0;
let finalReplyRetryTimer: ReturnType<typeof setTimeout> | null = null;
let finalReplyRetryCount = 0;
const FINAL_REPLY_RETRY_DELAYS = [700, 1400, 2800];

function clearFinalReplyRetry(): void {
  if (finalReplyRetryTimer !== null) clearTimeout(finalReplyRetryTimer);
  finalReplyRetryTimer = null;
  finalReplyRetryCount = 0;
}

function scheduleFinalReplyRetry(sessionId: string): void {
  if (
    finalReplyRetryTimer !== null ||
    finalReplyRetryCount >= FINAL_REPLY_RETRY_DELAYS.length
  )
    return;
  const delay = FINAL_REPLY_RETRY_DELAYS[finalReplyRetryCount++];
  finalReplyRetryTimer = setTimeout(() => {
    finalReplyRetryTimer = null;
    const state = useAgentSessionStore.getState();
    if (
      state.selectedSessionId === sessionId &&
      state.streamingCompletedSteps.length > 0 &&
      isTerminalSessionStatus(
        state.sessions.find((session) => session.id === sessionId)?.status,
      )
    )
      void state.refreshDetail();
  }, delay);
}

function isTerminalSessionStatus(
  status: AgentSession["status"] | undefined,
): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
  );
}

function trimSessionDetailCache(
  cache: Record<string, SessionDetailCacheEntry>,
  selectedSessionId?: string | null,
): Record<string, SessionDetailCacheEntry> {
  
  const next: Record<string, SessionDetailCacheEntry> = {};
  let remaining = 16 * 1024 * 1024;
  const inactive = Object.keys(cache)
    .filter((key) => key !== selectedSessionId)
    .sort(
      (a, b) =>
        (cache[b].lastVisitedAt ?? cache[b].cachedAt) -
        (cache[a].lastVisitedAt ?? cache[a].cachedAt),
    )
    .slice(0, SESSION_INACTIVE_PAGE_CACHE_LIMIT);
  const keys =
    selectedSessionId && cache[selectedSessionId]
      ? [selectedSessionId, ...inactive]
      : inactive;
  for (const key of keys) {
    const entry = key === selectedSessionId ? cache[key] : compactSessionTail(cache[key]);
    const size = detailEntryBytes(entry, remaining);
    
    next[key] = key !== selectedSessionId && size > remaining ? compactSessionTail(entry, true) : entry;
    remaining = Math.max(0, remaining - size);
  }
  return next;
}









const inactiveProjectDetails = new Map<
  string,
  Record<string, SessionDetailCacheEntry>
>();
const REMEMBERED_PROJECT_DETAILS = 4;
const REMEMBERED_PROJECT_DETAIL_ENTRIES = 2;
const REMEMBERED_PROJECT_DETAIL_BYTES = 6 * 1024 * 1024;

function rememberInactiveProjectDetails(
  projectId: string,
  cache: Record<string, SessionDetailCacheEntry>,
): void {
  const recent = Object.entries(cache)
    .sort(
      ([, a], [, b]) =>
        (b.lastVisitedAt ?? b.cachedAt) - (a.lastVisitedAt ?? a.cachedAt),
    )
    .slice(0, REMEMBERED_PROJECT_DETAIL_ENTRIES);
  const retained: Record<string, SessionDetailCacheEntry> = {};
  let remaining = REMEMBERED_PROJECT_DETAIL_BYTES;
  for (const [sessionId, entry] of recent) {
    const size = detailEntryBytes(entry, remaining);
    if (size > remaining) continue;
    retained[sessionId] = entry;
    remaining -= size;
  }
  
  inactiveProjectDetails.delete(projectId);
  if (Object.keys(retained).length > 0)
    inactiveProjectDetails.set(projectId, retained);
  while (inactiveProjectDetails.size > REMEMBERED_PROJECT_DETAILS) {
    const oldest = inactiveProjectDetails.keys().next().value;
    if (oldest === undefined) break;
    inactiveProjectDetails.delete(oldest);
  }
}

function recallInactiveProjectDetails(
  projectId: string,
): Record<string, SessionDetailCacheEntry> {
  const cache = inactiveProjectDetails.get(projectId);
  if (!cache) return {};
  inactiveProjectDetails.delete(projectId);
  return cache;
}

function forgetInactiveProjectDetails(
  projectId: string,
  sessionIds?: readonly string[],
): void {
  if (!sessionIds) {
    inactiveProjectDetails.delete(projectId);
    return;
  }
  const removed = new Set(sessionIds);
  const cache = inactiveProjectDetails.get(projectId);
  if (!cache) return;
  const retained = Object.fromEntries(
    Object.entries(cache).filter(([id]) => !removed.has(id)),
  );
  if (Object.keys(retained).length === 0) inactiveProjectDetails.delete(projectId);
  else inactiveProjectDetails.set(projectId, retained);
}

function forgetSessionsFromInactiveDetails(sessionIds: readonly string[]): void {
  for (const projectId of [...inactiveProjectDetails.keys()])
    forgetInactiveProjectDetails(projectId, sessionIds);
}

function invalidateSessionTranscript(sessionId: string): void {
  const state = useAgentSessionStore.getState();
  const cached = state.sessionDetailCache[sessionId];
  if (cached && !cached.invalidated) {
    useAgentSessionStore.setState({ sessionDetailCache: {
      ...state.sessionDetailCache, [sessionId]: { ...cached, invalidated: true },
    } });
  }
  for (const [projectId, cache] of inactiveProjectDetails) {
    if (cache[sessionId] && !cache[sessionId].invalidated)
      inactiveProjectDetails.set(projectId, { ...cache, [sessionId]: { ...cache[sessionId], invalidated: true } });
  }
  
  scheduleDeletePersistedDetail([sessionId]);
}


function rememberCurrentSessionList(projectId: string): void {
  const state = useAgentSessionStore.getState();
  if (state.projectId !== projectId) return;
  rememberSessionList(projectId, {
    sessions: state.sessions,
    total: state.sessionListTotal,
    offset: state.sessionListOffset,
    loadedAt: state.sessionListLoadedAt,
  });
}

function emptyDetailPayload(): Pick<
  AgentSessionStoreState,
  | "runs"
  | "steps"
  | "events"
  | "messages"
  | "toolCalls"
  | "permissions"
  | "sessionStats"
  | "sessionTodos"
  | "sessionInvocationUsage"
> {
  return {
    runs: [],
    steps: [],
    events: [],
    messages: [],
    toolCalls: [],
    permissions: [],
    sessionStats: null,
    sessionTodos: [],
    sessionInvocationUsage: null,
  };
}






const stoppedRuns = new SessionRunStopFence();

function isActiveSessionStatus(
  status: AgentSession["status"] | undefined,
): boolean {
  return (
    status === "running" ||
    status === "waiting_permission" ||
    status === "waiting_input"
  );
}









function mergeInteractions(items: AgentInteraction[]): AgentInteraction[] {
  if (items.length < 2) return items;
  const merged = new Map<string, AgentInteraction>();
  let duplicated = false;
  for (const item of items) {
    const seen = merged.get(item.id);
    if (!seen) {
      merged.set(item.id, item);
      continue;
    }
    duplicated = true;
    merged.set(item.id, newerInteraction(seen, item));
  }
  return duplicated ? [...merged.values()] : items;
}

function newerInteraction(
  current: AgentInteraction,
  candidate: AgentInteraction,
): AgentInteraction {
  
  const rank = (item: AgentInteraction) =>
    (item.status === "pending" ? 0 : 2) + (item.resolvedAt ? 1 : 0);
  const delta = rank(candidate) - rank(current);
  if (delta !== 0) return delta > 0 ? candidate : current;
  return candidate.revision > current.revision ? candidate : current;
}














function unparkAnsweredSession(
  sessionId: string,
  items: AgentInteraction[],
  patchSession: (sessionId: string, patch: Partial<AgentSession>) => void,
): void {
  if (items.some((item) => item.status === "pending")) return;
  if (
    !items.some(
      (item) =>
        item.status === "answered" &&
        ["submit", "skip", "execute"].includes(item.response?.action ?? ""),
    )
  )
    return;
  const session = useAgentSessionStore
    .getState()
    .sessions.find((item) => item.id === sessionId);
  if (!session || session.status !== "waiting_input" || !session.activeRunId)
    return;
  patchSession(sessionId, {
    status: "running",
    pendingResumeToken: null,
    blockedReason: null,
  });
}





function detailCachePatch(
  state: Pick<
    AgentSessionStoreState,
    | "sessionDetailCache"
    | "selectedSessionId"
    | "runs"
    | "steps"
    | "events"
    | "messages"
    | "toolCalls"
    | "permissions"
    | "sessionStats"
    | "sessionTodos"
    | "sessionInvocationUsage"
  >,
  sessionId: string,
  patch: Partial<SessionDetailCacheEntry>,
): Partial<AgentSessionStoreState> {
  const existing = state.sessionDetailCache[sessionId] ?? {
    runs: state.runs,
    steps: state.steps,
    events: state.events,
    messages: state.messages,
    toolCalls: state.toolCalls,
    permissions: state.permissions,
    sessionStats: state.sessionStats,
    sessionTodos: state.sessionTodos,
    sessionInvocationUsage: state.sessionInvocationUsage,
    cachedAt: 0,
    lastVisitedAt: Date.now(),
  };
  return {
    sessionDetailCache: trimSessionDetailCache(
      {
        ...state.sessionDetailCache,
        
        [sessionId]: { ...existing, ...patch },
      },
      state.selectedSessionId,
    ),
  };
}

function patchSessionDetailCache(
  sessionId: string,
  patch: Partial<SessionDetailCacheEntry>,
): void {
  useAgentSessionStore.setState((s) => detailCachePatch(s, sessionId, patch));
}

function ensureLiveStream(sessionId: string): void {
  if (useAgentSessionStore.getState().selectedSessionId !== sessionId) return;
  const state = useAgentSessionStore.getState();
  const live = state.sessionDetailCache[sessionId]?.live;
  const resume = live?.streamingLive === state.streamingLive &&
    live.streamingStepId === state.streamingStepId ? live.checkpoint : undefined;
  const receive = (event: SessionLiveEvent) => {
    
    enqueueLiveEvent(event, sessionId);
  };
  if (resume) ensureSessionLiveSubscription(sessionId, receive, resume);
  else ensureSessionLiveSubscription(sessionId, receive);
}


function rememberSelectedTranscript(): void {
  
  flushLiveEvents();
  flushStreamingDeltas();
  const state = useAgentSessionStore.getState();
  const id = state.selectedSessionId;
  if (!id) return;
  const cached = state.sessionDetailCache[id];
  const runId = state.sessions.find(session => session.id === id)?.activeRunId;
  patchSessionDetailCache(id, {
    runs: state.runs, steps: state.steps, messages: state.messages,
    toolCalls: state.toolCalls, events: state.events, permissions: state.permissions,
    
    cachedAt: cached?.cachedAt ?? 0,
    lastVisitedAt: Date.now(),
    live: runId ? {
      runId,
      checkpoint: captureRunRealtimeCheckpoint(id),
      streamingStepId: state.streamingStepId,
      streamingLive: state.streamingLive,
      streamingCompletedSteps: state.streamingCompletedSteps,
      streamingRetry: state.streamingRetry,
    } : undefined,
  });
}


let liveDetailRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let pendingRefresh: {
  projectId: string | null;
  list: boolean;
  detail: string | null;
  usage: string | null;
  interactions: string | null;
} | null = null;
let sessionDetailsVisible = true;
const refreshRevisions = new Map<string, number>();

export function clearScheduledSessionRefresh(): void {
  if (liveDetailRefreshTimer) clearTimeout(liveDetailRefreshTimer);
  liveDetailRefreshTimer = null;
  pendingRefresh = null;
  refreshRevisions.clear();
}
export function setSessionDetailsVisible(visible: boolean): void {
  sessionDetailsVisible = visible;
  if (pendingRefresh && !liveDetailRefreshTimer && !document.hidden)
    liveDetailRefreshTimer = setTimeout(flushScheduledSessionRefresh, 0);
}
function flushScheduledSessionRefresh(): void {
  liveDetailRefreshTimer = null;
  const pending = pendingRefresh,
    state = useAgentSessionStore.getState();
  if (!pending) return;
  if (pending.projectId !== state.projectId) {
    pendingRefresh = null;
    return;
  }
  if (typeof document !== "undefined" && document.hidden) return;
  if (pending.list) {
    pending.list = false;
    void state.refreshSessions({ joinPending: true });
  }
  if (!sessionDetailsVisible) return;
  pendingRefresh = null;
  if (pending.detail && pending.detail === state.selectedSessionId)
    void state.refreshDetail({ background: true });
  else if (pending.usage && pending.usage === state.selectedSessionId &&
    (visibleProfiles.has(pending.usage) || !state.sessions.find((session) => session.id === pending.usage)?.sessionMetadata?.historyStorage))
    void state.fetchSessionInvocationUsage();
  if (pending.interactions && pending.interactions === state.selectedSessionId)
    void state.refreshInteractions(pending.interactions);
}
export function scheduleSessionRefresh(
  sessionId: string | null,
  target: "all" | "list" | "detail" | "usage" | "interactions" = "all",
  revision?: number,
): void {
  const state = useAgentSessionStore.getState();
  if (Number.isSafeInteger(revision) && sessionId) {
    const key = `${state.projectId}:${sessionId}:${target}`;
    if ((refreshRevisions.get(key) ?? -1) >= revision!) return;
    refreshRevisions.set(key, revision!);
    if (refreshRevisions.size > 64)
      refreshRevisions.delete(refreshRevisions.keys().next().value!);
  }
  if (sessionId && (target === "all" || target === "detail")) invalidateSessionTranscript(sessionId);
  if (!pendingRefresh || pendingRefresh.projectId !== state.projectId)
    pendingRefresh = {
      projectId: state.projectId,
      list: false,
      detail: null,
      usage: null,
      interactions: null,
    };
  if (target === "all" || target === "list") pendingRefresh.list = true;
  if (sessionId && sessionId === state.selectedSessionId) {
    if (target === "all" || target === "detail")
      pendingRefresh.detail = sessionId;
    if (target === "usage") pendingRefresh.usage = sessionId;
    if (target === "interactions") pendingRefresh.interactions = sessionId;
  }
  if (!liveDetailRefreshTimer)
    
    liveDetailRefreshTimer = setTimeout(
      flushScheduledSessionRefresh,
      target === "usage" || target === "interactions" ? 500 : 1200,
    );
}
function scheduleLiveRefreshDetail(target: "detail" | "usage" = "detail"): void {
  scheduleSessionRefresh(
    useAgentSessionStore.getState().selectedSessionId,
    target,
  );
}







function scheduleSessionListRefreshOnSettle(
  sessionId: string,
  previousStatus: AgentSession["status"] | undefined,
  nextStatus: AgentSession["status"] | undefined,
): void {
  if (nextStatus === undefined || nextStatus === previousStatus) return;
  if (!isTerminalSessionStatus(nextStatus)) return;
  const state = useAgentSessionStore.getState();
  const row = state.sessions.find((session) => session.id === sessionId);
  if (!row || row.projectId !== state.projectId) return;
  scheduleSessionRefresh(sessionId, "list");
}

function scheduleInvocationUsageRefresh(): void {
  scheduleSessionRefresh(
    useAgentSessionStore.getState().selectedSessionId,
    "usage",
  );
}
function clearInvocationUsageRefresh(): void {
  if (pendingRefresh) {
    pendingRefresh.usage = null;
    pendingRefresh.detail = null;
  }
}

function upsertById<T extends { id: string }>(items: T[], next: T, limit = Infinity): T[] {
  const index = items.findIndex((item) => item.id === next.id);
  if (index === -1) {
    const appended = [...items, next];
    return appended.length > limit + 60 ? appended.slice(-limit) : appended;
  }
  if (items[index] === next) return items;
  const replaced = [...items];
  replaced[index] = next;
  return replaced;
}


function preserveLiveRecords<T extends { id: string }>(loaded: T[], before: T[], current: T[]): T[] {
  if (before === current) return loaded;
  const originals = new Map(before.map((item) => [item.id, item]));
  const merged = new Map(loaded.map((item) => [item.id, item]));
  for (const item of current) {
    if (originals.get(item.id) !== item) merged.set(item.id, item);
  }
  return [...merged.values()];
}

type RuntimeSnapshotEventPayload = Extract<
  SessionLiveEvent,
  { type: "runtime_snapshot" }
>;


function projectRuntimeSnapshot(
  state: Pick<
    AgentSessionStoreState,
    "steps" | "toolCalls" | "streamingLive" | "streamingStepId" | "streamingRetry"
  >,
  event: RuntimeSnapshotEventPayload,
): Pick<
  AgentSessionStoreState,
  "steps" | "toolCalls" | "streamingLive" | "streamingStepId" | "streamingRetry"
> {
  let stepId: string | null = null;
  let streamingLive = EMPTY_STREAMING_BUFFERS;
  let streamingRetry: LlmRetryState | null = null;
  let steps = state.steps;
  let toolCalls = state.toolCalls;

  for (const chunk of event.liveChunks) {
    if (chunk.type === "step_started" && chunk.step) {
      stepId = chunk.step.id;
      steps = upsertById(steps, chunk.step);
      streamingLive = EMPTY_STREAMING_BUFFERS;
      streamingRetry = null;
      continue;
    }
    if (!stepId || chunk.stepId !== stepId) continue;

    if (chunk.type === "message_delta" && chunk.delta !== undefined) {
      streamingLive = applyMessageDelta(streamingLive, chunk.delta);
    } else if (chunk.type === "thought_delta" && chunk.delta !== undefined) {
      streamingLive = applyThoughtDelta(streamingLive, chunk.delta);
    } else if (chunk.type === "tool_call" && chunk.toolCall) {
      streamingLive = applyToolCall(streamingLive, chunk.toolCall);
      toolCalls = upsertToolCallRecord(toolCalls, chunk.toolCall);
    } else if (chunk.type === "tool_result" && chunk.toolCall) {
      streamingLive = applyToolResult(streamingLive, chunk.toolCall);
      toolCalls = upsertToolCallRecord(toolCalls, chunk.toolCall);
    } else if (chunk.type === "retry_status" && chunk.retry) {
      streamingRetry =
        chunk.retry.phase === "recovered" ? null : chunk.retry;
      if (chunk.retry.phase === "waiting" || chunk.retry.phase === "group_wait")
        streamingLive = EMPTY_STREAMING_BUFFERS;
    }
  }

  
  
  
  
  if (!stepId && state.streamingStepId) {
    const step = state.steps.find((item) => item.id === state.streamingStepId);
    const sameRun = !event.run?.id || !step?.runId || step.runId === event.run.id;
    if (sameRun) {
      stepId = state.streamingStepId;
      streamingLive = state.streamingLive;
      streamingRetry = state.streamingRetry;
    }
  }

  return {
    steps,
    toolCalls,
    streamingLive,
    streamingStepId: stepId,
    streamingRetry,
  };
}


const STREAM_FLUSH_MS = 32;
let deltaBuffer: Array<{ type: "text" | "thinking"; delta: string }> = [];
let bufferedDeltaChars = 0;
let deltaFlushTimer: ReturnType<typeof setTimeout> | null = null;




let bufferedDeltaSink:
  | ((pending: Array<{ type: "text" | "thinking"; delta: string }>) => void)
  | null = null;

function takeBufferedDeltas(): Array<{ type: "text" | "thinking"; delta: string }> {
  if (deltaFlushTimer !== null) clearTimeout(deltaFlushTimer);
  deltaFlushTimer = null;
  const pending = deltaBuffer;
  deltaBuffer = [];
  bufferedDeltaChars = 0;
  return pending;
}

function applyBufferedDeltas(
  streamingLive: StreamingLiveBuffers,
  pending: readonly { type: "text" | "thinking"; delta: string }[],
): StreamingLiveBuffers {
  let next = streamingLive;
  for (const item of pending) {
    next =
      item.type === "thinking"
        ? applyThoughtDelta(next, item.delta)
        : applyMessageDelta(next, item.delta);
  }
  return next;
}

function flushStreamingDeltas(): void {
  const pending = takeBufferedDeltas();
  if (pending.length === 0) return;
  if (bufferedDeltaSink) {
    bufferedDeltaSink(pending);
    return;
  }
  useAgentSessionStore.setState((state) => ({
    streamingLive: applyBufferedDeltas(state.streamingLive, pending),
  }));
}


let textScanLive: StreamingLiveBuffers | null = null;
let textScanResult = false;

function liveHasStreamingText(live: StreamingLiveBuffers): boolean {
  if (live !== textScanLive) {
    textScanLive = live;
    textScanResult = hasStreamingText(live);
  }
  return textScanResult;
}

function bufferStreamingDelta(type: "text" | "thinking", delta: string): void {
  if (!delta) return;
  const firstText =
    type === "text" &&
    !liveHasStreamingText(useAgentSessionStore.getState().streamingLive);
  bufferedDeltaChars += delta.length;
  const last = deltaBuffer[deltaBuffer.length - 1];
  if (last?.type === type) last.delta += delta;
  else deltaBuffer.push({ type, delta });
  if (firstText || bufferedDeltaChars >= 64 * 1024 || deltaBuffer.length >= 64) {
    flushStreamingDeltas();
    return;
  }
  if (deltaFlushTimer === null)
    deltaFlushTimer = setTimeout(flushStreamingDeltas, STREAM_FLUSH_MS);
}

interface LiveEventSink {
  
  read(): AgentSessionStoreState;
  
  write(
    next:
      | Partial<AgentSessionStoreState>
      | ((
          state: AgentSessionStoreState,
        ) => Partial<AgentSessionStoreState> | AgentSessionStoreState),
  ): void;
  
  immediate(run: () => void): void;
  
  defer(run: () => void): void;
}











function foldLiveEvent(
  sink: LiveEventSink,
  event: SessionLiveEvent,
  streamSessionId?: string,
): void {
  if (stoppedRuns.rejectsEvent(event)) return;
  
  const streamVisible =
    streamSessionId === undefined ||
    streamSessionId === sink.read().selectedSessionId;
  switch (event.type) {
    case "goal_timing_changed": {
      sink.immediate(() =>
        useAgentSessionStore.getState().patchSession(event.sessionId, {
          sessionMetadata: { goalTiming: event.timing },
        }),
      );
      break;
    }
    case "transcript_reconcile": {
      if (streamVisible) sink.defer(() => reconcileSelectedTranscript(event.sessionId));
      break;
    }
    case "domain_reconnected": {
      
      
      
      if (!streamVisible || event.sessionId !== sink.read().selectedSessionId) break;
      sink.defer(() => reconcileSelectedTranscript(event.sessionId));
      const current = sink.read();
      const stored = current.sessions.find(item => item.id === event.sessionId)
        ?.sessionMetadata?.contextCompaction as StoredContextCompaction | undefined;
      
      sink.defer(() => void useAgentSessionStore.getState().refreshCompactionState(event.sessionId));
      const settled = reconcileCompactionNotice(current.contextCompactionNotice, stored);
      if (settled === current.contextCompactionNotice) break;
      sink.write({ contextCompactionNotice: settled });
      sink.defer(() => void useAgentSessionStore.getState().refreshDetail());
      break;
    }
    case "conversation_git_messages": {
      if (streamSessionId)
        sink.immediate(() =>
          useAgentSessionStore
            .getState()
            .ingestConversationMessages(streamSessionId, event.messages),
        );
      break;
    }
    case "execution_status": {
      if (!streamVisible || event.sessionId !== sink.read().selectedSessionId) break;
      sink.write(state => ({ runs: state.runs.map(run => run.id === event.runId && run.sessionId === event.sessionId
        ? { ...run, execution: event.execution } : run) }));
      break;
    }
    case "message": {
      if (!streamVisible || event.message.sessionId !== sink.read().selectedSessionId) break;
      sink.write((state) => {
        const messages = upsertById(state.messages, event.message, Infinity);
        const cached = state.sessionDetailCache[event.message.sessionId];
        const base = { ...cached,
          runs: state.runs, steps: state.steps, toolCalls: state.toolCalls,
          events: state.events, permissions: state.permissions, messages,
          sessionStats: state.sessionStats, sessionTodos: state.sessionTodos,
          sessionInvocationUsage: state.sessionInvocationUsage, cachedAt: cached?.cachedAt ?? 0,
          ...(cached?.timelineMessages ? {
            timelineMessages: upsertById(cached.timelineMessages, previewTimelineMessage(event.message), Infinity),
          } : {}),
        };
        const entry = isSessionHistoryReading(event.message.sessionId) || base.historyPagesLoaded
          ? base : compactSessionTail(base);
        return {
          messages: entry.messages, runs: entry.runs, steps: entry.steps,
          toolCalls: entry.toolCalls, events: entry.events, permissions: entry.permissions,
          sessionDetailCache: { ...state.sessionDetailCache, [event.message.sessionId]: entry },
          streamingCompletedSteps: retireSnapshots(
            state.streamingCompletedSteps, state.steps, messages, state.toolCalls, false,
          ),
        };
      });
      break;
    }
    case "event": {
      if (!streamVisible || event.event.sessionId !== sink.read().selectedSessionId) break;
      sink.write((state) => ({ events: upsertById(state.events, event.event, 256) }));
      sink.write((state) =>
        detailCachePatch(state, event.event.sessionId, { events: state.events }),
      );
      break;
    }
    case "permission_updated": {
      if (!streamVisible || event.permission.sessionId !== sink.read().selectedSessionId) break;
      sink.write((state) => ({ permissions: upsertById(state.permissions, event.permission) }));
      sink.write((state) =>
        detailCachePatch(state, event.permission.sessionId, { permissions: state.permissions }),
      );
      break;
    }
    case "input_queue_changed": {
      sink.defer(() => void useAgentSessionStore.getState().loadInputQueue(event.sessionId));
      break;
    }
    case "runtime_snapshot": {
      if (!streamVisible || sink.read().selectedSessionId !== event.sessionId)
        break;
      const previousStatus = sink.read().sessions.find(
        (session) => session.id === event.sessionId,
      )?.status;
      const next = projectRuntimeSnapshot(sink.read(), event);
      const runtimeActive = [
        "running",
        "queued",
        "waiting_permission",
        "waiting_input",
      ].includes(event.session.status);
      clearStreamingBuffers();
      sink.write((state) => {
        const index = state.sessions.findIndex(
          (session) => session.id === event.sessionId,
        );
        if (index < 0) return state;
        const sessions = [...state.sessions];
        sessions[index] = patchAgentSession(
          sessions[index],
          event.session,
        );
        return {
          sessions,
          ...(event.run?.sessionId === event.sessionId
            ? { runs: upsertById(state.runs, event.run) }
            : {}),
          steps: next.steps,
          toolCalls: next.toolCalls,
          streamingStepId: runtimeActive ? next.streamingStepId : null,
          streamingLive: runtimeActive
            ? next.streamingLive
            : EMPTY_STREAMING_BUFFERS,
          streamingRetry: runtimeActive ? next.streamingRetry : null,
          
          streamingCompletedSteps: runtimeActive && next.streamingStepId
            ? state.streamingCompletedSteps.filter(
                (item) => item.stepId !== next.streamingStepId,
              )
            : state.streamingCompletedSteps,
        };
      });
      sink.defer(() =>
        scheduleSessionListRefreshOnSettle(
          event.sessionId,
          previousStatus,
          event.session.status,
        ),
      );
      
      sink.defer(() => scheduleLiveRefreshDetail(runtimeActive ? "usage" : "detail"));
      break;
    }
    case "media_job":
      if (streamVisible) sink.defer(() => scheduleLiveRefreshDetail("usage"));
      break;
    case "runtime_state": {
      sink.immediate(() =>
        useAgentSessionStore.getState().patchSession(event.sessionId, event.patch),
      );
      if (sink.read().selectedSessionId !== event.sessionId) break;
      
      if (event.run?.sessionId === event.sessionId) {
        const run = event.run;
        sink.write((state) => ({ runs: upsertById(state.runs, run) }));
      }
      const terminal = [
        "completed",
        "failed",
        "cancelled",
        "interrupted",
      ].includes(event.patch.status ?? "");
      if (event.reset) {
        if (terminal) {
          clearFinalReplyRetry();
          const pending = takeBufferedDeltas();
          sink.write((state) => {
            const settled = {
              ...state,
              streamingLive: applyBufferedDeltas(
                state.streamingLive,
                pending,
              ),
            };
            return {
              streamingRetry: null,
              streamingCompletedSteps: retireSnapshots(
                snapshotCurrentStep(settled), state.steps, state.messages, state.toolCalls, false,
              ),
              streamingStepId: null,
              streamingLive: EMPTY_STREAMING_BUFFERS,
            };
          });
        } else {
          clearFinalReplyRetry();
          clearStreamingBuffers();
          sink.write({
            streamingRetry: null,
            streamingStepId: null,
            streamingLive: EMPTY_STREAMING_BUFFERS,
            streamingCompletedSteps: [],
          });
        }
      }
      if (event.refresh) sink.defer(() => scheduleLiveRefreshDetail());
      if (terminal) sink.defer(() => scheduleInvocationUsageRefresh());
      break;
    }
    case "step_started": {
      if (!streamVisible) break;
      const pending = takeBufferedDeltas();
      sink.write((state) => {
        const settled = {
          ...state,
          streamingLive: applyBufferedDeltas(
            state.streamingLive,
            pending,
          ),
        };
        
        const sameStep = state.streamingStepId === event.stepId;
        
        const restart = sameStep && Boolean(event.fromStart);
        const keep = sameStep && !restart;
        const completedSteps = sameStep
          ? restart || hasStreamingContent(settled.streamingLive)
            ? state.streamingCompletedSteps.filter((item) => item.stepId !== event.stepId)
            : state.streamingCompletedSteps
          : event.fromStart
            ? snapshotCurrentStep(settled).filter((item) => item.stepId !== event.stepId)
            : snapshotCurrentStep(settled);
        return {
          streamingRetry: keep ? state.streamingRetry : null,
          streamingStepId: event.stepId,
          streamingLive: keep ? settled.streamingLive : EMPTY_STREAMING_BUFFERS,
          streamingCompletedSteps: retireSnapshots(
            completedSteps, state.steps, state.messages, state.toolCalls, false,
          ).slice(-8),
          ...(event.step
            ? { steps: upsertById(state.steps, event.step) }
            : {}),
        };
      });
      break;
    }
    case "retry_status": {
      if (!streamVisible) break;
      if (sink.read().streamingStepId !== event.stepId) break;
      const reset =
        event.retry.phase === "waiting" ||
        event.retry.phase === "group_wait";
      if (reset) clearStreamingBuffers();
      sink.write({
        streamingRetry:
          event.retry.phase === "recovered" ? null : event.retry,
        ...(reset ? { streamingLive: EMPTY_STREAMING_BUFFERS } : {}),
      });
      break;
    }
    case "message_delta":
      if (!streamVisible) break;
      if (sink.read().streamingStepId !== event.stepId) break;
      bufferStreamingDelta("text", event.delta);
      break;
    case "thought_delta":
      if (!streamVisible) break;
      if (sink.read().streamingStepId !== event.stepId) break;
      bufferStreamingDelta("thinking", event.delta);
      break;
    case "tool_call": {
      if (!streamVisible) break;
      const current = sink.read();
      const isNewCall = !current.toolCalls.some(
        (call) => call.id === event.toolCall.id,
      );
      
      
      
      
      const adoptsStep =
        !current.streamingStepId &&
        event.toolCall.status === "running" &&
        !current.streamingCompletedSteps.some((item) => item.stepId === event.stepId);
      const paintsLane = current.streamingStepId === event.stepId || adoptsStep;
      const pending = paintsLane ? takeBufferedDeltas() : [];
      sink.write((s) => {
        const streamingLive = paintsLane
          ? applyToolCall(applyBufferedDeltas(s.streamingLive, pending), event.toolCall)
          : s.streamingLive;
        return {
          ...(paintsLane
            ? { streamingStepId: event.stepId, streamingLive }
            : {}),
          toolCalls: upsertToolCallRecord(s.toolCalls, event.toolCall),
        };
      });
      if (isNewCall) sink.defer(() => scheduleInvocationUsageRefresh());
      break;
    }
    case "tool_result": {
      if (!streamVisible) break;
      
      
      const paintsLane = sink.read().streamingStepId === event.stepId;
      const pending = paintsLane ? takeBufferedDeltas() : [];
      sink.write((s) => {
        const streamingLive = paintsLane
          ? applyToolResult(applyBufferedDeltas(s.streamingLive, pending), event.toolCall)
          : s.streamingLive;
        return {
          ...(paintsLane ? { streamingLive } : {}),
          toolCalls: upsertToolCallRecord(s.toolCalls, event.toolCall),
        };
      });
      break;
    }
    case "context_compaction_state": {
      const stateSessionId = event.message.sessionId;
      
      if (streamSessionId !== undefined && streamSessionId !== stateSessionId)
        break;
      const session = sink.read().sessions.find(
        (item) => item.id === stateSessionId,
      );
      const visible = streamVisible && stateSessionId === sink.read().selectedSessionId;
      const cached = sink.read().sessionDetailCache[stateSessionId];
      const messages = visible ? sink.read().messages : cached?.messages;
      const row = messages?.find((message) => message.id === event.state.id);
      const previous = row && compactionRowState(row);
      if (previous && isStaleCompactionState(event.state, previous))
        break;
      const current = sessionCompaction(session);
      if (current && current.id !== event.state.id && current.startedAt > event.state.startedAt)
        break;
      if (current?.id !== event.state.id || current.status !== event.state.status || event.state.estimate)
        sink.immediate(() =>
          useAgentSessionStore.getState().patchSession(stateSessionId, {
            sessionMetadata: {
              ...session?.sessionMetadata,
              contextCompaction: event.state,
              ...(event.state.estimate ? { contextCompactionEstimate: event.state.estimate } : {}),
            },
          }),
        );
      if (!visible && !cached)
        break;
      sink.write((state) => {
        const nextMessages = upsertById(messages ?? [], event.message);
        return {
          ...(visible ? { contextCompactionNotice: contextCompactionNotice(event.state), messages: nextMessages } : {}),
          ...detailCachePatch(state, stateSessionId, {
            messages: nextMessages,
            ...(cached?.timelineMessages ? {
              timelineMessages: upsertById(cached.timelineMessages, previewTimelineMessage(event.message)),
            } : {}),
          }),
        };
      });
      if (visible && event.state.status !== "running") {
        sink.defer(() => void useAgentSessionStore.getState().fetchSessionStats());
        sink.defer(() => scheduleLiveRefreshDetail());
      }
      break;
    }
    case "context_compaction_started":
      if (!streamVisible) break;
      sink.write({ contextCompactionNotice: { status: "running" } });
      break;
    case "context_compacted":
      settleCompactionMetadata(streamSessionId ?? event.event?.sessionId, "completed");
      if (!streamVisible) break;
      sink.write({
        contextCompactionNotice: {
          status: "completed",
          originalTokens: event.originalTokens,
          compressedTokens: event.compressedTokens,
          messageCount: event.messageCount,
        },
      });
      sink.defer(() => void useAgentSessionStore.getState().fetchSessionStats());
      sink.defer(() => scheduleLiveRefreshDetail());
      break;
    case "context_compaction_failed":
      settleCompactionMetadata(
        streamSessionId ?? event.event?.sessionId,
        "failed",
        event.error,
      );
      if (!streamVisible) break;
      sink.write({
        contextCompactionNotice: { status: "failed", error: event.error },
      });
      break;
  }
}

export interface AgentSessionStoreState {
  projectId: string | null;
  draftMode: AgentSessionMode;
  interactionState: {
    sessionId: string;
    items: AgentInteraction[];
    loading: boolean;
    error: string | null;
  } | null;
  sessions: AgentSession[];
  sessionListTotal: number | null;
  sessionListOffset: number;
  



  sessionListLoadedAt: number;
  sessionListLoading: boolean;
  sessionListError: string | null;
  detailLoading: boolean;
  
  detailRefreshing: boolean;
  detailError: string | null;
  selectedSessionId: string | null;
  panelOpen: boolean;
  runs: AgentRun[];
  steps: AgentRunStep[];
  events: RuntimeEvent[];
  messages: AgentRuntimeMessage[];
  toolCalls: ToolCallRecord[];
  childSessions: Record<string, AgentSession[]>;
  permissions: PermissionDecision[];
  sessionStats: SessionStats | null;
  sessionTodos: TodoItem[];
  sessionInvocationUsage: SessionInvocationUsageResponse | null;
  readSessionMarkers: Record<string, string>;
  sessionDetailCache: Record<string, SessionDetailCacheEntry>;

  
  streamingRetry: LlmRetryState | null;
  streamingStepId: string | null;
  streamingLive: StreamingLiveBuffers;
  streamingCompletedSteps: CompletedLiveStep[];
  contextCompactionNotice: ContextCompactionNotice | null;

  inputQueues: Record<string, QueuedInput[]>;
  pendingQueueItems: Record<string, QueuedInput[]>;
  inputQueueRevisions: Record<string, number>;

  setProjectId: (projectId: string | null) => void;
  setDraftMode: (mode: AgentSessionMode) => void;
  refreshInteractions: (sessionId: string) => Promise<void>;
  replyInteraction: (
    sessionId: string,
    interactionId: string,
    body: AgentInteractionReply,
  ) => Promise<void>;
  updateSessionMode: (
    sessionId: string,
    mode: AgentSessionMode,
  ) => Promise<void>;
  




  updateSessionGoal: (sessionId: string, action: AgentGoalAction) => Promise<void>;
  deleteSessionGoal: (sessionId: string) => Promise<void>;
  





  ensureSessionsLoaded: () => Promise<void>;
  refreshSessions: (options?: {
    joinPending?: boolean;
    initial?: boolean;
  }) => Promise<void>;
  







  syncSessionSummary: (sessionId: string) => Promise<void>;
  loadMoreSessions: () => Promise<void>;
  resetSessionDetailForDraft: () => void;
  resetConversationHistory: (sessionId: string) => void;
  submitSessionDraft: (
    projectId: string,
    body: SessionInputBody,
  ) => Promise<AgentSession>;
  deleteSession: (sessionId: string, onViewArchive?: () => void) => Promise<string[]>;
  permanentlyDeleteSession: (sessionId: string) => Promise<string[]>;
  discardRemovedSessions: (
    sessionIds: string[],
    projectId: string | null,
  ) => void;
  openPanel: (sessionId: string, options?: { forceFresh?: boolean }) => void;
  
  paintPersistedDetail: (sessionId: string) => Promise<void>;
  closePanel: () => void;
  compactHistoryTail: () => void;
  loadOlderHistory: (options?: { retainViewport?: boolean }) => Promise<void>;
  loadTimelineIndex: () => Promise<void>;
  loadHistoryUntil: (entryId: string) => Promise<boolean>;
  
  refreshCompactionState: (sessionId: string) => Promise<void>;
  
  settleStaleCompaction: (sessionId: string) => void;
  refreshDetail: (options?: {
    joinPending?: boolean;
    forceFresh?: boolean;
    
    reuseCache?: boolean;
    
    background?: boolean;
    
    transcript?: boolean;
  }) => Promise<void>;
  fetchChildSessions: (parentId: string, childIds?: string[]) => Promise<void>;
  







  hydrateChildSessions: () => Promise<void>;
  resumeSession: (sessionId: string, message?: string) => Promise<void>;
  fetchSessionStats: () => Promise<void>;
  fetchSessionTodos: () => Promise<void>;
  fetchSessionInvocationUsage: () => Promise<void>;
  replyPermission: (
    permissionId: string,
    reply: "once" | "always" | "reject",
  ) => Promise<void>;
  updateSessionPermissions: (
    sessionId: string,
    body: {
      permissionTier?: SynaxPermissionTier;
      permissionOverrides?: Partial<Record<"read" | "write" | "delete" | "shell" | "task", "allow" | "ask" | "deny">>;
    },
  ) => Promise<void>;
  sendSessionMessage: (
    sessionId: string,
    body: SessionInputBody,
  ) => Promise<void>;
  submitOrEnqueueSessionInput: (
    sessionId: string,
    body: SessionInputBody,
  ) => Promise<"sent" | "queued">;
  loadInputQueue: (sessionId: string) => Promise<void>;
  enqueueSessionInput: (
    sessionId: string,
    body: SessionInputBody,
    activeRunId?: string | null,
  ) => Promise<"sent" | "queued">;
  removeQueuedInput: (sessionId: string, itemId: string) => Promise<void>;
  moveQueuedInput: (
    sessionId: string,
    itemId: string,
    target: QueuedMoveTarget,
  ) => Promise<void>;
  forceQueuedInput: (sessionId: string, itemId: string) => Promise<void>;
  setInputQueue: (sessionId: string, items: QueuedInput[], revision?: number) => void;
  cancelSessionRun: (
    sessionId: string,
    options?: { includeAgents?: boolean },
  ) => Promise<void>;
  
  ingestConversationMessages: (sessionId: string, messages: AgentRuntimeMessage[]) => void;
  





  ingestInjectedMessage: (message: AgentRuntimeMessage) => void;
  applyLiveEvent: (event: SessionLiveEvent, streamSessionId?: string) => void;
  




  applyLiveEvents: (items: LiveEventInput[]) => void;
  patchSession: (sessionId: string, patch: Partial<AgentSession>) => boolean;
  markSessionRead: (sessionId: string) => void;
}

type SessionDetailState = Pick<
  AgentSessionStoreState,
  | "selectedSessionId"
  | "interactionState"
  | "panelOpen"
  | "runs"
  | "steps"
  | "events"
  | "messages"
  | "toolCalls"
  | "childSessions"
  | "permissions"
  | "sessionStats"
  | "sessionTodos"
  | "sessionInvocationUsage"
  | "streamingRetry"
  | "streamingStepId"
  | "streamingLive"
  | "streamingCompletedSteps"
  | "contextCompactionNotice"
>;

function emptySessionDetailState(): SessionDetailState {
  return {
    selectedSessionId: null,
    interactionState: null,
    panelOpen: false,
    runs: [],
    steps: [],
    events: [],
    messages: [],
    toolCalls: [],
    childSessions: {},
    permissions: [],
    sessionStats: null,
    sessionTodos: [],
    sessionInvocationUsage: null,
    streamingRetry: null,
    streamingStepId: null,
    streamingLive: EMPTY_STREAMING_BUFFERS,
    streamingCompletedSteps: [],
    contextCompactionNotice: null,
  };
}

function clearStreamingBuffers(): void {
  deltaBuffer = [];
  if (deltaFlushTimer !== null) clearTimeout(deltaFlushTimer);
  deltaFlushTimer = null;
}

function snapshotCurrentStep(
  state: AgentSessionStoreState,
): CompletedLiveStep[] {
  if (!state.streamingStepId || !hasStreamingContent(state.streamingLive))
    return state.streamingCompletedSteps;
  const step = state.steps.find((item) => item.id === state.streamingStepId);
  return [
    ...state.streamingCompletedSteps.filter(
      (item) => item.stepId !== state.streamingStepId,
    ),
    {
      stepId: state.streamingStepId,
      stepIndex: step?.index ?? state.streamingCompletedSteps.length + 1,
      startedAt: step?.startedAt,
      runId:
        step?.runId ??
        state.sessions.find((item) => item.id === state.selectedSessionId)
          ?.activeRunId ??
        undefined,
      blocks: snapshotStreamingBuffers(state.streamingLive),
    },
  ].slice(-8);
}









function retireSnapshots(
  snapshots: AgentSessionStoreState["streamingCompletedSteps"],
  steps: AgentRunStep[],
  messages: AgentRuntimeMessage[],
  toolCalls: ToolCallRecord[],
  incremental: boolean,
): AgentSessionStoreState["streamingCompletedSteps"] {
  return retirePersistedSnapshots(
    snapshots,
    steps,
    messages,
    incremental ? undefined : toolCalls,
  );
}

export const useAgentSessionStore = create<AgentSessionStoreState>(
  (set, get) => ({
    projectId: null,
    draftMode: "chat",
    interactionState: null,
    sessions: [],
    sessionListTotal: null,
    sessionListOffset: 0,
    sessionListLoadedAt: 0,
    sessionListLoading: false,
    sessionListError: null,
    detailLoading: false,
    detailRefreshing: false,
    detailError: null,
    selectedSessionId: null,
    panelOpen: false,
    runs: [],
    steps: [],
    events: [],
    messages: [],
    toolCalls: [],
    childSessions: {},
    permissions: [],
    sessionStats: null,
    sessionTodos: [],
    sessionInvocationUsage: null,
    readSessionMarkers: {},
    sessionDetailCache: {},
    streamingRetry: null,
    streamingStepId: null,
    streamingLive: EMPTY_STREAMING_BUFFERS,
    streamingCompletedSteps: [],
    contextCompactionNotice: null,
    inputQueues: {},
    pendingQueueItems: {},
    inputQueueRevisions: {},

    setDraftMode: (draftMode) => set({ draftMode }),

    refreshInteractions: async (sessionId) => {
      if (get().selectedSessionId !== sessionId) return;
      if (isRuntimeResourceGone(sessionId)) return;
      const version = ++interactionRefreshVersion;
      const previous = get().interactionState;
      set({
        interactionState: {
          sessionId,
          items: previous?.sessionId === sessionId ? previous.items : [],
          loading: true,
          error: null,
        },
      });
      try {
        const { interactions } =
          await agentRuntimeApi.listInteractions(sessionId);
        if (
          version !== interactionRefreshVersion ||
          get().selectedSessionId !== sessionId
        )
          return;
        const items = mergeInteractions(interactions).filter(item => !stoppedRuns.isStoppedRun(item.runId));
        set({
          interactionState: {
            sessionId,
            items,
            loading: false,
            error: null,
          },
        });
        
        unparkAnsweredSession(sessionId, items, get().patchSession);
      } catch (error) {
        if (
          version !== interactionRefreshVersion ||
          get().selectedSessionId !== sessionId
        )
          return;
        set({
          interactionState: {
            sessionId,
            items: get().interactionState?.items ?? [],
            loading: false,
            error: error instanceof Error ? error.message : String(error),
          },
        });
      }
    },

    replyInteraction: async (sessionId, interactionId, body) => {
      const { interaction } = await agentRuntimeApi.replyInteraction(
        sessionId,
        interactionId,
        body,
      );
      if (body.action === "submit" || body.action === "skip") {
        set((state) => ({
          sessions: state.sessions.map((session) =>
            session.id === sessionId && session.status === "waiting_input"
              ? {
                  ...session,
                  status: "running",
                  
                  pendingResumeToken: null,
                  blockedReason: null,
                }
              : session,
          ),
        }));
      }
      const current = get().interactionState;
      if (
        get().selectedSessionId === sessionId &&
        current?.sessionId === sessionId
      ) {
        
        ++interactionRefreshVersion;
        set({
          interactionState: {
            ...current,
            loading: false,
            error: null,
            items: current.items.map((item) =>
              item.id === interactionId ? interaction : item,
            ),
          },
        });
        unparkAnsweredSession(
          sessionId,
          get().interactionState?.items ?? [],
          get().patchSession,
        );
      }
      void get().refreshSessions();
    },

    updateSessionMode: async (sessionId, mode) => {
      const session = get().sessions.find((s) => s.id === sessionId);
      
      if (!session || !canSwitchSessionMode(session)) {
        throw new AppError(
          "Work modes are only available on a primary native Synax session.",
          { level: "business", code: "SESSION_MODE_UNSUPPORTED" },
        );
      }
      const { session: updated } = await agentRuntimeApi.updateSessionMode(
        sessionId,
        mode,
      );
      get().patchSession(sessionId, updated);
    },

    updateSessionGoal: async (sessionId, action) => {
      const { session: updated } = await agentRuntimeApi.updateSessionGoal(
        sessionId,
        action,
      );
      get().patchSession(sessionId, updated);
      void get().refreshDetail();
    },

    deleteSessionGoal: async (sessionId) => {
      const { session: updated } = await agentRuntimeApi.deleteSessionGoal(sessionId);
      get().patchSession(sessionId, updated);
      void get().refreshDetail();
    },

    setProjectId: (projectId) => {
      if (projectId === get().projectId) return;
      flushLiveEvents();
      rememberSelectedTranscript();
      const previous = get();
      
      if (previous.projectId) {
        rememberSessionList(previous.projectId, {
          sessions: previous.sessions,
          total: previous.sessionListTotal,
          offset: previous.sessionListOffset,
          loadedAt: previous.sessionListLoadedAt,
        });
        rememberInactiveProjectDetails(
          previous.projectId,
          previous.sessionDetailCache,
        );
      }
      clearFinalReplyRetry();
      clearScheduledSessionRefresh();
      activeSessionsRefresh = null;
      activeSessionsPage = null;
      activeDetailRefresh = null;
      activeTranscriptRefresh = null;
      clearInvocationUsageRefresh();
      ++detailRefreshEpoch;
      releaseSessionLiveSubscription();
      clearStreamingBuffers();
      const cached = recallSessionList(projectId);
      set({
        projectId,
        draftMode: "chat",
        sessions: cached?.sessions ?? [],
        sessionListTotal: cached?.total ?? null,
        sessionListOffset: cached?.offset ?? 0,
        sessionListLoadedAt: cached?.loadedAt ?? 0,
        sessionListLoading: false,
        sessionListError: null,
        detailLoading: false,
        detailError: null,
        readSessionMarkers: loadReadMarkers(projectId),
        sessionDetailCache: projectId
          ? trimSessionDetailCache(recallInactiveProjectDetails(projectId))
          : {},
        ...emptySessionDetailState(),
      });
      
      discardQueuedLiveEvents();
      void get().ensureSessionsLoaded();
    },

    ensureSessionsLoaded: async () => {
      const { projectId, sessionListLoadedAt } = get();
      if (!projectId) return;
      
      if (sessionListLoadedAt > 0) {
        void get().hydrateChildSessions();
        return;
      }
      await get().refreshSessions({ joinPending: true, initial: true });
      void get().hydrateChildSessions();
    },

    refreshSessions: async (options) => {
      const { projectId } = get();
      const pageSize = options?.initial
        ? SESSION_INITIAL_PAGE_SIZE
        : SESSION_PAGE_SIZE;
      if (!projectId) return;
      if (activeSessionsRefresh?.projectId === projectId) {
        if (!options?.joinPending) activeSessionsRefresh.again = true;
        return activeSessionsRefresh.promise;
      }
      const refresh = { projectId, again: false, promise: Promise.resolve() };
      activeSessionsRefresh = refresh;
      set({ sessionListLoading: true, sessionListError: null });
      refresh.promise = (async () => {
        try {
          do {
            refresh.again = false;
            const before = new Map(
              get().sessions.map((session) => [session.id, session]),
            );
            const { items, totalCount } = await agentRuntimeApi.listSessions({
              projectId,
              limit: pageSize,
            });
            if (
              activeSessionsRefresh !== refresh ||
              get().projectId !== projectId
            )
              return;
            set((state) => {
              const current = new Map(
                state.sessions.map((session) => [session.id, session]),
              );
              const ids = new Set(items.map((session) => session.id));
              const added = state.sessions.filter(
                (session) =>
                  (!before.has(session.id) ||
                    session.id === state.selectedSessionId ||
                    (items.length === pageSize &&
                      (Number(session.sessionMetadata?.pinned === true) <
                        Number(
                          items[items.length - 1].sessionMetadata?.pinned ===
                            true,
                        ) ||
                        ((session.sessionMetadata?.pinned === true) ===
                          (items[items.length - 1].sessionMetadata?.pinned ===
                            true) &&
                          
                          session.createdAt <=
                            items[items.length - 1].createdAt)))) &&
                  !ids.has(session.id) &&
                  !isRuntimeResourceGone(session.id),
              );
              const rows = items
                .filter((session) => !isRuntimeResourceGone(session.id))
                .map((session) => {
                  const live = withSettledCompaction(
                    current.get(session.id),
                    session,
                  );
                  
                  if (live && stoppedRuns.rejectsSession(session)) return live;
                  if (
                    live &&
                    isTerminalSessionStatus(live.status) &&
                    !isTerminalSessionStatus(session.status) &&
                    live.updatedAt >= session.updatedAt
                  )
                    return live;
                  
                  return live &&
                    (live.updatedAt > session.updatedAt ||
                      (live !== before.get(session.id) &&
                        live.updatedAt === session.updatedAt))
                    ? live
                    : live && sameSessionSummary(live, session)
                      ? live
                      : session;
                });
              const sessions = [...rows, ...added];
              return {
                sessionListTotal: totalCount,
                sessionListLoadedAt: Date.now(),
                sessionListOffset:
                  items.length < pageSize ||
                  state.sessionListOffset === 0
                    ? items.length
                    : state.sessionListOffset +
                      items.filter((item) => !before.has(item.id)).length,
                sessions:
                  sessions.length === state.sessions.length &&
                  sessions.every((row, i) => row === state.sessions[i])
                    ? state.sessions
                    : sessions,
              };
            });
            
            for (const item of items) {
              if (item.sessionMetadata?.contextCompaction !== undefined) continue;
              if (before.get(item.id)?.sessionMetadata?.contextCompaction === undefined)
                continue;
              get().settleStaleCompaction(item.id);
            }
            
            rememberCurrentSessionList(projectId);
          } while (refresh.again);
        } catch (error) {
          if (activeSessionsRefresh === refresh)
            set({ sessionListError: String(error) });
        } finally {
          if (activeSessionsRefresh === refresh) {
            activeSessionsRefresh = null;
            set({ sessionListLoading: false });
          }
        }
      })();
      return refresh.promise;
    },

    syncSessionSummary: async (sessionId) => {
      if (!sessionId || isRuntimeResourceGone(sessionId)) return;
      const targetProjectId = get().projectId;
      if (!targetProjectId) return;
      let session: AgentSession;
      try {
        ({ session } = await agentRuntimeApi.getSessionSummary(sessionId));
      } catch {
        
        return;
      }
      if (stoppedRuns.rejectsSession(session)) return;
      
      if (session.parentSessionId) {
        if (session.projectId === get().projectId && session.sessionMetadata?.subagentKind !== "side-chat") {
          const parentId = session.parentSessionId;
          const children = get().childSessions[parentId] ?? [];
          const previous = children.find(child => child.id === session.id);
          if (previous && (previous.updatedAt > session.updatedAt || sameSessionSummary(previous, session))) return;
          set(state => ({ childSessions: { ...state.childSessions, [parentId]: upsertById(children, session) } }));
        }
        return;
      }
      if (session.projectId !== get().projectId) {
        
        updateSessionListRows(row => {
          if (row.id !== session.id || row.updatedAt > session.updatedAt || sameSessionSummary(row, session)) return row;
          return session;
        });
        return;
      }
      const previous = get().sessions.find(item => item.id === session.id);
      if (previous && (previous.updatedAt > session.updatedAt || sameSessionSummary(previous, session))) return;
      if (previous && (previous.status !== session.status || previous.activeRunId !== session.activeRunId))
        invalidateSessionTranscript(session.id);
      set((state) => {
        const index = state.sessions.findIndex((item) => item.id === session.id);
        if (index === -1)
          return {
            sessions: [session, ...state.sessions],
            sessionListTotal:
              state.sessionListTotal === null
                ? null
                : state.sessionListTotal + 1,
          };
        const live = state.sessions[index];
        
        if (live === session || live.updatedAt > session.updatedAt) return {};
        const sessions = [...state.sessions];
        sessions[index] = session;
        return { sessions };
      });
      const current = get().projectId;
      if (current) rememberCurrentSessionList(current);
    },

    loadMoreSessions: async () => {
      const { projectId } = get();
      if (!projectId) return;
      if (activeSessionsPage?.projectId === projectId)
        return activeSessionsPage.promise;
      const page = { projectId, promise: Promise.resolve() };
      activeSessionsPage = page;
      page.promise = (async () => {
        try {
          if (activeSessionsRefresh?.projectId === projectId)
            await activeSessionsRefresh.promise;
          if (activeSessionsPage !== page || get().projectId !== projectId)
            return;
          const offset = get().sessionListOffset;
          if (
            get().sessionListTotal !== null &&
            offset >= get().sessionListTotal!
          )
            return;
          set({ sessionListError: null });
          const { items, totalCount } = await agentRuntimeApi.listSessions({
            projectId,
            limit: SESSION_PAGE_SIZE,
            offset,
          });
          if (activeSessionsPage !== page || get().projectId !== projectId)
            return;
          set((state) => {
            const ids = new Set(state.sessions.map((session) => session.id));
            return {
              sessions: [
                ...state.sessions,
                ...items.filter(
                  (session) =>
                    !ids.has(session.id) && !isRuntimeResourceGone(session.id),
                ),
              ],
              sessionListTotal: totalCount,
              sessionListOffset: state.sessionListOffset + items.length,
            };
          });
          rememberCurrentSessionList(projectId);
        } catch (error) {
          if (activeSessionsPage === page)
            set({ sessionListError: String(error) });
        } finally {
          if (activeSessionsPage === page) activeSessionsPage = null;
        }
      })();
      return page.promise;
    },

    resetSessionDetailForDraft: () => {
      profileFetchedAt.clear();
      rememberSelectedTranscript();
      ++detailRefreshEpoch;
      clearInvocationUsageRefresh();
      clearFinalReplyRetry();
      activeDetailRefresh = null;
      activeTranscriptRefresh = null;
      releaseSessionLiveSubscription();
      clearStreamingBuffers();
      set({
        panelOpen: false,
        detailLoading: false,
        detailRefreshing: false,
        detailError: null,
        selectedSessionId: null,
        interactionState: null,
        runs: [],
        steps: [],
        events: [],
        messages: [],
        toolCalls: [],
        permissions: [],
        sessionStats: null,
        sessionTodos: [],
        sessionInvocationUsage: null,
        streamingRetry: null,
        streamingStepId: null,
        streamingLive: EMPTY_STREAMING_BUFFERS,
        streamingCompletedSteps: [],
        contextCompactionNotice: null,
      });
    },

    submitSessionDraft: async (projectId, body) => {
      const message = body.message.trim();
      
      const attachmentText = body.contentParts?.find(
        (part): part is Extract<RuntimeContentPart, { type: "text" }> & { attachmentName: string } =>
          part.type === "text" && Boolean(part.attachmentName),
      )?.text.trim() ?? "";
      if (!message && !attachmentText && !body.contentParts?.some((p) => p.type !== "text")) {
        throw new AppError("Session message is required.", {
          level: "business",
          code: "VALIDATION",
        });
      }
      const prompt = body.prompt?.trim() || message || attachmentText || "附件输入 / Media input";
      const mode = body.mode ?? get().draftMode;
      if ((body.backendId && body.backendId !== "native") || body.model?.split("/")[0].endsWith("-acp")) {
        throw new AppError(
          "This execution backend has been removed. Start a native Synax session.",
          { level: "business", code: "VALIDATION" },
        );
      }
      const payload = await agentRuntimeApi.createSession({
        projectId,
        backendId: body.backendId ?? "native",
        model: body.model ?? undefined,
        mediaGeneration: body.mediaGeneration,
        profileId: SYNAX_PROFILE_ID,
        prompt,
        reasoningEffort: body.reasoningEffort ?? undefined,
        skillIds: body.skillIds?.length ? body.skillIds : undefined,
        mcpServerIds: body.mcpServerIds?.length ? body.mcpServerIds : undefined,
        permissionTier: body.permissionTier,
        permissionOverrides: body.permissionOverrides,
        gitWorkspace: body.gitWorkspace,
        sessionMetadata: {
          ...createSynaxSessionMetadata(mode, {
            source: "session-page",
            userPrompt: message || attachmentText,
            ...(body.mediaGeneration
              ? { mediaGeneration: body.mediaGeneration }
              : {}),
          }),
          ...(body.sessionMetadata ?? {}),
        },
      });
      set((s) =>
        s.projectId !== null && s.projectId !== projectId
          ? s
          : {
              sessions: [
                payload.session,
                ...s.sessions.filter((item) => item.id !== payload.session.id),
              ],
            },
      );
      void get().refreshSessions();
      return payload.session;
    },

    deleteSession: async (sessionId, onViewArchive) => {
      const projectId = get().projectId;
      
      markRuntimeResourcePendingRemoval(sessionId);
      let deletedSessionIds: string[];
      let archiveBatchId: string | undefined;
      let parentId: string | null = null;
      try {
        ({ archivedSessionIds: deletedSessionIds, archiveBatchId, parentId } =
          await agentRuntimeApi.deleteSession(sessionId));
      } catch (err) {
        clearRuntimeResourcePendingRemoval(sessionId);
        if (!isMissingSession(err, sessionId)) throw err;
        deletedSessionIds = [sessionId];
      }
      get().discardRemovedSessions(deletedSessionIds, projectId);
      if (archiveBatchId) {
        const batchId = archiveBatchId;
        const zh = useShellStore.getState().preferences.locale === "zh";
        const expiresAt = Date.now() + 8000;
        let restoring = false;
        useNotificationStore.getState().push({
          type: "success",
          layout: "archive",
          message: zh ? "已归档会话" : "Archived chat",
          duration: 8000,
          actions: [
            ...(onViewArchive ? [{ label: zh ? "查看" : "View", onClick: onViewArchive }] : []),
            {
              label: zh ? "撤销" : "Undo",
              variant: "primary",
              onClick: () => {
                if (restoring || Date.now() >= expiresAt) return;
                restoring = true;
                void (async () => {
                  try {
                    const result = await agentRuntimeApi.restoreSessionArchive(batchId);
                    markRuntimeResourcesRestored(result.restoredSessionIds);
                    await get().refreshSessions();
                    if (parentId && get().projectId === projectId) {
                      await get().fetchChildSessions(parentId);
                    }
                  } catch (err) {
                    useNotificationStore.getState().push({
                      type: "error",
                      message: zh ? "恢复会话失败，请前往会话归档重试" : "Failed to restore session. Please retry in Session Archive.",
                    });
                  }
                })();
              },
            },
          ],
        });
      }
      return deletedSessionIds;
    },

    permanentlyDeleteSession: async (sessionId) => {
      const projectId = get().projectId;
      markRuntimeResourcePendingRemoval(sessionId);
      try {
        const { deletedSessionIds } = await agentRuntimeApi.permanentlyDeleteSession(sessionId);
        get().discardRemovedSessions(deletedSessionIds, projectId);
        return deletedSessionIds;
      } catch (error) {
        clearRuntimeResourcePendingRemoval(sessionId);
        if (!isMissingSession(error, sessionId)) throw error;
        get().discardRemovedSessions([sessionId], projectId);
        return [sessionId];
      }
    },

    discardRemovedSessions: (deletedSessionIds, projectId) => {
      markRuntimeResourcesRemoved(deletedSessionIds);
      
      scheduleDeletePersistedDetail(deletedSessionIds);
      forgetSessionsFromLists(deletedSessionIds);
      forgetSessionsFromInactiveDetails(deletedSessionIds);
      const deleted = new Set(deletedSessionIds);
      for (const id of deleted) profileFetchedAt.delete(id);
      useSessionWorkspaceStore.getState().removeSessions(deleted);
      const lastVisit = projectId ? loadSessionLastVisit(projectId) : null;
      if (
        projectId &&
        lastVisit?.kind === "session" &&
        deleted.has(lastVisit.sessionId)
      ) {
        clearSessionLastVisit(projectId);
      }
      if (get().projectId !== projectId) return;
      const shouldClosePanel = Boolean(
        get().selectedSessionId && deleted.has(get().selectedSessionId!),
      );
      if (shouldClosePanel) get().resetSessionDetailForDraft();
      const nextCache = { ...get().sessionDetailCache };
      for (const id of deleted) delete nextCache[id];
      set({
        sessions: get().sessions.filter((session) => !deleted.has(session.id)),
        childSessions: Object.fromEntries(
          Object.entries(get().childSessions)
            .filter(([id]) => !deleted.has(id))
            .map(([id, children]) => [
              id,
              children.filter((child) => !deleted.has(child.id)),
            ]),
        ),
        sessionDetailCache: nextCache,
        sessionListTotal:
          get().sessionListTotal === null
            ? null
            : Math.max(0, get().sessionListTotal! - deleted.size),
        sessionListOffset: Math.max(
          0,
          get().sessionListOffset -
            get().sessions.filter((session) => deleted.has(session.id)).length,
        ),
      });
    },

    resetConversationHistory: (sessionId) => {
      terminalHistoryErrors.delete(sessionId);
      scheduleDeletePersistedDetail([sessionId]);
      const selected = get().selectedSessionId === sessionId;
      const alreadyRefreshing =
        activeDetailRefresh?.sessionId === sessionId ||
        activeTranscriptRefresh?.sessionId === sessionId;
      const existingCache = get().sessionDetailCache[sessionId];
      
      if (alreadyRefreshing && existingCache?.cachedAt === 0) return;
      if (selected) clearFinalReplyRetry();
      ++detailRefreshEpoch;
      activeDetailRefresh = null;
      activeTranscriptRefresh = null;
      if (selected) {
        releaseSessionLiveSubscription();
        clearStreamingBuffers();
      }
      set((state) => {
        const cache = { ...state.sessionDetailCache };
        const previous = cache[sessionId];
        if (previous) {
          cache[sessionId] = {
            ...previous,
            live: undefined,
            cachedAt: 0,
            historyPagesLoaded: false,
            timelineIndexLoaded: false,
          };
        }
        return {
          sessionDetailCache: cache,
          inputQueues: { ...state.inputQueues, [sessionId]: [] },
          ...(selected
            ? {
                
                detailLoading: false,
                detailRefreshing: true,
                detailError: null,
                streamingRetry: null,
                streamingStepId: null,
                streamingLive: EMPTY_STREAMING_BUFFERS,
                streamingCompletedSteps: [],
                interactionState: null,
                contextCompactionNotice: null,
              }
            : {}),
        };
      });
      if (selected) ensureLiveStream(sessionId);
      void get().refreshDetail();
    },

    refreshCompactionState: async (sessionId) => {
      const row = () => get().sessions.find((item) => item.id === sessionId);
      
      const status = row()?.status;
      if (isActiveSessionStatus(status) || status === "queued") return;
      
      const observed = sessionCompaction(row());
      const reported = observed?.status === "running";
      const painted = paintsRunningCompaction(sessionId);
      if (!reported && !painted) return;
      if (compactionRepairs.has(sessionId)) return;
      compactionRepairs.add(sessionId);
      try {
        const { session } = await agentRuntimeApi.getSessionSummary(sessionId, { silent: true });
        const current = row();
        if (!current) return;
        const latest = sessionCompaction(current);
        if (latest?.id !== observed?.id || latest?.status !== observed?.status) return;
        const authoritative = sessionCompaction(session);
        const running = authoritative?.status === "running";
        if (latest?.status !== authoritative?.status)
          get().patchSession(sessionId, {
            sessionMetadata: {
              ...current.sessionMetadata,
              
              contextCompaction: running ? authoritative! : null,
            },
          });
        if (running) return;
        
        get().settleStaleCompaction(sessionId);
      } catch {
        
      } finally {
        compactionRepairs.delete(sessionId);
      }
    },

    settleStaleCompaction: (sessionId) => {
      const row = get().sessions.find((item) => item.id === sessionId);
      
      if (!row || isActiveSessionStatus(row.status) || row.status === "queued")
        return;
      if (
        get().selectedSessionId === sessionId &&
        get().contextCompactionNotice?.status === "running"
      )
        set({ contextCompactionNotice: null });
      if (!paintsRunningCompaction(sessionId)) return;
      
      dropRunningCompactionRows(sessionId);
      invalidateSessionTranscript(sessionId);
      if (get().selectedSessionId === sessionId) void get().refreshDetail();
    },

    openPanel: (sessionId, options) => {
      if (isRuntimeResourceGone(sessionId)) return;
      if (get().selectedSessionId !== sessionId) rememberSelectedTranscript();
      const { panelOpen, selectedSessionId: prev } = get();
      const session = get().sessions.find((s) => s.id === sessionId);
      const liveSession = isActiveSessionStatus(session?.status);
      const forceFresh = options?.forceFresh === true;
      const existingCache = get().sessionDetailCache[sessionId];
      const cacheFresh = isReusableInactivePageCache(existingCache);
      if (panelOpen && prev === sessionId) {
        
        if (!forceFresh && cacheFresh) return;
        if (
          forceFresh &&
          (activeDetailRefresh?.sessionId === sessionId ||
            activeTranscriptRefresh?.sessionId === sessionId)
        ) {
          return;
        }
      }

      const isSwitch = prev !== sessionId;
      if (isSwitch || forceFresh) {
        clearFinalReplyRetry();
        ++detailRefreshEpoch;
        clearInvocationUsageRefresh();
        activeDetailRefresh = null;
        activeTranscriptRefresh = null;
      }
      get().markSessionRead(sessionId);
      
      const cached = existingCache;
      const cachedLive = !forceFresh && liveSession && cached?.live && cached.live.runId === session?.activeRunId
        ? cached.live : undefined;
      
      const needsRefresh = forceFresh || !cacheFresh;
      set((state) => ({
        panelOpen: true,
        detailLoading: !cached?.cachedAt && !cachedLive,
        detailRefreshing: needsRefresh && Boolean(cached?.cachedAt || cachedLive),
        detailError: null,
        selectedSessionId: sessionId,
        sessionDetailCache: trimSessionDetailCache(cached
          ? { ...state.sessionDetailCache, [sessionId]: { ...cached, live: forceFresh ? undefined : cached.live, lastVisitedAt: Date.now() } }
          : state.sessionDetailCache, sessionId),
        ...(isSwitch ? { interactionState: null } : {}),
        ...(isSwitch
          ? {
              streamingRetry: cachedLive?.streamingRetry ?? null,
              streamingStepId: cachedLive?.streamingStepId ?? null,
              streamingLive: cachedLive?.streamingLive ?? EMPTY_STREAMING_BUFFERS,
              streamingCompletedSteps: cachedLive?.streamingCompletedSteps ?? [],
              contextCompactionNotice: null,
            }
          : {}),
        ...(cached
          ? {
              runs: cached.runs,
              steps: cached.steps,
              events: cached.events,
              messages: cached.messages,
              toolCalls: cached.toolCalls,
              permissions: cached.permissions,
              sessionStats: cached.sessionStats,
              sessionTodos: cached.sessionTodos,
              sessionInvocationUsage: cached.sessionInvocationUsage,
            }
          : isSwitch || forceFresh
            ? emptyDetailPayload()
            : {}),
      }));
      if (isSwitch || forceFresh) clearStreamingBuffers();
      if (isActiveSessionStatus(session?.status)) {
        ensureLiveStream(sessionId);
      } else if (isSwitch) {
        
        releaseSessionLiveSubscription();
      }
      if (isActiveSessionStatus(session?.status) || session?.status === "queued") {
        void get().loadInputQueue(sessionId);
      }

      
      if (needsRefresh) {
        void get().refreshDetail({
          joinPending: true,
          forceFresh,
          reuseCache: true,
        });
      }
      
      if (
        sessionCompaction(session)?.status === "running" ||
        paintsRunningCompaction(sessionId)
      )
        void get().refreshCompactionState(sessionId);
    },

    closePanel: () => {
      rememberSelectedTranscript();
      releaseSessionLiveSubscription();
      clearInvocationUsageRefresh();
      clearFinalReplyRetry();
      set({ panelOpen: false });
    },

    paintPersistedDetail: async (sessionId) => {
      if (get().sessionDetailCache[sessionId]?.cachedAt) return;
      const projectId = get().projectId;
      const entry = await readPersistedDetail(sessionId, projectId);
      if (!entry || get().projectId !== projectId) return;
      
      if (get().sessionDetailCache[sessionId]?.cachedAt) return;
      const selected = get().selectedSessionId === sessionId;
      const painted = { ...entry };
      set((state) => ({
        sessionDetailCache: trimSessionDetailCache(
          {
            ...state.sessionDetailCache,
            [sessionId]: selected
              ? {
                  ...painted,
                  sessionStats: entry.sessionStats ?? state.sessionStats,
                  sessionTodos: entry.sessionTodos ?? state.sessionTodos,
                  sessionInvocationUsage:
                    entry.sessionInvocationUsage ??
                    state.sessionInvocationUsage,
                }
              : painted,
          },
          state.selectedSessionId,
        ),
        ...(selected
          ? {
              detailLoading: false,
              runs: entry.runs,
              steps: entry.steps,
              events: entry.events,
              messages: entry.messages,
              toolCalls: entry.toolCalls,
              permissions: entry.permissions,
              sessionStats: entry.sessionStats,
              sessionTodos: entry.sessionTodos,
              sessionInvocationUsage: entry.sessionInvocationUsage,
            }
          : {}),
      }));
    },

    compactHistoryTail: () => {
      const state = get();
      const id = state.selectedSessionId;
      if (!id || isSessionHistoryReading(id)) return;
      const current = state.sessionDetailCache[id];
      if (!current || current.historyPagesLoaded) return;
      const entry = compactSessionTail(current);
      if (entry === current) return;
      set({ messages: entry.messages, runs: entry.runs, steps: entry.steps,
        toolCalls: entry.toolCalls, events: entry.events, permissions: entry.permissions,
        sessionDetailCache: { ...state.sessionDetailCache, [id]: entry } });
    },
    loadOlderHistory: async (options) => {
      const sessionId = get().selectedSessionId;
      if (!sessionId) return;
      const initial = get().sessionDetailCache[sessionId];
      const cursor = initial?.historyWindow?.olderCursor;
      if (activeOlderHistory?.sessionId === sessionId)
        return activeOlderHistory.promise;
      if (!cursor) return;
      const promise = (async () => {
        const visited = new Set<string>();
        const readPage = async (next?: string) => {
          if (next && visited.has(next)) throw new Error("History cursor did not advance.");
          if (next) visited.add(next);
          const page = next
            ? await agentRuntimeApi.historyWindow(sessionId, next)
            : await agentRuntimeApi.historyWindow(sessionId);
          if (page.historyWindow.olderCursor && visited.has(page.historyWindow.olderCursor))
            throw new Error("History cursor did not advance.");
          return page;
        };
        let pages;
        let rebuilt = false;
        try {
          pages = [await readPage(cursor)];
        } catch (error) {
          if ((error as { code?: string }).code !== "HISTORY_STALE")
            throw error;
          
          const oldestId = initial.messages[0]?.id;
          visited.clear();
          let latest = await readPage();
          if (get().selectedSessionId !== sessionId) return;
          if (latest.historyWindow.epoch !== initial.historyWindow?.epoch) {
            await get().refreshDetail();
            return;
          }
          pages = [latest];
          rebuilt = true;
          while (
            latest.historyWindow.olderCursor &&
            (!oldestId ||
              !latest.messages.some((message) => message.id === oldestId))
          ) {
            latest = await readPage(latest.historyWindow.olderCursor);
            if (get().selectedSessionId !== sessionId) return;
            pages.push(latest);
          }
          if (latest.historyWindow.olderCursor) {
            pages.push(
              await readPage(latest.historyWindow.olderCursor),
            );
          }
        }
        if (get().selectedSessionId !== sessionId) return;
        pages = await Promise.all(
          pages.map(async (page) => ({
            ...page,
            messages: await hydrateHistoryMessageContent(
              sessionId,
              page.messages,
              page.historyWindow.revision,
            ),
          })),
        );
        if (get().selectedSessionId !== sessionId) return;
        set((state) => {
          const current = state.sessionDetailCache[sessionId];
          if (
            !current?.historyWindow ||
            current.historyWindow.epoch !== pages[0].historyWindow.epoch ||
            (!rebuilt && current.historyWindow.olderCursor !== cursor)
          )
            return state;
          const base: SessionDetailCacheEntry = rebuilt
            ? {
                ...pages[0],
                sessionStats: current.sessionStats,
                sessionTodos: current.sessionTodos,
                sessionInvocationUsage: current.sessionInvocationUsage,
                cachedAt: Date.now(),
              }
            : current;
          const entry = (rebuilt ? pages.slice(1) : pages).reduce(
            prependHistory,
            base,
          );
          if (options?.retainViewport) {
            entry.historyViewportRetain = { ...current.historyViewportRetain };
            for (const name of ["messages", "runs", "steps", "toolCalls", "events", "permissions"] as const)
              entry.historyViewportRetain[name] = Math.max(entry[name].length, entry.historyViewportRetain[name] ?? 0);
          }
          return {
            messages: entry.messages,
            runs: entry.runs,
            steps: entry.steps,
            toolCalls: entry.toolCalls,
            events: entry.events,
            permissions: entry.permissions,
            sessionDetailCache: trimSessionDetailCache(
              {
                ...state.sessionDetailCache,
                [sessionId]: entry,
              },
              state.selectedSessionId,
            ),
          };
        });
        schedulePersistDetail(
          sessionId,
          get().projectId,
          get().sessionDetailCache[sessionId],
          isActiveSessionStatus(
            get().sessions.find((session) => session.id === sessionId)?.status,
          )
            ? "active"
            : "terminal",
        );
      })();
      activeOlderHistory = { sessionId, promise };
      try {
        await promise;
      } finally {
        if (activeOlderHistory?.promise === promise) activeOlderHistory = null;
      }
    },
    loadTimelineIndex: async () => {
      const sessionId = get().selectedSessionId;
      if (!sessionId) return;
      if (activeTimelineIndex?.sessionId === sessionId)
        return activeTimelineIndex.promise;
      const initial = get().sessionDetailCache[sessionId];
      if (!initial?.historyWindow || initial.timelineIndexLoaded) return;
      if (!initial.historyWindow.olderCursor) {
        set((state) => {
          const current = state.sessionDetailCache[sessionId];
          if (
            !current ||
            state.selectedSessionId !== sessionId ||
            current.historyWindow?.hasEarlier
          )
            return state;
          return {
            sessionDetailCache: {
              ...state.sessionDetailCache,
              [sessionId]: {
                ...current,
                timelineIndexLoaded: true,
                timelineIndexError: undefined,
              },
            },
          };
        });
        return;
      }
      const promise = (async () => {
        let cursor = initial.timelineIndexCursor ?? initial.historyWindow!.olderCursor;
        const visited = new Set<string>();
        let revision = initial.historyWindow!.revision;
        let epoch = initial.historyWindow!.epoch;
        let restarts = 0;
        let timelineMessages =
          initial.timelineMessages ??
          initial.messages.map(previewTimelineMessage);
        let timelineRuns = initial.timelineRuns ?? initial.runs;
        let timelineSteps = initial.timelineSteps ?? initial.steps;
        let timelineToolCalls = initial.timelineToolCalls ?? initial.toolCalls;
        try {

          while (cursor && get().selectedSessionId === sessionId) {
            if (visited.has(cursor)) throw new Error("History cursor did not advance");
            visited.add(cursor);
            let older: HistoryWindowResponse;
            try {
              older = initial.historyWindow?.generation !== undefined
                ? await agentRuntimeApi.historyIndexPage(sessionId, cursor)
                : await agentRuntimeApi.historyWindow(sessionId, cursor);
            } catch (error) {
              if (
                (error as { code?: string }).code !== "HISTORY_STALE" ||
                ++restarts > 2
              )
                throw error;
              
              const latest = await readLatestHistoryWindow(sessionId);
              if (get().selectedSessionId !== sessionId) return;
              revision = latest.historyWindow.revision;
              epoch = latest.historyWindow.epoch;
              cursor = latest.historyWindow.olderCursor;
              visited.clear();
              const seed = seedTimelineIndex(latest);
              timelineMessages = seed.timelineMessages ?? [];
              timelineRuns = seed.timelineRuns ?? [];
              timelineSteps = seed.timelineSteps ?? [];
              timelineToolCalls = seed.timelineToolCalls ?? [];
              continue;
            }
            if (get().selectedSessionId !== sessionId) return;
            if (
              (initial.historyWindow?.generation === undefined && older.historyWindow.revision !== revision) ||
              older.historyWindow.epoch !== epoch
            ) {
              if (++restarts > 2) return;
              const latest = await readLatestHistoryWindow(sessionId);
              revision = latest.historyWindow.revision;
              epoch = latest.historyWindow.epoch;
              cursor = latest.historyWindow.olderCursor;
              visited.clear();
              const seed = seedTimelineIndex(latest);
              timelineMessages = seed.timelineMessages ?? [];
              timelineRuns = seed.timelineRuns ?? [];
              timelineSteps = seed.timelineSteps ?? [];
              timelineToolCalls = seed.timelineToolCalls ?? [];
              continue;
            }
            const nextCursor = older.historyWindow.olderCursor;
            if (nextCursor === cursor)
              throw new Error("History cursor did not advance");
            const indexed = extendTimelineIndex(
              {
                ...initial,
                timelineMessages,
                timelineRuns,
                timelineSteps,
                timelineToolCalls,
              },
              older,
            );
            timelineMessages = indexed.timelineMessages ?? timelineMessages;
            timelineRuns = indexed.timelineRuns ?? timelineRuns;
            timelineSteps = indexed.timelineSteps ?? timelineSteps;
            timelineToolCalls = indexed.timelineToolCalls ?? timelineToolCalls;
            cursor = nextCursor;
            set((state) => {
              const current = state.sessionDetailCache[sessionId];
              if (!current || state.selectedSessionId !== sessionId || current.historyWindow?.epoch !== epoch) return state;
              return { sessionDetailCache: { ...state.sessionDetailCache, [sessionId]: {
                ...current, ...extendTimelineIndex(current, {messages:timelineMessages,runs:timelineRuns,steps:timelineSteps,toolCalls:timelineToolCalls,events:[],permissions:[],historyWindow:current.historyWindow!}),
                timelineIndexLoaded: !cursor, timelineIndexError: undefined, timelineIndexCursor: cursor,
              } } };
            });
          }
          if (get().selectedSessionId !== sessionId) return;
          set((state) => {
            const current = state.sessionDetailCache[sessionId];
            if (
              !current ||
              state.selectedSessionId !== sessionId ||
              current.historyWindow?.epoch !== epoch ||
              (initial.historyWindow?.generation === undefined && current.historyWindow?.revision !== revision)
            )
              return state;
            return {
              sessionDetailCache: {
                ...state.sessionDetailCache,
                [sessionId]: {
                  ...current,
                  ...extendTimelineIndex(current, {messages:timelineMessages,runs:timelineRuns,steps:timelineSteps,toolCalls:timelineToolCalls,events:[],permissions:[],historyWindow:current.historyWindow!}),
                  timelineIndexLoaded: true,
                  timelineIndexError: undefined,
                  timelineIndexCursor: undefined,
                },
              },
            };
          });
          schedulePersistDetail(sessionId, get().projectId, get().sessionDetailCache[sessionId],
            isActiveSessionStatus(get().sessions.find(session => session.id === sessionId)?.status) ? "active" : "terminal");
        } catch (error) {
          set((state) => {
            const current = state.sessionDetailCache[sessionId];
            if (!current || state.selectedSessionId !== sessionId) return state;
            return {
              sessionDetailCache: {
                ...state.sessionDetailCache,
                [sessionId]: {
                  ...current,
                  timelineIndexError: String(error),
                },
              },
            };
          });
        }
      })();
      activeTimelineIndex = { sessionId, promise };
      try {
        await promise;
      } finally {
        if (activeTimelineIndex?.promise === promise)
          activeTimelineIndex = null;
        const current = get().sessionDetailCache[sessionId];
        if (
          get().selectedSessionId === sessionId &&
          current?.historyWindow &&
          !current.timelineIndexLoaded &&
          !current.timelineIndexError &&
          (current.historyWindow.revision !== initial.historyWindow.revision ||
            current.historyWindow.epoch !== initial.historyWindow.epoch)
        ) {
          void get().loadTimelineIndex();
        }
      }
    },
    loadHistoryUntil: async (entryId) => {
      const sessionId = get().selectedSessionId;
      if (!sessionId) return false;
      while (get().selectedSessionId === sessionId) {
        const current = get().sessionDetailCache[sessionId];
        if (!current) return false;
        if (
          timelineContainsEntry(current, entryId) ||
          (entryId === `user-input-${sessionId}` &&
            !current.historyWindow?.hasEarlier)
        )
          return true;
        const cursor = current.historyWindow?.olderCursor;
        if (!cursor) return false;
        await get().loadOlderHistory();
        if (
          get().sessionDetailCache[sessionId]?.historyWindow?.olderCursor ===
            cursor &&
          !activeOlderHistory?.promise
        )
          return false;
      }
      return false;
    },
    






    refreshDetail: async (options) => {
      const targetSessionId = get().selectedSessionId;
      const targetProjectId = get().projectId;
      const forceFresh = options?.forceFresh === true;
      if (!targetSessionId) return;
      if (forceFresh) terminalHistoryErrors.delete(targetSessionId);
      else if (terminalHistoryErrors.has(targetSessionId)) {
        set({ detailLoading: false, detailRefreshing: false, detailError: terminalHistoryErrors.get(targetSessionId)! });
        return;
      }
      if (isRuntimeResourceGone(targetSessionId)) return;

      
      const status = get().sessions.find(
        (item) => item.id === targetSessionId,
      )?.status;
      if (isTerminalSessionStatus(status) && get().streamingStepId) {
        flushStreamingDeltas();
        set((state) => ({
          streamingCompletedSteps: snapshotCurrentStep(state),
          streamingStepId: null,
          streamingLive: EMPTY_STREAMING_BUFFERS,
          streamingRetry: null,
        }));
        clearStreamingBuffers();
      }

      if (activeDetailRefresh?.sessionId === targetSessionId) {
        if (!options?.joinPending && (!options?.background || !isActiveSessionStatus(status)))
          activeDetailRefresh.again = true;
        return activeDetailRefresh.promise;
      }

      if (
        (options?.joinPending || (options?.background && isActiveSessionStatus(status))) &&
        activeTranscriptRefresh?.sessionId === targetSessionId
      )
        return activeTranscriptRefresh.promise;
      const hasReadyCache = Boolean(
        get().sessionDetailCache[targetSessionId]?.cachedAt,
      );
      const hasVisibleDetail =
        get().selectedSessionId === targetSessionId &&
        (get().messages.length > 0 ||
          get().steps.length > 0 ||
          get().runs.length > 0);
      set({
        
        detailLoading: !hasReadyCache && !hasVisibleDetail,
        detailRefreshing: true,
        detailError: null,
      });
      const refresh = {
        sessionId: targetSessionId,
        again: false,
        promise: Promise.resolve(),
      };
      const promise = (async () => {
        do {
          refresh.again = false;
          const epoch = ++detailRefreshEpoch;
          try {
            const isCurrent = () =>
              get().selectedSessionId === targetSessionId &&
              get().projectId === targetProjectId &&
              !isRuntimeResourceGone(targetSessionId) &&
              detailRefreshEpoch === epoch &&
              !refresh.again;
            if (!forceFresh && !get().sessionDetailCache[targetSessionId]?.cachedAt) {
              await get().paintPersistedDetail(targetSessionId);
              if (refresh.again) continue;
              if (!isCurrent()) return;
            }
            if (!get().sessions.some((session) => session.id === targetSessionId)) {
              const { session } = await agentRuntimeApi.getSessionSummary(targetSessionId);
              if (refresh.again) continue;
              if (!isCurrent() || session.projectId !== targetProjectId) return;
              set((state) => ({ sessions: [...state.sessions.filter((item) => item.id !== session.id), session] }));
              if (isActiveSessionStatus(session.status) || session.status === "queued") {
                void get().loadInputQueue(targetSessionId);
              }
            }
            const cachedEntry =
              forceFresh
                ? undefined
                : get().sessionDetailCache[targetSessionId];
            
            if (options?.reuseCache && !forceFresh &&
                !isActiveSessionStatus(get().sessions.find(item => item.id === targetSessionId)?.status) &&
                isReusableInactivePageCache(cachedEntry)) {
              set({ detailLoading: false, detailRefreshing: false });
              return;
            }
            const versioned =
              get().sessions.find((session) => session.id === targetSessionId)
                ?.sessionMetadata?.historyStorage;
            const windowed = Boolean(versioned);
            const knownEventId =
              !windowed && cachedEntry?.events?.length
                ? cachedEntry.events[cachedEntry.events.length - 1].id
                : undefined;

            const discardIfMissing = (error: unknown) => {
              if (!isCurrent() || !isMissingSession(error, targetSessionId))
                return false;
              get().discardRemovedSessions([targetSessionId], targetProjectId);
              return true;
            };
            
            const profileFresh =
              windowed || (!forceFresh &&
              Date.now() - (profileFetchedAt.get(targetSessionId) ?? 0) <
                PROFILE_REFRESH_MS);
            
            let profileFailed = false;
            const profileUpdates = [
              profileFresh ? Promise.resolve() : agentRuntimeApi
                .getSessionStats(targetSessionId)
                .then((stats) => {
                  if (!isCurrent()) return;
                  set({ sessionStats: stats });
                  if (
                    !isActiveSessionStatus(
                      get().sessions.find(
                        (session) => session.id === targetSessionId,
                      )?.status,
                    )
                  ) {
                    patchSessionDetailCache(targetSessionId, {
                      sessionStats: stats,
                    });
                  }
                })
                .catch(() => {
                  profileFailed = true;
                }),
              profileFresh ? Promise.resolve() : agentRuntimeApi
                .getSessionTodos(targetSessionId)
                .then((todosRes) => {
                  if (!isCurrent()) return;
                  set({ sessionTodos: todosRes.items });
                  if (
                    !isActiveSessionStatus(
                      get().sessions.find(
                        (session) => session.id === targetSessionId,
                      )?.status,
                    )
                  ) {
                    patchSessionDetailCache(targetSessionId, {
                      sessionTodos: todosRes.items,
                    });
                  }
                })
                .catch(() => {
                  profileFailed = true;
                }),
              profileFresh ? Promise.resolve() : agentRuntimeApi
                .getSessionInvocationUsage(targetSessionId)
                .then((usage) => {
                  if (!isCurrent()) return;
                  set({ sessionInvocationUsage: usage });
                  if (
                    !isActiveSessionStatus(
                      get().sessions.find(
                        (session) => session.id === targetSessionId,
                      )?.status,
                    )
                  ) {
                    patchSessionDetailCache(targetSessionId, {
                      sessionInvocationUsage: usage,
                    });
                  }
                })
                .catch(() => {
                  profileFailed = true;
                }),
            ];

            
            const polledStatus = get().sessions.find(
              (session) => session.id === targetSessionId,
            )?.status;
            const sessionActive = [
              "running",
              "queued",
              "waiting_permission",
              "waiting_input",
            ].includes(polledStatus ?? "");
            if (options?.background && !forceFresh && !options?.transcript && sessionActive && cachedEntry?.cachedAt) {
              await Promise.all(profileUpdates);
              if (isCurrent() && !profileFresh && !profileFailed)
                profileFetchedAt.set(targetSessionId, Date.now());
              if (isCurrent()) set({ detailLoading: false, detailRefreshing: false });
              continue;
            }
            const toolCallsSource = windowed
              ? Promise.resolve({ items: [] })
              : sessionActive && cachedEntry?.cachedAt && !options?.transcript
                ? Promise.resolve({ items: get().toolCalls })
                : agentRuntimeApi.listToolCalls(targetSessionId);
            const transcriptTask = (async () => {
              let moreChanges = false;
              do {
                const beforeRead = get();
                const currentCache = get().sessionDetailCache[targetSessionId];
                const undersizedTail = currentCache?.historyWindow?.generation !== undefined &&
                  currentCache.historyWindow.hasEarlier && (currentCache.historyWindow.messageLimit ?? 0) < SESSION_TAIL_RETAIN &&
                  currentCache.messages.length < SESSION_TAIL_RETAIN;
                const since = (forceFresh || undersizedTail) && !moreChanges ? undefined : currentCache?.historyWindow?.syncCursor;
                const transcriptSource = windowed
                  ? readLatestHistoryWindow(targetSessionId,
                      since,
                    ).then(
                      (window) =>
                        [
                          { items: window.steps },
                          { items: window.runs },
                          { items: window.events },
                          {
                            items: window.messages,
                            historyWindow: window.historyWindow,
                            removed: window.removed,
                          },
                          { items: window.toolCalls },
                          { items: window.permissions },
                        ] as const,
                    )
                  : Promise.all([
                      
                      agentRuntimeApi.listSessionSteps(targetSessionId),
                      agentRuntimeApi.listRuns(targetSessionId),
                      agentRuntimeApi.listEvents(targetSessionId, knownEventId),
                      agentRuntimeApi.listMessages(targetSessionId),
                      toolCallsSource,
                      agentRuntimeApi.listPermissions(targetSessionId),
                    ]);
                await transcriptSource
                  .then(
                    async ([
                      stepsRes,
                      runsRes,
                      eventsRes,
                      messagesRes,
                      toolCallsRes,
                      permissionsRes,
                    ]) => {
                      if (!isCurrent()) return;
                      const hydratedMessages =
                        windowed && "historyWindow" in messagesRes
                          ? await hydrateHistoryMessageContent(
                              targetSessionId,
                              messagesRes.items,
                              messagesRes.historyWindow.revision,
                              cachedEntry?.messages,
                            )
                          : messagesRes.items;
                      if (!isCurrent()) return;
                      const events =
                        knownEventId && cachedEntry
                          ? [...cachedEntry.events, ...eventsRes.items].slice(-256)
                          : eventsRes.items;
                      moreChanges = "historyWindow" in messagesRes && messagesRes.historyWindow.hasMoreChanges === true;
                      if (moreChanges && "historyWindow" in messagesRes && (!messagesRes.historyWindow.syncCursor || messagesRes.historyWindow.syncCursor === since))
                        throw new AppError("History cursor did not advance.", {level: "business", code: "HISTORY_CURSOR_STALLED", statusCode: 422});
                      const cacheEntry: SessionDetailCacheEntry = {
                        runs: runsRes.items,
                        steps: stepsRes.items,
                        events,
                        messages: hydratedMessages,
                        toolCalls: toolCallsRes.items,
                        permissions: permissionsRes.items,
                        sessionStats: get().sessionStats,
                        sessionTodos: get().sessionTodos,
                        sessionInvocationUsage: get().sessionInvocationUsage,
                        cachedAt: Date.now(),
                        lastVisitedAt: Date.now(),
                        removed: "removed" in messagesRes ? messagesRes.removed : undefined,
                        historyWindow:
                          "historyWindow" in messagesRes
                            ? messagesRes.historyWindow
                            : undefined,
                        ...(windowed && "historyWindow" in messagesRes
                          ? {
                              ...seedTimelineIndex({
                                messages: hydratedMessages,
                                runs: runsRes.items,
                                steps: stepsRes.items,
                                toolCalls: toolCallsRes.items,
                                events: [],
                                permissions: [],
                                historyWindow: messagesRes.historyWindow,
                              }),
                              timelineIndexLoaded:
                                !messagesRes.historyWindow.olderCursor,
                            }
                          : {}),
                      };

                      let pendingFinalReply = false;
                      set((s) => {
                        let merged =
                          windowed && (!forceFresh || cacheEntry.historyWindow?.incremental)
                            ? mergeRefreshedHistory(
                                s.sessionDetailCache[targetSessionId],
                                cacheEntry,
                              )
                            : cacheEntry;
                        for (const collection of ["messages", "runs", "steps", "toolCalls", "events", "permissions"] as const) {
                          (merged[collection] as Array<{ id: string }>) = preserveLiveRecords<{ id: string }>(
                            merged[collection], beforeRead[collection], s[collection],
                          );
                        }
                        if (s.contextCompactionNotice) {
                          const liveRow = [...s.messages].reverse().find(
                            (message) => compactionRowState(message)?.status === s.contextCompactionNotice?.status,
                          );
                          const loadedRow = liveRow && merged.messages.find((message) => message.id === liveRow.id);
                          const live = liveRow && compactionRowState(liveRow);
                          const loaded = loadedRow && compactionRowState(loadedRow);
                          if (liveRow && live && loaded && isStaleCompactionState(loaded, live)) {
                            merged.messages = upsertById(merged.messages, liveRow);
                            if (merged.timelineMessages)
                              merged.timelineMessages = upsertById(merged.timelineMessages, previewTimelineMessage(liveRow));
                          }
                        }
                        merged = stoppedRuns.settleHistory(merged);
                        
                        if (!isSessionHistoryReading(targetSessionId) && !merged.historyPagesLoaded)
                          merged = compactSessionTail(merged);
                        
                        merged.restored = undefined;
                        merged.invalidated = moreChanges;
                        const incremental = Boolean(cacheEntry.historyWindow?.incremental);
                        const currentStatus = s.sessions.find(
                          (item) => item.id === targetSessionId,
                        )?.status;
                        const terminal = isTerminalSessionStatus(currentStatus);
                        const snapshots = terminal
                          ? snapshotCurrentStep(s)
                          : s.streamingCompletedSteps;
                        
                        const anchored = attachSnapshotRunIds(
                          snapshots,
                          merged.steps,
                          merged.runs,
                          s.sessions.find((item) => item.id === targetSessionId)
                            ?.activeRunId,
                        );
                        const pendingSnapshots = retireSnapshots(
                          anchored,
                          merged.steps,
                          merged.messages,
                          merged.toolCalls,
                          incremental,
                        );
                        pendingFinalReply = terminal && pendingSnapshots.length > 0;
                        const preserveLive = isActiveSessionStatus(currentStatus);
                        return {
                          detailLoading: false,
                          detailRefreshing: moreChanges,
                          detailError: null,
                          runs: merged.runs,
                          steps: merged.steps,
                          events: merged.events,
                          contextCompactionNotice: s.contextCompactionNotice ?? contextCompactionNotice(
                            s.sessions.find((item) => item.id === targetSessionId)
                              ?.sessionMetadata?.contextCompaction as
                              | StoredContextCompaction
                              | undefined,
                          ),
                          messages: merged.messages,
                          toolCalls: merged.toolCalls,
                          permissions: merged.permissions,
                          sessionDetailCache: trimSessionDetailCache(
                            {
                              ...s.sessionDetailCache,
                              [targetSessionId]: merged,
                            },
                            s.selectedSessionId,
                          ),
                          streamingCompletedSteps: pendingSnapshots,
                          ...(preserveLive
                            ? {}
                            : {
                                streamingRetry: null,
                                streamingStepId: null,
                                streamingLive: EMPTY_STREAMING_BUFFERS,
                              }),
                        };
                      });

                      if (pendingFinalReply)
                        scheduleFinalReplyRetry(targetSessionId);
                      else clearFinalReplyRetry();

                      schedulePersistDetail(
                        targetSessionId,
                        targetProjectId,
                        get().sessionDetailCache[targetSessionId],
                        isActiveSessionStatus(
                          get().sessions.find(
                            (session) => session.id === targetSessionId,
                          )?.status,
                        )
                          ? "active"
                          : "terminal",
                      );

                      const session = get().sessions.find(
                        (s) => s.id === targetSessionId,
                      );
                      if (session && session.childSessionIds.length > 0) {
                        
                        void get().fetchChildSessions(targetSessionId, session.childSessionIds);
                      }
                    },
                  );
              } while (moreChanges && isCurrent());
            })().catch((error) => {
                if (discardIfMissing(error)) return;
                if (isCurrent()) {
                  if (isPermanentHistoryError(error)) {
                    terminalHistoryErrors.set(targetSessionId, String(error));
                    if (terminalHistoryErrors.size > 64) terminalHistoryErrors.delete(terminalHistoryErrors.keys().next().value!);
                    clearFinalReplyRetry();
                  }
                  set({
                    detailLoading: false,
                    detailRefreshing: false,
                    detailError: String(error),
                  });
                  if (
                    !isPermanentHistoryError(error) && get().streamingCompletedSteps.length > 0 &&
                    isTerminalSessionStatus(
                      get().sessions.find(
                        (session) => session.id === targetSessionId,
                      )?.status,
                    )
                  )
                    scheduleFinalReplyRetry(targetSessionId);
                }
              });

            activeTranscriptRefresh = {
              sessionId: targetSessionId,
              promise: transcriptTask,
            };
            void transcriptTask.finally(() => {
              if (activeTranscriptRefresh?.promise === transcriptTask)
                activeTranscriptRefresh = null;
            });
            await Promise.all(profileUpdates);
            if (isCurrent() && !profileFresh && !profileFailed)
              profileFetchedAt.set(targetSessionId, Date.now());
            
            void transcriptTask;
          } catch (error) {
            if (get().selectedSessionId === targetSessionId && get().projectId === targetProjectId &&
              detailRefreshEpoch === epoch && !refresh.again) {
              if (isMissingSession(error, targetSessionId)) get().discardRemovedSessions([targetSessionId], targetProjectId);
              else set({ detailLoading: false, detailRefreshing: false, detailError: String(error) });
            }
          }
        } while (refresh.again && get().selectedSessionId === targetSessionId);
      })();

      refresh.promise = promise;
      activeDetailRefresh = refresh;
      try {
        await promise;
      } finally {
        if (activeDetailRefresh === refresh) {
          activeDetailRefresh = null;
        }
      }
    },

    fetchChildSessions: async (parentId, childIds) => {
      try {
        const parent = get().sessions.find((session) => session.id === parentId);
        const children = childIds?.length
          ? (await Promise.allSettled([...new Set(childIds)]
              .filter((childId) => !isRuntimeResourceGone(childId))
              .map(async (childId) => {
                try {
                  
                  return await agentRuntimeApi.getSessionSummary(childId, { silent: true });
                } catch (error) {
                  if (isMissingSession(error, childId)) {
                    
                    markRuntimeResourcesRemoved([childId]);
                  } else handleError(error);
                  throw error;
                }
              })))
              .flatMap((result) => result.status === "fulfilled" ? [result.value.session] : [])
              .filter((session) => session.parentSessionId === parentId && !isRuntimeResourceRemoved(session.id))
          : (await agentRuntimeApi.listSessions({ projectId: parent?.projectId, limit: 100, includeChildren: true })).items.filter(
              (session) => session.parentSessionId === parentId && !isRuntimeResourceRemoved(session.id),
            );
        const byId = new Map(
          childIds?.length
            ? (get().childSessions[parentId] ?? []).map((child) => [child.id, child] as const)
            : [],
        );
        for (const child of children) byId.set(child.id, child);
        set({
          childSessions: { ...get().childSessions, [parentId]: [...byId.values()].filter(child => !isRuntimeResourceRemoved(child.id) && child.sessionMetadata?.subagentKind !== "side-chat") },
        });
      } catch {
      }
    },

    hydrateChildSessions: async () => {
      const { projectId } = get();
      if (!projectId || hydratedChildSessions.has(projectId)) return;
      const parents = get().sessions.filter(
        (session) =>
          !session.parentSessionId && (session.childSessionIds ?? []).length > 0,
      );
      if (parents.length === 0) return;
      hydratedChildSessions.add(projectId);
      try {
        const { items } = await agentRuntimeApi.listSessions({
          projectId,
          limit: 100,
          includeChildren: true,
        });
        if (get().projectId !== projectId) {
          
          hydratedChildSessions.delete(projectId);
          return;
        }
        const byParent = new Map<string, AgentSession[]>();
        for (const session of items) {
          if (!session.parentSessionId) continue;
          if (session.sessionMetadata?.subagentKind === "side-chat") continue;
          if (isRuntimeResourceRemoved(session.id)) continue;
          const bucket = byParent.get(session.parentSessionId);
          if (bucket) bucket.push(session);
          else byParent.set(session.parentSessionId, [session]);
        }
        if (byParent.size === 0) return;
        set((state) => {
          const childSessions = { ...state.childSessions };
          for (const [parentId, children] of byParent) {
            const merged = new Map(
              (childSessions[parentId] ?? []).map((child) => [child.id, child]),
            );
            for (const child of children) {
              const previous = merged.get(child.id);
              
              if (!previous || child.updatedAt >= previous.updatedAt)
                merged.set(child.id, child);
            }
            childSessions[parentId] = [...merged.values()];
          }
          return { childSessions };
        });
      } catch {
        hydratedChildSessions.delete(projectId);
      }
    },

    resumeSession: async (sessionId, message) => {
      ensureLiveStream(sessionId);
      
      const previous = get().sessions.find((session) => session.id === sessionId);
      const resting =
        previous !== undefined &&
        !isActiveSessionStatus(previous.status) &&
        previous.status !== "queued";
      if (previous && resting)
        get().patchSession(sessionId, {
          status: "running",
          completedAt: null,
          blockedReason: null,
          pendingResumeToken: null,
          sessionMetadata: { manualStop: null },
          updatedAt: new Date().toISOString(),
        });
      const optimistic = get().sessions.find(session => session.id === sessionId);
      try {
        const { run, stopRequested } = await submitSessionRun(
          sessionId,
          { message, locale: useShellStore.getState().preferences.locale },
          crypto.randomUUID(),
          "continue",
        );
        if (!stopRequested && get().sessions.find(session => session.id === sessionId) === optimistic &&
            ["queued", "running", "waiting_permission", "waiting_input"].includes(run.status))
          get().patchSession(sessionId, { activeRunId: run.id });
      } catch (error) {
        
        if (previous && resting && get().sessions.find(session => session.id === sessionId) === optimistic)
          get().patchSession(sessionId, previous);
        throw error;
      } finally {
        flushLiveEvents();
        void get().refreshSessions();
        void get().refreshDetail();
      }
    },

    fetchSessionStats: async () => {
      const { selectedSessionId } = get();
      if (!selectedSessionId) return;
      try {
        const stats = await agentRuntimeApi.getSessionStats(selectedSessionId);
        if (get().selectedSessionId !== selectedSessionId) return;
        set({ sessionStats: stats });
        patchSessionDetailCache(selectedSessionId, { sessionStats: stats });
      } catch {
      }
    },

    fetchSessionTodos: async () => {
      const { selectedSessionId } = get();
      if (!selectedSessionId) return;
      try {
        const { items } =
          await agentRuntimeApi.getSessionTodos(selectedSessionId);
        if (get().selectedSessionId !== selectedSessionId) return;
        set({ sessionTodos: items });
        patchSessionDetailCache(selectedSessionId, { sessionTodos: items });
      } catch {
      }
    },

    fetchSessionInvocationUsage: async () => {
      const { selectedSessionId } = get();
      if (!selectedSessionId) return;
      try {
        const usage =
          await agentRuntimeApi.getSessionInvocationUsage(selectedSessionId);
        if (get().selectedSessionId !== selectedSessionId) return;
        set({ sessionInvocationUsage: usage });
        patchSessionDetailCache(selectedSessionId, {
          sessionInvocationUsage: usage,
        });
      } catch {
      }
    },

    replyPermission: async (permissionId, reply) => {
      const { selectedSessionId } = get();
      if (!selectedSessionId) throw new Error("No session selected.");
      const updated = await submitPermissionReply(
        selectedSessionId,
        permissionId,
        reply,
      );
      if (get().selectedSessionId === selectedSessionId) {
        set((s) => ({
          
          permissions: s.permissions.map((p) =>
            p.id === permissionId
              ? (updated ?? markPermissionSettled(p))
              : p,
          ),
        }));
        void get().refreshDetail();
      }
      useNotificationStore
        .getState()
        .remove(`perm-global-${selectedSessionId}`);
    },

    updateSessionPermissions: async (sessionId, body) => {
      if (body.permissionTier) {
        const current = get().sessions.find((s) => s.id === sessionId);
        if (
          current &&
          readSynaxPermissionTier(current.sessionMetadata) ===
            body.permissionTier
        ) {
          return;
        }
      }
      const payload = await agentRuntimeApi.updateSessionPermissions(
        sessionId,
        body,
      );
      get().patchSession(sessionId, {
        sessionMetadata: payload.session.sessionMetadata,
        updatedAt: payload.session.updatedAt,
      });
    },

    sendSessionMessage: async (sessionId, body) => {
      ensureLiveStream(sessionId);
      const payload = withSkillReferences(body);
      const previous = get().sessions.find(session => session.id === sessionId);
      const mode = conversationTurnMode(previous);
      if (previous && !isActiveSessionStatus(previous.status))
        get().patchSession(sessionId, { status: "running", completedAt: null,
          blockedReason: null, pendingResumeToken: null, sessionMetadata: { manualStop: null },
          updatedAt: new Date().toISOString() });
      const optimistic = get().sessions.find(session => session.id === sessionId);
      let run: AgentRun;
      let stopRequested = false;
      try {
        ({ run, stopRequested } = await submitConversationMessage(sessionId, {
          message: payload.message, contentParts: payload.contentParts,
          messageSource: payload.messageSource,
          references: payload.references,
          model: payload.model ?? undefined, reasoningEffort: payload.reasoningEffort ?? undefined,
          permissionTier: payload.permissionTier,
          locale: useShellStore.getState().preferences.locale,
        }, mode));
      } catch (error) {
        if (previous && optimistic !== previous &&
            get().sessions.find(session => session.id === sessionId) === optimistic)
          get().patchSession(sessionId, previous);
        throw error;
      }
      const current = get().sessions.find(session => session.id === sessionId);
      if (!stopRequested && current && isActiveSessionStatus(current.status) && !stoppedRuns.isStoppedRun(run.id) &&
          (!current?.activeRunId || current.activeRunId === run.id) &&
          ["queued", "running", "waiting_permission", "waiting_input"].includes(run.status))
        get().patchSession(sessionId, { status: "running", activeRunId: run.id });
      flushLiveEvents();
      void get().refreshSessions();
      if (get().selectedSessionId === sessionId) void get().refreshDetail();
    },

    submitOrEnqueueSessionInput: async (sessionId, body) => {
      const session = get().sessions.find((s) => s.id === sessionId);
      if (canEnqueueSessionInput(session)) {
        return get().enqueueSessionInput(sessionId, body, session?.activeRunId);
      }
      await get().sendSessionMessage(sessionId, body);
      return "sent";
    },

    loadInputQueue: async (sessionId) => {
      const pending = inputQueueLoads.get(sessionId);
      if (pending) {
        pending.again = true;
        return pending.promise;
      }
      const refresh = { again: false, promise: Promise.resolve() };
      refresh.promise = (async () => {
        do {
          refresh.again = false;
          try {
            const { items, projectionRevision } = await agentRuntimeApi.listInputQueue(sessionId);
            if (!refresh.again) get().setInputQueue(sessionId, items, projectionRevision);
          } catch {
          }
        } while (refresh.again);
      })();
      inputQueueLoads.set(sessionId, refresh);
      try {
        await refresh.promise;
      } finally {
        if (inputQueueLoads.get(sessionId) === refresh)
          inputQueueLoads.delete(sessionId);
      }
    },

    enqueueSessionInput: async (sessionId, input, activeRunId) => {
      const body = withSkillReferences(input);
      const requestId = crypto.randomUUID();
      const steer = activeRunId && useShellStore.getState().preferences.busySendStrategy === "steer"
        && !body.references?.some(ref => ref.kind !== "file");
      const pending = steer ? beginPendingMessage(sessionId, body, requestId, activeRunId) : undefined;
      if (!steer) {
        const preview: QueuedInput = { ...body, id: requestId, model: body.model ?? null, enqueuedAt: new Date().toISOString() };
        set(s => ({ pendingQueueItems: { ...s.pendingQueueItems, [sessionId]: [...(s.pendingQueueItems[sessionId] ?? []), preview] } }));
      }
      try {
        const result = await agentRuntimeApi.enqueueInput(sessionId, {
          ...body, requestId, ...(steer ? { steerRunId: activeRunId } : {}),
        });
        if ("guided" in result) return "sent";
        pending?.clear(sessionId, requestId);
        if (result.projectionRevision !== undefined)
          get().setInputQueue(sessionId, result.items, result.projectionRevision);
        else await get().loadInputQueue(sessionId);
        return "queued";
      } catch (error) {
        pending?.clear(sessionId, requestId);
        throw error;
      } finally {
        if (!steer) set(s => {
          const previews = { ...s.pendingQueueItems };
          const rest = previews[sessionId]?.filter(item => item.id !== requestId);
          if (rest?.length) previews[sessionId] = rest;
          else delete previews[sessionId];
          return { pendingQueueItems: previews };
        });
      }
    },

    removeQueuedInput: async (sessionId, itemId) => {
      await agentRuntimeApi.removeQueuedInput(sessionId, itemId);
      await get().loadInputQueue(sessionId);
    },

    forceQueuedInput: async (sessionId, itemId) => {
      
      const item = get().inputQueues[sessionId]?.find((entry) => entry.id === itemId);
      const requestId = `input-queue:${itemId}`;
      const pending = usePendingSubmissionStore.getState();
      if (item)
        pending.begin(sessionId, {
          requestId,
          message: {
            id: `pending:${requestId}`, sessionId, runId: null, stepId: null,
            role: "user", content: item.message, contentParts: item.contentParts,
            metadata: { requestId, source: "user", references: item.references },
            createdAt: new Date().toISOString(),
          },
        });
      try {
        const result = await agentRuntimeApi.forceQueuedInput(sessionId, itemId);
        if (result.projectionRevision !== undefined)
          get().setInputQueue(sessionId, result.items, result.projectionRevision);
        else await get().loadInputQueue(sessionId);
        
        
        
        if (
          get().inputQueues[sessionId]?.some((entry) => entry.id === itemId)
        )
          pending.clear(sessionId, requestId);
      } catch (error) {
        pending.clear(sessionId, requestId);
        void get().loadInputQueue(sessionId);
        throw error;
      }
    },

    moveQueuedInput: async (sessionId, itemId, target) => {
      try {
        await agentRuntimeApi.moveQueuedInput(
          sessionId,
          itemId,
          target,
        );
        await get().loadInputQueue(sessionId);
      } catch (error) {
        await get().loadInputQueue(sessionId);
        throw error;
      }
    },

    setInputQueue: (sessionId, items, revision) => {
      set((s) => revision !== undefined && revision < (s.inputQueueRevisions[sessionId] ?? 0) ? s : ({
        ...(revision === undefined ? {} : { inputQueueRevisions: { ...s.inputQueueRevisions, [sessionId]: revision } }),
        inputQueues: { ...s.inputQueues, [sessionId]: items },
      }));
    },

    cancelSessionRun: async (sessionId, options) => {
      const before = get();
      const previous = before.sessions.find(session => session.id === sessionId);
      const active = previous && (isActiveSessionStatus(previous.status) ||
        previous.status === "queued" || previous.status === "stopping");
      const at = new Date().toISOString();
      if (previous && active) {
        if (before.selectedSessionId === sessionId) flushStreamingDeltas();
        stoppedRuns.stop(previous, before.steps, at, before.selectedSessionId === sessionId ? before.streamingStepId : undefined);
        const visible = get().selectedSessionId === sessionId;
        const history = visible ? get() : get().sessionDetailCache[sessionId];
        if (history) {
          const settled = stoppedRuns.settleHistory(history);
          set(state => ({
            ...(visible ? {
              runs: settled.runs, steps: settled.steps, toolCalls: settled.toolCalls,
              permissions: settled.permissions,
              streamingCompletedSteps: snapshotCurrentStep(state),
              streamingStepId: null, streamingLive: EMPTY_STREAMING_BUFFERS, streamingRetry: null,
              interactionState: null,
            } : {}),
            ...(state.sessionDetailCache[sessionId] ? {
              sessionDetailCache: { ...state.sessionDetailCache,
                [sessionId]: { ...stoppedRuns.settleHistory(state.sessionDetailCache[sessionId]), live: undefined } },
            } : {}),
          }));
        }
        if (visible) {
          clearStreamingBuffers();
          ++interactionRefreshVersion;
        }
        get().patchSession(sessionId, stoppedSessionPatch(previous, at));
      }
      let stoppedTargetRunId = previous?.activeRunId;
      try {
        await cancelSessionRunRequest({ sessionId, runId: previous?.activeRunId, options,
          isSuperseded: runId => {
            const activeRunId = get().sessions.find(session => session.id === sessionId)?.activeRunId;
            return Boolean(activeRunId && activeRunId !== runId);
          },
          onTarget: runId => {
            stoppedTargetRunId = runId;
            if (previous && !previous.activeRunId)
              stoppedRuns.stop({ ...previous, activeRunId: runId }, [], at);
          },
        });
      } catch (error) {
        const current = get().sessions.find(session => session.id === sessionId);
        if (!current?.activeRunId || current.activeRunId === stoppedTargetRunId)
          stoppedRuns.release(stoppedTargetRunId ?? null);
        // A rejected stop can restore only its own optimistic transition.
        if (previous && active && current?.updatedAt === at &&
            current.status === "interrupted" && current.activeRunId === null) {
          get().patchSession(sessionId, { ...previous,
            sessionMetadata: { ...previous.sessionMetadata, manualStop: previous.sessionMetadata?.manualStop ?? null } });
          if (get().selectedSessionId === sessionId)
            set({ runs: before.runs, steps: before.steps, toolCalls: before.toolCalls,
              permissions: before.permissions, interactionState: before.interactionState });
        }
        throw error;
      } finally {
        flushLiveEvents();
        void get().refreshSessions();
        if (get().selectedSessionId === sessionId) void get().refreshDetail();
      }
    },

    ingestConversationMessages: (sessionId, incoming) => {
      const accepted = incoming.filter(message => message.sessionId === sessionId &&
        message.role === 'assistant' && ['git_merge_task', 'git_merge_receipt'].includes(String(message.metadata?.source)));
      if (!accepted.length) return;
      set(state => {
        const visible = state.selectedSessionId === sessionId;
        const cached = state.sessionDetailCache[sessionId];
        
        const base: SessionDetailCacheEntry = cached ?? {
          runs: [], steps: [], events: [], messages: [], toolCalls: [], permissions: [],
          sessionStats: null, sessionTodos: [], sessionInvocationUsage: null, cachedAt: 0,
        };
        const messages = accepted.reduce((items, message) => upsertById(items, message, Infinity), visible ? state.messages : base.messages);
        const entry = { ...base, messages,
          ...(base.timelineMessages ? { timelineMessages: accepted.reduce((items, message) => upsertById(items, previewTimelineMessage(message), Infinity), base.timelineMessages) } : {}),
        };
        return {
          ...(visible ? { messages, streamingCompletedSteps: retireSnapshots(state.streamingCompletedSteps, state.steps, messages, state.toolCalls, false) } : {}),
          sessionDetailCache: trimSessionDetailCache({ ...state.sessionDetailCache, [sessionId]: entry }, state.selectedSessionId),
        };
      });
    },

    ingestInjectedMessage: (message) => {
      const sessionId = message.sessionId;
      set(state => {
        const cached = state.sessionDetailCache[sessionId];
        const base: SessionDetailCacheEntry = cached ?? {
          runs: state.runs, steps: state.steps, events: state.events, messages: state.messages,
          toolCalls: state.toolCalls, permissions: state.permissions, sessionStats: state.sessionStats,
          sessionTodos: state.sessionTodos, sessionInvocationUsage: state.sessionInvocationUsage,
          cachedAt: 0,
        };
        const visible = state.selectedSessionId === sessionId;
        const messages = upsertById(visible ? state.messages : base.messages, message, Infinity);
        const entry = {
          ...base,
          messages,
          ...(base.timelineMessages
            ? { timelineMessages: upsertById(base.timelineMessages, previewTimelineMessage(message), Infinity) }
            : {}),
        };
        return {
          ...(visible ? { messages } : {}),
          sessionDetailCache: trimSessionDetailCache(
            { ...state.sessionDetailCache, [sessionId]: entry },
            state.selectedSessionId,
          ),
        };
      });
    },

    applyLiveEvent: (event, streamSessionId) => {
      get().applyLiveEvents([{ event, streamSessionId }]);
    },

    applyLiveEvents: (items) => {
      if (items.length === 0) return;
      
      let working = get();
      let staged: Partial<AgentSessionStoreState> = {};
      let dirty = false;
      const effects: Array<() => void> = [];
      const commit = () => {
        if (!dirty) return;
        const patch = staged;
        staged = {};
        dirty = false;
        set(patch);
        working = get();
      };
      const sink: LiveEventSink = {
        read: () => working,
        write: (next) => {
          const patch = typeof next === "function" ? next(working) : next;
          if (!patch || patch === working) return;
          staged = { ...staged, ...patch };
          dirty = true;
          working = { ...working, ...patch } as AgentSessionStoreState;
        },
        immediate: (run) => {
          commit();
          run();
          working = get();
        },
        defer: (run) => {
          effects.push(run);
        },
      };
      
      const outerSink = bufferedDeltaSink;
      bufferedDeltaSink = (pending) =>
        sink.write((state) => ({
          streamingLive: applyBufferedDeltas(state.streamingLive, pending),
        }));
      try {
        for (const item of items)
          foldLiveEvent(sink, item.event, item.streamSessionId);
      } finally {
        bufferedDeltaSink = outerSink;
      }
      commit();
      for (const effect of effects) effect();
    },

    markSessionRead: (sessionId) => {
      const session = get().sessions.find((s) => s.id === sessionId);
      if (!session) return;
      if (get().readSessionMarkers[sessionId] === session.updatedAt) return;
      const readSessionMarkers = {
        ...get().readSessionMarkers,
        [sessionId]: session.updatedAt,
      };
      set({ readSessionMarkers });
      saveReadMarkers(get().projectId ?? session.projectId, readSessionMarkers);
    },

    patchSession: (sessionId, patch) => {
      if (patch.activeRunId && stoppedRuns.rejectsSession({ activeRunId: patch.activeRunId })) return false;
      let patched = false;
      const previous = get().sessions.find(session => session.id === sessionId);
      if ((patch.status !== undefined && patch.status !== previous?.status) ||
          (patch.activeRunId !== undefined && patch.activeRunId !== previous?.activeRunId))
        invalidateSessionTranscript(sessionId);
      set((s) => {
        const index = s.sessions.findIndex((sess) => sess.id === sessionId);
        if (index === -1) return s;
        patched = true;
        const sessions = [...s.sessions];
        sessions[index] = patchAgentSession(sessions[index], patch);
        return { sessions };
      });
      
      if (!patched)
        updateSessionListRows((session) =>
          session.id === sessionId
            ? patchAgentSession(session, patch)
            : session,
        );
      if (patched)
        scheduleSessionListRefreshOnSettle(
          sessionId,
          previous?.status,
          patch.status,
        );
      const terminal =
        patch.status === "completed" ||
        patch.status === "failed" ||
        patch.status === "cancelled" ||
        patch.status === "interrupted";
      if (
        terminal &&
        get().selectedSessionId === sessionId &&
        get().panelOpen
      ) {
        get().markSessionRead(sessionId);
        
        set((s) => {
          const pendingSnapshots = retireSnapshots(
            s.streamingCompletedSteps,
            s.steps,
            s.messages,
            s.toolCalls,
            false,
          );
          return pendingSnapshots === s.streamingCompletedSteps
            ? {}
            : { streamingCompletedSteps: pendingSnapshots };
        });
      }
      if (!patched && typeof patch.title === "string") {
        
        void get().syncSessionSummary(sessionId);
      }
      return patched;
    },
  }),
);






export function forgetProjectSessionCache(projectId: string): void {
  forgetSessionList(projectId);
  forgetInactiveProjectDetails(projectId);
  hydratedChildSessions.delete(projectId);
}


export function resetWorkspaceSessionCache(): void {
  resetSessionListCache();
  stoppedRuns.clear();
  inactiveProjectDetails.clear();
  hydratedChildSessions.clear();
}

setLiveEventDispatcher((items) =>
  useAgentSessionStore.getState().applyLiveEvents(items),
);


useAgentSessionStore.subscribe((state, previous) => {
  const left = previous.selectedSessionId;
  if (!left || left === state.selectedSessionId) return;
  schedulePersistDetail(
    left,
    previous.projectId,
    previous.sessionDetailCache[left],
    isActiveSessionStatus(
      previous.sessions.find((session) => session.id === left)?.status,
    )
      ? "active"
      : "terminal",
  );
});
