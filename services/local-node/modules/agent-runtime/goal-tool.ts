import * as z from "zod/v4";
import type { RegisteredTool } from "./contracts.js";
import { AgentValidationError } from "./runtime-errors.js";
import { nowIso } from "./runtime-ids.js";
import { agentRuntimeStore as store } from "./session-store.js";
import { applyModelReport, readGoal, type GoalReport } from "./goal-state.js";
import { GOAL_TOOL_ID, ownsGoal } from "./goal-runtime.js";
import { acceptanceCriteriaSchema, acceptanceRun, assertAcceptance } from "./turn-acceptance.js";


const goalUpdateSchema = z.object({
  action: z.enum(["define", "check", "done", "blocked"]),
  doneWhen: z.string().trim().min(1).max(4000).optional()
    .describe("define: a concrete, checkable done-condition taken from the user's words (commands that must pass, behavior to observe, files that must exist)."),
  acceptanceCriteria: acceptanceCriteriaSchema.optional()
    .describe("define: list each required deliverable and check separately. Use these exact criteria in acceptance.review in every round."),
  note: z.string().trim().min(1).max(4000).optional()
    .describe("check: what you verified against the done-condition and what it showed."),
  evidence: z.string().trim().min(1).max(4000).optional()
    .describe("done: evidence that the done-condition is met (commands run and their results, or what you observed)."),
  reason: z.string().trim().min(1).max(4000).optional()
    .describe("blocked: the dead end, and what the user has to do to unblock it."),
}).strict();

function toReport(args: z.infer<typeof goalUpdateSchema>): GoalReport {
  const need = (value: string | undefined, field: string) => {
    if (!value) throw new AgentValidationError(`goal.update(action="${args.action}") requires ${field}.`);
    return value;
  };
  switch (args.action) {
    case "define": return { action: "define", doneWhen: args.doneWhen, acceptanceCriteria: args.acceptanceCriteria };
    case "check": return { action: "check", note: need(args.note, "note") };
    case "done": return { action: "done", evidence: need(args.evidence, "evidence") };
    case "blocked": return { action: "blocked", reason: need(args.reason, "reason") };
  }
}

export const goalUpdateTool: RegisteredTool = {
  id: GOAL_TOOL_ID,
  label: "Update goal",
  description:
    'Goal mode control. define: write the done-condition once, from the user\'s words, before other work (only the user can change it later). check: record what you verified this round. done: finish the goal with evidence that the done-condition is met. blocked: stop on a real dead end the user must resolve. Ending a round with a normal reply is fine; the goal continues automatically. Must be the only call in its step.',
  progressiveDetails:
    "Only available in goal mode. done is refused without a done-condition or without evidence. Never relax the done-condition to finish; slow progress is not a blocker.",
  category: "task",
  internalGate: "none",
  
  
  mutability: "read",
  resumeBehavior: "auto",
  inputSchema: goalUpdateSchema,
  async execute(input) {
    const session = store.getSession(input.sessionId);
    if (!ownsGoal(session)) throw new AgentValidationError("goal.update is only available in a goal-mode session.");
    const goal = readGoal(session.sessionMetadata);
    if (!goal) throw new AgentValidationError("This session has no goal yet.");
    const report = toReport(goalUpdateSchema.parse(input.args));
    if (report.action !== "check") {
      const run = await acceptanceRun(input.sessionId, input.runId);
      if (run) {
        if (report.action === "define" && !report.acceptanceCriteria)
          throw new AgentValidationError("Define acceptanceCriteria for all required deliverables and checks, including the affected behavior.");
        if (report.action === "done" || report.action === "blocked") {
          if (!goal.acceptanceCriteria)
            throw new AgentValidationError('Record the criteria for the existing done-condition with goal.update(action="define", acceptanceCriteria=...) first.');
          assertAcceptance(run, report.action, goal.acceptanceCriteria);
        }
      }
    }
    let next;
    try {
      next = applyModelReport(goal, report, nowIso());
    } catch (error) {
      throw new AgentValidationError(error instanceof Error ? error.message : String(error));
    }
    store.updateSessionMetadata(session.id, { goal: next });
    await store.flushSession(session.id);
    const summary = next.status === "done"
      ? `Goal done: ${next.check?.note ?? ""}. Next, write a short closing summary the user will read (what was accomplished, key changes, anything left). Do not start new work and do not call goal.update again.`
      : next.status === "blocked"
        ? `Goal blocked: ${next.reason ?? ""}`
        : report.action === "define"
          ? `Done when: ${next.doneWhen}`
          : `Checked: ${next.check?.note ?? ""}`;
    return {
      result: {
        status: next.status,
        objective: next.objective,
        doneWhen: next.doneWhen,
        acceptanceCriteria: next.acceptanceCriteria,
        round: next.rounds + 1,
        maxRounds: next.maxRounds,
        ...(next.status === "done" ? { next: "Write a short closing summary for the user, then stop. Do not start new work or call goal.update." } : {}),
      },
      displaySummary: summary.slice(0, 600),
      artifacts: [],
    };
  },
};
