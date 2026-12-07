import type * as Analytics from "../../../../packages/contracts/runtime-analytics.js";
import type { ContextComposition } from "../../../../packages/contracts/runtime-analytics.js";
export type { ContextComposition, ProjectAnalyticsGroup } from "../../../../packages/contracts/runtime-analytics.js";
import { jsonRequest } from "./jsonRequest";
import type { SessionCacheUsage, SessionInvocationUsageResponse } from "../../../../packages/contracts/session-usage.js";
export type {
  CacheUsageSample,
  CacheUsageSummary,
  SessionCacheUsage,
  SessionInvocationKind,
  SessionInvocationUsageItem,
  SessionInvocationUsageResponse,
} from "../../../../packages/contracts/session-usage.js";
import type { SessionEnvironmentOutputs, SessionEnvironmentFileView, SessionGitCommitsToPushResult } from "../../../../packages/contracts/session-environment.js";
export type {
  SessionEnvironmentOutputs,
  SessionEnvironmentFileView,
  SessionGitCommitSummary,
  SessionGitCommitsToPushResult,
} from "../../../../packages/contracts/session-environment.js";
import type {
  AgentProfileKind,
  AgentMode,
  ThinkingMode,
  ReasoningEffort,
  AgentSessionStatus,
  ToolExecutionProgress,
  AgentRun,
  AgentRunStep,
} from "../../../../packages/contracts/agent-run.js";
export type {
  AgentProfileKind,
  AgentMode,
  ThinkingMode,
  ReasoningEffort,
  AgentSessionStatus,
  AgentRunStatus,
  AgentRunStepStatus,
  ToolExecutionProgress,
  AgentRun,
  AgentRunStep,
} from "../../../../packages/contracts/agent-run.js";

import { announceRunObservation } from "./runRealtime";
import { historyWindowQuery } from "../../shared/lib/historyWindowCursor";
import { requestHistory } from "./historyRequest";
import { SESSION_PAGE_SIZE } from "../../shared/lib/sessionListPaging";
import type { ContextCompactionEstimate, ContextCompactionState } from "../../../../services/local-node/modules/agent-runtime/context-compaction-types";
export type { ContextCompactionState };
import { AuthenticatedEventSource } from "./authenticatedEventSource";
import type { CloseoutReport } from "../../../../packages/contracts/closeout";
import type { RuntimeContentPart } from "./runtimeMedia";
export type { RuntimeContentPart } from "./runtimeMedia";
export type BackendId = "native";

import { apiFetch, apiRequest, type ApiRequestOptions } from "./origin";
import { createAppError, handleError } from "../../shared/lib/errors";
import type { SkillSummary } from "./skills";
import { streamCommitMessage } from "./commitMessageStream";
import type { CommitMessageStreamEvent } from "./commitMessageStream";

const BASE = "/api/agent-runtime";

export interface AgentProfile {
  id: string;
  label: string;
  kind: AgentProfileKind;
  mode: AgentMode;
  description: string;
  defaultThinkingMode: ThinkingMode;
  allowedCapabilities: string[];
  
  maxSteps: number;
  status: "active" | "disabled";
  allowsSubsessions?: boolean;
}


export type AgentSessionMode = "chat" | "plan" | "goal" | "super";

export interface HumanQuestion {
  id: string;
  type:
    | "single_select"
    | "multi_select"
    | "text"
    | "textarea"
    | "number"
    | "boolean";
  label: string;
  required?: boolean;
  options?: { value: string; label: string }[];
  recommended?: string[];
  min?: number;
  max?: number;
}

export interface AgentPlan {
  title: string;
  objective: string;
  steps: {
    id: string;
    title: string;
    description: string;
    dependsOn: string[];
    expectedFiles: string[];
  }[];
  acceptanceCriteria: string[];
  humanAcceptanceCriteria?: string[];
  assumptions: string[];
  risks: string[];
}

export interface AgentPlanArtifact extends AgentPlan {
  id: string;
  sessionId: string;
  projectId: string;
  revision: number;
  status: "draft" | "saved" | "approved" | "superseded";
  executionId?: string;
  approvedRunId?: string;
  approvedStepIndex?: number;
  approvedByMessageId?: string;
  createdAt: string;
  updatedAt: string;
}


export type AgentGoalStatus = "active" | "paused" | "done" | "blocked";

export interface AgentGoalState {
  version: 2;
  objective: string;
  doneWhen: string | null;
  status: AgentGoalStatus;
  
  rounds: number;
  maxRounds: number;
  
  idleRounds: number;
  lastRunId?: string;
  lastActivity?: string;
  
  check?: { note: string; at: string };
  
  reason?: string;
  summary?: { status: "pending" | "written"; at: string };
  updatedAt: string;
}

export interface AgentGoalTiming {
  elapsedMs: number;
  runningSinceMs: number | null;
  runId: string | null;
}


export type AgentGoalAction =
  | { action: "pause" }
  | { action: "resume" }
  | { action: "edit"; objective?: string; doneWhen?: string | null; maxRounds?: number };

export type DesignStatus =
  | "draft"
  | "review"
  | "approved"
  | "implementing"
  | "completed";

export interface SessionDesignMetadata {
  relativePath: string;
  revision: number;
  status: DesignStatus;
  updatedAt: string;
}

export interface AgentSessionMetadata extends Record<string, unknown> {
  
  intentCategory?: string;
  
  forkedFromSessionId?: string | null;
  
  forkedFromCheckpointId?: string | null;
  subagentName?: string;
  roleName?: string;
  roleDescription?: string;
  subagentKind?: "task" | "side-chat";
  sideChatReady?: boolean;
  sideChatContext?: {
    kind: "side-chat";
    sourceSessionId: string;
    sourceRevision: number;
    
    inheritedThrough: string | null;
    createdAt: string;
  };
  design?: SessionDesignMetadata | null;
  
  mode?: AgentSessionMode | "plan" | "plan_node";
  plan?:
    | (AgentPlan & { revision: number; status: "draft" | "approved" | "saved" })
    | null;
  goal?: AgentGoalState | null;
  goalTiming?: AgentGoalTiming | null;
  
  contextUsage?: ContextUsageSnapshot | null;
  contextCompactionEstimate?: ContextCompactionEstimate | null;
  
  runtimeAnalytics?: SessionAnalytics | null;
}

export interface AgentInteractionReply {
  revision: number;
  action: "submit" | "skip" | "cancel" | "save" | "revise" | "execute";
  answers?: Record<string, string | string[] | number | boolean>;
  
  skipped?: string[];
  message?: string;
}

