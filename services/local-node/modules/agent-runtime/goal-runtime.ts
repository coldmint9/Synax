import { SUPER_CONTINUATION_PREFIX } from "../../../../packages/contracts/super-coding.js";
import { taskWatchOf } from "./background-task-watch.js";
import type { AgentRun, AgentSession, StreamTurnRequest } from "./contracts.js";
import type { AcceptedRuntimeInput } from "./run-admission.js";
import { agentRuntimeStore as store } from "./session-store.js";
import { interactionService } from "./interaction-service.js";
import { nowIso } from "./runtime-ids.js";
import { AgentValidationError } from "./runtime-errors.js";
import { digest } from "./work-fingerprint.js";
import { workflowMode } from "./workflow-mode.js";
import {
  applyUserTurn,
  editGoal,
  goalNeedsSummary,
  goalRunsOnItsOwn,
  markSummaryWritten,
  pauseGoal,
  readGoal,
  recordRound,
  resumeGoal,
  type GoalState,
} from "./goal-state.js";








export const GOAL_TOOL_ID = "goal.update";


export function isGoalUpdateTool(toolId: string | null | undefined): boolean {
  return toolId === GOAL_TOOL_ID || toolId === "goal_update";
}


export function ownsGoal(session: AgentSession): boolean {
  return !session.parentSessionId && workflowMode(session) === "goal";
}

export function sessionGoal(session: AgentSession): GoalState | null {
  return ownsGoal(session) ? readGoal(session.sessionMetadata) : null;
}

function writeGoal(sessionId: string, previous: GoalState | null, next: GoalState): GoalState {
  if (JSON.stringify(previous) !== JSON.stringify(next))
    store.updateSessionMetadata(sessionId, { goal: next });
  return next;
}


function userAuthored(input: StreamTurnRequest): boolean {
  if (input.messageSource === "system_injection") return false;
  return Boolean(input.message?.trim() || input.contentParts?.length);
}





export function prepareGoalTurn(sessionId: string, input: StreamTurnRequest): GoalState | null {
  const session = store.tryGetSession(sessionId);
  if (!session || !ownsGoal(session) || !userAuthored(input)) return null;
  const previous = readGoal(session.sessionMetadata);
  const message = input.message?.trim() || "(attached input)";
  return writeGoal(sessionId, previous, applyUserTurn(previous, message, nowIso()));
}


export function roundActivity(sessionId: string, runId: string): string {
  const calls = store
    .listRunToolCalls(runId)
    .filter(call => call.sessionId === sessionId && !isGoalUpdateTool(call.toolId))
    .map(call => [call.toolId, call.argsHash, call.status, digest(call.outputRef ?? call.error ?? null)]);
  const steps = (() => {
    try {
      return store.listRunSteps(runId).length;
    } catch {
      return 0;
    }
  })();
  const run = store.getRun(runId);
  const reply = store
    .listMessages(sessionId)
    .filter(message => message.runId === runId && message.role === "assistant")
    .map(message => message.content)
    .join("\n")
    .trim();
  
  if (!calls.length && Math.max(steps, run.currentStep ?? 0) <= 1) return "";
  return digest({ calls, reply });
}






export async function refreshPendingGoalSummary(sessionId: string): Promise<void> {
  const session = store.tryGetSession(sessionId);
  if (!session || !ownsGoal(session) || !goalNeedsSummary(readGoal(session.sessionMetadata))) return;
  await store.hydrateSession(sessionId, true);
}


export function recordGoalRound(sessionId: string, runId: string): GoalState | null {
  const session = store.tryGetSession(sessionId);
  if (!session || !ownsGoal(session)) return null;
  const goal = readGoal(session.sessionMetadata);
  if (!goal) return null;
  const run = store.getRun(runId);
  if (run.sessionId !== sessionId || !["completed", "blocked", "failed", "interrupted"].includes(run.status)) return goal;
  const input = runInput(run);
  if (input?.messageSource === "system_injection" && input.message?.startsWith(SUPER_CONTINUATION_PREFIX))
    return goal;
  if (goalRunsOnItsOwn(goal))
    return writeGoal(sessionId, goal, recordRound(goal, { runId, activity: roundActivity(sessionId, runId) }, nowIso()));
  
  
  if (goalNeedsSummary(goal) && (isGoalSummaryTurn(input) || runClosedWithSummary(sessionId, runId)))
    return writeGoal(sessionId, goal, markSummaryWritten(goal, nowIso()));
  return goal;
}

function runInput(run: AgentRun): { message?: string; messageSource?: string } | undefined {
  return (run.metadata.runtime as AcceptedRuntimeInput | undefined)?.input;
}


