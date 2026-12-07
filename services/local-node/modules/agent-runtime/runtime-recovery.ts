import { runtimeAssets } from "./sidecar/runtime-asset-repository.js";
import { interruptContextCompaction, isManualContextCompactionActive } from "./context-compaction-state.js";
import { agentRuntimeStore } from "./session-store.js";
import { interactionService } from "./interaction-service.js";
import { permissionPolicy } from "./permission-policy.js";
import { normalizeAgentSessionStatus } from "./session-projection.js";
import { profileService } from "./profile-service.js";
import {
  registerAuthoritativeLease,
  stopRecordedProcess,
  type OwnedProcessRecord,
} from "./process-ownership.js";
import { runtimeTransaction } from "./runtime-transaction.js";
import { nowIso } from "./runtime-ids.js";
import type { AgentRun, AgentSession } from "./contracts.js";
import type { RuntimeExecutionContext } from "../../infrastructure/runtime/execution-context.js";
import { runtimeClient } from "./sidecar/runtime-repository.js";
import { logger } from "../../infrastructure/runtime/logger.js";



const STOP_ATTEMPTS = 3;
const STOP_BACKOFF_MS = 150;

export function currentRuntimeHostId(): string {
  return process.env.SYNAX_RUNTIME_HOST_ID ?? `local:${process.pid}`;
}











function openAnswerForm(sessionId: string, runId: string) {
  return interactionService
    .list(sessionId)
    .find(
      (item) =>
        item.runId === runId &&
        item.kind === "clarification" &&
        !item.consumedAt &&
        (item.status === "pending" ||
          (item.status === "answered" && Boolean(item.response))),
    );
}


export function needsRuntimeRecovery(session: AgentSession): boolean {
  return session.runtimeRecoveryRequired !== false || Boolean(session.activeRunId) || Boolean(session.sessionMetadata?.runtimeControl) ||
    Boolean(session.sessionMetadata?.forkPreparing) ||
    ["running", "stopping", "queued"].includes(session.status);
}

async function stopLeases(
  records: OwnedProcessRecord[],
): Promise<OwnedProcessRecord[]> {
  let unresolved = records;
  for (let attempt = 1; attempt <= STOP_ATTEMPTS && unresolved.length; attempt++) {
    if (attempt > 1)
      await new Promise<void>((resolve) =>
        setTimeout(resolve, STOP_BACKOFF_MS * (attempt - 1)),
      );
    const retry: OwnedProcessRecord[] = [];
    for (const record of unresolved) {
      registerAuthoritativeLease(record);
      if (!(await stopRecordedProcess(record))) retry.push(record);
    }
    unresolved = retry;
  }
  return unresolved;
}



async function releaseLeases(
  sessionId: string,
  records: OwnedProcessRecord[],
): Promise<Array<Record<string, unknown>>> {
  if (!records.length) return [];
  const { runtimeSessionControl } = await import("./sidecar/runtime-session-control.js");
  const released: Array<Record<string, unknown>> = [];
  for (const record of records) {
    const detail = {
      leaseId: record.id,
      pid: record.pid,
      commandLabel: record.command_label,
      hostId: record.host_id,
    };
    await runtimeSessionControl
      .controlCommand({
        sessionId,
        requestId: `release-unconfirmed:${sessionId}:${record.id}`,
        operation: "lease_close",
        payload: { leaseId: record.id },
      })
      .catch((error) =>
        logger.warn(
          { sessionId, ...detail, error },
          "Unconfirmed process lease could not be released",
        ),
      );
    logger.warn(
      { sessionId, ...detail },
      "Process ownership was not confirmed after restart; the lease is released",
    );
    released.push(detail);
  }
  return released;
}



function fenceIdentity(runtimeControl: unknown): string {
  if (runtimeControl && typeof runtimeControl === "object") {
    const marker = runtimeControl as { runId?: unknown; updatedAt?: unknown };
    const parts = [marker.runId, marker.updatedAt].filter(
      (part): part is string => typeof part === "string" && part.length > 0,
    );
    if (parts.length) return parts.join(":");
  }
  return nowIso();
}



