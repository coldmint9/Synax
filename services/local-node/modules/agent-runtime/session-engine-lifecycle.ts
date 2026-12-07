import { logger } from "../../infrastructure/runtime/logger.js";
import type { AgentRun, AgentRunStatus, AgentRunStep } from "./contracts.js";
import { AgentRuntimeError, toRuntimeError } from "./runtime-errors.js";
import { emitRuntimeBusEvent } from "./runtime-bus-bridge.js";
import { sessionHooks } from "./session-hooks.js";
import { agentRuntimeStore } from "./session-store.js";
import { runtimeHistory } from "./sidecar/runtime-history.js";
import { captureCompletedReply } from "./runtime-history.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";










export const SESSION_ENGINE_RUN_KEY = "sessionEngine";
export const SESSION_ENGINE_LOOP_KEY = "engineLoopId";

const ACTIVE_RUN_STATUSES = new Set([
  "queued",
  "running",
  "waiting_permission",
  "waiting_input",
]);


export function isActiveRunStatus(status: string): boolean {
  return ACTIVE_RUN_STATUSES.has(status);
}








export async function sessionEngineEnabled(): Promise<boolean> {
  return runtimeSessionControl.sessionEngineAvailable();
}








export function isSessionEngineRun(run: AgentRun): boolean {
  return (
    run.metadata?.[SESSION_ENGINE_RUN_KEY] === "rust" ||
    typeof run.metadata?.[SESSION_ENGINE_LOOP_KEY] === "string"
  );
}

function engineLoopId(run: AgentRun): string | undefined {
  const value = run.metadata?.[SESSION_ENGINE_LOOP_KEY];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}


function uniqueRuns(runs: Array<AgentRun | null | undefined>): AgentRun[] {
  const merged = new Map<string, AgentRun>();
  for (const run of runs) {
    if (!run || typeof run.id !== "string") continue;
    const saved = merged.get(run.id);
    if (!saved) {
      merged.set(run.id, run);
      continue;
    }
    
    const winner =
      (run.startedAt ?? "") > (saved.startedAt ?? "") ? run : saved;
    const other = winner === run ? saved : run;
    merged.set(run.id, {
      ...winner,
      metadata: {
        ...winner.metadata,
        ...(winner.metadata?.[SESSION_ENGINE_LOOP_KEY] === undefined &&
        other.metadata?.[SESSION_ENGINE_LOOP_KEY] !== undefined
          ? {
              [SESSION_ENGINE_LOOP_KEY]:
                other.metadata[SESSION_ENGINE_LOOP_KEY],
            }
          : {}),
        ...(winner.metadata?.[SESSION_ENGINE_RUN_KEY] === undefined &&
        other.metadata?.[SESSION_ENGINE_RUN_KEY] !== undefined
          ? { [SESSION_ENGINE_RUN_KEY]: other.metadata[SESSION_ENGINE_RUN_KEY] }
          : {}),
      },
    });
  }
  return [...merged.values()];
}








export async function listSessionEngineRuns(sessionId: string): Promise<AgentRun[]> {
  let projected: AgentRun | null | undefined;
  try {
    projected = (await runtimeSessionControl.uiSnapshotAuthoritative(sessionId)).run as
      | AgentRun
      | null
      | undefined;
  } catch (error) {
    logger.warn(
      {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      },
      "[session-engine] could not read the projection while looking for engine runs",
    );
  }
  const local = agentRuntimeStore.tryGetSession(sessionId)
    ? agentRuntimeStore.listRuns(sessionId)
    : [];
  return uniqueRuns([projected, ...local]).filter(
    (run) => ACTIVE_RUN_STATUSES.has(run.status) && isSessionEngineRun(run),
  );
}











interface LiveEngineRun {
  
  trackedAt: number;
  
  failures: number;
}

const liveEngineRuns = new Map<string, Map<string, LiveEngineRun>>();

const settleWaiters = new Map<string, Set<() => void>>();


export interface SessionEngineSettle {
  sessionId: string;
  
  status: AgentRunStatus | "unknown";
}


const settleListeners = new Set<(settle: SessionEngineSettle) => void>();


export function onSessionEngineSettled(
  listener: (settle: SessionEngineSettle) => void,
): () => void {
  settleListeners.add(listener);
  return () => {
    settleListeners.delete(listener);
  };
}

