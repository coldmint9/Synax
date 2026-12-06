import type { AgentRun, AgentSession, ThinkingMode } from "./contracts.js";
import {
  agentSessionRuntime,
  type AgentSessionRuntime,
} from "./session-runtime.js";
import { agentRuntimeStore, type AgentRuntimeStore } from "./session-store.js";
import { nowIso } from "./runtime-ids.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import { outsideExecutionContext } from "../../infrastructure/runtime/execution-context.js";
import { subagentCompletionBroker, subagentBlocksParent, listOwnedSubagentSessions } from "./subagent-control-broker.js";
import { withDeadline } from "./managed-process.js";
import { readSubagentProgressFacts, type SubagentProgressFacts } from "./subagent-progress-facts.js";
import { detectToolCallTextArtifact } from "./tool-call-text.js";
import type { QueuedInput } from "./input-queue-service.js";
import {
  nextQueuedChildTurn,
  queuedTurnOrigin,
  type QueuedChildTurn,
} from "./queued-turn.js";
import { assertSessionEngineTurn } from "./session-engine-route.js";
import { isSessionEngineRun } from "./session-engine-lifecycle.js";

export const SUBAGENT_HEARTBEAT_INTERVAL_MS = 5_000;
export const SUBAGENT_LEASE_DURATION_MS = 30_000;

export const SUBAGENT_PROGRESS_TIMEOUT_MS = 10 * 60_000;





export const SUBAGENT_SHUTDOWN_TIMEOUT_MS = 30_000;

export const DEFAULT_PER_CHILD_TIMEOUT_MS = Number.POSITIVE_INFINITY;

export type SubagentLiveness = "healthy" | "stale" | "waiting" | "completed";

export interface SubagentTaskMetadata {
  state?: string;
  phase?: string;
  

  startedAt?: string;
  lastHeartbeatAt?: string;
  lastProgressAt?: string;
  leaseExpiresAt?: string;
  completedAt?: string;
  consumedAt?: string;
}

export interface PersistedSubagentResult {
  childSessionId: string;
  parentSessionId: string | null;
  status: string;
  summary: string | null;
  error: string | null;
  metadata: SubagentTaskMetadata | null;
}

export function getSubagentLiveness(
  status: string,
  metadata: SubagentTaskMetadata | null | undefined,
  now = Date.now(),
): SubagentLiveness {
  if (["completed", "failed", "cancelled", "interrupted"].includes(status))
    return "completed";
  if (metadata?.state === "waiting" || metadata?.phase === "waiting")
    return "waiting";
  
  if (["completed", "failed", "cancelled", "interrupted"].includes(metadata?.state ?? ""))
    return "completed";
  const progress = metadata?.lastProgressAt ? Date.parse(metadata.lastProgressAt) : NaN;
  if (Number.isFinite(progress) && now - progress >= SUBAGENT_PROGRESS_TIMEOUT_MS)
    return "stale";
  const lease = metadata?.leaseExpiresAt ? Date.parse(metadata.leaseExpiresAt) : NaN;
  return Number.isFinite(lease) && lease >= now ? "healthy" : "stale";
}

export const DEFAULT_MAX_CONCURRENCY = 5;

export interface SubagentSpec {
  profileId: string;
  prompt: string;
  nodeId?: string | null;
  thinkingMode?: ThinkingMode;
  
  label?: string;
}

export type SubagentBatchStatus =
  | "completed"
  | "failed"
  | "timeout"
  | "blocked"
  | "interrupted"
  | "cancelled";

export interface SubagentResult {
  spec: SubagentSpec;
  childSessionId: string | null;
  status: SubagentBatchStatus;
  summary: string | null;
  error: string | null;
  




  facts?: SubagentProgressFacts | null;
}

export interface RunBatchOptions {
  maxConcurrency?: number;
  
  perChildTimeoutMs?: number;
  abortSignal?: AbortSignal;
  

  onChildCreated?: (childSessionId: string, spec: SubagentSpec) => void;
}