export interface AgentInteraction {
  id: string;
  sessionId: string;
  runId: string;
  stepId: string;
  toolCallId: string;
  kind: "clarification" | "plan_approval";
  revision: number;
  status: "pending" | "answered" | "cancelled";
  request: { title: string; questions?: HumanQuestion[]; plan?: AgentPlan };
  response: AgentInteractionReply | null;
  createdAt: string;
  resolvedAt: string | null;
}


export interface InactiveArchiveCandidate {
  session: AgentSession;
  
  subtreeSize: number;
  lastActivityAt: string;
}

export interface InactiveArchiveCandidateResponse {
  ok: true;
  items: InactiveArchiveCandidate[];
  totalCount: number;
}






export type SessionUnavailableKind = "corrupt" | "blob_missing" | "import_failed";

export interface SessionUnavailable {
  kind?: SessionUnavailableKind | string;
}

export interface AgentSession {
  id: string;
  projectId: string;
  parentSessionId: string | null;
  childSessionIds: string[];
  nodeId: string | null;
  profileId: string;
  status: AgentSessionStatus;
  title: string | null;
  prompt: string;
  contextSnapshotId: string | null;
  thinkingMode: ThinkingMode;
  reasoningEffort?: ReasoningEffort | null;
  createdAt: string;
  updatedAt: string;
  
  lastUserMessageAt?: string | null;
  completedAt: string | null;
  resultSummary: string | null;
  blockedReason: string | null;
  skillIds: string[];
  mcpServerIds?: string[];
  activeRunId: string | null;
  pendingResumeToken: string | null;
  model: string | null;
  sessionMetadata?: AgentSessionMetadata | null;
  
  unavailable?: SessionUnavailable | true | null;
}

export type ToolCallStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "denied"
  | "cancelled"
  | "blocked"
  | "compacted";

export interface ToolCallRecord {
  execution?: ToolExecutionProgress;
  inputRef?: unknown;
  outputRef?: unknown;
  contentParts?: RuntimeContentPart[];
  id: string;
  
  modelToolCallId?: string | null;
  sessionId: string;
  runId: string | null;
  stepId: string | null;
  toolId: string;
  category: string;
  mutability: "read" | "write" | "task";
  inputSummary: string;
  outputSummary: string | null;
  status: ToolCallStatus;
  startedAt: string;
  endedAt: string | null;
  error: string | null;
}


export interface SessionBadgeRow {
  id: string;
  projectId: string;
  status: AgentSession["status"];
  updatedAt: string;
}

export interface RuntimeEvent {
  id: string;
  sessionId: string;
  type: string;
  timestamp: string;
  visibility: "user_visible" | "internal";
  summary: string;
  payload: Record<string, unknown>;
}

export interface AgentRuntimeMessage {
  historyProjection?: { omittedFields: string[] };
  contentParts?: RuntimeContentPart[];
  id: string;
  sessionId: string;
  runId: string | null;
  stepId: string | null;
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AgentWork {
  id: string;
  sessionId: string;
  parentWorkId: string | null;
  objective: string;
  status:
    | "active"
    | "waiting"
    | "closing"
    | "completed"
    | "blocked"
    | "cancelled";
  remaining: string[];
  progressVersion: number;
  result: string | null;
  reason: string | null;
}

export interface SessionPayload {
  work?: AgentWork | null;
  session: AgentSession;
  profile: AgentProfile;
  context: AgentContextBundle | null;
}

export interface AgentContextBundle {
  id: string;
  projectId: string;
  sessionId: string | null;
  nodeId: string | null;
  profileId: string | null;
  blocks: Array<{ id: string; kind: string; title: string; content: string }>;
  citations: Array<Record<string, unknown>>;
  warnings: string[];
  createdAt: string;
}

export type QueuedMoveTarget =
  | { direction: "up" | "down" }
  | { toIndex: number };

export interface InputQueueSnapshot {
  items: QueuedInput[];
  projectionRevision?: number;
}

export interface QueuedInput {
  contentParts?: RuntimeContentPart[];
  references?: TurnReference[];
  id: string;
  message: string;
  
  messageSource?: "user" | "system_injection";
  model: string | null;
  reasoningEffort?: ReasoningEffort | null;
  enqueuedAt: string;
}

export interface PermissionDecision {
  id: string;
  sessionId: string;
  runId: string | null;
  stepId: string | null;
  toolCallId: string | null;
  coarseCategory: "read" | "write" | "external_execution" | "high_risk";
  internalGate: string;
  action: "allow" | "ask" | "deny";
  reason: string;
  patterns: string[];
  userReply: "once" | "always" | "reject" | null;
  createdAt: string;
  resolvedAt: string | null;
  resumeToken: string | null;
  metadata: Record<string, unknown>;
}


export interface PermissionReplyResponse {
  decision: PermissionDecision;
  session?: AgentSession;
}

export interface EvidenceArtifact {
  id: string;
  sessionId: string;
  kind: string;
  title: string;
  summary: string;
  sourceRefs: Array<{ type: string; id?: string; path?: string }>;
  risk: "low" | "medium" | "high" | "unknown";
  createdAt: string;
}

export type GitWorkspaceSelection = (
  | { kind: "default" }
  | { kind: "new-worktree" }
  | { kind: "worktree"; path: string }
  | { kind: "branch"; branch: string }) & { rootId?: string };

export interface CreateSessionRequest {
  backendId?: BackendId;
  model?: string;
  mediaGeneration?: { providerId: string; modelId: string; capability?: "image_generation" | "video_generation" };
  workDir?: string;
  projectId: string;
  nodeId?: string | null;
  profileId: string;
  parentSessionId?: string | null;
  prompt: string;
  
  mode?: "chat" | "goal" | "super";
  thinkingMode?: ThinkingMode;
  reasoningEffort?: ReasoningEffort;
  skillIds?: string[];
  mcpServerIds?: string[];
  sessionMetadata?: Record<string, unknown> | null;
  permissionTier?: "auto" | "unrestricted";
  gitWorkspace?: GitWorkspaceSelection;
  permissionOverrides?: Partial<
    Record<
      "read" | "write" | "delete" | "shell" | "task",
      "allow" | "ask" | "deny"
    >
  >;
}

export interface SessionListResponse {
  items: AgentSession[];
  totalCount: number;
  countByStatus: Record<string, number>;
}

export interface ArchiveSessionResult {
  ok: true;
  archiveBatchId: string;
  archivedAt: string;
  archivedSessionIds: string[];
  parentId: string | null;
}

export interface SessionArchiveItem {
  archiveBatchId: string;
  rootSessionId: string;
  title: string | null;
  prompt: string;
  projectId: string;
  archivedAt: string;
  sessionCount: number;
  scheduledDeletionAt: string | null;
}

export interface SessionUsageTotals {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite?: number;
  cacheReadMatched?: number;
  cacheInputMatched?: number;
  cacheReadRatio?: number | null;
  total: number;
}
export interface SessionUsageCoverage {
  requests: number;
  recorded: number;
  missing: number;
  complete: boolean;
  cacheReadKnown?: number;
  cacheReadUnknown?: number;
  cacheWriteKnown?: number;
  cacheWriteUnknown?: number;
  cacheMatched?: number;
}

export interface SessionStats {
  contextCompaction?: ContextCompactionState;
  cache?: SessionCacheUsage;
  roundCount?: number;
  