function runClosedWithSummary(sessionId: string, runId: string): boolean {
  const run = store.getRun(runId);
  if (isGoalSummaryTurn(runInput(run))) return true;
  const goalCalls = store
    .listRunToolCalls(runId)
    .filter(call => call.sessionId === sessionId && isGoalUpdateTool(call.toolId) && call.status === "completed")
    .sort((a, b) => (a.endedAt ?? a.startedAt).localeCompare(b.endedAt ?? b.startedAt));
  
  
  
  const doneCall = goalCalls
    .filter(call => (call.inputRef as { action?: unknown } | null)?.action === "done"
      || (call.outputRef as { status?: unknown } | null)?.status === "done"
      || toolMessageReportsDone(sessionId, runId, call.id))
    .at(-1)
    ?? goalCalls.at(-1);
  if (!doneCall || run.status !== "completed") return false;
  const doneAt = doneCall.endedAt ?? doneCall.startedAt;
  const doneIndex = store.listRunSteps(runId).find(step => step.id === doneCall.stepId)?.index ?? 0;
  const laterStep = new Set(
    store.listRunSteps(runId).filter(step => step.index > doneIndex).map(step => step.id),
  );
  const replies = store
    .listMessages(sessionId)
    .filter(message => message.runId === runId && message.role === "assistant" && message.content.trim());
  if (replies.some(message => message.stepId && laterStep.has(message.stepId) || isTimestampAfter(message.createdAt, doneAt)))
    return true;
  
  
  
  
  return replies.length === 0 && run.stopReason === "completed";
}

function isTimestampAfter(at: string, earlier: string): boolean {
  const later = Date.parse(at);
  const start = Date.parse(earlier);
  return Number.isFinite(later) && Number.isFinite(start) ? later > start : at > earlier;
}

function toolMessageReportsDone(sessionId: string, runId: string, toolCallId?: string): boolean {
  return store.listMessages(sessionId).some(message => {
    if (message.runId !== runId || message.role !== "tool" || !message.content.trim()) return false;
    if (toolCallId && message.metadata.toolCallId && message.metadata.toolCallId !== toolCallId) return false;
    try {
      return (JSON.parse(message.content) as { status?: unknown }).status === "done";
    } catch {
      return message.content.startsWith("Goal done:");
    }
  });
}

