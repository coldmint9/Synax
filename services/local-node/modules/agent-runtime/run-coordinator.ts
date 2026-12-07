import { runtimeTransaction } from "./runtime-transaction.js";
import { setTimeout as waitForCleanup } from "node:timers/promises";
import type { AgentSessionStreamMode } from "../../infrastructure/runtime/ipc/agent-session-protocol.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import {
  resolveSessionBackend,
  validateBackendTurnInput,
} from "./backends/backend-binding.js";
import type {
  AgentSession,
  AgentRun,
  AgentRunStreamChunk,
  StreamTurnRequest,
} from "./contracts.js";
import { agentEventService } from "./event-service.js";
import { goalContinuationInput, recordGoalRound, refreshPendingGoalSummary } from "./goal-runtime.js";
import { inputQueueRuntime } from "./input-queue-runtime.js";
import { queuedTurnInput, queuedTurnOrigin } from "./queued-turn.js";
import { interactionService } from "./interaction-service.js";
import { withDeadline } from "./managed-process.js";
import { profileService } from "./profile-service.js";
import {
  acceptRuntimeRunAuthoritative,
} from "./run-admission.js";
import { emitRuntimeBusEvent } from "./runtime-bus-bridge.js";
import { applyPendingSessionMode } from "./session-mode.js";
import { AgentRuntimeError } from "./runtime-errors.js";
import { nowIso } from "./runtime-ids.js";
import { runtimeJournal, type RuntimeStreamRecord } from "./runtime-journal.js";
import {
  currentRuntimeHostId,
  recoverRuntimeSession,
} from "./runtime-recovery.js";
import { applySessionPermissionUpdate } from "./session-permissions.js";
import { agentRuntimeStore } from "./session-store.js";
import { runtimeHistory } from "./sidecar/runtime-history.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";
import type { RunOrigin } from "./session-authority-policy.js";
import {
  sessionStopTargets,
  type SessionStopScope,
} from "./side-chat-contract.js";
import {
  hasLiveSessionEngineRun,
  isActiveRunStatus,
  isSessionEngineRun,
  liveSessionEngineSessions,
  onSessionEngineSettled,
  stopSessionEngineRuns,
  waitForSessionEngineRun,
  type SessionEngineSettle,
} from "./session-engine-lifecycle.js";

import type { QueuedInput } from "./input-queue-service.js";





export interface RunSubmitOptions {
  origin?: RunOrigin;
  
  signal?: AbortSignal;
  
  queueItem?: QueuedInput;
  
  unattended?: boolean;
  watchRunId?: string;
}
interface Owner {
  runId: string;
  controller: AbortController;
  task: Promise<void>;
  stopping: boolean;
  
  reason?: string;
  
  scope?: SessionStopScope;
  stopTask?: Promise<void>;
  stopFailed?: boolean;
  finalizers?: Array<() => void | Promise<void>>;
  




  engineStop?: boolean;
}

interface StopTargets {
  ids: string[];
  owners: Array<{ id: string; owner: Owner }>;
}





const SILENT_STOP_RETRY_DELAYS_MS = [250, 500, 1_000, 2_000, 4_000, 8_000, 15_000];
const SILENT_STOP_ATTEMPT_TIMEOUT_MS = 8_000;

const OBSERVE_IDLE_WAIT_MIN_MS = 150;
const OBSERVE_IDLE_WAIT_MAX_MS = 1_200;







const OBSERVE_SNAPSHOT_INTERVAL_MS = 5_000;

function projectionGone(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "PROJECTION_MISSING" || code === "NOT_FOUND";
}
interface Driver {
  interrupt: (
    sessionId: string,
    reason: string,
    scope?: SessionStopScope,
  ) => Promise<void>;
}




const defaultDriver: Driver = {
  async interrupt() {},
};
export class RunCoordinator {
  private readonly owners = new Map<string, Owner>();
  private readonly queueDispatches = new Map<string, Promise<boolean>>();
  private readonly stopRetries = new Map<string, Promise<void>>();
  private dispatchChildQueue?: (sessionId: string) => Promise<boolean>;
  constructor(private readonly driver: Driver = defaultDriver) {
    
    onSessionEngineSettled?.((settle) => this.onEngineSettled(settle));
  }

