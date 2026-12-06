








import {
  FLOW_DEFAULT_PERMISSION_TIER,
  FLOW_MESSAGE_MAX_ATTACHMENTS,
  type FlowMessageAttachment,
  type FlowPermissionTier,
  type FlowStep,
  type FlowThread,
  type FlowWorkStage,
} from "../../../../packages/contracts/flow.js";
import type { RuntimeContentPart } from "../agent-runtime/content-parts.js";
import type { ToolCallRecord } from "../agent-runtime/contracts.js";
import { workStageForTool, type FlowToolCallRow } from "./activity-policy.js";
import type { FlowRunSlot } from "./run-gate-policy.js";
import type { FlowMailOrigin } from "./thread-repository.js";
import { isSuperRunOpen, isSuperControllerNode, workspaceFromMetadata, type SuperMetadataView } from "../../../../packages/contracts/super-coding.js";
import type { FlowSessionState } from "./thread-status-policy.js";
import { FlowMergeRefusal, type FlowMergePort } from "./merge-changes.js";



export interface FlowRunInfo {
  runId: string;
  requestId?: string;
  
  status: string;
  stopReason?: string | null;
}

export interface FlowSessionSnapshot {
  id: string;
  projectId?: string;
  status: FlowSessionState;
  activeRunId?: string | null;
  blockedReason?: string | null;
  resultSummary?: string | null;
  swarm?: "running" | "done" | "incomplete";
}

export interface FlowPendingPermission {
  id: string;
  reason: string;
  command?: string;
}

export interface FlowInteractionQuestion {
  id: string;
  type: string;
  label: string;
  required?: boolean;
  options?: Array<{ value: string; label: string }>;
  
  min?: number;
  max?: number;
  recommended?: string[];
}

export interface FlowPendingInteraction {
  id: string;
  kind: "clarification" | "plan_approval";
  revision: number;
  title: string;
  questions?: FlowInteractionQuestion[];
  planSteps?: string[];
}

export interface FlowInteractionReply {
  revision: number;
  
  action: "submit" | "skip" | "execute" | "cancel";
  answers?: Record<string, string | string[] | number | boolean>;
}


export type FlowSessionMode = NonNullable<FlowThread["mode"]>;





export interface FlowSessionConfig {
  model?: string;
  reasoningEffort?: string;
  skillIds?: string[];
  mcpServerIds?: string[];
  




  mode?: FlowSessionMode;
  
  permissionTier?: FlowPermissionTier;
}

export interface FlowCreateSessionInput {
  sessionId: string;
  projectId: string;
  profileId: string;
  prompt: string;
  metadata: Record<string, unknown>;
  config?: FlowSessionConfig;
  



  mode?: FlowSessionMode;
  
  workDir?: string;
}

export type FlowStopMode = "paused" | "interrupted";

export interface FlowSubmitOptions {
  origin: FlowMailOrigin;
  
  mode: "turn" | "continue";
}

export interface FlowRuntimePort {
  
  createSession(input: FlowCreateSessionInput): Promise<void>;
  
  getSession(sessionId: string): Promise<FlowSessionSnapshot | null>;
  
  listFlowRunSlots(): Promise<FlowRunSlot[]>;
  
  listRuns(sessionId: string): Promise<FlowRunInfo[]>;
  findRun(sessionId: string, requestId: string): Promise<FlowRunInfo | null>;
  




  submit(
    sessionId: string,
    message: string | null,
    requestId: string,
    options: FlowSubmitOptions,
    parts?: RuntimeContentPart[],
  ): Promise<{ runId: string }>;
  stop(sessionId: string, mode: FlowStopMode, reason: string): Promise<void>;
  deliverRunInput?(sessionId: string, runId: string, requestId: string, message: string): Promise<boolean>;
  pendingPermissions(sessionId: string): Promise<FlowPendingPermission[]>;
  pendingInteractions(sessionId: string): Promise<FlowPendingInteraction[]>;
  replyPermission(sessionId: string, permissionId: string, reply: "once" | "reject"): Promise<void>;
  replyInteraction(sessionId: string, interactionId: string, reply: FlowInteractionReply): Promise<void>;
  





  deleteSession?(sessionId: string): Promise<void>;
  readSteps(sessionId: string): Promise<FlowStep[]>;
  