export interface OrchestratorDeps {
  sessions: AgentSessionRuntime;
  store: AgentRuntimeStore;
}


const defaultDeps: OrchestratorDeps = {
  get sessions() {
    return agentSessionRuntime;
  },
  get store() {
    return agentRuntimeStore;
  },
};

export function readPersistedSubagentResult(
  childSessionId: string,
  expectedParentSessionId?: string | null,
  deps: OrchestratorDeps = defaultDeps,
): PersistedSubagentResult | null {
  const child = deps.store.tryGetSession(childSessionId);
  if (!child) return null;
  if (expectedParentSessionId !== undefined && child.parentSessionId !== expectedParentSessionId)
    return null;
  return {
    childSessionId,
    parentSessionId: child.parentSessionId ?? null,
    status: child.status,
    summary: child.resultSummary ?? null,
    error: child.blockedReason ?? null,
    metadata: (child.sessionMetadata?.subagentTask as SubagentTaskMetadata | undefined) ?? null,
  };
}

export function acknowledgePersistedSubagentResult(
  childSessionId: string,
  expectedParentSessionId?: string | null,
  deps: OrchestratorDeps = defaultDeps,
): boolean {
  const result = readPersistedSubagentResult(childSessionId, expectedParentSessionId, deps);
  if (!result || result.metadata?.consumedAt) return false;
  deps.store.updateSessionMetadata?.(childSessionId, {
    subagentTask: { ...(result.metadata ?? {}), consumedAt: nowIso() },
  });
  return true;
}




const UNRESOLVABLE_CHILD_STATUSES = new Set([
  "queued",
  "running",
  "interrupted",
]);


const TERMINAL_RUN_STATUSES = new Set([
  "completed",
  "failed",
  "blocked",
  "interrupted",
  "cancelled",
]);






function recordSubagentSettlement(
  childSessionId: string,
  state: "completed" | "waiting" | "failed" | "interrupted" | "cancelled",
  deps: Pick<OrchestratorDeps, "store">,
  lastProgressAt = Date.now(),
): void {
  let previous: Record<string, unknown> = {};
  try {
    previous =
      (deps.store.tryGetSession(childSessionId)?.sessionMetadata?.subagentTask as
        | Record<string, unknown>
        | undefined) ?? {};
  } catch {
  }
  try {
    deps.store.updateSessionMetadata?.(childSessionId, {
      subagentTask: {
        ...previous,
        state,
        phase: state,
        lastHeartbeatAt: nowIso(),
        lastProgressAt: new Date(lastProgressAt).toISOString(),
        completedAt: nowIso(),
      },
    });
  } catch (err) {
    logger.warn(
      { childSessionId, state, err },
      "[subagent-orchestrator] failed to record child settlement",
    );
  }
}











function readLastAssistantReply(
  childSessionId: string,
  deps: Pick<OrchestratorDeps, "store">,
): string | null {
  try {
    return (
      deps.store.listMessages(childSessionId).findLast(
        
        (message) => message.role === "assistant" && !message.metadata?.partial,
      )?.content ?? null
    );
  } catch {
    return null;
  }
}










interface EngineChildTerminal {
  run: AgentRun;
  
  summary: string | null;
}