  attachChildQueueDispatcher(dispatch: (sessionId: string) => Promise<boolean>): void {
    this.dispatchChildQueue = dispatch;
  }
  








  isActive(sessionId: string): boolean {
    return this.owners.has(sessionId) || hasLiveSessionEngineRun(sessionId);
  }
  isStopping(sessionId: string): boolean {
    return Boolean(this.owners.get(sessionId)?.stopping);
  }
  
  private onEngineSettled(settle: SessionEngineSettle): void {
    if (settle.status !== "completed") return;
    const { sessionId } = settle;
    
    if (this.owners.has(sessionId)) return;
    const started = this.afterEngineSettle(sessionId);
    void started.catch((error) =>
      logger.warn(
        { sessionId, error },
        "[run-coordinator] the turn after an engine settle could not be started",
      ),
    );
  }
  




  private async afterEngineSettle(sessionId: string): Promise<void> {
    try {
      await refreshPendingGoalSummary(sessionId);
    } catch {
      
    }
    const latest = this.settledRun(sessionId);
    if (latest === null) return;
    if (latest) {
      try {
        recordGoalRound(sessionId, latest);
      } catch (error) {
        logger.warn({ sessionId, error }, "[run-coordinator] goal round could not be recorded");
      }
    }
    if (await this.dispatchQueuedInput(sessionId)) return;
    if (!latest || this.owners.has(sessionId)) return;
    const input = this.goalTurn(sessionId, latest);
    if (input) await this.submitGoalContinuation(sessionId, latest, input);
  }
  