function notifySessionEngineSettled(
  sessionId: string,
  status: SessionEngineSettle["status"],
): void {
  for (const listener of [...settleListeners]) {
    try {
      listener({ sessionId, status });
    } catch (error) {
      logger.warn(
        { sessionId, status, error },
        "[session-engine] settle listener failed",
      );
    }
  }
}

const ENGINE_RUN_WATCH_MS = 2_000;

const ENGINE_RUN_VISIBILITY_GRACE_MS = 30_000;





const ENGINE_RUN_WATCH_FAILURE_LIMIT = 30;
let watchTimer: ReturnType<typeof setTimeout> | undefined;
let watching = false;

export function trackSessionEngineRun(sessionId: string, runId: string): void {
  const runs = liveEngineRuns.get(sessionId) ?? new Map<string, LiveEngineRun>();
  if (!runs.has(runId)) runs.set(runId, { trackedAt: Date.now(), failures: 0 });
  liveEngineRuns.set(sessionId, runs);
  scheduleEngineRunWatch();
}


export function forgetSessionEngineRun(
  sessionId: string,
  runId?: string,
  settledStatus?: SessionEngineSettle["status"],
): void {
  if (runId === undefined) {
    const released = liveEngineRuns.delete(sessionId);
    wakeSettleWaiters(sessionId);
    if (released && settledStatus)
      notifySessionEngineSettled(sessionId, settledStatus);
    return;
  }
  const runs = liveEngineRuns.get(sessionId);
  if (!runs) {
    wakeSettleWaiters(sessionId);
    return;
  }
  const released = runs.delete(runId);
  if (runs.size) return;
  liveEngineRuns.delete(sessionId);
  wakeSettleWaiters(sessionId);
  if (released && settledStatus)
    notifySessionEngineSettled(sessionId, settledStatus);
}

function wakeSettleWaiters(sessionId: string): void {
  const waiters = settleWaiters.get(sessionId);
  if (!waiters) return;
  settleWaiters.delete(sessionId);
  for (const wake of [...waiters]) wake();
}










export function waitForSessionEngineRun(sessionId: string): Promise<void> {
  if (!liveEngineRuns.has(sessionId)) return Promise.resolve();
  return new Promise((resolve) => {
    const waiters = settleWaiters.get(sessionId) ?? new Set<() => void>();
    waiters.add(resolve);
    settleWaiters.set(sessionId, waiters);
  });
}


export function hasLiveSessionEngineRun(sessionId: string): boolean {
  return liveEngineRuns.has(sessionId);
}


export function liveSessionEngineSessions(): string[] {
  return [...liveEngineRuns.keys()];
}


export function stopSessionEngineWatch(): void {
  clearTimeout(watchTimer);
  watchTimer = undefined;
}

function scheduleEngineRunWatch(): void {
  if (watchTimer || watching) return;
  const timer = setTimeout(() => {
    watchTimer = undefined;
    void sweepLiveEngineRuns();
  }, ENGINE_RUN_WATCH_MS);
  
  timer.unref?.();
  watchTimer = timer;
}

async function sweepLiveEngineRuns(): Promise<void> {
  watching = true;
  try {
    for (const [sessionId, runs] of [...liveEngineRuns])
      await sweepSessionEngineRuns(sessionId, runs);
  } finally {
    watching = false;
    if (liveEngineRuns.size) scheduleEngineRunWatch();
  }
}