function alignChildToRunOutcome(
  child: NonNullable<ReturnType<AgentRuntimeStore["tryGetSession"]>>,
  deps: Pick<OrchestratorDeps, "store">,
  observed?: EngineChildTerminal,
): boolean {
  const metadata =
    (child.sessionMetadata?.subagentTask as SubagentTaskMetadata | undefined) ?? null;
  let run: ReturnType<AgentRuntimeStore["listRuns"]>[number] | undefined;
  let reply: string | null = null;
  try {
    
    run = observed?.run ?? deps.store.listRuns(child.id)[0];
    if (!run || !TERMINAL_RUN_STATUSES.has(run.status)) return false;
    const drivingStartedAt = Date.parse(metadata?.startedAt ?? "");
    if (Number.isFinite(drivingStartedAt) && Date.parse(run.startedAt) < drivingStartedAt)
      return false;
    
    if (run.status === "completed" && !child.resultSummary)
      reply =
        readLastAssistantReply(child.id, deps) ?? observed?.summary ?? null;
  } catch {
    return false;
  }
  const completedAt = nowIso();
  const outcome = run.status === "completed"
    ? { status: "completed" as const, blockedReason: null, resultSummary: child.resultSummary ?? reply }
    : run.status === "blocked"
      
      ? { status: "completed" as const, blockedReason: run.stopReason ?? "Blocked.", resultSummary: child.resultSummary }
      : run.status === "interrupted" || run.status === "cancelled"
        
        
        ? {
            status: run.status,
            blockedReason: run.stopReason ?? (run.status === "interrupted"
              ? "Subagent run was interrupted before it finished."
              : "Subagent run was cancelled."),
            resultSummary: child.resultSummary,
          }
        : {
            status: "failed" as const,
            blockedReason: run.stopReason ?? "Subagent run failed.",
            resultSummary: child.resultSummary,
          };
  try {
    deps.store.updateSession(child.id, {
      ...outcome,
      updatedAt: completedAt,
      completedAt,
      activeRunId: null,
      pendingResumeToken: null,
    });
  } catch (err) {
    logger.warn(
      { childSessionId: child.id, err },
      "[subagent-orchestrator] failed to align child with its run outcome",
    );
    return false;
  }
  logger.info(
    { childSessionId: child.id, runId: run.id, runStatus: run.status },
    "[subagent-orchestrator] aligned child row with its run outcome",
  );
  return true;
}









function settledEngineRun(
  child: AgentSession | undefined,
  observed: EngineChildTerminal | undefined,
  deps: Pick<OrchestratorDeps, "store">,
): EngineChildTerminal | undefined {
  if (observed) return observed;
  if (!child) return undefined;
  let run: AgentRun | undefined;
  try {
    run = deps.store.listRuns(child.id)[0];
  } catch {
    return undefined;
  }
  if (!run || !isSessionEngineRun(run)) return undefined;
  if (!TERMINAL_RUN_STATUSES.has(run.status) && run.status !== "cancelled")
    return undefined;
  
  const drivingStartedAt = Date.parse(
    (child.sessionMetadata?.subagentTask as SubagentTaskMetadata | undefined)
      ?.startedAt ?? "",
  );
  if (
    Number.isFinite(drivingStartedAt) &&
    Date.parse(run.startedAt) < drivingStartedAt
  )
    return undefined;
  return { run, summary: null };
}










function resolveChildFinalState(
  childSessionId: string,
  child: AgentSession | undefined,
  observed: EngineChildTerminal | undefined,
  deps: Pick<OrchestratorDeps, "store">,
): "completed" | "waiting" | "failed" | "interrupted" | "cancelled" {
  const engine = settledEngineRun(child, observed, deps);
  if (engine) {
    switch (engine.run.status) {
      case "completed": {
        const summary =
          child?.resultSummary ??
          engine.summary ??
          readLastAssistantReply(childSessionId, deps);
        
        return detectToolCallTextArtifact(summary) ? "failed" : "completed";
      }
      case "blocked":
        
        return "completed";
      case "waiting_permission":
      case "waiting_input":
        return "waiting";
      case "interrupted":
      case "cancelled":
        
        return engine.run.status;
      default:
        return "failed";
    }
  }
  if (child?.status === "completed")
    return detectToolCallTextArtifact(child.resultSummary) ? "failed" : "completed";
  if (child?.status === "interrupted" || child?.status === "cancelled")
    return child.status;
  return ["waiting_permission", "waiting_input", "paused"].includes(
    child?.status ?? "",
  )
    ? "waiting"
    : "failed";
}







