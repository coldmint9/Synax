import type { AgentGoalState, AgentSession } from "../../adapters/transport/agentRuntime";

const BUCKET_MS = 30_000;

let bucket = Math.floor(Date.now() / BUCKET_MS);
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function publish(): void {
  const next = Math.floor(Date.now() / BUCKET_MS);
  if (next === bucket) return;
  bucket = next;
  for (const listener of listeners) listener();
}


export function goalClockSnapshot(): number {
  return bucket * BUCKET_MS;
}

export function subscribeGoalClock(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === null) {
    bucket = Math.floor(Date.now() / BUCKET_MS);
    timer = setInterval(publish, BUCKET_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export const subscribeIdleGoalClock = () => () => {};

type SessionTiming = Pick<AgentSession, "status" | "activeRunId" | "sessionMetadata">;

export function goalIsExecuting(session: SessionTiming, goal: AgentGoalState): boolean {
  const timing = session.sessionMetadata?.goalTiming;
  return goal.status === "active" && session.status === "running" && Boolean(session.activeRunId) &&
    timing?.runId === session.activeRunId && typeof timing.runningSinceMs === "number";
}


export function goalElapsedMs(session: SessionTiming, goal: AgentGoalState, now: number): number {
  const timing = session.sessionMetadata?.goalTiming;
  const elapsed = timing?.elapsedMs ?? 0;
  return goalIsExecuting(session, goal) && timing?.runningSinceMs != null
    ? elapsed + Math.max(0, now - timing.runningSinceMs)
    : elapsed;
}
