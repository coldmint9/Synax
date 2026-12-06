import * as z from "zod/v4";
import { CLOSEOUT_REPORT_TOOL_ID } from "../../../../../packages/contracts/closeout.js";
import type { RegisteredTool } from "../contracts.js";
import { AgentValidationError } from "../runtime-errors.js";
import { acceptanceRun, assertAcceptance } from "../turn-acceptance.js";
import { getStoredPlan } from "../plan-execution.js";
import {
  buildCloseoutReport,
  normalizeCloseoutSteps,
  persistCloseoutReport,
} from "../closeout-service.js";

const stepSchema = z
  .object({
    kind: z.enum(["continue", "new_session", "navigate"]),
    label: z.string().trim().min(1).max(12),
    title: z.string().trim().min(1).max(160),
    primary: z.boolean().optional(),
    prompt: z.string().trim().min(1).max(6000).optional(),
    destination: z.string().trim().min(1).max(2000).optional(),
  })
  .strict();

export const closeoutReportSchema = z
  .object({
    recap: z.string().trim().min(1).max(400),
    ask: z.string().trim().min(1).max(200),
    steps: z.array(stepSchema).length(2),
  })
  .strict();

export const closeoutTool: RegisteredTool = {
  id: CLOSEOUT_REPORT_TOOL_ID,
  label: "Close out the session",
  description:
    "Record how a run that did work ended and what the user can start next. Call it only when the run read or changed the workspace, ran commands or checks, or produced a deliverable and two genuine next steps exist; never for a greeting, an acknowledgement or a reply built without tools. Call exactly once when the run is about to end, as the only call in its step. Give one plain-language recap paragraph (the conclusion this run reached and the evidence behind it), one question sentence, and exactly two mutually exclusive next steps. The runtime supplies file and verification facts; never claim an MR, commit or path the run did not produce. For a failed or interrupted run, recap where it stopped and offer two recovery choices. Never ask the user to confirm the closeout itself.",
  progressiveDetails:
    "Each step: kind continue (same session, full context), new_session (a new session carrying the recap; prompt must be self-contained) or navigate (an existing in-app path starting with / or an http(s) URL). label is a short verb for the button (<= 12 chars); title is the full action for tooltips and screen readers. continue and new_session require prompt; navigate requires destination. Exactly one step is primary; without one the first step becomes primary. The two steps must be real alternatives. Overlong or invalid steps are dropped by the runtime; a call without two usable steps is rejected.",
  category: "task",
  internalGate: "none",
  mutability: "task",
  resumeBehavior: "auto",
  inputSchema: closeoutReportSchema,
  async execute(input) {
    
    
    
    if (!input.runId)
      throw new AgentValidationError("A closeout requires an active run.");
    const run = await acceptanceRun(input.sessionId, input.runId);
    if (run) {
      const plan = getStoredPlan(input.sessionId);
      const required = plan?.status === "approved" &&
        (plan.approvedRunId === run.id || (plan.executionId && plan.executionId === run.metadata.goalExecutionId))
        ? plan.acceptanceCriteria : [];
      if (required.length || run.metadata.turnAcceptance !== undefined) assertAcceptance(run, "either", required);
    }
    const args = closeoutReportSchema.parse(input.args);
    const steps = normalizeCloseoutSteps(args.steps);
    if (steps.length !== 2)
      throw new AgentValidationError(
        "A closeout needs exactly two usable next steps: give continue/new_session a prompt, or navigate an in-app path or http(s) URL.",
      );
    const report = buildCloseoutReport({
      runId: input.runId,
      recap: args.recap,
      ask: args.ask,
      steps,
    });
    persistCloseoutReport(input.sessionId, report);
    return {
      result: { ok: true, steps: steps.length, facts: report.facts ?? null },
      displaySummary: `Closeout · ${steps.length} next steps`,
      artifacts: [],
    };
  },
};