function reapUnresolvableChild(
  childSessionId: string,
  timedOut: boolean,
  timeoutMs: number,
  deps: Pick<OrchestratorDeps, "store">,
  failureReason?: string,
  observed?: EngineChildTerminal,
): void {
  let child: ReturnType<AgentRuntimeStore["tryGetSession"]> | undefined;
  try {
    child = deps.store.tryGetSession(childSessionId);
  } catch {
  }
  if (!child || !UNRESOLVABLE_CHILD_STATUSES.has(child.status)) return;
  
  if (!timedOut && failureReason === undefined && alignChildToRunOutcome(child, deps, observed))
    return;
  const fenced = Boolean(child.sessionMetadata?.runtimeControl);
  const reason = failureReason ?? (timedOut
    ? `Subagent timed out after ${timeoutMs}ms.`
    : `Subagent ended without reporting an end state (${child.status}); its work was settled as failed.`);
  const completedAt = nowIso();
  try {
    deps.store.updateSession(childSessionId, {
      status: "failed",
      updatedAt: completedAt,
      blockedReason: reason,
      ...(fenced ? {} : { activeRunId: null }),
      completedAt,
    });
  } catch (err) {
    logger.warn(
      { childSessionId, err },
      "[subagent-orchestrator] failed to finalize child",
    );
  }
  recordSubagentSettlement(childSessionId, "failed", deps);
}


export async function waitForChildSessions(
  parentSessionId: string,
  abortSignal: AbortSignal,
  shouldYield: () => boolean | Promise<boolean> = () => false,
  deps: Pick<OrchestratorDeps, "store"> = defaultDeps,
): Promise<boolean> {
  let waited = false;
  const ids = new Set([parentSessionId]);
  const result = await subagentCompletionBroker.waitForChange({
    ids,
    signal: abortSignal,
    read: async () => {
      if (await shouldYield()) return { ready: true, nextDeadline: undefined };
      const children = listOwnedSubagentSessions(parentSessionId, deps.store).filter(child =>
        subagentBlocksParent(child),
      );
      if (!children.length) return { ready: true, nextDeadline: undefined };
      waited = true;
      let nextDeadline = Number.POSITIVE_INFINITY;
      let pending = 0;
      for (const child of children) {
        ids.add(child.id);
        const metadata = child.sessionMetadata?.subagentTask as SubagentTaskMetadata | undefined;
        const liveness = getSubagentLiveness(child.status, metadata);
        if (liveness === "waiting") continue;
        if (liveness === "stale") {
          reapUnresolvableChild(child.id, false, 0, deps, "Subagent execution lease expired or progress stalled.");
          continue;
        }
        pending++;
        const lease = Date.parse(metadata?.leaseExpiresAt ?? "");
        const progress = Date.parse(metadata?.lastProgressAt ?? "");
        if (Number.isFinite(lease)) nextDeadline = Math.min(nextDeadline, lease);
        if (Number.isFinite(progress)) nextDeadline = Math.min(nextDeadline, progress + SUBAGENT_PROGRESS_TIMEOUT_MS);
      }
      return { ready: pending === 0, nextDeadline: Number.isFinite(nextDeadline) ? nextDeadline : undefined };
    },
    ready: value => value.ready,
    nextDeadline: value => value.nextDeadline,
  });
  if (result.reason === "aborted")
    throw abortSignal.reason ?? new Error("Parent aborted while waiting for subagents.");
  return waited;
}


const MAX_QUEUED_TURNS_PER_DRIVE = 20;


const queuedDrives = new Map<string, Promise<SubagentResult | null>>();











export function runChildToCompletion(
  childSessionId: string,
  spec: SubagentSpec,
  opts: {
    abortSignal?: AbortSignal;
    timeoutMs?: number;
    progressTimeoutMs?: number;
    input?: import("./contracts.js").StreamTurnRequest;
    resume?: boolean;
    
    queueItem?: QueuedInput;
    





    onLiveness?: () => void;
  } = {},
  deps: OrchestratorDeps = defaultDeps,
): Promise<SubagentResult> {
  
  return outsideExecutionContext(async () => {
    const result = await executeChildToCompletion(childSessionId, spec, opts, deps);
    if (opts.abortSignal?.aborted) return result;
    
    return (await drainQueuedChildInput(childSessionId, deps)) ?? result;
  });
}