async function clearControlFence(
  sessionId: string,
  runId: string,
  reason: string,
  runtimeControl: unknown,
): Promise<void> {
  const { runtimeSessionControl } = await import("./sidecar/runtime-session-control.js");
  await runtimeSessionControl.controlCommand({
    sessionId,
    requestId: `recovery-stop-ack:v2:${sessionId}:${fenceIdentity(runtimeControl)}`,
    operation: "stop_ack",
    payload: { runId, reason },
  });
}

async function settleRuntimeFence(
  sessionId: string,
  session: AgentSession,
  reason: string,
  released: Array<Record<string, unknown>>,
  runtimeControl: unknown,
): Promise<void> {
  const { runtimeSessionControl } = await import("./sidecar/runtime-session-control.js");
  const status =
    session.activeRunId || ["running", "stopping", "queued"].includes(session.status)
      ? "interrupted"
      : session.status;
  const blockedReason = released.length ? reason : null;
  await clearControlFence(sessionId, session.activeRunId ?? "", reason, runtimeControl);
  await runtimeSessionControl.sessionPatch(
    sessionId,
    `recovery-fence:${sessionId}:${fenceIdentity(runtimeControl)}`,
    {
      status,
      activeRunId: null,
      pendingResumeToken: null,
      blockedReason,
      updatedAt: nowIso(),
      sessionMetadata: { runtimeControl: null },
    },
  );
  if (!agentRuntimeStore.tryGetSession(sessionId)) return;
  agentRuntimeStore.updateSessionMetadata(sessionId, {
    runtimeControl: null,
    ...(released.length
      ? { runtimeRecovery: { state: "released", at: nowIso(), leases: released } }
      : {}),
  });
  agentRuntimeStore.updateSession(sessionId, {
    status,
    activeRunId: null,
    pendingResumeToken: null,
    blockedReason,
    updatedAt: nowIso(),
  });
  await agentRuntimeStore.flushSession(sessionId);
}

const TERMINAL_RUN_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "blocked",
]);













export async function settleAbandonedExecution(
  sessionId: string,
  reason: string,
): Promise<boolean> {
  const { runtimeHistory } = await import("./sidecar/runtime-history.js");
  const { runtimeSessionControl } = await import("./sidecar/runtime-session-control.js");
  if (!runtimeSessionControl.enabled() || runtimeSessionControl.streamMode() !== "authoritative")
    return false;
  const fence = await runtimeClient().snapshot(sessionId);
  if (!fence.activeRunId) return false;
  const snapshot = await runtimeSessionControl.uiSnapshotAuthoritative(sessionId);
  const run =
    snapshot.run?.id === fence.activeRunId
      ? snapshot.run
      : ((await runtimeHistory.listRunHistory(sessionId)) as AgentRun[]).find(
          (item) => item.id === fence.activeRunId,
        );
  if (!run) return false;
  const status = TERMINAL_RUN_STATUSES.has(run.status) ? run.status : "interrupted";
  await runtimeSessionControl.finishExecution(sessionId, {
    ...run,
    status,
    completedAt: run.completedAt ?? nowIso(),
    stopReason: run.stopReason ?? reason,
    metadata: {
      ...run.metadata,
      executionLease: {
        ...((run.metadata?.executionLease as Record<string, unknown> | undefined) ?? {}),
        closed: true,
      },
    },
  });
  return true;
}