  private settledRun(sessionId: string): string | undefined | null {
    try {
      if (!agentRuntimeStore.tryGetSession(sessionId)) return null;
      const session = agentRuntimeStore.getSession(sessionId);
      if (session.sessionMetadata?.runtimeControl) return null;
      return agentRuntimeStore.listRuns(sessionId)[0]?.id;
    } catch {
      return null;
    }
  }
  private goalTurn(sessionId: string, runId: string): StreamTurnRequest | null {
    try {
      return goalContinuationInput(sessionId, runId);
    } catch {
      return null;
    }
  }
  async submit(
    sessionId: string,
    input: StreamTurnRequest,
    requestId: string,
    mode: AgentSessionStreamMode = "turn",
    options: RunSubmitOptions = {},
  ) {
    return this.submitAsync(sessionId, input, requestId, mode, options);
  }
  async submitAsync(
    sessionId: string,
    input: StreamTurnRequest,
    requestId: string,
    mode: AgentSessionStreamMode = "turn",
    options: RunSubmitOptions = {},
  ) {
    options.signal?.throwIfAborted();
    
    if (options.origin === "user") await applyPendingSessionMode(sessionId);
    const accepted = await acceptRuntimeRunAuthoritative(
      sessionId,
      input,
      requestId,
      mode,
      options.queueItem,
      options.origin ?? "agent",
      options.signal,
      {
        unattended: options.unattended,
        watchRunId: options.watchRunId,
        reconcileFencedSession: this.reconcileAdmissionFence,
      },
    );
    if (options.signal?.aborted) {
      
      if (!accepted.reused) {
        
        await stopSessionEngineRuns({
          sessionIds: [sessionId],
          reason: "Supervised admission cancelled.",
        }).catch((error) =>
          logger.warn(
            { sessionId, error },
            "[run-coordinator] engine admission could not be cancelled",
          ),
        );
      }
      options.signal.throwIfAborted();
    }
    return accepted;
  }
  resume(sessionId: string, input: StreamTurnRequest = {}): void {
    const owner = this.owners.get(sessionId);
    if (owner?.stopping) return;
    const session = agentRuntimeStore.getSession(sessionId);
    if (session.sessionMetadata?.runtimeControl)
      throw new AgentRuntimeError(
        "This execution is stopping or requires recovery.",
        "RECOVERY_REQUIRED",
        409,
      );
    if (
      session.status === "waiting_input" &&
      interactionService.pending(sessionId) &&
      !interactionService.ready(sessionId)
    )
      return;
    if (
      session.sessionMetadata?.runtimeControl ||
      profileService.getForSession(session).executionHost === "embedded"
    ) {
      throw new AgentRuntimeError(
        "This session requires recovery through its owning host.",
        "RECOVERY_REQUIRED",
        409,
      );
    }
    const runId =
      owner?.runId ??
      session.activeRunId ??
      agentRuntimeStore
        .listRuns(sessionId)
        .find((run) =>
          ["waiting_permission", "waiting_input"].includes(run.status),
        )?.id;
    if (!runId)
      throw new AgentRuntimeError(
        "There is no pending Run to resume.",
        "NOT_RESUMABLE",
        409,
      );
    const { permissionTier, permissionOverrides } = input;
    if (permissionTier !== undefined || permissionOverrides !== undefined) {
      validateBackendTurnInput(resolveSessionBackend(sessionId).id, input);
      applySessionPermissionUpdate(sessionId, {
        permissionTier,
        permissionOverrides,
      });
    }
    
    
  }
  /** A pass that read before the mutation may have seen an empty queue. */
  async dispatchChangedQueue(sessionId: string, forced = false): Promise<boolean> {
    const previous = this.queueDispatches.get(sessionId);
    if (previous) await previous.catch(() => false);
    return this.dispatchQueuedInput(sessionId, forced);
  }

  
  dispatchQueuedInput(sessionId: string, forced = false): Promise<boolean> {
    const pending = this.queueDispatches.get(sessionId);
    if (pending) return pending;
    const task = this.dispatchQueuedInputOnce(sessionId, forced).finally(() => {
      if (this.queueDispatches.get(sessionId) === task)
        this.queueDispatches.delete(sessionId);
    });
    this.queueDispatches.set(sessionId, task);
    return task;
  }
  private async dispatchQueuedInputOnce(
    sessionId: string,
    forced: boolean,
  ): Promise<boolean> {
    if (this.isActive(sessionId)) return false;
    try {
      const session = agentRuntimeStore.getSession(sessionId);
      
      if (session.parentSessionId && session.sessionMetadata?.subagentKind !== "side-chat")
        return this.dispatchSupervisedChildQueue(sessionId);
      const queued = await inputQueueRuntime.snapshot(sessionId);
      if (this.isActive(sessionId)) return false;
      {
        
        
        
        
        const mirror = agentRuntimeStore.getSession(sessionId);
        if (mirror.activeRunId && !this.isActive(sessionId))
          await agentRuntimeStore
            .hydrateSessionSummary?.(sessionId, true)
            .catch(() => {});
        
        
        if (
          mirror.status === "completed" &&
          !mirror.activeRunId &&
          agentRuntimeStore.listRuns(sessionId).length === 0
        )
          await agentRuntimeStore
            .hydrateSession?.(sessionId, true)
            .catch(() => {});
        const candidate = runtimeTransaction(() => {
          const session = agentRuntimeStore.getSession(sessionId);
          const latestRun = agentRuntimeStore.listRuns(sessionId)[0];
          if (
            (!forced && session.status !== "completed") ||
            session.activeRunId ||
            session.sessionMetadata?.runtimeControl ||
            (!forced && latestRun !== undefined && latestRun.status !== "completed") ||
            (!forced && interactionService.pending(sessionId))
          )
            return null;
          const forcedId = queued.forceInjectItemId;
          return (
            queued.items.find((item) => item.id === forcedId) ??
            queued.items[0] ??
            null
          );
        });
        if (!candidate) return false;
        
        
        if (queuedTurnOrigin(candidate) === "user")
          await applyPendingSessionMode(sessionId);
        const turnInput = queuedTurnInput(candidate);
        await acceptRuntimeRunAuthoritative(
          sessionId,
          turnInput,
          `input-queue:${candidate.id}`,
          "turn",
          candidate,
          queuedTurnOrigin(candidate),
          undefined,
          { reconcileFencedSession: this.reconcileAdmissionFence },
        );
        return true;
      }
    } catch (error) {
      
      logger.warn(
        { sessionId, error },
        "[run-coordinator] queued input could not be started",
      );
      return false;
    }
  }
  




