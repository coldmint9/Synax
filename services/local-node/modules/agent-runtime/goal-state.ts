import * as z from "zod/v4";










export const GOAL_VERSION = 2 as const;

export const DEFAULT_MAX_ROUNDS = 20;
export const MAX_ROUNDS_LIMIT = 200;

export const MAX_IDLE_ROUNDS = 3;
const NOTE_LIMIT = 4_000;
const TEXT_LIMIT = 16_000;

export const GOAL_STATUSES = ["active", "paused", "done", "blocked"] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

const text = z.string().trim().min(1);

export const goalSchema = z.object({
  version: z.literal(GOAL_VERSION),
  objective: text,
  
  doneWhen: text.nullable(),
  acceptanceCriteria: z.array(text).min(1).max(24).optional(),
  status: z.enum(GOAL_STATUSES),
  
  rounds: z.number().int().min(0),
  maxRounds: z.number().int().min(1).max(MAX_ROUNDS_LIMIT),
  
  idleRounds: z.number().int().min(0),
  
  lastRunId: z.string().optional(),
  
  lastActivity: z.string().optional(),
  
  check: z.object({ note: text, at: z.string() }).optional(),
  
  reason: z.string().optional(),
  




  summary: z.object({ status: z.enum(["pending", "written"]), at: z.string() }).optional(),
  updatedAt: z.string(),
});
export type GoalState = z.infer<typeof goalSchema>;