  averageStepsPerCompletedRun?: number | null;
  
  contextComposition?: ContextComposition | null;
  work?: {
    id: string;
    status:
      | "active"
      | "waiting"
      | "closing"
      | "completed"
      | "blocked"
      | "cancelled";
    remaining: string[];
    reason: string | null;
  } | null;
  context?: {
    compactedTokens?: number;
    inputTokens: number | null;
    
    source?: "provider" | "estimate" | null;
    stale?: boolean;
    requestId: string | null;
    measuredAt: string | null;
    latestRequestUsageAvailable: boolean;
  };
  usage?: {
    self: SessionUsageTotals;
    tree: SessionUsageTotals;
    steps?: { self: SessionUsageTotals; tree: SessionUsageTotals };
    auxiliary?: { self: SessionUsageTotals; tree: SessionUsageTotals };
  };
  coverage?: {
    self: SessionUsageCoverage;
    tree: SessionUsageCoverage;
    steps?: { self: SessionUsageCoverage; tree: SessionUsageCoverage };
    auxiliary?: { self: SessionUsageCoverage; tree: SessionUsageCoverage };
  };
  tokenUsage: { input: number; output: number; total: number };
  contextLimit: number;
  contextLimitKnown?: boolean;
  contextUsedPercent: number;
  toolCallCount: number;
  runningDuration: number;
  status: AgentSessionStatus;
  activeSubAgentCount: number;
}


export interface ContextUsageSnapshot {
  version: 1;
  
  source?: "provider";
  modelId?: string;
  
  measured?: number | null;
  stepId: string;
  total: number;
  limit: number | null;
  composition: ContextComposition;
  measuredAt: string;
}

export type SessionAnalyticsUsage = Analytics.AnalyticsUsage;

export type SessionAnalytics = Analytics.SessionAnalytics<1 | 2 | 3 | 4 | 5>;

export type ProjectAnalyticsSession = Analytics.ProjectAnalyticsSession<SessionAnalytics, ContextComposition>;

interface ProjectAnalyticsModel extends Analytics.AnalyticsModelUsage {
  model: string;
  sessions: number;
}

export type WorkspaceAnalytics = Analytics.WorkspaceAnalytics<Analytics.ProjectAnalyticsTotals, ProjectAnalyticsModel>;

export interface ProjectAnalytics extends WorkspaceAnalytics, Analytics.AnalyticsSnapshot<ProjectAnalyticsSession> {}

export interface GlobalAnalytics extends Omit<ProjectAnalytics, "projectId"> {
  workspaces: WorkspaceAnalytics[];
}

export interface TodoItem {
  id: string;
  label: string;
  status: "pending" | "in_progress" | "done";
}

export interface AgentToolSummary {
  id: string;
  label: string;
  description: string;
  category: string;
  mutability: "read" | "write" | "task";
}

export type EnvironmentChangeStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "untracked"
  | "unknown";

export interface SessionEnvironmentFile {
  path: string;
  status: EnvironmentChangeStatus;
  additions: number;
  deletions: number;
  staged: boolean;
  untracked: boolean;
}

export interface SessionEnvironmentSubagent {
  id: string;
  parentSessionId: string | null;
  workflowExecutor?: true;
  subagentName?: string;
  roleName?: string;
  roleDescription?: string;
  profileId: string;
  status: AgentSessionStatus;
  title: string | null;
  prompt: string;
  
  createdAt?: string;
  updatedAt: string;
  completedAt: string | null;
  resultSummary: string | null;
}

export type SessionEnvironmentInputSourceKind =
  | "file"
  | "search"
  | "command"
  | "url"
  | "attachment"
  | "tool";

export interface SessionEnvironmentInputSource {
  toolCallId?: string;
  kind: SessionEnvironmentInputSourceKind;
  label: string;
  path?: string;
  assetId?: string;
}

export interface SessionBackgroundProcess {
  watch?: { runId: string; paused: boolean };
  id: string;
  
  taskTitle?: string;
  command: string;
  pid: number | null;
  state: string;
  exitCode: number | null;
  startedAt: string;
  endedAt: string | null;
  terminalId?: string;
  



  kind?: "terminal" | "service" | "command";
  cwd?: string;
  projectId?: string;
  
  ports?: number[];
}







export interface WorkspaceRepositoryGit {
  rootId: string;
  name: string;
  status: "ready" | "missing" | "not_repository" | "error";
  workspacePath: string;
  branch: string;
  headCommitSha: string;
  
  unpushedCommitCount?: number;
  
  behindCommitCount?: number;
  
  unpushedSince?: string | null;
  dirty: boolean;
  additions: number;
  deletions: number;
  changedFiles: SessionEnvironmentFile[];
  
  revision: string;
}

export interface WorkspaceGitChanges {
  projectId: string;
  
  revision: string;
  
  unchanged: boolean;
  repositories: WorkspaceRepositoryGit[];
  refreshedAt: string;
}


export interface SessionEnvironmentRoot {
  rootId: string;
  name: string;
  status: "ready" | "missing";
  workspacePath: string;
}

export interface SessionEnvironmentRoots {
  sessionId: string;
  projectId: string;
  workspacePath: string;
  repositories: SessionEnvironmentRoot[];
  refreshedAt: string;
}

export interface SessionEnvironmentSubagents {
  sessionId: string;
  subagents: SessionEnvironmentSubagent[];
  refreshedAt: string;
}

export interface SessionGitCommitResult {
  branch: string;
  commitSha: string;
  message: string;
  
  messageGenerated: boolean;
  
  pushed: boolean | null;
  upstream: string | null;
  committedFiles: number;
}

export interface SessionMcpServerSummary {
  id: string;
  name: string;
  enabled: boolean;
  mounted: boolean;
  mountable: boolean;
  toolCount: number;
  capabilities: "known" | "unknown";
  capabilityCount: number;
  capabilitySource: "live" | "manifest" | "shipped" | "none";
  tools?: Array<{ name: string; summary: string; readOnly?: true }>;
}

export interface ProjectToolGrant {
  projectId: string;
  toolId: string;
  permissionId: string;
  createdAt: string;
  

