import type { FlowThreadWait } from "./thread-wait-policy.js";


export function nextChatOccurrence(wait: FlowThreadWait, nowMs: number): string | undefined {
  const spec = wait.scheduled;
  if (!spec) return undefined;
  const due = Date.parse(wait.until);
  if (spec.repeat) {
    const first = new Date(spec.firstAt);
    const next = new Date(nowMs);
    if (spec.repeat === "weekly") next.setDate(next.getDate() + (first.getDay() - next.getDay() + 7) % 7);
    next.setHours(first.getHours(), first.getMinutes(), first.getSeconds(), first.getMilliseconds());
    if (next.getTime() <= nowMs) {
      next.setDate(next.getDate() + (spec.repeat === "weekly" ? 7 : 1));
      next.setHours(first.getHours(), first.getMinutes(), first.getSeconds(), first.getMilliseconds());
    }
    return next.toISOString();
  }
  if (!wait.intervalSec) return undefined;
  const step = wait.intervalSec * 1000;
  return new Date(due + Math.max(1, Math.floor((nowMs - due) / step) + 1) * step).toISOString();
}

export function resumeSchedule(wait: FlowThreadWait, now: string): FlowThreadWait {
  if (!wait.pausedAt) return wait;
  const { pausedAt, ...resumed } = wait;
  const nowMs = Date.parse(now);
  if (wait.scheduled) {
    if (Date.parse(wait.until) <= nowMs) resumed.until = nextChatOccurrence(wait, nowMs) ?? now;
  } else {
    const shift = nowMs - Date.parse(pausedAt);
    resumed.until = new Date(Date.parse(wait.until) + shift).toISOString();
    if (wait.deadlineAt) resumed.deadlineAt = new Date(Date.parse(wait.deadlineAt) + shift).toISOString();
  }
  return resumed;
}
