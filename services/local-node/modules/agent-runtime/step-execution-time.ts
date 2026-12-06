import type { AgentRunStep } from "./contracts.js";



















export interface TimeSpan {
  start: number;
  end: number;
}


const FORCED_STOP_FINISH_REASONS = new Set([
  "runtime_restart",
  "execution_stopped",
  "history_restored",
]);

export function isParkedStep(step: Pick<AgentRunStep, "status" | "metadata"> | null | undefined): boolean {
  if (!step) return false;
  if (isAwaitingUser(step)) return true;
  return step.metadata?.awaitingSubagents === true;
}







export function isAwaitingUser(step: Pick<AgentRunStep, "status"> | null | undefined): boolean {
  if (!step) return false;
  return step.status === "waiting_input" || step.status === "waiting_permission";
}

const toMs = (value: unknown): number | null => {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

const nonNegative = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;


export function mergeTimeSpans(spans: readonly TimeSpan[]): TimeSpan[] {
  const sorted = spans
    .filter(
      (span) =>
        Number.isFinite(span.start) && Number.isFinite(span.end) && span.end > span.start,
    )
    .sort((a, b) => a.start - b.start);
  const merged: TimeSpan[] = [];
  for (const span of sorted) {
    const last = merged.at(-1);
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else merged.push({ start: span.start, end: span.end });
  }
  return merged;
}


export function coveredDurationMs(spans: readonly TimeSpan[]): number {
  return mergeTimeSpans(spans).reduce((sum, span) => sum + (span.end - span.start), 0);
}


export function subtractTimeSpans(
  base: readonly TimeSpan[],
  holes: readonly TimeSpan[],
): TimeSpan[] {
  const mergedHoles = mergeTimeSpans(holes);
  if (mergedHoles.length === 0) return mergeTimeSpans(base);
  const result: TimeSpan[] = [];
  for (const span of mergeTimeSpans(base)) {
    let cursor = span.start;
    for (const hole of mergedHoles) {
      if (hole.end <= cursor) continue;
      if (hole.start >= span.end) break;
      if (hole.start > cursor) result.push({ start: cursor, end: Math.min(hole.start, span.end) });
      cursor = Math.max(cursor, hole.end);
      if (cursor >= span.end) break;
    }
    if (cursor < span.end) result.push({ start: cursor, end: span.end });
  }
  return result;
}

export interface StepTimingContext {
  



  waitSpans?: readonly TimeSpan[];
  
  lastActivityMs?: number | null;
}








export function stepExecutionSpans(
  step: Pick<AgentRunStep, "status" | "startedAt" | "completedAt" | "finishReason" | "metadata">,
  context: StepTimingContext = {},
): TimeSpan[] {
  const start = toMs(step.startedAt);
  const completed = toMs(step.completedAt);
  if (start === null || completed === null || completed <= start) return [];
  let end = completed;
  const lastActivity =
    typeof context.lastActivityMs === "number" && Number.isFinite(context.lastActivityMs)
      ? context.lastActivityMs
      : toMs(step.metadata?.analyticsLastActiveAt);
  
  if (
    (FORCED_STOP_FINISH_REASONS.has(step.finishReason ?? "") ||
      step.status === "interrupted") &&
    lastActivity !== null &&
    lastActivity > start &&
    lastActivity < end
  ) {
    end = lastActivity;
  }
  const span = { start, end };
  const parkedMs = nonNegative(step.metadata?.analyticsParkedMs);
  const holes: TimeSpan[] = [...(context.waitSpans ?? [])];
  
  if (parkedMs > 0) holes.push({ start: Math.max(start, end - parkedMs), end });
  return subtractTimeSpans([span], holes);
}


export function stepExecutionDurationMs(
  step: Parameters<typeof stepExecutionSpans>[0],
  context: StepTimingContext = {},
): number {
  return coveredDurationMs(stepExecutionSpans(step, context));
}







export function sessionExecutionDurationMs(
  steps: readonly Parameters<typeof stepExecutionSpans>[0][],
  timingFor?: (step: Parameters<typeof stepExecutionSpans>[0]) => StepTimingContext,
): number {
  return coveredDurationMs(
    steps.flatMap((step) => stepExecutionSpans(step, timingFor?.(step) ?? {})),
  );
}


export function openSpan(startedAt: unknown, endedAt: unknown, now = Date.now()): TimeSpan | null {
  const start = toMs(startedAt);
  if (start === null) return null;
  const end = toMs(endedAt) ?? now;
  return end > start ? { start, end } : null;
}

export interface WaitWindow {
  
  ms: number;
  
  since: string | null;
}








export function accumulateWaitWindow(
  prior: WaitWindow,
  waiting: boolean,
  now: number,
): WaitWindow {
  const ms = nonNegative(prior.ms);
  const since = toMs(prior.since);
  if (!waiting) {
    return since === null
      ? { ms, since: null }
      : { ms: ms + Math.max(0, now - since), since: null };
  }
  return { ms, since: since === null ? new Date(now).toISOString() : prior.since };
}