  private async dispatchSupervisedChildQueue(sessionId: string): Promise<boolean> {
    return this.dispatchChildQueue?.(sessionId) ?? false;
  }
  



  async forceQueuedInput(sessionId: string, itemId: string): Promise<boolean> {
    await inputQueueRuntime.markForceInject(sessionId, itemId);
    if (this.isActive(sessionId))
      await this.interrupt(
        sessionId,
        "A queued input was forced to the front of the conversation.",
      );
    
    
    interactionService.cancel(sessionId);
    return this.dispatchChangedQueue(sessionId, true);
  }
  private async submitGoalContinuation(
    sessionId: string,
    previousRunId: string,
    continuation: StreamTurnRequest,
  ): Promise<void> {
    const queue = await inputQueueRuntime.snapshot(sessionId);
    const forceId = queue.forceInjectItemId;
    const forced = forceId
      ? queue.items.find((item) => item.id === forceId)
      : undefined;
    if (forceId && !forced) await inputQueueRuntime.clearForceInject(sessionId);
    const input: StreamTurnRequest = forced
      ? {
          ...continuation,
          message: forced.message,
          messageSource: undefined,
          contentParts: forced.contentParts,
          references: forced.references,
          referenceContext: forced.referenceContext,
          model: forced.model ?? continuation.model,
          reasoningEffort:
            forced.reasoningEffort ?? continuation.reasoningEffort,
        }
      : continuation;
    const requestId = forced
      ? `goal-force-input:${forced.id}`
      : `goal-continuation:${previousRunId}`;
    {
      await acceptRuntimeRunAuthoritative(
        sessionId,
        input,
        requestId,
        "continue",
        forced,
        undefined,
        undefined,
        { reconcileFencedSession: this.reconcileAdmissionFence },
      );
      return;
    }
  }
  async interrupt(
    sessionId: string,
    reason: string,
    finalize?: () => void,
    expectedRunId?: string,
    scope?: SessionStopScope,
  ): Promise<void> {
    let owner = this.owners.get(sessionId);
    
    if (owner?.engineStop) {
      
      (owner.finalizers ??= []).push(...(finalize ? [finalize] : []));
      return owner.stopTask;
    }
    if (!owner) {
      
      const engineRunId = this.engineStopRunId(sessionId, expectedRunId);
      if (engineRunId !== null) {
        if (
          await this.stopEngineRuns(
            sessionId,
            reason,
            engineRunId,
            expectedRunId,
            finalize,
          )
        )
          return;
      } else if (!agentRuntimeStore.tryGetSession(sessionId)) {
        
        const stopped = await stopSessionEngineRuns({
          sessionIds: [sessionId],
          reason,
          ...(expectedRunId
            ? { expected: { sessionId, runId: expectedRunId } }
            : {}),
        });
        if (stopped.length) {
          finalize?.();
          return;
        }
      }
    }
    const session = agentRuntimeStore.getSession(sessionId);
    if (profileService.getForSession(session).executionHost === "embedded")
      throw new AgentRuntimeError(
        "Use the embedded job’s controls to stop this session.",
        "EMBEDDED_HOST_REQUIRED",
        409,
      );
    const currentRunId =
      owner?.runId ||
      session.activeRunId ||
      agentRuntimeStore.listRuns(sessionId)[0]?.id;
    if (expectedRunId && currentRunId !== expectedRunId)
      throw new AgentRuntimeError(
        "The active Run changed; this control request is stale.",
        "RUN_CHANGED",
        409,
      );
    if (owner?.stopTask) {
      (owner.finalizers ??= []).push(...(finalize ? [finalize] : []));
      
      if (!owner.stopFailed) return owner.stopTask;
      return this.attemptStop(sessionId, owner, this.stopTargets(sessionId, owner.scope));
    }
    if (!owner) {
      owner = {
        runId: currentRunId ?? "",
        controller: new AbortController(),
        stopping: true,
        task: Promise.resolve(),
      };
      this.owners.set(sessionId, owner);
    }
    const stopping = owner;
    stopping.stopping = true;
    stopping.scope = scope;
    stopping.finalizers = finalize ? [finalize] : [];
    
    agentRuntimeStore.updateSessionMetadata(sessionId, {
      runtimeControl: { state: "stopping", runId: stopping.runId, reason },
    });
    void runtimeSessionControl
      .controlCommand({
        sessionId,
        requestId: `stop-begin:${sessionId}:${stopping.runId}:${reason}`,
        operation: "stop_begin",
        payload: { runId: stopping.runId, reason },
      })
      .catch((error) =>
        logger.warn(
          { sessionId, error },
          "[run-coordinator] Rust stop fence could not be committed",
        ),
      );
    const descendants = this.stopDescendants(sessionId, scope);
    const descendantOwners = descendants.flatMap((child) => {
      const childOwner = this.owners.get(child.id);
      return childOwner ? [{ id: child.id, owner: childOwner }] : [];
    });
    
    for (const child of descendants) {
      agentRuntimeStore.updateSessionMetadata(child.id, {
        runtimeControl: { state: "stopping", runId: child.activeRunId, reason },
      });
    }
    for (const child of descendantOwners) {
      child.owner.stopping = true;
      child.owner.controller.abort(new Error(reason));
    }
    this.controlEvent(sessionId, stopping.runId, reason);
    stopping.reason = reason;
    stopping.controller.abort(new Error(reason));
    const targets: StopTargets = {
      ids: descendants.map((child) => child.id),
      owners: descendantOwners,
    };
    return this.attemptStop(sessionId, stopping, targets);
  }
  








