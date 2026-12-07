import type { AgentSession } from "../../../adapters/transport/agentRuntime";
import type { SessionLiveEvent } from "../../../adapters/transport/sessionLive";
import type { SessionDetailCacheEntry } from "./agentSessionStore";
import { releaseStoppedRunAdmission, stoppedRunAdmissionAt } from "./submitConversationMessage";

type RunHistory = Pick<SessionDetailCacheEntry, "runs" | "steps" | "toolCalls" | "permissions">
  & Partial<Pick<SessionDetailCacheEntry, "timelineRuns" | "timelineSteps" | "timelineToolCalls">>;
const ACTIVE = new Set(["queued", "running", "waiting_permission", "waiting_input", "blocked"]);

/** Retain run identities after Stop so delayed live records cannot revive them. */
export class SessionRunStopFence {
  private readonly stopped = new Map<string, { at: string; stepIds: Set<string> }>();
  private readonly stoppedStepIds = new Set<string>();

  stop(session: Pick<AgentSession, "activeRunId">, steps: RunHistory["steps"], at: string, streamingStepId?: string | null): void {
    if (!session.activeRunId) return;
    const existing = this.stopped.get(session.activeRunId);
    const stepIds = existing?.stepIds ?? new Set<string>();
    for (const step of steps) if (step.runId === session.activeRunId) stepIds.add(step.id);
    if (streamingStepId) stepIds.add(streamingStepId);
    for (const id of stepIds) this.stoppedStepIds.add(id);
    this.stopped.set(session.activeRunId, { at: existing?.at ?? at, stepIds });
    if (this.stopped.size > 128) {
      const oldest = this.stopped.keys().next().value;
      if (oldest) this.release(oldest);
    }
  }

  release(runId: string | null): void {
    if (!runId) return;
    releaseStoppedRunAdmission(runId);
    for (const id of this.stopped.get(runId)?.stepIds ?? []) this.stoppedStepIds.delete(id);
    this.stopped.delete(runId);
  }

  clear(): void { this.stopped.clear(); this.stoppedStepIds.clear(); }

  isStoppedRun(runId: string): boolean { return this.stopped.has(runId); }

  rejectsSession(session: Pick<AgentSession, "activeRunId">): boolean {
    return Boolean(session.activeRunId && this.stopped.has(session.activeRunId));
  }

  rejectsEvent(event: SessionLiveEvent): boolean {
    const run = event.type === "runtime_snapshot" || event.type === "runtime_state" ? event.run : undefined;
    const stoppedAt = run ? stoppedRunAdmissionAt(run) : undefined;
    if (run && stoppedAt) this.stop({ activeRunId: run.id }, [], stoppedAt);
    let runId: string | null | undefined = "runId" in event ? event.runId : undefined;
    if (event.type === "runtime_snapshot") runId ??= event.run?.id ?? event.session.activeRunId;
    else if (event.type === "runtime_state") runId ??= event.run?.id ?? event.patch.activeRunId;
    else if (event.type === "step_started") runId ??= event.step?.runId;
    else if (event.type === "tool_call" || event.type === "tool_result") runId ??= event.toolCall.runId;
    else if (event.type === "permission_updated") runId ??= event.permission.runId;
    const stop = runId ? this.stopped.get(runId) : undefined;
    if (stop) {
      if ("stepId" in event && event.stepId) {
        stop.stepIds.add(event.stepId);
        this.stoppedStepIds.add(event.stepId);
      }
      return true;
    }
    return "stepId" in event && Boolean(event.stepId && this.stoppedStepIds.has(event.stepId));
  }

  settleHistory<T extends RunHistory>(history: T): T {
    if (this.stopped.size === 0) return history;
    const settleRun = (run: RunHistory["runs"][number]): RunHistory["runs"][number] => {
      const stop = this.stopped.get(run.id);
      return stop && ACTIVE.has(run.status)
        ? { ...run, status: "interrupted", completedAt: stop.at, stopReason: "Stopped by user." } : run;
    };
    const settleStep = (step: RunHistory["steps"][number]): RunHistory["steps"][number] => {
      const stop = this.stopped.get(step.runId);
      return stop && ACTIVE.has(step.status)
        ? { ...step, status: "cancelled", completedAt: stop.at, finishReason: "cancelled" } : step;
    };
    const settleTool = (tool: RunHistory["toolCalls"][number]): RunHistory["toolCalls"][number] => {
      const stop = tool.runId ? this.stopped.get(tool.runId) : undefined;
      return stop && ["pending", "running", "blocked"].includes(tool.status)
        ? { ...tool, status: "cancelled", endedAt: stop.at } : tool;
    };
    return {
      ...history,
      runs: history.runs.map(settleRun),
      steps: history.steps.map(settleStep),
      toolCalls: history.toolCalls.map(settleTool),
      ...(history.timelineRuns ? { timelineRuns: history.timelineRuns.map(settleRun) } : {}),
      ...(history.timelineSteps ? { timelineSteps: history.timelineSteps.map(settleStep) } : {}),
      ...(history.timelineToolCalls ? { timelineToolCalls: history.timelineToolCalls.map(settleTool) } : {}),
      permissions: history.permissions.map(permission => {
        const stop = permission.runId ? this.stopped.get(permission.runId) : undefined;
        return stop && !permission.resolvedAt
          ? { ...permission, userReply: "reject", resolvedAt: stop.at, resumeToken: null } : permission;
      }),
    };
  }
}

export function stoppedSessionPatch(session: AgentSession, at: string): Partial<AgentSession> {
  return {
    status: "interrupted", activeRunId: null, pendingResumeToken: null,
    blockedReason: null, updatedAt: at, completedAt: at,
    sessionMetadata: { ...session.sessionMetadata, manualStop: { at, reason: "Stopped by user." } },
  };
}