const clip = (value: string, limit = NOTE_LIMIT) => {
  const trimmed = value.trim();
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit)}…`;
};

export function createGoal(objective: string, now: string, options: { doneWhen?: string | null; maxRounds?: number } = {}): GoalState {
  return goalSchema.parse({
    version: GOAL_VERSION,
    objective: clip(objective || "(empty objective)", TEXT_LIMIT),
    doneWhen: options.doneWhen?.trim() ? clip(options.doneWhen, TEXT_LIMIT) : null,
    status: "active",
    rounds: 0,
    maxRounds: options.maxRounds ?? DEFAULT_MAX_ROUNDS,
    idleRounds: 0,
    updatedAt: now,
  });
}


const LEGACY_STATUS: Record<string, { status: GoalStatus; reason?: string }> = {
  planning: { status: "paused", reason: "Migrated from the previous goal mode. Press resume to keep working on it." },
  executing: { status: "paused", reason: "Migrated from the previous goal mode. Press resume to keep working on it." },
  completed: { status: "done" },
  blocked: { status: "blocked" },
  budget_exhausted: { status: "blocked" },
  cancelled: { status: "paused" },
};







export function readGoal(metadata: Record<string, unknown> | null | undefined, now = new Date().toISOString()): GoalState | null {
  const raw = metadata?.goal;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const current = goalSchema.safeParse(raw);
  if (current.success) return current.data;
  const legacy = raw as Record<string, unknown>;
  if (legacy.version === GOAL_VERSION) return null;
  const objective = typeof legacy.objective === "string" && legacy.objective.trim() ? legacy.objective : null;
  const mapped = typeof legacy.status === "string" ? LEGACY_STATUS[legacy.status] : undefined;
  if (!objective || !mapped) return null;
  const plan = metadata?.plan as { acceptanceCriteria?: unknown } | undefined;
  const criteria = Array.isArray(plan?.acceptanceCriteria)
    ? plan.acceptanceCriteria.filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
    : [];
  const evidence = Array.isArray(legacy.acceptanceEvidence)
    ? (legacy.acceptanceEvidence as Array<{ criterion?: unknown; summary?: unknown }>)
        .map(item => [item.criterion, item.summary].filter(value => typeof value === "string" && value.trim()).join(": "))
        .filter(Boolean)
        .join("\n")
    : "";
  const reason = typeof legacy.reason === "string" && legacy.reason.trim() ? legacy.reason.trim() : mapped.reason;
  const goal = createGoal(objective, now, { doneWhen: criteria.length ? criteria.map(item => `- ${item}`).join("\n") : null });
  return goalSchema.parse({
    ...goal,
    status: mapped.status,
    ...(mapped.status === "done" && (evidence || reason) ? { check: { note: clip(evidence || reason!), at: now } } : {}),
    ...(mapped.status !== "done" && reason ? { reason: clip(reason) } : {}),
  });
}


export function goalRunsOnItsOwn(goal: GoalState | null): goal is GoalState {
  return goal?.status === "active";
}






export function applyUserTurn(goal: GoalState | null, message: string, now: string): GoalState {
  
  
  if (!goal || goal.status === "done") return createGoal(message, now, { maxRounds: goal?.maxRounds });
  if (goal.status === "active") return { ...goal, idleRounds: 0, updatedAt: now };
  return resumeGoal(goal, now);
}


export function resumeGoal(goal: GoalState, now: string): GoalState {
  const next: GoalState = { ...goal, status: "active", rounds: 0, idleRounds: 0, updatedAt: now };
  delete next.reason;
  delete next.summary;
  return next;
}

export function pauseGoal(goal: GoalState, now: string, reason = "Paused by the user."): GoalState {
  if (goal.status !== "active") return goal;
  return { ...goal, status: "paused", reason: clip(reason), updatedAt: now };
}


export function editGoal(
  goal: GoalState,
  patch: { objective?: string; doneWhen?: string | null; maxRounds?: number },
  now: string,
): GoalState {
  const doneWhen = patch.doneWhen === undefined ? goal.doneWhen : patch.doneWhen?.trim() ? clip(patch.doneWhen, TEXT_LIMIT) : null;
  return goalSchema.parse({
    ...goal,
    ...(patch.objective !== undefined ? { objective: clip(patch.objective, TEXT_LIMIT) } : {}),
    ...(doneWhen !== goal.doneWhen ? { doneWhen, acceptanceCriteria: undefined } : {}),
    ...(patch.maxRounds !== undefined ? { maxRounds: patch.maxRounds } : {}),
    updatedAt: now,
  });
}

export type GoalReport =
  | { action: "define"; doneWhen?: string; acceptanceCriteria?: string[] }
  | { action: "check"; note: string }
  | { action: "done"; evidence: string }
  | { action: "blocked"; reason: string };






export function applyModelReport(goal: GoalState, report: GoalReport, now: string): GoalState {
  if (goal.status !== "active")
    throw new Error(`The goal is ${goal.status}; it accepts no updates until the user resumes it.`);
  switch (report.action) {
    case "define": {
      if (goal.doneWhen) {
        if (goal.acceptanceCriteria || !report.acceptanceCriteria || (report.doneWhen && report.doneWhen !== goal.doneWhen))
          throw new Error("The done-condition is already set. Only the user can change it; work toward it as written.");
        return { ...goal, acceptanceCriteria: [...new Set(report.acceptanceCriteria)], updatedAt: now };
      }
      if (!report.doneWhen?.trim()) throw new Error("doneWhen must be a concrete, checkable condition.");
      return {
        ...goal,
        doneWhen: clip(report.doneWhen, TEXT_LIMIT),
        ...(report.acceptanceCriteria ? { acceptanceCriteria: [...new Set(report.acceptanceCriteria)] } : {}),
        updatedAt: now,
      };
    }
    case "check":
      if (!report.note.trim()) throw new Error("A check needs a note: what you checked and what it showed.");
      return { ...goal, check: { note: clip(report.note), at: now }, updatedAt: now };
    case "done": {
      if (!goal.doneWhen)
        throw new Error('Define the done-condition first (action "define"), then show it is met.');
      if (report.evidence.trim().length < 10)
        throw new Error("Done needs evidence against the done-condition: the commands you ran, their results, or what you observed.");
      const next: GoalState = {
        ...goal,
        status: "done",
        check: { note: clip(report.evidence), at: now },
        summary: { status: "pending", at: now },
        updatedAt: now,
      };
      delete next.reason;
      return next;
    }
    case "blocked":
      if (!report.reason.trim()) throw new Error("Blocked needs the concrete reason and what the user must do.");
      return { ...goal, status: "blocked", reason: clip(report.reason), updatedAt: now };
  }
}






export function recordRound(goal: GoalState, round: { runId: string; activity: string }, now: string): GoalState {
  if (goal.status !== "active" || goal.lastRunId === round.runId) return goal;
  const idle = !round.activity || round.activity === goal.lastActivity;
  const next: GoalState = {
    ...goal,
    rounds: goal.rounds + 1,
    idleRounds: idle ? goal.idleRounds + 1 : 0,
    lastRunId: round.runId,
    ...(round.activity ? { lastActivity: round.activity } : {}),
    updatedAt: now,
  };
  if (next.idleRounds >= MAX_IDLE_ROUNDS)
    return { ...next, status: "paused", reason: `No new progress in ${next.idleRounds} rounds in a row. Paused so it does not spin; resume or send guidance to continue.` };
  if (next.rounds >= next.maxRounds)
    return { ...next, status: "paused", reason: `Reached the limit of ${next.maxRounds} rounds without meeting the done-condition. Resume to grant another ${next.maxRounds} rounds.` };
  return next;
}


export function goalNeedsSummary(goal: GoalState | null | undefined): boolean {
  return goal?.status === "done" && goal.summary?.status === "pending";
}


export function markSummaryWritten(goal: GoalState, now: string): GoalState {
  if (!goalNeedsSummary(goal)) return goal;
  return { ...goal, summary: { status: "written", at: now }, updatedAt: now };
}


export interface GoalSessionFacts {
  parentSessionId?: string | null;
  status?: string;
  sessionMetadata?: Record<string, unknown> | null;
}

function rootGoal(session: GoalSessionFacts): GoalState | null {
  if (session.parentSessionId || session.sessionMetadata?.mode !== "goal") return null;
  return readGoal(session.sessionMetadata);
}





export function goalWaitsForUser(session: GoalSessionFacts): boolean {
  const goal = rootGoal(session);
  if (goalNeedsSummary(goal)) return false;
  return Boolean(goal && goal.status !== "active");
}






export function goalAwaitsContinuation(session: GoalSessionFacts): boolean {
  if (session.status !== "completed" || session.sessionMetadata?.manualStop) return false;
  const goal = rootGoal(session);
  return goalRunsOnItsOwn(goal) || goalNeedsSummary(goal);
}