export function drainQueuedChildInput(
  childSessionId: string,
  deps: OrchestratorDeps = defaultDeps,
): Promise<SubagentResult | null> {
  const running = queuedDrives.get(childSessionId);
  if (running) return running;
  const task = outsideExecutionContext(() =>
    takeQueuedChildTurns(childSessionId, deps),
  ).finally(() => {
    if (queuedDrives.get(childSessionId) === task) queuedDrives.delete(childSessionId);
  });
  queuedDrives.set(childSessionId, task);
  return task;
}









export async function dispatchQueuedChildInput(
  childSessionId: string,
  deps: OrchestratorDeps = defaultDeps,
): Promise<boolean> {
  let next: QueuedChildTurn | null;
  try {
    next = await nextQueuedChildTurn(childSessionId, deps.store);
  } catch (error) {
    logger.warn(
      { childSessionId, error },
      "[subagent-orchestrator] queued child input could not be read",
    );
    return false;
  }
  
  if (!next) return false;
  void drainQueuedChildInput(childSessionId, deps).catch((error) =>
    logger.warn(
      { childSessionId, error },
      "[subagent-orchestrator] supervised queued turn failed",
    ),
  );
  return true;
}


function specOfChild(child: AgentSession): SubagentSpec {
  return {
    profileId: child.profileId,
    prompt: child.prompt,
    nodeId: child.nodeId,
    thinkingMode: child.thinkingMode,
  };
}

async function takeQueuedChildTurns(
  childSessionId: string,
  deps: OrchestratorDeps,
): Promise<SubagentResult | null> {
  let result: SubagentResult | null = null;
  for (let taken = 0; taken < MAX_QUEUED_TURNS_PER_DRIVE; taken++) {
    let next: QueuedChildTurn | null;
    try {
      next = await nextQueuedChildTurn(childSessionId, deps.store);
    } catch (error) {
      logger.warn(
        { childSessionId, error },
        "[subagent-orchestrator] queued child turn could not be read",
      );
      return result;
    }
    if (!next) return result;
    const child = deps.store.tryGetSession(childSessionId);
    if (!child) return result;
    try {
      result = await executeChildToCompletion(
        childSessionId,
        specOfChild(child),
        { input: next.input, queueItem: next.item },
        deps,
      );
    } catch (error) {
      
      logger.warn(
        { childSessionId, error },
        "[subagent-orchestrator] queued child turn failed",
      );
      return result;
    }
  }
  
  logger.warn(
    { childSessionId, turns: MAX_QUEUED_TURNS_PER_DRIVE },
    "[subagent-orchestrator] queued child turns yielded; the rest stay queued",
  );
  return result;
}



async function settleWithin(work: Promise<unknown>, label: string): Promise<void> {
  try {
    await withDeadline(
      work,
      SUBAGENT_SHUTDOWN_TIMEOUT_MS,
      `Subagent shutdown did not settle within ${SUBAGENT_SHUTDOWN_TIMEOUT_MS}ms (${label}).`,
    );
  } catch (err) {
    logger.warn(
      { label, err },
      "[subagent-orchestrator] child shutdown was not confirmed; settlement continues",
    );
  }
}







async function awaitAbortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let removeAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("Subagent aborted."));
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    removeAbort = () => signal.removeEventListener("abort", onAbort);
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    removeAbort();
  }
}




async function convergeChildRow(
  childSessionId: string,
  deps: Pick<OrchestratorDeps, "store">,
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await deps.store.hydrateSession(childSessionId, true);
      lastError = undefined;
    } catch (err) {
      lastError = err;
    }
    let status: string | undefined;
    try {
      status = deps.store.tryGetSession(childSessionId)?.status;
    } catch {
    }
    if (status && !UNRESOLVABLE_CHILD_STATUSES.has(status)) return;
  }
  
  if (lastError) throw lastError;
}