export async function recoverRuntimeSession(
  hostId: string,
  sessionId: string,
  includeCurrentHost = false,
): Promise<{ reviewed: number; resumable: string[]; projected: boolean }> {
  const { runtimeHistory } = await import("./sidecar/runtime-history.js");
  const { runtimeSessionControl } = await import("./sidecar/runtime-session-control.js");
  const unchanged = { reviewed: 0, resumable: [] as string[], projected: false };
  const settled = { reviewed: 0, resumable: [] as string[], projected: true };
  
  const projection = await runtimeSessionControl.uiSnapshotIfPresent(sessionId);
  
  if (!projection) return unchanged;
  let snapshot = projection;
  let control: {
    runtimeControl?: unknown;
    processLeases?: unknown[];
    executionLease?: RuntimeExecutionContext & { closed: boolean };
  };
  let execution: { activeRunId?: string | null };
  [control, execution] = await Promise.all([
    runtimeSessionControl.controlState(sessionId) as Promise<typeof control>,
    runtimeClient().snapshot(sessionId),
  ]);
  if (snapshot.session.sessionMetadata?.forkPreparing) {
    const metadata = snapshot.session.sessionMetadata;
    
    if (metadata.subagentKind === "side-chat") return settled;
    if (!includeCurrentHost && metadata.forkHostId === hostId) return settled;
    if (typeof metadata.forkRequestId !== "string")
      throw new Error("Interrupted fork has no recoverable request identity.");
    const copied = await runtimeHistory.forkCopyResult(sessionId, metadata.forkRequestId);
    if (!copied) await runtimeAssets.releaseForkAssets(sessionId);
    await runtimeSessionControl.sessionPatch(sessionId, `fork-recover:${metadata.forkRequestId}`, {
      status: copied ? "completed" : "interrupted", activeRunId: null, pendingResumeToken: null,
      sessionMetadata: { ...(copied?.sessionMetadata ?? {}), forkPreparing: false, forkCopyComplete: Boolean(copied),
        forkInterrupted: copied ? null : true, deletedAt: copied ? null : nowIso() },
    });
    await agentRuntimeStore.hydrateSessionSummary(sessionId, true);
    return { reviewed: 1, resumable: [], projected: true };
  }
  const compactionLock = control.runtimeControl as { state?: string; ownerId?: string; hostId?: string } | undefined;
  if (compactionLock?.state === "compacting") {
    if (compactionLock.hostId === hostId &&
        (!includeCurrentHost || isManualContextCompactionActive(sessionId))) return settled;
    await runtimeSessionControl.controlCommand({ sessionId, requestId: `recover-compaction:${compactionLock.ownerId}`,
      operation: "compaction_unlock", payload: { ownerId: compactionLock.ownerId } });
    await (await import("./checkpoint-service.js")).recoverCheckpointHead(sessionId);
    await agentRuntimeStore.hydrateSessionSummary(sessionId, true);
    return { reviewed: 1, resumable: [], projected: true };
  }
  
  if (control.executionLease && !control.executionLease.closed &&
      control.executionLease.runId !== execution.activeRunId) {
    await runtimeSessionControl.controlCommand({ sessionId,
      requestId: `reconcile-orphan:${control.executionLease.epoch}:${execution.activeRunId ?? "idle"}`,
      operation: "execution_reconcile",
      payload: { executionLease: control.executionLease, activeRunId: execution.activeRunId ?? null,
        reason: "Recovered an execution that never acquired its lease." } });
    [snapshot, control, execution] = await Promise.all([
      runtimeSessionControl.uiSnapshotAuthoritative(sessionId),
      runtimeSessionControl.controlState(sessionId) as Promise<typeof control>,
      runtimeClient().snapshot(sessionId),
    ]);
    if (agentRuntimeStore.tryGetSession(sessionId)) await agentRuntimeStore.hydrateSession(sessionId, true);
  }
  const session = snapshot.session as AgentSession;
  
  if (!includeCurrentHost && control.executionLease?.hostId === hostId && !control.executionLease.closed) return settled;
  const leases: OwnedProcessRecord[] = [];
  for (const raw of Array.isArray(control.processLeases) ? control.processLeases : []) {
    if (!raw || typeof raw !== "object") continue;
    const lease = raw as Record<string, unknown>;
    if (lease.hostId === hostId && !includeCurrentHost) continue;
    const record: OwnedProcessRecord = {
      id: String(lease.leaseId ?? ""),
      host_id: typeof lease.hostId === "string" ? lease.hostId : "unknown",
      session_id: sessionId,
      run_id: typeof lease.runId === "string" ? lease.runId : null,
      pid: typeof lease.pid === "number" ? lease.pid : null,
      process_group: typeof lease.processGroup === "number" ? lease.processGroup : 0,
      command_label: typeof lease.commandLabel === "string" ? lease.commandLabel : "runtime process",
      state: typeof lease.state === "string" ? lease.state : "active",
      runtime_kind: lease.runtimeKind === "wsl" ? "wsl" : undefined,
      runtime_distribution: typeof lease.runtimeDistribution === "string" ? lease.runtimeDistribution : null,
      runtime_pid: typeof lease.runtimePid === "number" ? lease.runtimePid : null,
      runtime_pgid: typeof lease.runtimePgid === "number" ? lease.runtimePgid : null,
    };
    if (!record.id) continue;
    leases.push(record);
  }
  const unresolved = await stopLeases(leases);
  const processUnknown = unresolved.length > 0;
  if (!execution.activeRunId && !control.runtimeControl && !processUnknown &&
      !["running", "stopping", "queued"].includes(session.status)) return settled;

  if (!execution.activeRunId) {
    
    const released = await releaseLeases(sessionId, unresolved);
    await settleRuntimeFence(
      sessionId,
      session,
      released.length
        ? "Process shutdown remains unconfirmed after runtime restart."
        : "The runtime restarted without a confirmed active run.",
      released,
      control.runtimeControl,
    );
    return { reviewed: 1, resumable: [], projected: true };
  }

  
  const active = execution.activeRunId
    ? snapshot.run?.id === execution.activeRunId ? snapshot.run
      : (await runtimeHistory.listRunHistory(sessionId) as AgentRun[]).find(run => run.id === execution.activeRunId)
    : undefined;
  await agentRuntimeStore.hydrateSession(sessionId, true);
  const local = agentRuntimeStore.tryGetSession(sessionId);
  const reason = processUnknown
    ? "Process shutdown remains unconfirmed after runtime restart."
    : active
      ? "The runtime restarted during execution. The previous run was interrupted."
      : "The runtime restarted without a confirmed active run.";
  if (!active) {
    await settleRuntimeFence(
      sessionId,
      session,
      reason,
      await releaseLeases(sessionId, unresolved),
      control.runtimeControl,
    );
    return { reviewed: 1, resumable: [], projected: true };
  }
  if (active && !processUnknown && ["completed", "failed", "blocked", "cancelled", "interrupted"].includes(active.status)) {
    await runtimeSessionControl.finishExecution(sessionId, active);
    if (control.runtimeControl) {
      await clearControlFence(sessionId, active.id, reason, control.runtimeControl);
      await runtimeSessionControl.sessionPatch(
        sessionId,
        `recovery-fence:${sessionId}:${active.id}`,
        {
          status: normalizeAgentSessionStatus(active.status),
          activeRunId: null,
          blockedReason: null,
          sessionMetadata: { runtimeControl: null },
        },
      );
    }
    await agentRuntimeStore.hydrateSession(sessionId, true);
    return { reviewed: 1, resumable: [], projected: true };
  }
  if (active && !processUnknown) {
    
    const lease = control.executionLease;
    if (lease && !lease.closed) await runtimeSessionControl.controlCommand({ sessionId: session.id,
      requestId: `restart-close:${active.id}:${lease.epoch}`, operation: "execution_close", payload: lease });
    await (await import("./checkpoint-service.js")).recoverCheckpointHead(session.id);
    
    const answerForm = local ? openAnswerForm(session.id, active.id) : undefined;
    const parkedReason = answerForm
      ? "The app restarted while waiting for your reply."
      : reason;
    const parked = answerForm
      ? {
          status: "waiting_input" as const,
          pendingResumeToken: `interaction:${answerForm.id}`,
          blockedReason: answerForm.request.title,
        }
      : {
          status: "interrupted" as const,
          pendingResumeToken: null,
          blockedReason: reason,
        };
    if (local) {
      interruptContextCompaction(session.id, "运行进程已重启，上下文压缩已中断。");
      if (!answerForm) interactionService.cancel(session.id);
      for (const permission of agentRuntimeStore.listPermissions(session.id)) {
        if (permission.runId !== active.id || permission.action !== "ask" || permission.resolvedAt) continue;
        agentRuntimeStore.updatePermission(session.id, permission.id, {
          action: "deny", resolvedAt: nowIso(), resumeToken: null,
          reason: "运行已中断，原权限请求已失效。", metadata: { ...permission.metadata, expiredByRestart: true },
        });
        agentRuntimeStore.enqueueControl(session.id, `restart-permission:${permission.id}`, "permission_expire", { id: permission.id });
      }
      for (const step of agentRuntimeStore.listRunSteps(active.id)) {
        if (["running", "waiting_input", "waiting_permission"].includes(step.status))
          agentRuntimeStore.updateRunStep(step.id, { status: "interrupted", completedAt: nowIso(), finishReason: "runtime_restart" });
      }
      for (const call of agentRuntimeStore.listToolCalls(session.id)) {
        
        if (answerForm && call.id === answerForm.toolCallId) continue;
        if (call.runId === active.id && ["pending", "running"].includes(call.status))
          agentRuntimeStore.updateToolCall(session.id, call.id, { status: "failed", endedAt: nowIso(), error: "运行进程已重启；未确认工具执行结果，未自动重试。" });
      }
      await agentRuntimeStore.flushSession(session.id);
    }
    const finalRun: AgentRun = {
      ...active,
      status: "interrupted",
      completedAt: nowIso(),
      stopReason: parkedReason,
      metadata: {
        ...active.metadata,
        recovery: { phase: active.status, at: nowIso() },
        executionLease: {
          ...((active.metadata.executionLease as object | undefined) ?? {}),
          closed: true,
        },
      },
    };
    await runtimeSessionControl.finishExecution(session.id, finalRun);
    await clearControlFence(session.id, finalRun.id, parkedReason, control.runtimeControl);
    await runtimeSessionControl.sessionPatch(session.id, `recovery:${session.id}:${finalRun.id}`, {
      status: parked.status,
      activeRunId: null,
      pendingResumeToken: parked.pendingResumeToken,
      blockedReason: parked.blockedReason,
      completedAt: null,
      updatedAt: finalRun.completedAt,
      sessionMetadata: { runtimeControl: null },
    });
    if (local) {
      try {
        agentRuntimeStore.updateRun(finalRun.id, finalRun);
        agentRuntimeStore.updateSession(session.id, {
          status: parked.status,
          activeRunId: null,
          pendingResumeToken: parked.pendingResumeToken,
          blockedReason: parked.blockedReason,
          updatedAt: finalRun.completedAt!,
          sessionMetadata: { ...(local.sessionMetadata ?? {}), runtimeControl: null },
        });
      } catch {
      }
    }
  } else {
    
    await settleAbandonedExecution(session.id, reason);
    await settleRuntimeFence(
      session.id,
      session,
      reason,
      await releaseLeases(session.id, unresolved),
      control.runtimeControl,
    );
  }
  await agentRuntimeStore.flushSession(sessionId);
  return { reviewed: 1, resumable: [], projected: true };
}


export async function recoverRuntime(
  hostId: string,
  includeCurrentHost = false,
): Promise<{ reviewed: number; resumable: string[] }> {
  const { runtimeSessionControl } = await import("./sidecar/runtime-session-control.js");
  const sessions = await runtimeSessionControl.listSessionProjection() as AgentSession[];
  let cursor = 0;
  let reviewed = 0;
  const worker = async () => {
    while (cursor < sessions.length) {
      const session = sessions[cursor++];
      reviewed += (await recoverRuntimeSession(hostId, session.id, includeCurrentHost)).reviewed;
    }
  };
  await Promise.all([worker(), worker()]);
  return { reviewed, resumable: [] };
}