async function sweepSessionEngineRuns(
  sessionId: string,
  runs: Map<string, LiveEngineRun>,
): Promise<void> {
  let projected: AgentRun | null | undefined;
  try {
    projected = (await runtimeSessionControl.uiSnapshotAuthoritative(sessionId)).run as
      | AgentRun
      | null
      | undefined;
  } catch (error) {
    const gone =
      (error as { code?: unknown } | null)?.code === "PROJECTION_MISSING";
    for (const [runId, tracked] of [...runs]) {
      tracked.failures += 1;
      if (!gone && tracked.failures < ENGINE_RUN_WATCH_FAILURE_LIMIT) continue;
      logger.warn(
        { sessionId, runId, failures: tracked.failures },
        "[session-engine] dropping local liveness for a run the projection cannot confirm",
      );
      forgetSessionEngineRun(sessionId, runId, "unknown");
    }
    return;
  }
  let history: AgentRun[] | undefined;
  for (const [runId, tracked] of [...runs]) {
    const live = projected?.id === runId ? projected : undefined;
    if (live && ACTIVE_RUN_STATUSES.has(live.status)) {
      tracked.failures = 0;
      continue;
    }
    if (!live) {
      try {
        history ??= (await runtimeHistory.listRunHistory(sessionId)) as AgentRun[];
      } catch {
        tracked.failures += 1;
        continue;
      }
      const stored = history.find((run) => run.id === runId);
      if (stored && ACTIVE_RUN_STATUSES.has(stored.status)) {
        tracked.failures = 0;
        continue;
      }
      if (!stored && Date.now() - tracked.trackedAt < ENGINE_RUN_VISIBILITY_GRACE_MS)
        continue;
      if (stored) await mirrorSettledEngineRun(sessionId, stored);
      else forgetSessionEngineRun(sessionId, runId, "unknown");
      continue;
    }
    await mirrorSettledEngineRun(sessionId, live);
  }
  if (!runs.size) liveEngineRuns.delete(sessionId);
}

















async function ingestSettledEngineSteps(sessionId: string, run: AgentRun): Promise<void> {
  try {
    const steps = (await runtimeHistory.listHistoryObjects(
      sessionId,
      "list_steps",
    )) as AgentRunStep[];
    for (const step of steps) {
      if (step.runId === run.id) agentRuntimeStore.acceptSettledStepProjection(step);
    }
  } catch (error) {
    logger.warn(
      { sessionId, runId: run.id, error },
      "[session-engine] settled steps could not be folded into analytics",
    );
  }
}

async function mirrorSettledEngineRun(
  sessionId: string,
  run: AgentRun,
): Promise<void> {
  if (agentRuntimeStore.tryGetSession(sessionId)) {
    
    
    const terminal = run as AgentRun & { resultSummary?: string | null };
    let settledRun: AgentRun = run;
    let summary = terminal.resultSummary ?? null;
    
    
    if (run.status === "completed" && !summary) {
      try {
        const messages = (await runtimeHistory.listMessageHistory(
          sessionId,
        )) as Array<{ role?: string; content?: string; metadata?: { partial?: boolean } }>;
        summary =
          messages.findLast(
            (message) =>
              message.role === "assistant" && !message.metadata?.partial,
          )?.content ?? null;
        if (summary) settledRun = { ...run, resultSummary: summary } as AgentRun;
      } catch {
        
      }
    }
    agentRuntimeStore.acceptRunProjection(settledRun);
    await ingestSettledEngineSteps(sessionId, settledRun);
    
    
    
    if (settledRun.status === "completed" && summary)
      await runtimeSessionControl
        .sessionPatch(sessionId, `engine-summary:${run.id}`, {
          resultSummary: summary,
        })
        .catch((error) => {
          logger.warn(
            { sessionId, runId: run.id, error },
            "[session-engine] settled summary could not be written",
          );
        });
    try {
      await agentRuntimeStore.hydrateSessionSummary(sessionId, true);
      const session = agentRuntimeStore.tryGetSession(sessionId);
      if (session && !session.parentSessionId && run.status === "completed" && summary) {
        try {
          const messages = await runtimeHistory.listRecentMessages(sessionId, 32);
          await captureCompletedReply(sessionId, run.id, messages.reverse());
        } catch (error) {
          logger.warn({ sessionId, runId: run.id, error }, "[session-engine] reply checkpoint could not be saved");
        }
      }
      emitRuntimeBusEvent({
        type: "session_changed",
        sessionId,
        patch: { status: session?.status ?? run.status },
      });
      void sessionHooks
        .emit({
          type: "run:completed",
          sessionId,
          runId: run.id,
          status: run.status,
        })
        .catch(() => {});
    } catch (error) {
      logger.warn(
        { sessionId, runId: run.id, error },
        "[session-engine] settled run could not refresh the local session",
      );
    }
  }
  forgetSessionEngineRun(sessionId, run.id, run.status);
  logger.info(
    { sessionId, runId: run.id, status: run.status },
    "[session-engine] run settled; releasing local liveness",
  );
}