  private localEngineRuns(sessionId: string): AgentRun[] {
    if (!agentRuntimeStore.tryGetSession(sessionId)) return [];
    try {
      return agentRuntimeStore
        .listRuns(sessionId)
        .filter(
          (run) => isActiveRunStatus(run.status) && isSessionEngineRun(run),
        );
    } catch {
      return [];
    }
  }
  






  private engineStopRunId(
    sessionId: string,
    expectedRunId?: string,
  ): string | null {
    if (expectedRunId) return expectedRunId;
    const runs = this.localEngineRuns(sessionId);
    if (runs.length)
      return (runs.find((run) => run.status !== "queued") ?? runs[0]!).id;
    
    return hasLiveSessionEngineRun(sessionId) ? "" : null;
  }
  













  private async stopEngineRuns(
    sessionId: string,
    reason: string,
    runId: string,
    expectedRunId?: string,
    finalize?: () => void,
  ): Promise<boolean> {
    const { owner, previous } = this.beginEngineStop(
      sessionId,
      runId,
      reason,
      finalize,
    );
    let cancelled = false;
    const attempt = (async () => {
      let stopped: string[];
      try {
        stopped = await stopSessionEngineRuns({
          sessionIds: [sessionId],
          reason,
          ...(expectedRunId
            ? { expected: { sessionId, runId: expectedRunId } }
            : {}),
        });
      } catch (error) {
        
        this.endEngineStop(sessionId, owner, previous, false);
        throw error;
      }
      if (!stopped.length) {
        this.endEngineStop(sessionId, owner, previous, false);
        return;
      }
      cancelled = true;
      const finalizers = owner.finalizers ?? [];
      owner.finalizers = [];
      try {
        
        for (const action of finalizers) await action();
      } finally {
        this.endEngineStop(sessionId, owner, previous, true);
      }
    })();
    owner.stopTask = attempt;
    await attempt;
    return cancelled;
  }
  