async function executeChildToCompletion(
  childSessionId: string,
  spec: SubagentSpec,
  opts: NonNullable<Parameters<typeof runChildToCompletion>[2]>,
  deps: OrchestratorDeps,
): Promise<SubagentResult> {
  const existing = deps.store.tryGetSession(childSessionId);
  if (
    !existing ||
    existing.sessionMetadata?.runtimeControl ||
    existing.sessionMetadata?.manualStop
  ) {
    
    if (existing?.sessionMetadata?.runtimeControl)
      reapUnresolvableChild(
        childSessionId,
        false,
        0,
        deps,
        existing.blockedReason ?? "Subagent was already stopping when supervision began.",
      );
    return mapChildToResult(childSessionId, spec, false, deps);
  }
  const controller = new AbortController();
  const startedAt = nowIso();
  let lastProgressAt = Date.now();
  let timedOut = false;
  let failureReason: string | undefined;
  const progressTimeoutMs = opts.progressTimeoutMs ?? SUBAGENT_PROGRESS_TIMEOUT_MS;
  let lastPublishedProgress = 0;
  let acceptedRunId: string | undefined;
  
  let engineTerminal: EngineChildTerminal | undefined;
  let coordinator: typeof import("./run-coordinator.js").runCoordinator | undefined;
  let supervising = true;
  const touch = (phase: string) => {
    deps.store.updateSessionMetadata?.(childSessionId, {
      subagentTask: {
        state: "running", phase, startedAt,
        lastHeartbeatAt: nowIso(),
        lastProgressAt: new Date(lastProgressAt).toISOString(),
        
        leaseExpiresAt: new Date(lastProgressAt + progressTimeoutMs).toISOString(),
      },
    });
  };
  const recordProgress = () => {
    if (!supervising || controller.signal.aborted) return;
    lastProgressAt = Date.now();
    if (lastProgressAt - lastPublishedProgress >= SUBAGENT_HEARTBEAT_INTERVAL_MS) {
      lastPublishedProgress = lastProgressAt;
      touch("running");
    }
  };
  touch("starting");
  lastPublishedProgress = lastProgressAt;
  





  const livenessTimer = opts.onLiveness
    ? setInterval(() => {
        if (!supervising || controller.signal.aborted) return;
        try {
          opts.onLiveness?.();
        } catch {
          
        }
      }, SUBAGENT_HEARTBEAT_INTERVAL_MS)
    : undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const armWatchdog = () => {
    if (watchdog) clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      const remaining = progressTimeoutMs - (Date.now() - lastProgressAt);
      if (remaining > 0) { armWatchdog(); return; }
      timedOut = true;
      controller.abort(new Error(`Subagent made no progress for ${progressTimeoutMs}ms.`));
    }, Math.max(1, progressTimeoutMs - (Date.now() - lastProgressAt)));
  };
  armWatchdog();

  const onParentAbort = () => {
    if (!controller.signal.aborted)
      controller.abort(new Error("Parent batch aborted."));
  };
  if (opts.abortSignal?.aborted) onParentAbort();
  else
    opts.abortSignal?.addEventListener("abort", onParentAbort, { once: true });

  const timer =
    typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs)
      ? setTimeout(() => {
          if (!controller.signal.aborted) {
            timedOut = true;
            controller.abort(new Error(`Subagent timed out after ${opts.timeoutMs}ms.`));
          }
        }, opts.timeoutMs)
      : undefined;

  try {
      const { runCoordinator } = await import("./run-coordinator.js");
      coordinator = runCoordinator;
      
      const requestId = `subagent:${childSessionId}:${startedAt}${
        opts.queueItem ? `:${opts.queueItem.id}` : ""
      }`;
      const mode = opts.resume ? "continue" : "turn";
      
      await assertSessionEngineTurn(childSessionId, opts.input, {
        queued: opts.queueItem,
        mode,
      });
      controller.signal.throwIfAborted();
      const admission = runCoordinator.submitAsync(
        childSessionId,
        opts.input ?? {},
        requestId,
        mode,
        {
          
          origin: opts.queueItem ? queuedTurnOrigin(opts.queueItem) : "agent",
          signal: controller.signal,
          
          queueItem: opts.queueItem,
          unattended: true,
        },
      );
      
      const accepted = await awaitAbortable(admission.then(value => {
        acceptedRunId = value.run.id;
        return value;
      }), controller.signal);
      controller.signal.throwIfAborted();
      
      const observed = (async () => {
        for await (const record of runCoordinator.observeRun(
          childSessionId,
          accepted.run.id,
          0,
          controller.signal,
        )) {
          if (controller.signal.aborted) return;
          const chunk = record.chunk;
          
          if (
            (chunk.type === "run_completed" || chunk.type === "run_failed") &&
            isSessionEngineRun(chunk.run)
          )
            engineTerminal = {
              run: chunk.run,
              summary:
                chunk.type === "run_completed"
                  ? chunk.message?.content?.trim() || null
                  : null,
            };
          recordProgress();
        }
      })();
      await awaitAbortable(observed, controller.signal);
      controller.signal.throwIfAborted();
    lastProgressAt = Date.now();
  } catch (err) {
    controller.abort(err);
    failureReason = err instanceof Error ? err.message : String(err);
    logger.warn(
      { childSessionId, profileId: spec.profileId, err },
      "[subagent-orchestrator] child stream errored",
    );
  } finally {
    supervising = false;
    if (livenessTimer) clearInterval(livenessTimer);
    if (watchdog) clearTimeout(watchdog);
    if (timer) clearTimeout(timer);
    
    if (coordinator && acceptedRunId) {
      const stopReason = controller.signal.reason instanceof Error
        ? controller.signal.reason.message
        : "Subagent finished.";
      if (controller.signal.aborted)
        await settleWithin(
          coordinator.interrupt(childSessionId, stopReason, undefined, acceptedRunId),
          `stop ${childSessionId}`,
        );
      await settleWithin(
        coordinator.waitForSessionIdle(childSessionId),
        `idle ${childSessionId}`,
      );
      await settleWithin(
        convergeChildRow(childSessionId, deps),
        `hydrate ${childSessionId}`,
      );
    }
    opts.abortSignal?.removeEventListener("abort", onParentAbort);
    const observedRun =
      timedOut || failureReason !== undefined ? undefined : engineTerminal;
    reapUnresolvableChild(
      childSessionId, timedOut, opts.timeoutMs ?? progressTimeoutMs, deps,
      controller.signal.aborted && controller.signal.reason instanceof Error
        ? controller.signal.reason.message : failureReason,
      observedRun,
    );
    const finalChild = deps.store.tryGetSession(childSessionId);
    recordSubagentSettlement(
      childSessionId,
      resolveChildFinalState(childSessionId, finalChild, observedRun, deps),
      deps,
      lastProgressAt,
    );
  }

  return mapChildToResult(childSessionId, spec, timedOut, deps);
}

