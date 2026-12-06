









import { createHash } from "node:crypto";

export const THREAD_WAIT_TICK_SEC_MIN = 30;
export const THREAD_WAIT_TICK_SEC_MAX = 3600;
export const THREAD_WAIT_DEADLINE_SEC_DEFAULT = 24 * 3600;
export const THREAD_WAIT_DEADLINE_SEC_MAX = 7 * 24 * 3600;
export const THREAD_WAIT_PREDICATE_MAX = 500;

export interface FlowThreadWait {
  pausedAt?: string;
  scheduled?: {
    instruction: string;
    mode?: "remind" | "execute";
    sourceMessageId: string;
    projectId: string;
    firstAt: string;
    repeat?: "daily" | "weekly";
    assigneeAgentIds?: string[];
  };
  key: string;
  threadIds: string[];
  
  until: string;
  
  predicate?: string;
  
  deadlineAt?: string;
  
  intervalSec?: number;
  
  evidenceKey?: string;
}

export type WaitTickKind = "event" | "heartbeat" | "final";

export type WaitTickDecision =
  | { action: "hold" }
  | { action: "event-wake" }
  | { action: "heartbeat-wake"; rearmUntil: string }
  | { action: "final-wake" };

export function clampWaitTickSec(value: number): number {
  if (!Number.isFinite(value)) return 600;
  return Math.min(THREAD_WAIT_TICK_SEC_MAX, Math.max(THREAD_WAIT_TICK_SEC_MIN, Math.trunc(value)));
}

export function clampWaitDeadlineSec(value: number): number {
  if (!Number.isFinite(value)) return THREAD_WAIT_DEADLINE_SEC_DEFAULT;
  return Math.min(THREAD_WAIT_DEADLINE_SEC_MAX, Math.max(THREAD_WAIT_TICK_SEC_MIN, Math.trunc(value)));
}

export function threadWaitKey(threadIds: readonly string[]): string {
  return createHash("sha256").update([...threadIds].sort().join(",")).digest("hex").slice(0, 12);
}

export function waitEvidenceKey(
  threads: ReadonlyArray<{
    threadId: string;
    status: string;
    updatedAt?: string;
    closedAt?: string;
    latest?: {
      runId: string;
      outcome: string;
      at: string;
      checks: ReadonlyArray<{ id: string; status: string }>;
      unpassedChecks?: readonly string[];
      missingChecks?: readonly string[];
    } | null;
  }>,
): string {
  return JSON.stringify(
    [...threads]
      .sort((a, b) => a.threadId.localeCompare(b.threadId))
      .map((thread) => [
        thread.threadId,
        thread.status,
        thread.updatedAt ?? "",
        thread.closedAt ?? "",
        thread.latest
          ? [
              thread.latest.runId,
              thread.latest.outcome,
              thread.latest.at,
              thread.latest.checks.map((check) => [check.id, check.status]),
              thread.latest.unpassedChecks ?? [],
              thread.latest.missingChecks ?? [],
            ]
          : null,
      ]),
  );
}









export function decideWaitTick(input: {
  wait: FlowThreadWait;
  nowMs: number;
  evidenceKey: string;
}): WaitTickDecision {
  const { wait, nowMs, evidenceKey } = input;
  if (wait.evidenceKey && wait.evidenceKey !== evidenceKey) return { action: "event-wake" };
  const untilMs = Date.parse(wait.until);
  if (!Number.isFinite(untilMs) || nowMs < untilMs) return { action: "hold" };
  const deadlineMs = wait.deadlineAt ? Date.parse(wait.deadlineAt) : Number.NaN;
  const periodic = Boolean(wait.predicate?.trim()) || Number.isFinite(deadlineMs);
  if (periodic && Number.isFinite(deadlineMs) && nowMs < deadlineMs) {
    const intervalMs = clampWaitTickSec(wait.intervalSec ?? THREAD_WAIT_TICK_SEC_MAX) * 1000;
    return { action: "heartbeat-wake", rearmUntil: new Date(Math.min(nowMs + intervalMs, deadlineMs)).toISOString() };
  }
  
  
  
  if (periodic && !Number.isFinite(deadlineMs)) {
    const intervalMs = clampWaitTickSec(wait.intervalSec ?? THREAD_WAIT_TICK_SEC_MAX) * 1000;
    return { action: "heartbeat-wake", rearmUntil: new Date(nowMs + intervalMs).toISOString() };
  }
  return { action: "final-wake" };
}

export function waitTickKind(action: WaitTickDecision["action"]): WaitTickKind | undefined {
  if (action === "event-wake") return "event";
  if (action === "heartbeat-wake") return "heartbeat";
  if (action === "final-wake") return "final";
  return undefined;
}

export function waitTimerText(wait: FlowThreadWait, kind: WaitTickKind): string {
  const ids = wait.threadIds.join("、");
  const predicate = wait.predicate?.trim() ? `完成判定：${wait.predicate.trim()}。不得放宽判定。` : "";
  const deadline = wait.deadlineAt ? `截止时间 ${wait.deadlineAt}。` : "";
  if (kind === "event") {
    return [`事项 ${ids} 有新结果或检查变化。`, predicate, "请先对照判定检查证据；有进展再动手。"].filter(Boolean).join("");
  }
  if (kind === "heartbeat") {
    return [
      `巡检到期：事项 ${ids} 没有新结果。`,
      predicate,
      deadline,
      "先对照判定检查证据。没有新证据不要对用户说话，不要新开事项，也不要放宽判定。",
    ].filter(Boolean).join("");
  }
  return [
    `等待到期：事项 ${ids} 还没有新结果。`,
    predicate,
    deadline,
    predicate || deadline ? "请先对照判定检查证据。没有新证据不要新开事项，也不要放宽判定。" : "",
  ].filter(Boolean).join("");
}

export function isPeriodicWait(wait: Pick<FlowThreadWait, "predicate" | "deadlineAt">): boolean {
  return Boolean(wait.predicate?.trim()) || Boolean(wait.deadlineAt);
}