  private beginEngineStop(
    sessionId: string,
    runId: string,
    reason: string,
    finalize?: () => void,
  ): { owner: Owner; previous: unknown } {
    const session = agentRuntimeStore.tryGetSession(sessionId);
    const previous = session?.sessionMetadata?.runtimeControl ?? null;
    const owner: Owner = {
      runId,
      controller: new AbortController(),
      stopping: true,
      task: Promise.resolve(),
      engineStop: true,
      finalizers: finalize ? [finalize] : [],
    };
    
    this.owners.set(sessionId, owner);
    if (!session) return { owner, previous };
    try {
      agentRuntimeStore.updateSessionMetadata(sessionId, {
        runtimeControl: { state: "stopping", runId, reason },
      });
    } catch (error) {
      logger.warn(
        { sessionId, error },
        "[run-coordinator] engine stop fence could not be published",
      );
    }
    return { owner, previous };
  }
  



  private endEngineStop(
    sessionId: string,
    owner: Owner,
    previous: unknown,
    confirmed: boolean,
  ): void {
    owner.stopTask = undefined;
    if (this.owners.get(sessionId) === owner) this.owners.delete(sessionId);
    if (!agentRuntimeStore.tryGetSession(sessionId)) return;
    try {
      agentRuntimeStore.updateSessionMetadata(sessionId, {
        runtimeControl: confirmed ? null : previous,
      });
    } catch (error) {
      logger.warn(
        { sessionId, error },
        "[run-coordinator] engine stop fence could not be released",
      );
    }
  }
  
  private attemptStop(
    sessionId: string,
    stopping: Owner,
    targets: StopTargets,
  ): Promise<void> {
    stopping.stopFailed = false;
    stopping.stopTask = this.confirmStop(sessionId, stopping, targets).catch(
      async (error: unknown) => {
        const message =
          error instanceof Error
            ? error.message
            : "Execution shutdown could not be confirmed.";
        stopping.stopFailed = true;
        await runtimeSessionControl
          .controlCommand({
            sessionId,
            requestId: `stop-unconfirmed:${sessionId}:${stopping.runId}`,
            operation: "stop_unconfirmed",
            payload: { runId: stopping.runId, reason: message },
          })
          .catch(() => {});
        if (agentRuntimeStore.tryGetSession(sessionId)) {
          
          agentRuntimeStore.updateSessionMetadata(sessionId, {
            runtimeControl: {
              state: "unconfirmed",
              runId: stopping.runId,
              reason: message,
            },
          });
          this.controlEvent(
            sessionId,
            stopping.runId,
            "Execution shutdown could not be confirmed.",
          );
        }
        this.scheduleSilentStopRetry(sessionId, stopping, message);
        throw error;
      },
    );
    return stopping.stopTask;
  }
  private controlEvent(
    sessionId: string,
    runId: string,
    summary: string,
  ): void {
    if (!runId) return;
    
    agentEventService.append({
      sessionId,
      type: "progress_updated",
      summary,
      payload: { runId },
      visibility: "internal",
    });
  }
  





  private async confirmStop(
    sessionId: string,
    stopping: Owner,
    targets: StopTargets,
  ): Promise<void> {
    await this.driver.interrupt(
      sessionId,
      stopping.reason ?? "Execution shutdown could not be confirmed.",
      stopping.scope,
    );
    await stopping.task;
    await Promise.all(
      targets.owners.map((child) => child.owner.stopTask ?? child.owner.task),
    );
    await runtimeSessionControl
      .controlCommand({
        sessionId,
        requestId: `stop-ack:${sessionId}:${stopping.runId}`,
        operation: "stop_ack",
        payload: {
          runId: stopping.runId,
          reason: "Execution shutdown confirmed.",
        },
      })
      .catch((error) => {
        if (projectionGone(error)) return;
        throw error;
      });
    
    const finalizers = stopping.finalizers ?? [];
    stopping.finalizers = [];
    for (const action of finalizers) await action();
    for (const id of targets.ids) {
      if (agentRuntimeStore.tryGetSession(id))
        agentRuntimeStore.updateSessionMetadata(id, {
          runtimeControl: null,
        });
    }
    for (const child of targets.owners)
      if (this.owners.get(child.id) === child.owner)
        this.owners.delete(child.id);
    if (agentRuntimeStore.tryGetSession(sessionId)) {
      agentRuntimeStore.updateSessionMetadata(sessionId, {
        runtimeControl: null,
      });
      this.controlEvent(
        sessionId,
        stopping.runId,
        "Execution shutdown confirmed.",
      );
    }
    if (this.owners.get(sessionId) === stopping)
      this.owners.delete(sessionId);
  }
  
