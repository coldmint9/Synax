import * as z from "zod/v4";
import type { AgentRun, AgentSession } from "./contracts.js";
import { isUserStoppedSession } from "./auto-resume/contracts.js";

const schema = z.object({
  sessionId: z.string(),
  runId: z.string(),
  processId: z.string(),
  cancelled: z.boolean().optional(),
  paused: z.boolean().optional(),
  nextStep: z.string(),
  workId: z.string().nullable(),
  planRevision: z.number().nullable(),
  executionId: z.string().nullable(),
});

export type BackgroundTaskWatch = z.infer<typeof schema>;









export function canRegisterTaskWatch(session: AgentSession, runId: string) {
  return (
    session.activeRunId === runId &&
    session.status === "running" &&
    !session.parentSessionId &&
    !session.sessionMetadata?.runtimeControl
  );
}

export function taskWatchOf(
  session: AgentSession,
): BackgroundTaskWatch | undefined {
  const raw = session.sessionMetadata?.backgroundTaskWatch;
  if (!raw) return;
  const parsed = schema.safeParse(raw);
  if (parsed.success && parsed.data.sessionId === session.id)
    return parsed.data;
}

export function watchPlan(session: AgentSession) {
  const plan = session.sessionMetadata?.plan as
    | { revision?: number; executionId?: string }
    | undefined;
  const activeWorkId = session.sessionMetadata?.activeWorkId;
  return {
    workId: typeof activeWorkId === "string" ? activeWorkId : null,
    planRevision: plan?.revision ?? null,
    executionId: plan?.executionId ?? null,
  };
}

export function watchCanWake(
  session: AgentSession,
  run: AgentRun | null,
  watch: BackgroundTaskWatch,
) {
  const plan = watchPlan(session);
  const goal = session.sessionMetadata?.goal as { status?: string } | undefined;
  const recovered =
    session.status === "interrupted" &&
    run?.status === "interrupted" &&
    Boolean(run.metadata.recovery);
  return (
    !watch.cancelled &&
    !watch.paused &&
    watch.sessionId === session.id &&
    watch.runId === run?.id &&
    !session.activeRunId &&
    !session.pendingResumeToken &&
    !session.parentSessionId &&
    (recovered || ["completed", "interrupted"].includes(session.status)) &&
    !session.sessionMetadata?.runtimeControl &&
    !session.sessionMetadata?.archivedAt &&
    !session.sessionMetadata?.deletedAt &&
    !isUserStoppedSession(session) &&
    !["completed", "blocked", "budget_exhausted", "cancelled"].includes(
      goal?.status ?? "",
    ) &&
    watch.workId === plan.workId &&
    watch.planRevision === plan.planRevision &&
    watch.executionId === plan.executionId
  );
}