  readToolCalls(sessionId: string): Promise<FlowToolCallRow[]>;
  



  readReply(sessionId: string, runId: string): Promise<string | null>;
  
  subscribe(listener: (sessionId: string) => void): () => void;
  
  observeWorkStages?(sessionId: string, runId: string, signal: AbortSignal, onStage: (stage: FlowWorkStage) => void): Promise<void>;
  



  contextRatio?(sessionId: string): Promise<number | null>;
  
  contextUsage?(sessionId: string): Promise<{ total: number; limit: number | null } | null>;
  
  readChanges?(sessionId: string): Promise<Array<{ path: string; added: number; deleted: number }>>;
  




  readWorkspace?(sessionId: string): Promise<{
    workDir: string;
    branch?: string;
    head?: string;
    dirty?: boolean;
    
    mergesInto?: string;
  } | null>;
  
  readMarker?(sessionId: string): Promise<Record<string, unknown> | null>;
  



  patchMarker?(sessionId: string, patch: Record<string, unknown>): Promise<void>;
  




  readTerminals?(sessionId: string, projectId: string): Promise<FlowTerminalSnapshot[]>;
  




  readTerminalTail?(
    sessionId: string,
    projectId: string,
    terminalSessionId: string,
    cursor?: number,
  ): Promise<FlowTerminalTail | null>;
}


export interface FlowTerminalTail {
  
  lines: string[];
  
  cursor: number;
  
  truncated: boolean;
}


export interface FlowTerminalSnapshot {
  sessionId: string;
  terminalId: string;
  title: string;
  subtitle: string;
  transport: "local-shell" | "program" | "container" | "wsl" | "ssh" | "service";
  state: string;
  leaseOwner: "agent" | "human" | "none";
  lastCommand?: { command: string; exitCode: number | null; durationMs: number };
  pendingKind?: "credential" | "prompt" | null;
}






export const FLOW_USER_STOP_REASON = "User requested session stop.";


export class FlowRuntimeError extends Error {
  constructor(message: string, readonly code: string, readonly definite: boolean) {
    super(message);
    this.name = "FlowRuntimeError";
  }
}

const BUSY_CODES = new Set(["SESSION_BUSY", "FORK_PREPARING", "RECOVERY_REQUIRED"]);
const DEFINITE_CODES = new Set([
  "VALIDATION_ERROR",
  "REQUEST_CONFLICT",
  "EMBEDDED_HOST_REQUIRED",
  "NOT_FOUND",
  "PERMISSION_ERROR",
  "LLM_PROVIDER_NOT_CONFIGURED",
  "GIT_WORKSPACE_ERROR",
  "WORKSPACE_UNAVAILABLE",
]);

export type FlowFailureKind = "busy" | "definite" | "unknown";



function flowChannelOf(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object") return null;
  const flow = (metadata as { flow?: unknown }).flow;
  if (!flow || typeof flow !== "object") return null;
  const channelId = (flow as { channelId?: unknown }).channelId;
  return typeof channelId === "string" && channelId !== "" ? channelId : null;
}


export function flowRoleOf(metadata: unknown): string | undefined {
  const flow = (metadata as { flow?: { role?: unknown } } | null)?.flow;
  return typeof flow?.role === "string" ? flow.role : undefined;
}

export function classifyRuntimeError(error: unknown): FlowFailureKind {
  if (error instanceof FlowRuntimeError) return BUSY_CODES.has(error.code) ? "busy" : error.definite ? "definite" : "unknown";
  const e = error as { code?: unknown; status?: unknown } | null;
  const code = typeof e?.code === "string" ? e.code : "";
  if (BUSY_CODES.has(code)) return "busy";
  if (DEFINITE_CODES.has(code)) return "definite";
  const status = typeof e?.status === "number" ? e.status : 0;
  if (status >= 400 && status < 500 && status !== 408 && status !== 409 && status !== 429) return "definite";
  return "unknown";
}

export const describeError = (error: unknown): string => (error instanceof Error ? error.message : String(error));



export const flowRequestId = (batchId: string): string => `flow:${batchId}`;


function attachmentPartType(mediaType: string): "image" | "audio" | "video" | "file" {
  const type = mediaType.toLowerCase();
  if (type.startsWith("image/") && type !== "image/svg+xml") return "image";
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("video/")) return "video";
  return "file";
}






