import type {
  AgentGoalState,
  AgentGoalStatus,
} from "../../adapters/transport/agentRuntime";
import type { I18nKey } from "../../shared/lib/i18n";










export const GOAL_TEXT_LIMIT = 16_000;
export const GOAL_MAX_ROUNDS_LIMIT = 200;
export const GOAL_DEFAULT_MAX_ROUNDS = 20;

const GOAL_STATUSES: readonly AgentGoalStatus[] = ["active", "paused", "done", "blocked"];

export function readGoalState(
  metadata: Record<string, unknown> | null | undefined,
): AgentGoalState | null {
  const raw = metadata?.goal;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const goal = raw as Partial<AgentGoalState>;
  if (goal.version !== 2) return null;
  if (typeof goal.objective !== "string" || !goal.objective.trim()) return null;
  if (typeof goal.status !== "string" || !GOAL_STATUSES.includes(goal.status as AgentGoalStatus))
    return null;
  if (typeof goal.rounds !== "number" || typeof goal.maxRounds !== "number") return null;
  return goal as AgentGoalState;
}


export const GOAL_STATUS_ICON: Record<AgentGoalStatus, "progress" | "pause" | "done" | "blocked"> = {
  active: "progress",
  paused: "pause",
  done: "done",
  blocked: "blocked",
};


export const GOAL_STATUS_DOT: Record<AgentGoalStatus, string> = {
  active: "var(--success)",
  paused: "var(--warning)",
  done: "var(--accent)",
  blocked: "var(--danger)",
};

export const GOAL_STATUS_PHRASE: Record<AgentGoalStatus, I18nKey> = {
  active: "goalStatusActive",
  paused: "goalStatusPaused",
  done: "goalStatusDone",
  blocked: "goalStatusBlocked",
};

export const GOAL_STATUS_ANNOUNCEMENT: Record<AgentGoalStatus, I18nKey> = {
  active: "goalAnnounceResumed",
  paused: "goalAnnouncePaused",
  done: "goalAnnounceDone",
  blocked: "goalAnnounceBlocked",
};


export const GOAL_PLACEHOLDER: Record<AgentGoalStatus, I18nKey> = {
  active: "goalPlaceholderActive",
  paused: "goalPlaceholderPaused",
  done: "goalPlaceholderDone",
  blocked: "goalPlaceholderBlocked",
};


export const GOAL_MODE_MARK: Record<AgentGoalStatus, I18nKey> = {
  active: "goalModeMarkActive",
  paused: "goalModeMarkPaused",
  done: "goalModeMarkDone",
  blocked: "goalModeMarkBlocked",
};


export const goalCanPause = (status: AgentGoalStatus): boolean => status === "active";


export const goalCanResume = (status: AgentGoalStatus): boolean =>
  status === "paused" || status === "blocked";

export type GoalDurationCopy = {
  key: "goalDurationUnderMinute" | "goalDurationMinutes" | "goalDurationHours" | "goalDurationHoursOnly";
  vars?: Record<string, number>;
};




export function goalDurationCopy(ms: number): GoalDurationCopy {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return { key: "goalDurationUnderMinute" };
  if (minutes < 60) return { key: "goalDurationMinutes", vars: { n: minutes } };
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest
    ? { key: "goalDurationHours", vars: { h: hours, m: rest } }
    : { key: "goalDurationHoursOnly", vars: { h: hours } };
}

export type GoalRounds = {
  used: number;
  max: number;
  
  overLimit: boolean;
};


export function goalRoundsOf(goal: Pick<AgentGoalState, "rounds" | "maxRounds">): GoalRounds {
  const used = Math.max(0, Math.trunc(goal.rounds));
  const max = Math.max(1, Math.trunc(goal.maxRounds));
  return { used, max, overLimit: used > max };
}

export type GoalEditDraft = {
  objective: string;
  doneWhen: string;
  maxRounds: number | null;
};

export type GoalEditError = "objectiveEmpty" | "objectiveTooLong" | "doneWhenTooLong" | "maxRoundsInvalid";






export function goalEditErrors(draft: GoalEditDraft): GoalEditError[] {
  const errors: GoalEditError[] = [];
  if (!draft.objective.trim()) errors.push("objectiveEmpty");
  if (draft.objective.length > GOAL_TEXT_LIMIT) errors.push("objectiveTooLong");
  if (draft.doneWhen.length > GOAL_TEXT_LIMIT) errors.push("doneWhenTooLong");
  const max = draft.maxRounds;
  if (max === null || !Number.isInteger(max) || max < 1 || max > GOAL_MAX_ROUNDS_LIMIT)
    errors.push("maxRoundsInvalid");
  return errors;
}


export const goalLimitBelowUsed = (draft: GoalEditDraft, goal: AgentGoalState): boolean =>
  draft.maxRounds !== null && draft.maxRounds < goal.rounds;
