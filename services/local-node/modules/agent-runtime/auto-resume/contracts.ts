import type { AgentSession } from "../contracts.js";
import { isIndependentSubagent } from "../side-chat-contract.js";
import { goalAwaitsContinuation, goalWaitsForUser } from "../goal-state.js";








export type AutoResumeCause = "restart" | "network" | "manual";








export type AutoResumePhase = "queued" | "retrying" | "waiting_network";

export interface AutoResumeRecord {
  sessionId: string;
  projectId: string;
  cause: AutoResumeCause;
  phase: AutoResumePhase;
  
  attempts: number;
  
  networkWaits: number;
  enqueuedAt: string;
  updatedAt: string;
  nextAttemptAt: string | null;
  lastError: string | null;
}


export interface AutoResumeItem extends AutoResumeRecord {
  title: string | null;
}

export interface AutoResumeSnapshot {
  online: boolean;
  items: AutoResumeItem[];
}

export interface AutoResumePatch {
  phase: AutoResumePhase;
  attempts: number;
  nextAttemptAt: string | null;
  online: boolean;
}


export const AUTO_RESUME_START_DELAY_MS = 6_000;
export const AUTO_RESUME_MAX_ATTEMPTS = 6;
export const AUTO_RESUME_MAX_SESSIONS = 12;
export const AUTO_RESUME_JOURNAL_LIMIT = 64;
export const AUTO_RESUME_CONCURRENCY = 2;

export const AUTO_RESUME_MAX_AGE_MS = 12 * 60 * 60 * 1_000;
export const AUTO_RESUME_MAX_BACKOFF_MS = 15 * 60 * 1_000;
const BACKOFF_STEPS_MS = [15_000, 45_000, 120_000, 300_000, 600_000, 900_000];





const NETWORK_FAILURE_PATTERNS = [
  /ENOTFOUND/i,
  /EAI_AGAIN/i,
  /ECONNREFUSED/i,
  /ECONNRESET/i,
  /ECONNABORTED/i,
  /ETIMEDOUT/i,
  /EHOSTUNREACH/i,
  /ENETUNREACH/i,
  /ENETDOWN/i,
  /EPIPE/i,
  /UND_ERR/i,
  /fetch failed/i,
  /getaddrinfo/i,
  /socket hang up/i,
  /network error/i,
  /connection error/i,
  /connection (?:refused|reset|closed)/i,
  
  /error sending request/i,
  /error trying to connect/i,
  /dns error/i,
  /failed to lookup address/i,
  /nodename nor servname/i,
  /tcp connect error/i,
  
  /error decoding response body/i,
  /incomplete message/i,
  /unexpected end of (?:stream|file)/i,
  /i\/o timeout/i,
  /no route to host/i,
  /network is unreachable/i,
  /connection timed out/i,
  /operation timed out/i,
  /connection closed before message completed/i,
  /request timed out/i,
  /deadline exceeded/i,
  /temporarily unavailable/i,
  /\bHTTP (?:429|500|502|503|504)\b/i,
  /\b(?:502|503|504) (?:Bad Gateway|Service Unavailable|Gateway Timeout)\b/i,
];


const USER_STOP_PATTERNS = [
  /User requested session stop/i,
  /Session archived by user/i,
  /deleted by user/i,
  /Archived by user/i,
];

const RESUMABLE_SETTLED = new Set(["interrupted", "paused"]);
const LEFTOVER_ACTIVE = new Set(["running", "queued", "stopping"]);

export function isNetworkFailure(reason: unknown): boolean {
  const text = typeof reason === "string" ? reason : "";
  if (!text.trim()) return false;
  return NETWORK_FAILURE_PATTERNS.some((pattern) => pattern.test(text));
}

export function isUserStopReason(reason: unknown): boolean {
  const text = typeof reason === "string" ? reason : "";
  if (!text.trim()) return false;
  return USER_STOP_PATTERNS.some((pattern) => pattern.test(text));
}






export function isUserStoppedSession(session: {
  blockedReason?: string | null;
  resultSummary?: string | null;
  sessionMetadata?: Record<string, unknown> | null;
}): boolean {
  if (session.sessionMetadata?.manualStop) return true;
  return (
    isUserStopReason(session.blockedReason) || isUserStopReason(session.resultSummary)
  );
}