  private stopDescendants(
    sessionId: string,
    scope?: SessionStopScope,
  ): AgentSession[] {
    const tree = agentRuntimeStore.listSessionTree(sessionId);
    return sessionStopTargets(tree, sessionId, scope)
      .filter((child) => child.id !== sessionId)
      .filter(
        (child) =>
          child.activeRunId ||
          child.sessionMetadata?.runtimeControl ||
          [
            "queued",
            "running",
            "waiting_permission",
            "waiting_input",
            "interrupted",
            "cancelled",
          ].includes(child.status),
      );
  }
  private stopTargets(
    sessionId: string,
    scope?: SessionStopScope,
  ): StopTargets {
    const descendants = this.stopDescendants(sessionId, scope);
    return {
      ids: descendants.map((child) => child.id),
      owners: descendants.flatMap((child) => {
        const owner = this.owners.get(child.id);
        return owner ? [{ id: child.id, owner }] : [];
      }),
    };
  }
  





  private scheduleSilentStopRetry(
    sessionId: string,
    stopping: Owner,
    reason: string,
  ): void {
    if (this.stopRetries.has(sessionId)) return;
    const retry = (async () => {
      for (const delay of SILENT_STOP_RETRY_DELAYS_MS) {
        await new Promise<void>((resolve) => setTimeout(resolve, delay));
        if (this.owners.get(sessionId) !== stopping) return;
        try {
          await withDeadline(
            this.confirmStop(sessionId, stopping, this.stopTargets(sessionId, stopping.scope)),
            SILENT_STOP_ATTEMPT_TIMEOUT_MS,
            "Residual execution shutdown is still unconfirmed.",
          );
          stopping.stopFailed = false;
          logger.info(
            { sessionId, runId: stopping.runId },
            "[run-coordinator] residual execution shutdown confirmed in the background",
          );
          return;
        } catch {
          
        }
      }
      logger.warn(
        { sessionId, runId: stopping.runId, reason },
        "[run-coordinator] residual execution shutdown remains unconfirmed; restart recovery will settle it",
      );
    })().finally(() => this.stopRetries.delete(sessionId));
    this.stopRetries.set(sessionId, retry);
  }
  activeSessionIds(): string[] {
    return [
      ...new Set([...this.owners.keys(), ...liveSessionEngineSessions()]),
    ];
  }
  async reconcileFailedStop(sessionId: string): Promise<void> {
    const owner = this.owners.get(sessionId);
    if (!owner) return;
    if (!owner.stopping || !owner.stopFailed)
      throw new AgentRuntimeError(
        "Execution has not finished stopping.",
        "SESSION_BUSY",
        409,
      );
    owner.stopTask = undefined;
    owner.stopFailed = false;
    owner.finalizers = [];
    await this.interrupt(sessionId, "Recovery rechecked the owned processes.");
  }
  