export function mapChildToResult(
  childSessionId: string,
  spec: SubagentSpec,
  timedOut: boolean,
  deps: OrchestratorDeps,
): SubagentResult {
  const child = deps.store.tryGetSession(childSessionId);
  if (!child) {
    return {
      spec,
      childSessionId,
      status: "failed",
      summary: null,
      error: "Child session not found.",
    };
  }
  
  const summary =
    child.resultSummary ??
    (child.status === "completed"
      ? readLastAssistantReply(childSessionId, deps)
      : null);
  const latestRun = deps.store.listRuns(childSessionId)[0];
  const facts = () => readSubagentProgressFacts(childSessionId, deps.store);
  if (timedOut && child.status !== "completed") {
    return {
      spec,
      childSessionId,
      status: "timeout",
      summary,
      error: child.blockedReason ?? "Timed out.",
      facts: facts(),
    };
  }
  if (child.status === "completed") {
    if (latestRun?.status === "blocked") {
      return {
        spec,
        childSessionId,
        status: "blocked",
        summary,
        error: child.blockedReason ?? latestRun.stopReason ?? "Blocked.",
        facts: facts(),
      };
    }
    
    const artifact = detectToolCallTextArtifact(summary);
    if (artifact) {
      return {
        spec,
        childSessionId,
        status: "failed",
        summary: null,
        error: `Child answered with a tool-call text artifact (${artifact.marker}); nothing was executed.`,
        facts: facts(),
      };
    }
    return { spec, childSessionId, status: "completed", summary, error: null };
  }
  
  
  if (child.status === "interrupted" || child.status === "cancelled") {
    return {
      spec,
      childSessionId,
      status: child.status,
      summary,
      error: child.blockedReason ?? `Child session ended as ${child.status}.`,
      facts: facts(),
    };
  }
  return {
    spec,
    childSessionId,
    status: "failed",
    summary,
    error: child.blockedReason ?? `Ended as ${child.status}.`,
    facts: facts(),
  };
}