  patterns?: string[];
}

export interface SessionCapabilities {
  backend?: {
    id: BackendId;
    label: string;
    kind: "native";
    capabilities: Record<string, "supported" | "unsupported" | "unverified">;
  };
  profile: { id: string; label: string; kind: string };
  tools: {
    available: AgentToolSummary[];
    visible: AgentToolSummary[];
  };
  skills: {
    active: SkillSummary[];
    candidates: SkillSummary[];
  };
  mcp: {
    servers: SessionMcpServerSummary[];
  };
}

export interface TurnReference {
  kind: "skill" | "mcp" | "file" | "subagent";
  id: string;
  label?: string;
}

export interface TurnReferenceOption extends TurnReference {
  description?: string;
  recent?: boolean;
}

export interface StreamTurnRequest {
  contentParts?: RuntimeContentPart[];
  references?: TurnReference[];
  message?: string;
  
  messageSource?: "user" | "system_injection";
  model?: string;
  purpose?: string;
  temperature?: number;
  maxTokens?: number;
  
  maxSteps?: number;
  locale?: "zh" | "en";
  reasoningEffort?: ReasoningEffort;
  permissionTier?: "auto" | "unrestricted";
  permissionOverrides?: Partial<
    Record<
      "read" | "write" | "delete" | "shell" | "task",
      "allow" | "ask" | "deny"
    >
  >;
}

async function request<T>(path: string, init?: ApiRequestOptions): Promise<T> {
  return apiRequest<T>(`${BASE}${path}`, init);
}

async function requestBlob(
  path: string,
  init?: ApiRequestOptions,
): Promise<Blob> {
  const response = await apiFetch(`${BASE}${path}`, init);
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const body = (await response.json()) as {
        error?: string;
        message?: string;
      };
      message = body.error ?? body.message ?? message;
    } catch {
      
    }
    throw new Error(message);
  }
  return response.blob();
}

export interface SessionSearchResponse {
  items: Array<{
    session: AgentSession;
    snippet: string;
    
    kind?: "title" | "prompt" | "message";
    messageId?: string | null;
    role?: "system" | "user" | "assistant" | "tool" | null;
    createdAt?: string | null;
    matchCount?: number;
  }>;
  hasMore: boolean;
  
  terms?: string[];
  
  indexing?: { ready: number; pending: number; total: number };
}

export interface HistoryWindowState {
  
  messageLimit?: number;
  storage?: "rust";
  revision: number;
  epoch: number;
  cursor?: string;
  olderCursor?: string;
  hasEarlier: boolean;
  latest: boolean;
  detailsTruncated: boolean;
  generation?: number;
  syncCursor?: string;
  incremental?: boolean;
  hasMoreChanges?: boolean;
}
export interface HistoryWindowResponse {
  messages: AgentRuntimeMessage[];
  runs: AgentRun[];
  steps: AgentRunStep[];
  toolCalls: ToolCallRecord[];
  events: RuntimeEvent[];
  permissions: PermissionDecision[];
  historyWindow: HistoryWindowState;
  removed?: Array<{ collection: string; id: string }>;
}


export type AutoResumePhase = "queued" | "retrying" | "waiting_network";

export interface AutoResumeItem {
  sessionId: string;
  projectId: string;
  title: string | null;
  cause: "restart" | "network" | "manual";
  phase: AutoResumePhase;
  attempts: number;
  enqueuedAt: string;
  updatedAt: string;
  nextAttemptAt: string | null;
  lastError: string | null;
}

export interface AutoResumeSnapshot {
  online: boolean;
  items: AutoResumeItem[];
}

