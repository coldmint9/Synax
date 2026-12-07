









export type SessionStatusTone = "warning" | "danger" | "running" | "success";

export const SESSION_STATUS_TONE_ORDER: readonly SessionStatusTone[] = [
  "warning",
  "danger",
  "running",
  "success",
];

const TONE_BY_STATUS: Record<string, SessionStatusTone> = {
  failed: "danger",
  
  waiting_permission: "warning",
  waiting_input: "warning",
  running: "running",
  stopping: "running",
  queued: "running",
  completed: "success",
  // Stopped runs are neither pending nor in flight and add no dot.
};


const READ_ONCE_STATUSES = new Set<string>(["completed", "failed"]);

export function sessionStatusTone(status: string): SessionStatusTone | null {
  return TONE_BY_STATUS[status] ?? null;
}

export interface SessionDotState {
  status: string;
  
  unread: boolean;
  
  compacting?: boolean;
}







export function sessionStatusDot(state: SessionDotState): SessionStatusTone | null {
  if (state.compacting) return "running";
  const tone = sessionStatusTone(state.status);
  if (!tone) return null;
  if (READ_ONCE_STATUSES.has(state.status) && !state.unread) return null;
  return tone;
}

export type SessionStatusCounts = Partial<Record<SessionStatusTone, number>>;


export function summarizeSessionDots(
  states: Iterable<SessionDotState>,
): SessionStatusCounts {
  const counts: SessionStatusCounts = {};
  for (const state of states) {
    const tone = sessionStatusDot(state);
    if (!tone) continue;
    counts[tone] = (counts[tone] ?? 0) + 1;
  }
  return counts;
}


export function orderedSessionStatusTones(
  counts: SessionStatusCounts,
): SessionStatusTone[] {
  return SESSION_STATUS_TONE_ORDER.filter((tone) => (counts[tone] ?? 0) > 0);
}