export function flowAttachmentParts(attachments: readonly FlowMessageAttachment[]): RuntimeContentPart[] {
  return attachments
    .slice(0, FLOW_MESSAGE_MAX_ATTACHMENTS)
    .map((attachment) => ({ type: attachmentPartType(attachment.mediaType), assetId: attachment.assetId }));
}


export interface FlowTurnInput {
  message?: string;
  messageSource?: "user";
  contentParts?: RuntimeContentPart[];
}








export function flowTurnInput(
  message: string | null,
  options: FlowSubmitOptions,
  parts?: RuntimeContentPart[],
): FlowTurnInput {
  if (message === null) return {};
  return {
    message,
    ...(options.origin === "user" ? { messageSource: "user" as const } : {}),
    ...(parts?.length
      ? { contentParts: message ? [{ type: "text" as const, text: message }, ...parts] : parts }
      : {}),
  };
}


const REPLY_TAIL_MESSAGES = 24;
const WORK_STAGE_POLL_MS = 500;

interface ReplyMessage {
  runId?: string | null;
  role?: string;
  content?: unknown;
  metadata?: unknown;
  createdAt?: string;
}








function lastCompleteAssistantReply(messages: readonly ReplyMessage[], runId: string): string | null {
  const complete = messages
    .filter((message) => message.runId === runId && message.role === "assistant" && !(message.metadata as { partial?: boolean } | null)?.partial)
    .sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
  const content = complete.at(-1)?.content;
  return typeof content === "string" && content.trim() ? content : null;
}

export type FlowDeliveryOutcome =
  | { kind: "accepted"; runId: string; reused: boolean }
  | { kind: "busy" }
  | { kind: "rejected"; reason: string }
  | { kind: "unknown"; reason: string };







const DEAD_RUN_STATUSES = new Set(["failed", "interrupted", "cancelled", "canceled"]);

const DEAD_RUN_LABELS: Record<string, string> = { failed: "失败", interrupted: "中断", cancelled: "取消", canceled: "取消" };


function reuseOutcome(run: FlowRunInfo): FlowDeliveryOutcome {
  if (!DEAD_RUN_STATUSES.has(run.status)) return { kind: "accepted", runId: run.runId, reused: true };
  const label = DEAD_RUN_LABELS[run.status] ?? run.status;
  const stop = run.stopReason?.trim();
  return {
    kind: "rejected",
    reason: `上一次运行（${run.runId}）已${label}${stop ? `：${stop}` : ""}，这一批没有投递成功`,
  };
}

export class FlowDeliveryAdapter {
  constructor(private readonly runtime: FlowRuntimePort) {}

  async activeFlowRun(sessionId: string): Promise<string | undefined> {
    if (!this.runtime.deliverRunInput) return undefined;
    const session = await this.runtime.getSession(sessionId);
    if (session?.status !== "running" || !session.activeRunId) return undefined;
    const [run] = await this.runtime.listRuns(sessionId);
    return run?.runId === session.activeRunId && run.requestId?.startsWith("flow:") ? run.runId : undefined;
  }

  deliverCorrection(sessionId: string, runId: string, requestId: string, text: string): Promise<boolean> {
    return this.runtime.deliverRunInput?.(sessionId, runId, requestId, text) ?? Promise.resolve(false);
  }

  
  async lookup(sessionId: string, requestId: string): Promise<FlowRunInfo | null> {
    return this.runtime.findRun(sessionId, requestId);
  }

  





  async deliver(
    sessionId: string,
    requestId: string,
    message: string | null,
    options: FlowSubmitOptions,
    parts?: RuntimeContentPart[],
  ): Promise<FlowDeliveryOutcome> {
    try {
      const existing = await this.runtime.findRun(sessionId, requestId);
      if (existing) return reuseOutcome(existing);
    } catch (error) {
      return { kind: "unknown", reason: describeError(error) };
    }
    try {
      const { runId } = await this.runtime.submit(sessionId, message, requestId, options, parts);
      return { kind: "accepted", runId, reused: false };
    } catch (error) {
      const kind = classifyRuntimeError(error);
      if (kind === "busy") return { kind: "busy" };
      if (kind === "definite") return { kind: "rejected", reason: describeError(error) };
      
      try {
        const late = await this.runtime.findRun(sessionId, requestId);
        if (late) return reuseOutcome(late);
      } catch {
      }
      return { kind: "unknown", reason: describeError(error) };
    }
  }
}