export async function runBatch(
  parentSessionId: string,
  specs: SubagentSpec[],
  opts: RunBatchOptions = {},
  deps: OrchestratorDeps = defaultDeps,
): Promise<SubagentResult[]> {
  const maxConcurrency = opts.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY;
  const results = new Array<SubagentResult>(specs.length);

  
  const created = specs.map((spec, index) => {
    try {
      const child = deps.sessions.create({
        projectId: deps.store.getSession(parentSessionId).projectId,
        nodeId: spec.nodeId ?? null,
        profileId: spec.profileId,
        parentSessionId,
        prompt: spec.prompt,
        thinkingMode: spec.thinkingMode,
      });
      try {
        opts.onChildCreated?.(child.id, spec);
      } catch (hookErr) {
        logger.warn(
          { parentSessionId, childSessionId: child.id, err: hookErr },
          "[subagent-orchestrator] onChildCreated hook threw",
        );
      }
      return {
        index,
        spec,
        childSessionId: child.id as string | null,
        createError: null as string | null,
      };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      logger.warn(
        { parentSessionId, profileId: spec.profileId, err },
        "[subagent-orchestrator] child creation failed",
      );
      return { index, spec, childSessionId: null, createError: error };
    }
  });

  
  let cursor = 0;
  const runSlot = async (): Promise<void> => {
    while (cursor < created.length) {
      if (opts.abortSignal?.aborted) return;
      const item = created[cursor++];
      if (!item.childSessionId) {
        results[item.index] = {
          spec: item.spec,
          childSessionId: null,
          status: "failed",
          summary: null,
          error: item.createError ?? "Child session not created.",
        };
        continue;
      }
      results[item.index] = await runChildToCompletion(
        item.childSessionId,
        item.spec,
        { abortSignal: opts.abortSignal },
        deps,
      );
    }
  };

  const workers = Array.from(
    { length: Math.min(maxConcurrency, created.length) },
    runSlot,
  );
  await Promise.allSettled(workers);

  for (let i = 0; i < specs.length; i++) {
    if (!results[i]) {
      const childSessionId = created[i]?.childSessionId ?? null;
      if (childSessionId) {
        try {
          deps.store.updateSession(childSessionId, {
            status: "failed",
            updatedAt: nowIso(),
            blockedReason: "Batch aborted before execution.",
          });
        } catch (err) {
          logger.warn(
            { parentSessionId, childSessionId, err },
            "[subagent-orchestrator] failed to finalize skipped child",
          );
        }
      }
      results[i] = {
        spec: specs[i],
        childSessionId,
        status: "failed",
        summary: null,
        error: "Batch aborted before execution.",
      };
    }
  }

  logger.info(
    {
      parentSessionId,
      total: specs.length,
      byStatus: tallyStatus(results),
      maxConcurrency,
    },
    "[subagent-orchestrator] batch complete",
  );
  return results;
}

function tallyStatus(
  results: SubagentResult[],
): Record<SubagentBatchStatus, number> {
  const tally: Record<SubagentBatchStatus, number> = {
    completed: 0,
    failed: 0,
    timeout: 0,
    blocked: 0,
    interrupted: 0,
    cancelled: 0,
  };
  for (const r of results) if (r) tally[r.status]++;
  return tally;
}

export const subagentOrchestrator = { runBatch, runChildToCompletion };