export const agentRuntimeApi = {
  
  listLiveBackgroundTaskSessions: () =>
    request<{ sessionIds: string[]; superSessionIds?: string[] }>(
      "/sessions/background-tasks",
      {
        silent: true,
      },
    ),
  
  getAutoResumeState: () =>
    request<AutoResumeSnapshot>("/sessions/auto-resume", { silent: true }),
  
  dismissAutoResume: (sessionId: string) =>
    request<{ ok: true }>(
      `/sessions/auto-resume/${encodeURIComponent(sessionId)}`,
      jsonRequest("DELETE", {}, { silent: true }),
    ),
  bindSessionWorktree: (sessionId: string, body: { rootId: string; path: string; expectedPath: string }) =>
    request<{ roots: import('./project').ProjectWorkspaceRoot[]; revision?: number }>(
      `/sessions/${encodeURIComponent(sessionId)}/workspace/binding`, jsonRequest('POST', body),
    ),
  compactContext: (sessionId: string, model?: string) =>
    request<{ accepted: true; status: "compacting" }>(
      `/sessions/${encodeURIComponent(sessionId)}/context/compact`,
      {
        method: "POST",
        ...(model ? { body: JSON.stringify({ model }) } : {}),
      },
    ),
  searchSessions: (
    projectId: string,
    q: string,
    offset = 0,
    signal?: AbortSignal,
  ) =>
    request<SessionSearchResponse>(
      `/sessions/search?${new URLSearchParams({ projectId, q, offset: String(offset), limit: String(SESSION_PAGE_SIZE) })}`,
      
      { signal, silent: true },
    ),

  listReferenceOptions: (
    projectId: string,
    kind: TurnReference["kind"],
    q = "",
    sessionId?: string,
  ) =>
    apiRequest<{ items: TurnReferenceOption[] }>(
      `${BASE}/projects/${encodeURIComponent(projectId)}/references?${new URLSearchParams({ kind, q, ...(sessionId ? { sessionId } : {}) })}`,
    ),

  listBackends: () =>
    request<{
      items: Array<{
        id: BackendId;
        label: string;
        kind: "native";
        experimental?: boolean;
      }>;
    }>("/backends"),
  acknowledgeRecovery: (sessionId: string) =>
    request<{ session: AgentSession }>(
      `/sessions/${encodeURIComponent(sessionId)}/recovery`,
      jsonRequest("POST", {}),
    ),
  submitRun: async (
    sessionId: string,
    body: StreamTurnRequest,
    requestId: string,
    mode: "turn" | "continue" = "turn",
  ) => {
    const result = await request<{ run: AgentRun; reused: boolean }>(
      `/sessions/${encodeURIComponent(sessionId)}/runs`,
      jsonRequest("POST", { ...body, requestId, mode }),
    );
    announceRunObservation(sessionId, result.run.id);
    window.dispatchEvent(new CustomEvent("synax:run-accepted", { detail: { sessionId, runId: result.run.id, requestId } }));
    return result;
  },
  listProfiles: () => request<{ items: AgentProfile[] }>("/profiles"),
  buildContext: (
    projectId: string,
    body: { nodeId?: string | null; profileId?: string; include?: string[] },
  ) =>
    request<AgentContextBundle>(`/contexts/${encodeURIComponent(projectId)}`, jsonRequest("POST", body)),
  createSession: (body: CreateSessionRequest) =>
    request<SessionPayload>("/sessions", jsonRequest("POST", body)),
  createSideChat: (
    sessionId: string,
    body: { reuse?: boolean } = {},
  ) =>
    request<{ session: AgentSession; reused: boolean }>(
      `/sessions/${encodeURIComponent(sessionId)}/side-chat`,
      jsonRequest("POST", body),
    ),
  readSideChat: (sessionId: string) =>
    request<{ session: AgentSession | null }>(
      `/sessions/${encodeURIComponent(sessionId)}/side-chat`,
    ),
  
  deleteSideChat: (sessionId: string) =>
    request<{ ok: true; deletedSessionIds: string[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/side-chat`,
      jsonRequest("DELETE", {}, { silent: true }),
    ),
  listSessions: (
    query: {
      projectId?: string;
      nodeId?: string;
      status?: AgentSessionStatus;
      
      pinned?: boolean;
      
      flowRole?: "member" | "executor";
      includeChildren?: boolean;
      limit?: number;
      offset?: number;
    } = {},
  ) => {
    const qs = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null) qs.set(key, String(value));
    });
    return request<SessionListResponse>(
      `/sessions${qs.size ? `?${qs.toString()}` : ""}`,
    );
  },
  getSession: (sessionId: string) =>
    request<SessionPayload>(`/sessions/${encodeURIComponent(sessionId)}`),
  getSessionSummary: (sessionId: string, options?: Pick<ApiRequestOptions, "silent">) =>
    request<{ session: AgentSession }>(`/sessions/${encodeURIComponent(sessionId)}/summary`, options),
  getSessionPlan: (sessionId: string, options?: Pick<ApiRequestOptions, "signal">) =>
    request<{ plan: AgentPlanArtifact | null }>(
      `/sessions/${encodeURIComponent(sessionId)}/plan`,
      options,
    ),
  listSessionPlans: (sessionId: string) =>
    request<{ plans: AgentPlanArtifact[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/plans`,
    ),
  getSessionPlanRevision: (sessionId: string, revision: number) =>
    request<{ plan: AgentPlanArtifact }>(
      `/sessions/${encodeURIComponent(sessionId)}/plans/${revision}`,
    ),
  restoreSessionPlanRevision: (sessionId: string, revision: number) =>
    request<{ plan: AgentPlanArtifact; session: AgentSession }>(
      `/sessions/${encodeURIComponent(sessionId)}/plans/${revision}/restore`,
      { method: "POST" },
    ),
  listInteractions: (sessionId: string) =>
    request<{ interactions: AgentInteraction[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/interactions`,
    ),
  replyInteraction: (
    sessionId: string,
    interactionId: string,
    body: AgentInteractionReply,
  ) =>
    request<{ interaction: AgentInteraction }>(
      `/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(interactionId)}/reply`,
      jsonRequest("POST", body),
    ),
  setSessionPinned: (sessionId: string, pinned: boolean) =>
    request<{ session: AgentSession }>(
      `/sessions/${encodeURIComponent(sessionId)}/pin`,
      jsonRequest("PATCH", { pinned }),
    ),
  renameSession: (sessionId: string, title: string) =>
    request<{ session: AgentSession }>(`/sessions/${encodeURIComponent(sessionId)}/title`, jsonRequest("PATCH", { title }, { silent: true })),
  forkSession: (sessionId: string, body: { requestId: string; workspaceMode: "new_worktree" | "reuse_worktree" }) =>
    request<{ sessionId: string; session: AgentSession }>(`/sessions/${encodeURIComponent(sessionId)}/fork`, jsonRequest("POST", body, { silent: true })),
  forkSessionProgress: (sessionId: string, requestId: string) =>
    request<{
      stage: "idle" | "scan" | "copy" | "publish";
      percent: number;
      bytes?: number;
      total?: number;
      records?: number;
      elapsedMs?: number;
    }>(`/sessions/${encodeURIComponent(sessionId)}/fork/progress?requestId=${encodeURIComponent(requestId)}`, {
      silent: true,
    }),
  permanentlyDeleteSession: (sessionId: string) =>
    request<{ ok: true; deletedSessionIds: string[] }>(`/sessions/${encodeURIComponent(sessionId)}/delete-permanently`, jsonRequest("POST", {}, { silent: true })),
  



  repairSession: (sessionId: string, dryRun: boolean) =>
    request<{
      mode: "truncate" | "convert";
      keepFrames: number;
      dropFrames: number;
      keepCommit: number;
      missingPayloads: number;
      quarantine?: string;
      frames?: number;
    }>(`/sessions/${encodeURIComponent(sessionId)}/repair`, jsonRequest("POST", { dryRun }, { silent: true })),
  updateSessionMode: (sessionId: string, mode: AgentSessionMode) =>
    request<{ session: AgentSession }>(
      `/sessions/${encodeURIComponent(sessionId)}/mode`,
      jsonRequest("PATCH", { mode }),
    ),
  updateSessionGoal: (sessionId: string, action: AgentGoalAction) =>
    request<{ goal: AgentGoalState; session: AgentSession }>(
      `/sessions/${encodeURIComponent(sessionId)}/goal`,
      jsonRequest("PATCH", action),
    ),
  
  deleteSessionGoal: (sessionId: string) =>
    request<{ goal: null; session: AgentSession }>(
      `/sessions/${encodeURIComponent(sessionId)}/goal`,
      { method: "DELETE" },
    ),
  recordCloseoutDecision: (
    sessionId: string,
    runId: string,
    body: { stepId: string; targetSessionId?: string },
  ) =>
    request<{ ok: true; report: CloseoutReport }>(
      `/sessions/${encodeURIComponent(sessionId)}/closeouts/${encodeURIComponent(runId)}/decision`,
      jsonRequest("POST", body),
    ),
  cancelSession: (
    sessionId: string,
    runId?: string | null,
    
    options?: { includeAgents?: boolean },
  ) =>
    request<AgentSession>(`/sessions/${encodeURIComponent(sessionId)}/cancel`, jsonRequest("POST", {
        runId: runId ?? undefined,
        ...(options?.includeAgents ? { includeAgents: true } : {}),
      })),
  deleteSession: (sessionId: string) =>
    request<ArchiveSessionResult>(
      `/sessions/${encodeURIComponent(sessionId)}/archive`,
      jsonRequest("POST", {}, { silent: true }),
    ),
  listInactiveArchiveCandidates: (projectId: string) =>
    request<InactiveArchiveCandidateResponse>(
      `/sessions/archive-candidates?projectId=${encodeURIComponent(projectId)}`,
      { silent: true },
    ),
  clearInactiveSessions: (
    projectId: string,
    options: {
      
      before?: string;
      after?: string;
      
      sessionIds?: string[];
    } = {},
  ) =>
    request<{
      ok: true;
      archivedBatchCount: number;
      archivedCount: number;
      archivedSessionIds: string[];
      skippedSessionIds?: string[];
    }>(`/sessions/archive-inactive`, jsonRequest("POST", { projectId, ...options })),
  listSessionArchives: (
    query: {
      projectId?: string;
      q?: string;
      limit?: number;
      offset?: number;
    } = {},
  ) => {
    const qs = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "")
        qs.set(key, String(value));
    });
    return request<{ items: SessionArchiveItem[]; totalCount: number }>(
      `/session-archives${qs.size ? `?${qs.toString()}` : ""}`,
    );
  },
  restoreSessionArchive: (batchId: string) =>
    request<{ ok: true; restoredSessionIds: string[] }>(
      `/session-archives/${encodeURIComponent(batchId)}/restore`,
      jsonRequest("POST", {}, { silent: true }),
    ),
  permanentlyDeleteSessionArchive: (batchId: string) =>
    request<{ ok: true; deletedSessionIds: string[] }>(
      `/session-archives/${encodeURIComponent(batchId)}`,
      { method: "DELETE", silent: true },
    ),
  
  purgeSessionArchives: (query: { projectId?: string; q?: string } = {}) => {
    const qs = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "")
        qs.set(key, String(value));
    });
    return request<{
      ok: true;
      deletedBatchCount: number;
      deletedSessionCount: number;
    }>(`/session-archives${qs.size ? `?${qs.toString()}` : ""}`, {
      method: "DELETE",
      silent: true,
    });
  },
  messageVisualization: (sessionId: string, messageId: string) =>
    request<{ message: AgentRuntimeMessage | null }>(
      `/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}/visualization`,
    ),
  messageContentPage: (
    sessionId: string,
    messageId: string,
    cursor = 0,
    revision?: number,
  ) =>
    requestHistory<{ text: string; next?: number; revision: number }>(
      `${BASE}/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}/content?cursor=${cursor}${revision === undefined ? "" : `&revision=${revision}`}`,
    ),
  historyTimeline: (sessionId: string, before?: number) =>
    request<{ items: AgentRuntimeMessage[]; next?: number; epoch: number }>(
      `/sessions/${encodeURIComponent(sessionId)}/history-timeline${before === undefined ? "" : `?before=${before}`}`, { silent: true },
    ),
  historyWindow: (sessionId: string, cursor?: string, since?: string) =>
    requestHistory<HistoryWindowResponse>(
      `${BASE}/sessions/${encodeURIComponent(sessionId)}/history-window${historyWindowQuery(cursor, since)}`,
    ),
  historyIndexPage: (sessionId: string, cursor?: string) =>
    requestHistory<HistoryWindowResponse>(
      `${BASE}/sessions/${encodeURIComponent(sessionId)}/history-window${historyWindowQuery(cursor, undefined, true)}`,
    ),
  listMessages: (sessionId: string) =>
    request<{ items: AgentRuntimeMessage[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/messages`,
      { silent: true },
    ),
  listRuns: (sessionId: string) =>
    request<{ items: AgentRun[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/runs`,
      { silent: true },
    ),
  getRun: (sessionId: string, runId: string) =>
    request<AgentRun>(
      `/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}`,
    ),
  listRunSteps: (sessionId: string, runId: string) =>
    request<{ items: AgentRunStep[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}/steps`,
    ),
  listSessionSteps: (sessionId: string) =>
    request<{ items: AgentRunStep[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/steps`,
      { silent: true },
    ),
  listEvents: (sessionId: string, after?: string) =>
    request<{ items: RuntimeEvent[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/events${after ? `?after=${encodeURIComponent(after)}` : ""}`,
      { silent: true },
    ),
  listProjectToolGrants: (projectId: string) =>
    request<{ items: ProjectToolGrant[] }>(
      `/projects/${encodeURIComponent(projectId)}/tool-grants`,
    ),
  revokeProjectToolGrant: (projectId: string, toolId: string) =>
    request<{ revoked: boolean }>(
      `/projects/${encodeURIComponent(projectId)}/tool-grants/${encodeURIComponent(toolId)}`,
      { method: "DELETE" },
    ),
  listPermissions: (sessionId: string) =>
    request<{ items: PermissionDecision[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/permissions`,
      { silent: true },
    ),
  replyPermission: (
    sessionId: string,
    permissionId: string,
    reply: "once" | "always" | "reject",
    message?: string,
  ): Promise<PermissionDecision> =>
    request<PermissionDecision | PermissionReplyResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(permissionId)}/reply`,
      jsonRequest("POST", { reply, message }),
    ).then((response) =>
      response && typeof response === "object" && "decision" in response
        ? response.decision
        : response,
    ),
  updateSessionPermissions: (
    sessionId: string,
    body: Pick<CreateSessionRequest, "permissionTier" | "permissionOverrides">,
  ) =>
    request<SessionPayload>(
      `/sessions/${encodeURIComponent(sessionId)}/permissions`,
      jsonRequest("PATCH", body),
    ),
  listArtifacts: (sessionId: string) =>
    request<{ items: EvidenceArtifact[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/artifacts`,
    ),
  listToolCalls: (sessionId: string) =>
    request<{ items: ToolCallRecord[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/tool-calls`,
      { silent: true },
    ),
  getSessionInputSource: (sessionId: string, toolCallId: string) =>
    request<{ content: string; truncated: boolean }>(
      `/sessions/${encodeURIComponent(sessionId)}/environment/input-source/${encodeURIComponent(toolCallId)}`,
    ),
  
  listSessionBadges: (projectIds: string[]) =>
    request<{ items: SessionBadgeRow[] }>(
      `/sessions/badges?${new URLSearchParams({ projectIds: projectIds.join(",") })}`,
    ),
  updateTaskWatch: (sessionId: string, runId: string, action: "pause" | "resume" | "cancel") =>
    request<{ items: SessionBackgroundProcess[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/task-watch/${encodeURIComponent(runId)}/${action}`,
      { method: "POST" },
    ),
  listSessionProcesses: (sessionId: string) =>
    request<{ items: SessionBackgroundProcess[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/processes`,
    ),
  deleteSessionProcess: (sessionId: string, processId: string) =>
    request<{ items: SessionBackgroundProcess[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/processes/${encodeURIComponent(processId)}`,
      { method: "DELETE" },
    ),
  stopSessionProcess: (sessionId: string, processId: string) =>
    request<{ items: SessionBackgroundProcess[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/processes/${encodeURIComponent(processId)}/stop`,
      { method: "POST" },
    ),
  listSessionBranches: (sessionId: string, rootId?: string) =>
    request<SessionGitBranches>(
      `/sessions/${encodeURIComponent(sessionId)}/git/branches${rootId ? `?rootId=${encodeURIComponent(rootId)}` : ""}`,
    ),
  listSessionRemoteBranchRefs: (sessionId: string, rootId?: string) =>
    request<SessionGitRemoteRefs>(
      `/sessions/${encodeURIComponent(sessionId)}/git/branches/remotes${rootId ? `?rootId=${encodeURIComponent(rootId)}` : ""}`,
    ),
  
  setSessionBranchUpstream: (
    sessionId: string,
    branch: string,
    upstream: string,
    rootId?: string,
  ) =>
    request<SessionGitBranches>(
      `/sessions/${encodeURIComponent(sessionId)}/git/branches/upstream`,
      jsonRequest("POST", { branch, upstream, rootId }),
    ),
  createSessionBranch: (
    sessionId: string,
    branch: string,
    rootId?: string,
    
    startPoint?: string,
  ) =>
    request<SessionGitBranches>(
      `/sessions/${encodeURIComponent(sessionId)}/git/branches/create`,
      jsonRequest("POST", { branch, rootId, startPoint }),
    ),
  switchSessionBranch: (
    sessionId: string,
    branch: string,
    rootId?: string,
    transferChanges = false,
    remote = false,
  ) =>
    request<SessionGitBranches>(
      `/sessions/${encodeURIComponent(sessionId)}/git/branches/switch`,
      jsonRequest("POST", { branch, rootId, transferChanges, remote }),
    ),
  
  previewSessionGitSync: (sessionId: string, rootId?: string) =>
    request<SessionGitSyncPreview>(
      `/sessions/${encodeURIComponent(sessionId)}/git/sync/preview${rootId ? `?rootId=${encodeURIComponent(rootId)}` : ""}`,
    ),
  pullSessionBranch: (
    sessionId: string,
    input: { rootId?: string; expectedHead?: string; strategy?: "ff-only" | "merge" } = {},
  ) =>
    request<SessionGitSyncResult>(
      `/sessions/${encodeURIComponent(sessionId)}/git/pull`,
      jsonRequest("POST", input),
    ),
  
  mergeSessionBranch: (sessionId: string, branch: string, rootId?: string) =>
    request<SessionGitMergeResult>(
      `/sessions/${encodeURIComponent(sessionId)}/git/branches/merge`,
      jsonRequest("POST", { branch, rootId }),
    ),
  
  getWorkspaceGitChanges: (
    projectId: string,
    options?: { sessionId?: string; revision?: string },
  ) => {
    const params = new URLSearchParams();
    if (options?.sessionId) params.set("sessionId", options.sessionId);
    if (options?.revision) params.set("revision", options.revision);
    const query = params.toString();
    return request<WorkspaceGitChanges>(
      `/projects/${encodeURIComponent(projectId)}/git-changes${query ? `?${query}` : ""}`,
      { cache: "no-store" },
    );
  },
  getSessionEnvironmentRoots: (sessionId: string) =>
    request<SessionEnvironmentRoots>(
      `/sessions/${encodeURIComponent(sessionId)}/environment/roots`,
    ),
  getSessionEnvironmentSubagents: (sessionId: string) =>
    request<SessionEnvironmentSubagents>(
      `/sessions/${encodeURIComponent(sessionId)}/environment/subagents`,
    ),
  getSessionEnvironmentOutputs: (sessionId: string) =>
    request<SessionEnvironmentOutputs>(
      `/sessions/${encodeURIComponent(sessionId)}/environment/outputs`,
    ),
  getSessionEnvironmentFile: (
    sessionId: string,
    path: string,
    kind: "diff" | "input",
    rootId?: string,
  ) =>
    request<SessionEnvironmentFileView>(
      `/sessions/${encodeURIComponent(sessionId)}/environment/file?kind=${encodeURIComponent(kind)}&path=${encodeURIComponent(path)}${rootId ? `&rootId=${encodeURIComponent(rootId)}` : ""}`,
    ),
  
  sessionEnvironmentFileEntry: (
    sessionId: string,
    path: string,
    rootId?: string,
  ) =>
    request<{
      sessionId: string;
      path: string;
      exists: boolean;
      isFile: boolean;
    }>(
      `/sessions/${encodeURIComponent(sessionId)}/environment/file/exists?path=${encodeURIComponent(path)}${rootId ? `&rootId=${encodeURIComponent(rootId)}` : ""}`,
    ),
  getSessionEnvironmentFileMedia: (
    sessionId: string,
    path: string,
    rootId?: string,
  ) =>
    requestBlob(
      `/sessions/${encodeURIComponent(sessionId)}/environment/file/media?path=${encodeURIComponent(path)}${rootId ? `&rootId=${encodeURIComponent(rootId)}` : ""}`,
    ),
  saveSessionEnvironmentFile: (
    sessionId: string,
    path: string,
    content: string,
    rootId?: string,
    expectedWorkspacePath?: string,
  ) =>
    request<{ sessionId: string; path: string; bytes: number }>(
      `/sessions/${encodeURIComponent(sessionId)}/environment/file`,
      jsonRequest("PUT", { path, content, rootId, expectedWorkspacePath }),
    ),
  streamCommitMessage: (
    sessionId: string,
    body: Parameters<typeof streamCommitMessage>[1],
    onEvent: (event: CommitMessageStreamEvent) => void,
    signal: AbortSignal,
  ) => streamCommitMessage(sessionId, body, onEvent, signal),
  commitSessionWorkspace: (
    sessionId: string,
    body: {
      message: string;
      branchName?: string;
      push?: boolean;
      rootId?: string;
      includeUntracked?: boolean;
    },
  ) =>
    request<SessionGitCommitResult>(
      `/sessions/${encodeURIComponent(sessionId)}/git/commit`,
      jsonRequest("POST", body),
    ),
  pushSessionWorkspace: (sessionId: string, body: { rootId?: string; expectedHeadSha?: string; expectedBranch?: string; expectedUpstream?: string }) =>
    request<{ rootId: string; branch: string; pushed: true; upstream: string }>(
      `/sessions/${encodeURIComponent(sessionId)}/git/push`,
      jsonRequest("POST", body),
    ),
  listSessionWorkspaceCommits: (sessionId: string, rootId?: string, signal?: AbortSignal) =>
    request<SessionGitCommitsToPushResult>(
      `/sessions/${encodeURIComponent(sessionId)}/git/commits-to-push${rootId ? `?rootId=${encodeURIComponent(rootId)}` : ""}`,
      { cache: "no-store", signal, silent: true },
    ),
  openSessionFileInSystemTerminal: (
    sessionId: string,
    body: { path: string; rootId?: string },
  ) =>
    request<{ ok: true }>(
      `/sessions/${encodeURIComponent(sessionId)}/environment/file/system-terminal`,
      jsonRequest("POST", body),
    ),
  trashSessionEnvironmentFile: (
    sessionId: string,
    body: { path: string; rootId?: string },
  ) =>
    request<{ sessionId: string; path: string; trashed: true }>(
      `/sessions/${encodeURIComponent(sessionId)}/environment/file/trash`,
      jsonRequest("POST", body),
    ),
  renameSessionEnvironmentFile: (
    sessionId: string,
    body: { path: string; newName: string; rootId?: string },
  ) =>
    request<{ sessionId: string; path: string; previousPath: string }>(
      `/sessions/${encodeURIComponent(sessionId)}/environment/file/rename`,
      jsonRequest("POST", body),
    ),
  restoreSessionFile: (
    sessionId: string,
    body: { path: string; rootId?: string },
  ) =>
    request<{ rootId: string; path: string; deleted: boolean }>(
      `/sessions/${encodeURIComponent(sessionId)}/git/files/restore`,
      jsonRequest("POST", body),
    ),
  getSessionStats: (sessionId: string) =>
    request<SessionStats>(`/sessions/${encodeURIComponent(sessionId)}/stats`, { silent: true }),
  getProjectAnalytics: (projectId: string) =>
    request<ProjectAnalytics>(
      `/analytics?projectId=${encodeURIComponent(projectId)}`,
      { silent: true },
    ),
  
  getGlobalAnalytics: () =>
    request<GlobalAnalytics>(`/analytics`, { silent: true }),
  getSessionTodos: (sessionId: string) =>
    request<{ items: TodoItem[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/todos`,
      { silent: true },
    ),
  getSessionCapabilities: (sessionId: string) =>
    request<SessionCapabilities>(
      `/sessions/${encodeURIComponent(sessionId)}/capabilities`,
    ),
  getSessionInvocationUsage: (sessionId: string) =>
    request<SessionInvocationUsageResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/invocation-usage`,
      { silent: true },
    ),
  
  resumeStream: (
    sessionId: string,
    body: StreamTurnRequest,
    onChunk: (chunk: unknown) => void,
  ) => submitAndObserveRun(sessionId, body, onChunk, "continue"),
  streamTurn: (
    sessionId: string,
    body: StreamTurnRequest,
    onChunk: (chunk: unknown) => void,
  ) => submitAndObserveRun(sessionId, body, onChunk, "turn"),

  listInputQueue: (sessionId: string) =>
    apiRequest<InputQueueSnapshot>(
      `${BASE}/sessions/${encodeURIComponent(sessionId)}/input-queue`,
    ),

  enqueueInput: (
    sessionId: string,
    body: {
      requestId?: string;
      steerRunId?: string;
      contentParts?: RuntimeContentPart[];
      message: string;
      model?: string | null;
      reasoningEffort?: ReasoningEffort | null;
      references?: TurnReference[];
    },
  ) =>
    apiRequest<InputQueueSnapshot | { guided: true }>(
      `${BASE}/sessions/${encodeURIComponent(sessionId)}/input-queue`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": body.requestId ?? crypto.randomUUID(),
        },
        body: JSON.stringify(body),
      },
    ),

  removeQueuedInput: (sessionId: string, itemId: string) =>
    apiRequest<{ items: QueuedInput[] }>(
      `${BASE}/sessions/${encodeURIComponent(sessionId)}/input-queue/${encodeURIComponent(itemId)}`,
      { method: "DELETE" },
    ),

  moveQueuedInput: (
    sessionId: string,
    itemId: string,
    target: QueuedMoveTarget,
  ) =>
    apiRequest<{ items: QueuedInput[] }>(
      `${BASE}/sessions/${encodeURIComponent(sessionId)}/input-queue/${encodeURIComponent(itemId)}/order`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(target),
      },
    ),

  forceQueuedInput: (sessionId: string, itemId: string) =>
    apiRequest<InputQueueSnapshot & { forceInjectItemId: string | null }>(
      `${BASE}/sessions/${encodeURIComponent(sessionId)}/input-queue/${encodeURIComponent(itemId)}/force`,
      { method: "POST" },
    ),
};

export interface SessionGitBranches {
  rootId: string;
  dirtyFileCount: number;
  current: string;
  
  sync?: { upstream: string | null; behind: number; ahead: number };
  branches: {
    name: string;
    current: boolean;
    occupied: boolean;
    

    upstream?: string | null;
  }[];
  
  remoteBranches?: { name: string; remote: string; branch: string }[];
}


export interface SessionGitRemoteRefs {
  rootId: string;
  refs: { name: string; remote: string; branch: string }[];
}

export interface SessionGitSyncPreview {
  rootId: string;
  branch: string | null;
  upstream: string | null;
  behind: number;
  ahead: number;
  dirtyFiles: string[];
  commits: { id: string; subject: string; author: string; authoredAt: string }[];
}

export interface SessionGitSyncResult {
  rootId: string;
  status: "up-to-date" | "fast-forward" | "merged" | "conflicted";
  branch: string | null;
  upstream: string | null;
  behind: number;
  ahead: number;
  head: string;
  files: string[];
}

export interface SessionGitMergeResult extends SessionGitBranches {
  merged:
    | { status: "up-to-date" }
    | { status: "merged" }
    | { status: "conflicted"; files: string[] };
}

async function submitAndObserveRun(
  sessionId: string,
  body: StreamTurnRequest,
  onChunk: (chunk: unknown) => void,
  mode: "turn" | "continue",
): Promise<void> {
  const { run } = await agentRuntimeApi.submitRun(
    sessionId,
    body,
    crypto.randomUUID(),
    mode,
  );
  await new Promise<void>((resolve, reject) => {
    const source = new AuthenticatedEventSource(
      `${BASE}/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(run.id)}/stream?realtime=1`,
    );
    let cursor = 0;
    source.addEventListener("realtime_gap", (event) => {
      cursor = Number(event.lastEventId);
    });
    source.onmessage = (event) => {
      if (event.data === "[DONE]") {
        source.close();
        resolve();
        return;
      }
      const next = Number(event.lastEventId);
      if (Number.isSafeInteger(next) && next > 0) {
        if (next <= cursor) return;
        cursor = next;
      }
      try {
        const payload = JSON.parse(event.data) as { chunk?: unknown };
        onChunk(payload && typeof payload === "object" && "chunk" in payload ? payload.chunk : payload);
      } catch (error) {
        source.close();
        reject(error);
      }
    };
    const unavailable = () => {
      source.close();
      const error = createAppError(
        "Run observation is unavailable. Reload the session to recover its persisted result.",
        503,
      );
      handleError(error);
      reject(error);
    };
    source.addEventListener("realtime_reset", unavailable);
    source.onerror = () => {
      if (source.readyState === AuthenticatedEventSource.CLOSED) unavailable();
    };
  });
}
