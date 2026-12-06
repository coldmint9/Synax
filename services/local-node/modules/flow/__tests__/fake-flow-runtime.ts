




import type { FlowStep } from "../../../../../packages/contracts/flow.js";
import type { RuntimeContentPart } from "../../agent-runtime/content-parts.js";
import type { FlowToolCallRow } from "../activity-policy.js";
import type { FlowRunSlot } from "../run-gate-policy.js";
import {
  FlowRuntimeError,
  flowSwarmState,
  type FlowCreateSessionInput,
  type FlowInteractionReply,
  type FlowPendingInteraction,
  type FlowPendingPermission,
  type FlowRunInfo,
  type FlowRuntimePort,
  type FlowSessionSnapshot,
  type FlowStopMode,
  type FlowSubmitOptions,
} from "../delivery-adapter.js";
import type { FlowSessionState } from "../thread-status-policy.js";

export interface FakeRun extends FlowRunInfo {
  message: string | null;
  origin: string;
  mode: string;
  parts?: RuntimeContentPart[];
}

export interface FakeSession {
  id: string;
  input: FlowCreateSessionInput;
  status: FlowSessionState;
  runs: FakeRun[];
  permissions: FlowPendingPermission[];
  interactions: FlowPendingInteraction[];
  steps: FlowStep[];
  toolCalls?: FlowToolCallRow[];
  resultSummary: string | null;
  blockedReason: string | null;
  stops: Array<{ mode: FlowStopMode; reason: string }>;
}

export class FakeFlowRuntime implements FlowRuntimePort {
  readonly sessions = new Map<string, FakeSession>();
  readonly submits: Array<{
    sessionId: string;
    requestId: string;
    message: string | null;
    options: FlowSubmitOptions;
    parts?: RuntimeContentPart[];
  }> = [];
  deliverRunInput?: FlowRuntimePort["deliverRunInput"];
  readonly permissionReplies: Array<{ sessionId: string; id: string; reply: string }> = [];
  readonly interactionReplies: Array<{ sessionId: string; id: string; reply: FlowInteractionReply }> = [];
  private listeners = new Set<(sessionId: string) => void>();
  private runSeq = 0;

  
  beforeSubmit?: (sessionId: string, requestId: string) => void;
  
  afterAdmit?: (sessionId: string, requestId: string) => void;
  createError?: Error;
  
  stopError?: Error;
  
  deliverEvents = true;
  
  readonly expiredPermissions = new Set<string>();

  async createSession(input: FlowCreateSessionInput): Promise<void> {
    if (this.createError) throw this.createError;
    if (this.sessions.has(input.sessionId)) return;
    this.sessions.set(input.sessionId, {
      id: input.sessionId, input, status: "idle", runs: [], permissions: [], interactions: [], steps: [],
      resultSummary: null, blockedReason: null, stops: [],
    });
    this.emit(input.sessionId);
  }

  async getSession(sessionId: string): Promise<FlowSessionSnapshot | null> {
    const s = this.sessions.get(sessionId);
    return s ? { id: s.id, projectId: s.input.projectId, status: s.status, activeRunId: s.status === "running" ? s.runs.at(-1)?.runId : null, blockedReason: s.blockedReason, resultSummary: s.resultSummary, swarm: flowSwarmState(s.input.metadata) } : null;
  }

  async listFlowRunSlots(): Promise<FlowRunSlot[]> {
    return [...this.sessions.values()]
      .filter((s) => "flow" in s.input.metadata)
      
      .filter((s) => (s.input.metadata as { flow?: { role?: string } }).flow?.role !== "member")
      .map((s) => {
        const flow = (s.input.metadata as { flow?: { channelId?: string } }).flow;
        return { channelId: flow?.channelId ?? null, state: s.status };
      });
  }

  async listRuns(sessionId: string): Promise<FlowRunInfo[]> {
    return [...(this.sessions.get(sessionId)?.runs ?? [])].reverse().map(({ runId, requestId, status, stopReason }) => ({ runId, requestId, status, stopReason }));
  }

  async findRun(sessionId: string, requestId: string): Promise<FlowRunInfo | null> {
    return (await this.listRuns(sessionId)).find((r) => r.requestId === requestId) ?? null;
  }

  async submit(
    sessionId: string,
    message: string | null,
    requestId: string,
    options: FlowSubmitOptions,
    parts?: RuntimeContentPart[],
  ): Promise<{ runId: string }> {
    const s = this.sessions.get(sessionId);
    if (!s) throw new FlowRuntimeError("missing", "NOT_FOUND", true);
    this.beforeSubmit?.(sessionId, requestId);
    const previous = s.runs.find((r) => r.requestId === requestId);
    if (previous) return { runId: previous.runId };
    if (["queued", "running", "stopping", "waiting_permission", "waiting_input"].includes(s.status ?? ""))
      throw new FlowRuntimeError("busy", "SESSION_BUSY", false);
    const run: FakeRun = {
      runId: `run_${++this.runSeq}`,
      requestId,
      status: "running",
      message,
      origin: options.origin,
      mode: options.mode,
      ...(parts?.length ? { parts } : {}),
    };
    s.runs.push(run);
    s.status = "running";
    this.submits.push({ sessionId, requestId, message, options, ...(parts?.length ? { parts } : {}) });
    this.afterAdmit?.(sessionId, requestId);
    this.emit(sessionId);
    return { runId: run.runId };
  }