const OCCUPYING = new Set(["queued", "running", "stopping"]);





function swarmRuns(metadata: Record<string, unknown> | null | undefined) {
  const flow = metadata?.flow as { assembly?: { swarm?: unknown } } | undefined;
  if (flow?.assembly?.swarm !== true) return undefined;
  return workspaceFromMetadata("", metadata as SuperMetadataView, "").runs.filter((run) => run.nodes.length > 0);
}

export function flowSwarmState(metadata: Record<string, unknown> | null | undefined): FlowSessionSnapshot["swarm"] {
  const runs = swarmRuns(metadata);
  if (!runs) return undefined;
  if (runs.some((run) => isSuperRunOpen(run.phase))) return "running";
  const latest = runs.at(-1);
  if (latest?.phase === "done" && latest.nodes.filter((node) => node.id !== latest.verifyNodeId && !isSuperControllerNode(node)).length >= 2)
    return "done";
  return "incomplete";
}

export function createAgentRuntimeFlowPort(options: {
  stopSwarmRun?: (sessionId: string, runId: string) => Promise<void>;
} = {}): FlowRuntimePort {
  const load = async () => {
    const [
      { createRootSession },
      { runCoordinator },
      { runtimeSessionControl },
      { runtimeHistory },
      { normalizeAgentSessionStatus },
      { replyAndContinueInteraction },
      { runtimeBus },
      { invalidateSessionEnvironment },
      { agentRuntimeStore },
      { retireExpiredPermission },
      { assertSessionEngineTurn },
      { answerEnginePermission, answerEngineInteraction },
    ] = await Promise.all([
      import("../agent-runtime/root-session-service.js"),
      import("../agent-runtime/run-coordinator.js"),
      import("../agent-runtime/sidecar/runtime-session-control.js"),
      import("../agent-runtime/sidecar/runtime-history.js"),
      import("../agent-runtime/session-projection.js"),
      import("../agent-runtime/interaction-reply.js"),
      import("../agent-runtime/runtime-bus.js"),
      import("../agent-runtime/session-environment.js"),
      import("../agent-runtime/session-store.js"),
      import("../agent-runtime/permission-timeout-sweeper.js"),
      import("../agent-runtime/session-engine-route.js"),
      import("../agent-runtime/session-engine-answers.js"),
    ]);
    return {
      createRootSession, runCoordinator, runtimeSessionControl, runtimeHistory, normalizeAgentSessionStatus,
      replyAndContinueInteraction, runtimeBus, invalidateSessionEnvironment, agentRuntimeStore,
      retireExpiredPermission, assertSessionEngineTurn,
      answerEnginePermission, answerEngineInteraction,
    };
  };
  let modules: ReturnType<typeof load> | undefined;
  const rt = () => (modules ??= load());

  const missing = (error: unknown): boolean => {
    const code = (error as { code?: unknown } | null)?.code;
    return code === "PROJECTION_MISSING" || code === "NOT_FOUND";
  };

  const runs = async (sessionId: string): Promise<FlowRunInfo[]> => {
    const { runtimeHistory } = await rt();
    const items = (await runtimeHistory.listRunHistory(sessionId)) as Array<{
      id: string; status: string; stopReason?: string | null; createdAt?: string;
      metadata?: { runtime?: { requestId?: string } };
    }>;
    return [...items]
      .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))
      .map((run) => ({ runId: run.id, requestId: run.metadata?.runtime?.requestId, status: run.status, stopReason: run.stopReason ?? null }));
  };

  const getSession = async (sessionId: string): Promise<FlowSessionSnapshot | null> => {
    const { runtimeSessionControl, normalizeAgentSessionStatus, runCoordinator } = await rt();
    let session;
    try {
      session = await runtimeSessionControl.sessionSummaryAuthoritative(sessionId);
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    }
    let status: FlowSessionState = normalizeAgentSessionStatus(session.status);
    if ((status === "running" || status === "queued") && !session.activeRunId && !runCoordinator.isActive(sessionId)) status = "idle";
    const swarm = flowSwarmState(session.sessionMetadata);
    return { id: session.id, projectId: session.projectId, status, activeRunId: session.activeRunId, blockedReason: session.blockedReason, resultSummary: session.resultSummary, ...(swarm ? { swarm } : {}) };
  };

  return {
    async createSession(input) {
      if (await getSession(input.sessionId)) return;
      const { createRootSession } = await rt();
      const config = input.config ?? {};
      
      const mode = input.mode ?? config.mode;
      try {
        await createRootSession(
          {
            projectId: input.projectId,
            profileId: input.profileId,
            prompt: input.prompt,
            sessionMetadata: input.metadata,
            permissionTier: config.permissionTier ?? FLOW_DEFAULT_PERMISSION_TIER,
            
            ...(config.model ? { model: config.model } : {}),
            ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort as never } : {}),
            ...(config.skillIds?.length ? { skillIds: config.skillIds } : {}),
            ...(config.mcpServerIds?.length ? { mcpServerIds: config.mcpServerIds } : {}),
            ...(mode ? { mode } : {}),
            ...(input.workDir ? { workDir: input.workDir } : {}),
          },
          { id: input.sessionId },
        );
      } catch (error) {
        const kind = classifyRuntimeError(error);
        const code = String((error as { code?: unknown }).code ?? "CREATE_FAILED");
        if (kind === "definite" || (error as { status?: unknown }).status === 422)
          throw new FlowRuntimeError(describeError(error), code, true);
        throw error;
      }
      
      await rt().then(({ runtimeSessionControl }) => runtimeSessionControl.uiSnapshotAuthoritative(input.sessionId)).catch(() => undefined);
    },
    getSession,
    async listFlowRunSlots() {
      const { runtimeSessionControl, runCoordinator, normalizeAgentSessionStatus } = await rt();
      const badges = await runtimeSessionControl.listSessionBadges();
      const flow = badges.filter((s) => !s.parentSessionId && s.sessionMetadata && typeof s.sessionMetadata === "object" && "flow" in s.sessionMetadata && flowRoleOf(s.sessionMetadata) !== "member");
      return Promise.all(
        flow.map(async (s): Promise<FlowRunSlot> => {
          const status = normalizeAgentSessionStatus(s.status);
          
          const state = OCCUPYING.has(status)
            ? (await getSession(s.id))?.status ?? null
            : runCoordinator.isActive(s.id)
              ? "running"
              : status;
          return { channelId: flowChannelOf(s.sessionMetadata), state };
        }),
      );
    },
    async readReply(sessionId, runId) {
      const { agentRuntimeStore, runtimeHistory } = await rt();
      const authoritative = await runtimeHistory
        .listRecentMessages(sessionId, REPLY_TAIL_MESSAGES)
        .catch(() => []);
      return (
        lastCompleteAssistantReply(authoritative, runId) ??
        lastCompleteAssistantReply(agentRuntimeStore.listMessages(sessionId), runId)
      );
    },
    listRuns: runs,
    async deliverRunInput(sessionId, runId, requestId, message) {
      const { runtimeSessionControl } = await rt();
      if (runtimeSessionControl.streamMode() !== "authoritative") return false;
      return runtimeSessionControl.deliverRunInput({ sessionId, runId, requestId, message, wakeOnFinish: true });
    },
    async findRun(sessionId, requestId) {
      return (await runs(sessionId)).find((run) => run.requestId === requestId) ?? null;
    },
    async submit(sessionId, message, requestId, options, parts) {
      const { runCoordinator, assertSessionEngineTurn, agentRuntimeStore } = await rt();
      const turn = flowTurnInput(message, options, parts);
      
      await agentRuntimeStore.hydrateSessionSummary(sessionId, true).catch(() => undefined);
      
      const metadata = agentRuntimeStore.getSession(sessionId).sessionMetadata;
      const role = flowRoleOf(metadata);
      const overrides = (role === "member" || role === "executor") && metadata?.permissionOverrides;
      const input = overrides && typeof overrides === "object" && Object.keys(overrides).length
        ? { ...turn, permissionOverrides: {} }
        : turn;
      
      await assertSessionEngineTurn(sessionId, input, { mode: options.mode });
      const accepted = await runCoordinator.submitAsync(sessionId, input, requestId, options.mode, {
        origin: options.origin,
      });
      return { runId: accepted.run.id };
    },
    async stop(sessionId, mode, reason) {
      
      const { runCoordinator, runtimeSessionControl, agentRuntimeStore, invalidateSessionEnvironment } = await rt();
      const shutdown = async () => {
        const stopSwarmRun = options.stopSwarmRun;
        if (stopSwarmRun) {
          const summary = await runtimeSessionControl.sessionSummaryAuthoritative(sessionId).catch((error: unknown) => {
            if (!missing(error)) throw error;
            return null;
          });
          for (const run of swarmRuns(summary?.sessionMetadata) ?? []) {
            if (isSuperRunOpen(run.phase)) await stopSwarmRun(sessionId, run.id);
          }
        }
        const tree = agentRuntimeStore.listSessionTree(sessionId);
        await Promise.all(
          tree.map((session) =>
            runtimeSessionControl.stopSessionAuthoritative(session.id, session.id === sessionId ? mode : "interrupted", reason),
          ),
        );
        for (const session of tree) invalidateSessionEnvironment(session.id);
      };
      try {
        await runCoordinator.interrupt(sessionId, reason, shutdown);
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        if (code !== "DELETE_TIMEOUT" && code !== "STOP_UNCONFIRMED") throw error;
        await shutdown().catch(() => undefined);
      }
    },
    async deleteSession(sessionId) {
      
      
      
      const { deleteSessionPermanently } = await import("../agent-runtime/session-lifecycle-service.js");
      try {
        await deleteSessionPermanently(sessionId);
      } catch (error) {
        
        if (missing(error)) return;
        throw error;
      }
    },
    async pendingPermissions(sessionId) {
      const { runtimeSessionControl, runtimeHistory } = await rt();
      const [items, session] = await Promise.all([
        runtimeHistory.listHistoryObjects(sessionId, "list_permissions") as Promise<Array<{
          id: string; runId?: string | null; reason?: string; resolvedAt?: string | null; userReply?: string | null; action?: string;
          patterns?: string[]; metadata?: Record<string, unknown>;
        }>>,
        runtimeSessionControl.sessionSummaryAuthoritative(sessionId),
      ]);
      
      return items
        .filter((p) => !p.resolvedAt && !p.userReply && p.action === "ask")
        .filter((p) => !p.runId || p.runId === session.activeRunId)
        .map((p) => ({
          id: p.id,
          reason: p.reason ?? "",
          ...(typeof p.metadata?.command === "string" ? { command: p.metadata.command } : p.patterns?.length ? { command: p.patterns.join(" ") } : {}),
        }));
    },
    async pendingInteractions(sessionId) {
      const { runtimeHistory } = await rt();
      const items = (await runtimeHistory.listHistoryObjects(sessionId, "list_interactions")) as Array<{
        id: string; kind: "clarification" | "plan_approval"; revision: number; status: string;
        request: { title: string; questions?: FlowInteractionQuestion[]; plan?: { steps?: Array<{ title: string }> } };
      }>;
      return items
        .filter((i) => i.status === "pending")
        .map((i) => ({
          id: i.id,
          kind: i.kind,
          revision: i.revision,
          title: i.request.title,
          ...(i.request.questions ? { questions: i.request.questions } : {}),
          ...(i.request.plan?.steps ? { planSteps: i.request.plan.steps.map((s) => s.title) } : {}),
        }));
    },
    async replyPermission(sessionId, permissionId, reply) {
      
      const { runtimeSessionControl, runtimeHistory, runCoordinator, retireExpiredPermission, answerEnginePermission } = await rt();
      
      if (await answerEnginePermission({ sessionId, permissionId, reply })) return;
      const [items, session] = await Promise.all([
        runtimeHistory.listHistoryObjects(sessionId, "list_permissions") as Promise<Array<{ id: string; runId?: string | null; resolvedAt?: string | null }>>,
        runtimeSessionControl.sessionSummaryAuthoritative(sessionId),
      ]);
      const previous = items.find((p) => p.id === permissionId);
      if (previous?.resolvedAt) return;
      if (previous?.runId && previous.runId !== session.activeRunId) {
        
        await retireExpiredPermission(sessionId, permissionId);
        throw new FlowRuntimeError("This approval belongs to an execution that already ended.", "PERMISSION_EXPIRED", true);
      }
      const next = (await runtimeSessionControl.controlCommand({
        sessionId,
        requestId: `permission-reply:${permissionId}:${reply}`,
        operation: "permission_reply",
        payload: { id: permissionId, reply },
      })) as { entity?: { resumeToken?: string | null } };
      if (next.entity?.resumeToken) runCoordinator.resume(sessionId);
    },
    async replyInteraction(sessionId, interactionId, reply) {
      const { replyAndContinueInteraction, answerEngineInteraction } = await rt();
      
      if (await answerEngineInteraction({ sessionId, interactionId, reply })) return;
      await replyAndContinueInteraction(sessionId, interactionId, reply);
    },
    async readSteps(sessionId) {
      const { runtimeHistory } = await rt();
      const events = (await runtimeHistory.listHistoryObjects(sessionId, "list_events")) as Array<{
        type?: string; payload?: { tasks?: Array<{ subject: string; status: string }> };
      }>;
      const latest = [...events].reverse().find((e) => e.type === "task_state_updated");
      const tasks = Array.isArray(latest?.payload?.tasks) ? latest.payload.tasks : [];
      return tasks
        .filter((t) => t.status !== "deleted")
        .map((t) => ({ text: t.subject, state: t.status === "completed" ? "done" : t.status === "in_progress" ? "now" : "todo" }));
    },
    async readToolCalls(sessionId) {
      const { agentRuntimeStore, runtimeHistory } = await rt();
      const authoritative = (await runtimeHistory
        .listHistoryObjects(sessionId, "list_tool_calls")
        .catch(() => [])) as ToolCallRecord[];
      const merged = new Map<string, ToolCallRecord>();
      for (const call of agentRuntimeStore.listToolCalls(sessionId)) merged.set(call.id, call);
      for (const call of authoritative) merged.set(call.id, call);
      return [...merged.values()].map((call) => ({
        id: call.id,
        toolId: call.toolId,
        category: call.category,
        mutability: call.mutability,
        status: call.status,
        startedAt: call.startedAt,
        inputSummary: call.inputSummary,
        inputRef: call.inputRef,
      }));
    },
    async observeWorkStages(sessionId, runId, signal, onStage) {
      const { runtimeJournal } = await import("../agent-runtime/runtime-journal.js");
      let lastSeq = 0;
      let lastTextSeq = 0;
      await runtimeJournal.observeSessionTail(sessionId, runId, signal, (snapshot) => {
        for (const event of snapshot.events) {
          if (event.seq <= lastSeq) continue;
          lastSeq = event.seq;
          if (event.kind === "thought_delta") onStage("analyzing");
          else if (event.kind === "message_delta" && event.seq > lastTextSeq) {
            lastTextSeq = event.seq;
            onStage("replying");
          }
          else if (event.kind === "tool_call") {
            const call = (event.payload as { toolCall?: ToolCallRecord } | null)?.toolCall;
            if (typeof call?.toolId !== "string") continue;
            const stage = workStageForTool(call);
            if (stage) onStage(stage);
          }
        }
        if (snapshot.text?.delta && snapshot.text.to > Math.max(lastSeq, lastTextSeq)) {
          lastTextSeq = snapshot.text.to;
          onStage("replying");
        }
      }, { minPollMs: WORK_STAGE_POLL_MS });
    },
    async contextRatio(sessionId) {
      const usage = await this.contextUsage!(sessionId);
      return usage && usage.limit ? Math.min(1, usage.total / usage.limit) : null;
    },
    async contextUsage(sessionId) {
      const { agentRuntimeStore } = await rt();
      const { readContextUsage } = await import("../agent-runtime/analytics-projection.js");
      const usage = readContextUsage(agentRuntimeStore.tryGetSession(sessionId)?.sessionMetadata?.contextUsage);
      return usage ? { total: usage.total, limit: usage.limit } : null;
    },
    async readMarker(sessionId) {
      const { agentRuntimeStore } = await rt();
      const flow = (agentRuntimeStore.tryGetSession(sessionId)?.sessionMetadata as { flow?: unknown } | null)?.flow;
      return flow && typeof flow === "object" ? (flow as Record<string, unknown>) : null;
    },
    async patchMarker(sessionId, patch) {
      const { agentRuntimeStore } = await rt();
      const session = agentRuntimeStore.tryGetSession(sessionId);
      const flow = session?.sessionMetadata?.flow;
      if (!session || !flow || typeof flow !== "object" || Array.isArray(flow)) return;
      agentRuntimeStore.updateSessionMetadata(sessionId, { flow: { ...(flow as Record<string, unknown>), ...patch } });
    },
    async readWorkspace(sessionId) {
      const { resolveSessionWorkDir } = await import("../agent-runtime/tools/workspace.js");
      const { readGitWorkspaceIdentity } = await import("../git-workspaces.js");
      const { agentRuntimeStore } = await rt();
      const session = agentRuntimeStore.tryGetSession(sessionId);
      if (!session) return null;
      const workDir = resolveSessionWorkDir(sessionId, session.projectId);
      
      const identity = await readGitWorkspaceIdentity(workDir).catch(() => null);
      if (!identity) return { workDir };
      
      const target = identity.worktree ? await projectCheckoutBranch(session.projectId).catch(() => undefined) : undefined;
      return {
        workDir,
        ...(identity.branch ? { branch: identity.branch } : {}),
        ...(identity.head ? { head: identity.head } : {}),
        dirty: identity.dirty,
        ...(target && target !== identity.branch ? { mergesInto: target } : {}),
      };
    },
    async readChanges(sessionId) {
      const workspace = await this.readWorkspace!(sessionId);
      if (!workspace) return [];
      const { captureFileChanges } = await import("../agent-runtime/file-change-capture.js");
      const captured = await captureFileChanges(workspace.workDir);
      return captured.fileChanges.map((c) => ({ path: c.path, added: c.additions ?? 0, deleted: c.deletions ?? 0 }));
    },
    subscribe(listener) {
      let off: (() => void) | undefined;
      let closed = false;
      void rt().then(({ runtimeBus }) => {
        if (closed) return;
        off = runtimeBus.subscribe((event) => {
          if (event.type === "session_changed" || event.type === "session_step_completed" || event.type === "session_created" || event.type === "session_deleted")
            listener(event.sessionId);
        });
      });
      return () => {
        closed = true;
        off?.();
      };
    },
  };
}