export function autoResumeBackoffMs(attempts: number): number {
  const index = Math.max(0, Math.min(attempts - 1, BACKOFF_STEPS_MS.length - 1));
  return BACKOFF_STEPS_MS[index] ?? AUTO_RESUME_MAX_BACKOFF_MS;
}






export function autoResumeNetworkCooldownMs(networkWaits: number): number {
  const steps = [30_000, 60_000, 120_000, 300_000];
  return steps[Math.min(Math.max(networkWaits - 1, 0), steps.length - 1)] ?? 300_000;
}

export type ResumeDecision =
  | { resume: false }
  | { resume: true; cause: AutoResumeCause };

const SKIP: ResumeDecision = { resume: false };


const FINISHED_PARENT_STATUSES = new Set(["completed", "cancelled", "failed", "blocked"]);

const SETTLED_TASK_STATES = new Set(["completed", "failed", "cancelled", "interrupted"]);








export function childTaskSettled(session: AgentSession): boolean {
  const state = (session.sessionMetadata?.subagentTask as { state?: unknown } | undefined)?.state;
  return typeof state === "string" && SETTLED_TASK_STATES.has(state);
}








export function parentStillNeedsChild(
  parent: AgentSession | undefined,
  child?: AgentSession,
): boolean {
  if (!parent) return false;
  if (parent.sessionMetadata?.archivedAt || parent.sessionMetadata?.deletedAt) return false;
  
  if (child && isIndependentSubagent(child)) return true;
  if (parent.sessionMetadata?.manualStop) return false;
  return !FINISHED_PARENT_STATUSES.has(parent.status);
}





export const awaitsGoalDecision = goalWaitsForUser;
export { goalAwaitsContinuation };









export function planSessionResume(
  session: AgentSession,
  options: { now?: number; maxAgeMs?: number; parent?: AgentSession } = {},
): ResumeDecision {
  if (session.sessionMetadata?.archivedAt || session.sessionMetadata?.deletedAt)
    return SKIP;
  if (session.sessionMetadata?.subagentKind === "side-chat") return SKIP;
  if (awaitsGoalDecision(session)) return SKIP;
  
  if (session.parentSessionId) {
    if (childTaskSettled(session)) return SKIP;
    if (!parentStillNeedsChild(options.parent, session)) return SKIP;
  }

  const status = session.status;
  const reason = session.blockedReason ?? "";
  const goalRoundPending = goalAwaitsContinuation(session);

  if ((status === "completed" && !goalRoundPending) || status === "cancelled") return SKIP;
  if (status === "waiting_permission" || status === "waiting_input") return SKIP;

  const now = options.now ?? Date.now();
  const maxAge = options.maxAgeMs ?? AUTO_RESUME_MAX_AGE_MS;
  const updatedAt = Date.parse(session.updatedAt);
  
  if (Number.isFinite(updatedAt) && now - updatedAt > maxAge) return SKIP;

  if (isUserStoppedSession(session)) return SKIP;

  if (status === "failed") {
    return isNetworkFailure(reason) ? { resume: true, cause: "network" } : SKIP;
  }
  if (RESUMABLE_SETTLED.has(status)) {
    return { resume: true, cause: isNetworkFailure(reason) ? "network" : "restart" };
  }
  if (LEFTOVER_ACTIVE.has(status)) return { resume: true, cause: "restart" };
  if (goalRoundPending) return { resume: true, cause: "restart" };
  return SKIP;
}


export function clearsAutoResume(
  status: string | undefined,
  reason: string | null | undefined,
): boolean {
  if (status === "completed" || status === "cancelled") return true;
  if (status === "failed") return !isNetworkFailure(reason);
  if (status === "paused" || status === "interrupted")
    return isUserStopReason(reason);
  return false;
}

export function resumeDecisionForPatch(
  status: string | undefined,
  reason: string | null | undefined,
): AutoResumeCause | null {
  if (status === "failed") return isNetworkFailure(reason) ? "network" : null;
  if (status === "paused" || status === "interrupted") {
    if (isUserStopReason(reason)) return null;
    return isNetworkFailure(reason) ? "network" : "restart";
  }
  return null;
}