  async stop(sessionId: string, mode: FlowStopMode, reason: string): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    if (this.stopError) throw this.stopError;
    s.stops.push({ mode, reason });
    const run = s.runs[s.runs.length - 1];
    if (run && run.status === "running") Object.assign(run, { status: "interrupted", stopReason: reason });
    s.status = mode;
    this.emit(sessionId);
  }

  async pendingPermissions(sessionId: string): Promise<FlowPendingPermission[]> {
    return [...(this.sessions.get(sessionId)?.permissions ?? [])];
  }

  async pendingInteractions(sessionId: string): Promise<FlowPendingInteraction[]> {
    return [...(this.sessions.get(sessionId)?.interactions ?? [])];
  }

  async replyPermission(sessionId: string, id: string, reply: "once" | "reject"): Promise<void> {
    const s = this.sessions.get(sessionId)!;
    if (this.expiredPermissions.has(id)) {
      s.permissions = s.permissions.filter((p) => p.id !== id);
      throw new FlowRuntimeError("expired", "PERMISSION_EXPIRED", true);
    }
    if (!s.permissions.some((p) => p.id === id)) return;
    this.permissionReplies.push({ sessionId, id, reply });
    s.permissions = s.permissions.filter((p) => p.id !== id);
    s.status = reply === "once" ? "running" : "failed";
    this.emit(sessionId);
  }

  async replyInteraction(sessionId: string, id: string, reply: FlowInteractionReply): Promise<void> {
    const s = this.sessions.get(sessionId)!;
    if (!s.interactions.some((i) => i.id === id)) return;
    this.interactionReplies.push({ sessionId, id, reply });
    s.interactions = s.interactions.filter((i) => i.id !== id);
    s.status = "running";
    this.emit(sessionId);
  }

  
  readonly replies = new Map<string, string>();
  async readReply(sessionId: string): Promise<string | null> {
    return this.replies.get(sessionId) ?? null;
  }

  async readSteps(sessionId: string): Promise<FlowStep[]> {
    return [...(this.sessions.get(sessionId)?.steps ?? [])];
  }

  async readToolCalls(sessionId: string): Promise<FlowToolCallRow[]> {
    return [...(this.sessions.get(sessionId)?.toolCalls ?? [])];
  }

  subscribe(listener: (sessionId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  
  readonly changes = new Map<string, Array<{ path: string; added: number; deleted: number }>>();
  readonly contextRatios = new Map<string, number>();
  readonly contextUsages = new Map<string, { total: number; limit: number | null }>();
  async readMarker(sessionId: string): Promise<Record<string, unknown> | null> {
    const flow = (this.sessions.get(sessionId)?.input.metadata as { flow?: Record<string, unknown> } | undefined)?.flow;
    return flow ?? null;
  }
  async patchMarker(sessionId: string, patch: Record<string, unknown>): Promise<void> {
    const session = this.sessions.get(sessionId);
    const metadata = session?.input.metadata as { flow?: Record<string, unknown> } | undefined;
    if (!session || !metadata?.flow || typeof metadata.flow !== "object") return;
    session.input.metadata = { ...metadata, flow: { ...metadata.flow, ...patch } };
  }
  async readChanges(sessionId: string): Promise<Array<{ path: string; added: number; deleted: number }>> {
    return [...(this.changes.get(sessionId) ?? [])];
  }
  async contextRatio(sessionId: string): Promise<number | null> {
    return this.contextRatios.get(sessionId) ?? null;
  }
  async contextUsage(sessionId: string): Promise<{ total: number; limit: number | null } | null> {
    return this.contextUsages.get(sessionId) ?? null;
  }
  async readWorkspace(sessionId: string): Promise<{ workDir: string; branch?: string } | null> {
    const s = this.sessions.get(sessionId);
    return s ? { workDir: s.input.workDir ?? `/work/${s.input.projectId}`, branch: "flow/test" } : null;
  }

  
  userRun(sessionId: string, requestId = `work-${++this.runSeq}`): string {
    const s = this.sessions.get(sessionId)!;
    const run: FakeRun = { runId: `run_${++this.runSeq}`, requestId, status: "running", message: "user", origin: "user", mode: "turn" };
    s.runs.push(run);
    s.status = "running";
    this.emit(sessionId);
    return run.runId;
  }

  

  only(): FakeSession {
    const all = [...this.sessions.values()];
    if (all.length !== 1) throw new Error(`expected one session, got ${all.length}`);
    return all[0]!;
  }

  
  finish(sessionId: string, status: "completed" | "failed" = "completed", summary = "done"): void {
    const s = this.sessions.get(sessionId)!;
    const run = s.runs[s.runs.length - 1];
    if (run) run.status = status;
    s.status = status;
    if (status === "completed") s.resultSummary = summary;
    else s.blockedReason = summary;
    this.emit(sessionId);
  }

  set(sessionId: string, patch: Partial<FakeSession>): void {
    Object.assign(this.sessions.get(sessionId)!, patch);
    this.emit(sessionId);
  }

  emit(sessionId: string): void {
    if (!this.deliverEvents) return;
    for (const listener of this.listeners) listener(sessionId);
  }
}