  async reconcileFencedSession(sessionId: string): Promise<void> {
    const owner = this.owners.get(sessionId);
    if (owner) {
      if (!owner.stopping || !owner.stopFailed) return;
      await this.reconcileFailedStop(sessionId);
      return;
    }
    await recoverRuntimeSession(currentRuntimeHostId(), sessionId, true);
  }
  private readonly reconcileAdmissionFence = (sessionId: string): Promise<void> =>
    this.reconcileFencedSession(sessionId);
  async waitForIdle(): Promise<void> {
    while (
      this.owners.size ||
      this.queueDispatches.size ||
      liveSessionEngineSessions().length
    ) {
      const owners = [...this.owners.values()];
      if (owners.some((owner) => owner.stopFailed && !owner.stopTask)) {
        throw new AgentRuntimeError(
          "An execution requires recovery before Runtime can become idle.",
          "RECOVERY_REQUIRED",
          409,
        );
      }
      await Promise.all([
        ...owners.map((owner) => owner.stopTask ?? owner.task),
        ...this.queueDispatches.values(),
        ...liveSessionEngineSessions().map((id) => waitForSessionEngineRun(id)),
      ]);
      
      if (
        this.owners.size ||
        this.queueDispatches.size ||
        liveSessionEngineSessions().length
      )
        await waitForCleanup(10);
    }
  }
  async waitForSessionIdle(sessionId: string): Promise<void> {
    while (
      this.owners.has(sessionId) ||
      this.queueDispatches.has(sessionId) ||
      hasLiveSessionEngineRun(sessionId)
    ) {
      const owner = this.owners.get(sessionId);
      if (owner?.stopFailed && !owner.stopTask)
        throw new AgentRuntimeError(
          "An execution requires recovery before Runtime can become idle.",
          "RECOVERY_REQUIRED",
          409,
        );
      await Promise.all([
        ...(owner ? [owner.stopTask ?? owner.task] : []),
        ...(this.queueDispatches.has(sessionId)
          ? [this.queueDispatches.get(sessionId)!]
          : []),
        waitForSessionEngineRun(sessionId),
      ]);
      if (
        this.owners.has(sessionId) ||
        this.queueDispatches.has(sessionId) ||
        hasLiveSessionEngineRun(sessionId)
      )
        await waitForCleanup(10);
    }
  }
  async *observeRun(
    sessionId: string,
    runId: string,
    after = 0,
    signal?: AbortSignal,
  ): AsyncGenerator<RuntimeStreamRecord> {
    {
      const snapshot = await runtimeSessionControl.uiSnapshotAuthoritative(sessionId);
      const historical = (await runtimeHistory.listRunHistory(sessionId)).some(
        (item) =>
          (
            item as {
              id?: unknown;
              sessionId?: unknown;
            }
          ).id === runId &&
          (
            item as {
              sessionId?: unknown;
            }
          ).sessionId === sessionId,
      );
      if (snapshot.run?.id !== runId && !historical)
        throw new AgentRuntimeError(
          "Run belongs to another session.",
          "NOT_FOUND",
          404,
        );
    }
    let cursor = after;
    
    let idleWaitMs = OBSERVE_IDLE_WAIT_MIN_MS;
    let lastSnapshotAt = 0;
    while (!signal?.aborted) {
      const records = await runtimeJournal.readDurable(
        sessionId,
        cursor,
        256,
        runId,
      );
      for (const record of records) {
        if (signal?.aborted) return;
        cursor = record.sequence;
        yield record;
        if (record.chunk.type === "done") return;
      }
      if (records.length) idleWaitMs = OBSERVE_IDLE_WAIT_MIN_MS;
      else {
        
        
        
        
        const now = Date.now();
        if (
          lastSnapshotAt === 0 ||
          (idleWaitMs >= OBSERVE_IDLE_WAIT_MAX_MS &&
            now - lastSnapshotAt >= OBSERVE_SNAPSHOT_INTERVAL_MS)
        ) {
          lastSnapshotAt = now;
          const snapshot =
            await runtimeSessionControl.uiSnapshotAuthoritative(sessionId);
          const run =
            snapshot.run?.id === runId
              ? snapshot.run
              : ((await runtimeHistory.listRunHistory(sessionId)).find(
                  (item) =>
                    (
                      item as {
                        id?: unknown;
                      }
                    ).id === runId,
                ) as AgentRun | undefined);
          
          if (
            run &&
            !["queued", "running"].includes(run.status) &&
            (!this.isActive(sessionId) || isSessionEngineRun(run))
          )
            return;
        }
        await runtimeJournal.wait(sessionId, signal, idleWaitMs);
        idleWaitMs = Math.min(idleWaitMs * 2, OBSERVE_IDLE_WAIT_MAX_MS);
      }
    }
  }
}
export const runCoordinator = new RunCoordinator();