async function projectCheckoutBranch(projectId: string): Promise<string | undefined> {
  const [{ readWorkspaceProject, projectWorkspaceRoots, workspaceRootHostPath }, { readGitWorkspaceIdentity }] =
    await Promise.all([import("../project-workspace.js"), import("../git-workspaces.js")]);
  const project = readWorkspaceProject(projectId);
  const root = project ? projectWorkspaceRoots(project).find((item) => item.status === "available") : undefined;
  if (!root) return undefined;
  return (await readGitWorkspaceIdentity(workspaceRootHostPath(root)))?.branch;
}






export function createAgentRuntimeFlowMergePort(): FlowMergePort {
  return {
    async mergeSessionChanges(input) {
      const [{ resolveSessionWorkDir }, { agentRuntimeStore }, workspace, git] = await Promise.all([
        import("../agent-runtime/tools/workspace.js"),
        import("../agent-runtime/session-store.js"),
        import("../project-workspace.js"),
        import("../git-workspaces.js"),
      ]);
      const session = agentRuntimeStore.tryGetSession(input.sessionId);
      if (!session)
        throw new FlowMergeRefusal("The thread's session is gone; nothing was merged.", "UNAVAILABLE");
      const project = workspace.readWorkspaceProject(input.projectId);
      const root = project
        ? workspace.projectWorkspaceRoots(project).find((item) => item.status === "available")
        : undefined;
      if (!root)
        throw new FlowMergeRefusal("The thread's workspace is unavailable; nothing was merged.", "UNAVAILABLE");
      try {
        return await git.mergeSessionChangesInto({
          workDir: resolveSessionWorkDir(input.sessionId, session.projectId),
          target: workspace.workspaceRootHostPath(root),
          paths: [...input.paths],
          message: `flow: merge the changes of ${input.sessionId.slice(0, 8)}`,
        });
      } catch (error) {
        if (!(error instanceof git.GitWorkspaceError)) throw error;
        throw new FlowMergeRefusal(
          error.message,
          error.status === 404 || error.status === 503 ? "UNAVAILABLE" : "VALIDATION",
        );
      }
    },
  };
}