async function settleStoppedEngineRun(
  sessionId: string,
  runId: string,
): Promise<void> {
  if (!agentRuntimeStore.tryGetSession(sessionId)) return;
  try {
    const snapshot = await runtimeSessionControl.uiSnapshotAuthoritative(sessionId);
    const projected = snapshot.run as AgentRun | null | undefined;
    let terminal =
      projected?.id === runId && !ACTIVE_RUN_STATUSES.has(projected.status)
        ? projected
        : undefined;
    if (!terminal && projected?.id !== runId) {
      
      
      const history = (await runtimeHistory.listRunHistory(
        sessionId,
      )) as AgentRun[];
      terminal = history.find(
        (run) => run.id === runId && !ACTIVE_RUN_STATUSES.has(run.status),
      );
    }
    if (terminal) {
      agentRuntimeStore.acceptRunProjection(terminal);
      await ingestSettledEngineSteps(sessionId, terminal);
    }
    await agentRuntimeStore.hydrateSessionSummary(sessionId, true);
  } catch (error) {
    logger.debug(
      { sessionId, runId, error },
      "[session-engine] the stopped run could not be mirrored",
    );
  }
}

export interface StopSessionEngineRunsInput {
  sessionIds: readonly string[];
  reason: string;
  /** Exact runs captured before an immediate local stop publishes terminal state. */
  capturedRuns?: readonly AgentRun[];
  
  expected?: { sessionId: string; runId: string };
}











export async function stopSessionEngineRuns(
  input: StopSessionEngineRunsInput,
): Promise<string[]> {
  const stopped: string[] = [];
  let available: boolean | undefined;
  for (const sessionId of new Set(input.sessionIds)) {
    const runs = input.capturedRuns
      ? input.capturedRuns.filter((run) => run.sessionId === sessionId && isSessionEngineRun(run))
      : await listSessionEngineRuns(sessionId);
    
    if (runs.length === 0) continue;
    if (available === undefined)
      available = await runtimeSessionControl.sessionEngineAvailable();
    if (!available)
      throw new AgentRuntimeError(
        "This runtime cannot stop the Rust session engine; restart the session runtime before stopping the session.",
        "SESSION_ENGINE_UNAVAILABLE",
        503,
      );
    if (input.expected?.sessionId === sessionId) {
      const active = runs.find((run) => run.status !== "queued");
      if (active && active.id !== input.expected.runId)
        throw new AgentRuntimeError(
          "The active Run changed; this control request is stale.",
          "RUN_CHANGED",
          409,
        );
    }
    const targets = input.expected?.sessionId === sessionId
      ? runs.filter((run) => run.id === input.expected?.runId)
      : runs;
    for (const run of targets) {
      const loopId = engineLoopId(run);
      if (!loopId) {
        if (run.status === "queued") {
          logger.warn(
            { sessionId, runId: run.id },
            "[session-engine] queued run has no loop id; stopping the active loop only",
          );
          continue;
        }
        
        throw new AgentRuntimeError(
          `The Rust session engine is running ${run.id} without a loop identity. Restart the runtime before stopping this session.`,
          "ENGINE_LOOP_UNKNOWN",
          409,
        );
      }
      try {
        await runtimeSessionControl.sessionStop({
          sessionId,
          requestId: `engine-stop:${sessionId}:${run.id}:${loopId}`,
          loopId,
        });
      } catch (error) {
        
        const mapped = toRuntimeError(error);
        if (mapped.code !== "RUN_FINISHED") throw mapped;
      }
      await settleStoppedEngineRun(sessionId, run.id);
      forgetSessionEngineRun(sessionId, run.id, "interrupted");
      stopped.push(run.id);
      logger.info(
        { sessionId, runId: run.id, loopId, reason: input.reason },
        "[session-engine] stopped run",
      );
    }
  }
  return stopped;
}








export async function assertNoSessionEngineRuns(
  sessionIds: readonly string[],
  action: string,
): Promise<void> {
  for (const sessionId of new Set(sessionIds)) {
    const runs = await listSessionEngineRuns(sessionId);
    if (runs.length > 0)
      throw new AgentRuntimeError(
        `Stop the session and its agents before ${action}.`,
        "HISTORY_SESSION_BUSY",
        409,
      );
  }
}