function line(label: string, value: string | null | undefined, limit = 1_200) {
  if (!value?.trim()) return null;
  const trimmed = value.trim();
  return `${label}: ${trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit)}…`}`;
}


export const GOAL_SUMMARY_NUDGE_PREFIX = "The goal is complete. Write a short closing summary the user will read.";


export function goalSummaryNudge(goal: GoalState): string {
  return [
    GOAL_SUMMARY_NUDGE_PREFIX,
    "Cover: what was accomplished against the done-condition, the key changes, and anything still left (if any).",
    "Be concise and concrete. Do not start new work. Do not call goal.update. This is the last automatic turn.",
    line("Objective", goal.objective),
    line("Done when", goal.doneWhen),
    line("Evidence", goal.check?.note, 600),
  ].filter(Boolean).join("\n");
}

export function isGoalSummaryTurn(input: { message?: string; messageSource?: string } | null | undefined): boolean {
  return input?.messageSource === "system_injection" && Boolean(input.message?.startsWith(GOAL_SUMMARY_NUDGE_PREFIX));
}


export function goalNudge(goal: GoalState): string {
  return [
    `Continue the goal (round ${goal.rounds + 1} of ${goal.maxRounds}).`,
    line("Objective", goal.objective),
    goal.doneWhen ? line("Done when", goal.doneWhen) : 'Done when: not defined yet. Define it first with goal.update(action="define").',
    goalCriteriaReminder(goal),
    line("Last check", goal.check?.note, 600),
    "Check the current state against the done-condition, then make the next smallest change that moves it, with evidence. If it is met, call goal.update(action=\"done\") with the evidence. Only call goal.update(action=\"blocked\") for a real dead end the user must resolve; slow progress is not a reason to stop.",
  ].filter(Boolean).join("\n");
}

function goalCriteriaReminder(goal: GoalState): string | null {
  if (goal.acceptanceCriteria) return `Required acceptance.review criteria: ${JSON.stringify(goal.acceptanceCriteria)}`;
  return goal.doneWhen && goal.status === "active"
    ? 'Record the individual checks for the existing done-condition with goal.update(action="define", acceptanceCriteria=...). Preserve the condition as written.'
    : null;
}


function continuationTurn(session: AgentSession, run: AgentRun | undefined, message: string): StreamTurnRequest {
  const previous = (run?.metadata.runtime as AcceptedRuntimeInput | undefined)?.input;
  return {
    message,
    messageSource: "system_injection",
    model: run?.model ?? previous?.model,
    purpose: previous?.purpose,
    maxSteps: previous?.maxSteps ?? (run?.metadata.convergenceThreshold as number | undefined),
    maxTokens: previous?.maxTokens,
    temperature: previous?.temperature,
    locale: previous?.locale,
    reasoningEffort: session.reasoningEffort ?? previous?.reasoningEffort,
    references: previous?.references,
  };
}


function sessionIsFree(session: AgentSession): boolean {
  return !session.activeRunId &&
    !session.sessionMetadata?.runtimeControl &&
    !session.sessionMetadata?.manualStop &&
    !taskWatchOf(session) &&
    !interactionService.pending(session.id);
}





export function goalContinuationInput(sessionId: string, runId: string): StreamTurnRequest | null {
  const goal = recordGoalRound(sessionId, runId);
  const session = store.getSession(sessionId);
  const run = store.getRun(runId);
  if (run.sessionId !== sessionId || run.status !== "completed" || run.stopReason === "waiting_background_task") return null;
  if (store.listRuns(sessionId)[0]?.id !== runId || session.status !== "completed" || !sessionIsFree(session)) return null;
  if (goal && goalNeedsSummary(goal)) return continuationTurn(session, run, goalSummaryNudge(goal));
  if (!goal || !goalRunsOnItsOwn(goal)) return null;
  return continuationTurn(session, run, goalNudge(goal));
}






export function goalResumeInput(sessionId: string, options: { byUser: boolean }): StreamTurnRequest | null {
  const session = store.tryGetSession(sessionId);
  if (!session || !ownsGoal(session)) return null;
  const previous = readGoal(session.sessionMetadata);
  if (!previous) return null;
  
  
  if (goalNeedsSummary(previous)) return continuationTurn(session, store.listRuns(sessionId)[0], goalSummaryNudge(previous));
  if (previous.status === "done") return null;
  if (!goalRunsOnItsOwn(previous) && !options.byUser) return null;
  const goal = previous.status === "active" ? previous : writeGoal(sessionId, previous, resumeGoal(previous, nowIso()));
  return continuationTurn(session, store.listRuns(sessionId)[0], goalNudge(goal));
}





export function goalStopPatch(session: AgentSession): { goal: GoalState } | Record<string, never> {
  const goal = sessionGoal(session);
  if (goalRunsOnItsOwn(goal)) return { goal: pauseGoal(goal, nowIso(), "Stopped by the user.") };
  
  if (goal && goalNeedsSummary(goal)) return { goal: markSummaryWritten(goal, nowIso()) };
  return {};
}

export type GoalUserAction =
  | { action: "pause" }
  | { action: "resume" }
  | { action: "edit"; objective?: string; doneWhen?: string | null; maxRounds?: number };





export function goalAfterUserAction(session: AgentSession, request: GoalUserAction, now = nowIso()): GoalState {
  if (!ownsGoal(session)) throw new AgentValidationError("This session is not in goal mode.");
  const goal = readGoal(session.sessionMetadata);
  if (!goal) throw new AgentValidationError("This session has no goal yet. Send the goal as a message first.");
  if (request.action === "pause") return goal.status === "active" ? pauseGoal(goal, now) : goal;
  if (request.action === "resume") return goal.status === "done" ? goal : resumeGoal(goal, now);
  return editGoal(goal, request, now);
}






export function clearGoalForSession(session: AgentSession): null {
  if (!ownsGoal(session)) throw new AgentValidationError("This session is not in goal mode.");
  if (!readGoal(session.sessionMetadata))
    throw new AgentValidationError("This session has no goal yet. Send the goal as a message first.");
  return null;
}


export function buildGoalRuntimeState(metadata: Record<string, unknown> | null | undefined): string | null {
  const goal = readGoal(metadata);
  if (!goal) return null;
  return [
    "## Goal",
    line("Objective", goal.objective, 4_000),
    goal.doneWhen
      ? line("Done when", goal.doneWhen, 4_000)
      : 'Done when: not defined yet. Before other work, call goal.update(action="define", doneWhen=..., acceptanceCriteria=...) from the user\'s request.',
    goalCriteriaReminder(goal),
    `Status: ${goal.status} · round ${Math.min(goal.rounds + 1, goal.maxRounds)} of ${goal.maxRounds}`,
    line("Last check", goal.check?.note, 1_000),
    goalNeedsSummary(goal)
      ? "The goal is done and still owes the user a closing summary: what was accomplished, the key changes, and anything left. Do not start new work and do not call goal.update."
      : goal.status === "active"
        ? null
        : `The goal is ${goal.status}${goal.reason ? ` (${goal.reason})` : ""}. Do not continue it on your own; answer the user.`,
  ].filter(Boolean).join("\n");
}
