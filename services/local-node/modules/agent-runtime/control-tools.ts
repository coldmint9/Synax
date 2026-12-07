import { workflowMode } from "./workflow-mode.js";
import { workRuntime } from './work-runtime.js';
import * as z from "zod/v4";
import type { RegisteredTool } from "./contracts.js";
import {
  humanAskSchema,
  agentPlanSchema,
} from "./control-contracts.js";
import {
  interactionService,
  persistPlanProposal,
} from "./interaction-service.js";
import { agentRuntimeStore as store } from "./session-store.js";
import { goalUpdateTool } from "./goal-tool.js";
import {
  assertUserInstructionTurn,
  executeStoredPlan,
  getUserInstructionText,
} from "./plan-execution.js";
import { createGoal, readGoal } from "./goal-state.js";
import { nowIso } from "./runtime-ids.js";
import { AgentValidationError } from "./runtime-errors.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";
import { closeoutTool } from "./tools/closeout.js";

export const humanAskTool: RegisteredTool = {
  id: "human.ask",
  label: "Ask the user",
  description:
    "Ask up to five focused clarification questions as a durable form. This pauses execution until the user responds. For select questions, optionally include recommended option values in question.recommended; recommend at most one for single_select and any number for multi_select. Must be the only tool call in this step. Never ask for credentials. The user may skip the form instead of answering: a skip is not a refusal, it resolves as action:\"skip\" and you are expected to continue with the intent you recommended rather than asking again.",
  progressiveDetails: "Question IDs must be unique. Select questions need options with unique values, and always keep a hand-filled answer open, so no extra other option is needed. Recommendations must be unique option values and are only allowed for select questions. If both min and max are given, min must not exceed max. Child agents return questions to the primary agent.",
  category: "task",
  internalGate: "none",
  mutability: "task",
  resumeBehavior: "auto",
  inputSchema: humanAskSchema,
  async execute(input) {
    if (!input.runId || !input.stepId)
      throw new AgentValidationError(
        "Human input requires an active run step.",
      );
    const interaction = runtimeSessionControl.streamMode() === "authoritative"
      ? await interactionService.requestAuthoritative({
          ...input,
          runId: input.runId,
          stepId: input.stepId,
          kind: "clarification",
          request: input.args,
        })
      : interactionService.request({
      ...input,
      runId: input.runId,
      stepId: input.stepId,
      kind: "clarification",
      request: input.args,
    });
    return {
      result: null,
      displaySummary: interaction.request.title,
      artifacts: [],
      suspend: { interactionId: interaction.id },
    };
  },
};
export const planProposeTool: RegisteredTool = {
  id: "plan.propose",
  label: "Propose a plan",
  description:
    "Submit a versioned implementation plan artifact from chat or goal. The report remains previewable across turns; the user may defer the decision and execute it from a later turn. Include explicit acceptance criteria. Must be the only tool call in this step.",
  progressiveDetails: "Step IDs must be unique and dependencies may refer only to earlier steps. humanAcceptanceCriteria marks the criteria that need human judgment; entries missing from acceptanceCriteria are appended to it. Saving a proposal never executes it, including with unrestricted permissions. If the user already requested implementation, continue with plan.execute; if the user requested only a plan, return the saved proposal. Tool permissions still apply during execution. Child agents return proposals to the primary agent.",
  category: "task",
  internalGate: "none",
  mutability: "task",
  resumeBehavior: "auto",
  inputSchema: agentPlanSchema,
  async execute(input) {
    if (!input.runId || !input.stepId)
      throw new AgentValidationError("A plan requires an active run step.");
    const plan = persistPlanProposal(input.sessionId, agentPlanSchema.parse(input.args), "saved");
    return {
      result: plan,
      displaySummary: `Saved plan revision ${plan.revision}.`,
      artifacts: [{ kind: "decision", title: "Plan saved",
        summary: `Saved plan revision ${plan.revision}: ${plan.title}.`, risk: "low" }],
    };
  },
};
const modeSwitchSchema = z.object({
  mode: z.enum(["chat", "goal"]),
  reason: z.string().trim().min(1).max(1000).optional(),
}).strict();
export const modeSwitchTool: RegisteredTool = {
  id: "mode.switch",
  label: "Switch session mode",
  description:
    "Switch this Synax session between chat and goal when the user explicitly asks for a different workflow. Planning is automatic in chat. Switching to goal makes the current request the goal and keeps working on it across rounds. Must be the only call in a step.",
  progressiveDetails: "Child agents return workflow requests to the primary agent. Resolve pending child work before switching mode.",
  category: "task",
  internalGate: "none",
  mutability: "task",
  resumeBehavior: "auto",
  inputSchema: modeSwitchSchema,
  execute(input) {
    if (!input.runId || !input.stepId)
      throw new AgentValidationError("A mode switch requires an active run step.");
    const args = modeSwitchSchema.parse(input.args);
    const session = store.getSession(input.sessionId);
    assertUserInstructionTurn({
      sessionId: session.id,
      runId: input.runId,
      action: "Mode switching",
    });
    
    const current = readGoal(session.sessionMetadata);
    const startsGoal = args.mode === "goal" && (!current || current.status === "done");
    const objective = getUserInstructionText(session.id, input.runId)?.trim() || session.prompt;
    store.updateSessionMetadata(session.id, {
      mode: args.mode,
      ...(startsGoal ? { goal: createGoal(objective, nowIso()) } : {}),
    });
    workRuntime.onModeChanged(session.id, workflowMode(session));
    return {
      result: { mode: args.mode, reason: args.reason ?? null },
      displaySummary: `Switched session mode to ${args.mode}.`,
      artifacts: [],
    };
  },
};
const planExecuteSchema = z.object({
  revision: z.number().int().positive().optional(),
  reason: z.string().trim().min(1).max(1000).optional(),
}).strict();
export const planExecuteTool: RegisteredTool = {
  id: "plan.execute",
  label: "Execute saved plan",
  description:
    "Start executing the current saved plan. Planning returns to chat execution; only an explicitly chosen goal session remains in goal mode. Call when the current user request authorizes implementation, including after saving a plan in that same turn. A request for analysis or a proposal alone does not authorize execution. Must be the only call in a step.",
  progressiveDetails: "Read the saved plan before using its revision. A saved current plan and a current user request authorizing implementation are required; a stale revision is rejected. Child agents return execution requests to the primary agent.",
  category: "task",
  internalGate: "none",
  mutability: "task",
  resumeBehavior: "auto",
  inputSchema: planExecuteSchema,
  execute(input) {
    if (!input.runId || !input.stepId)
      throw new AgentValidationError("Plan execution requires an active run step.");
    const args = planExecuteSchema.parse(input.args ?? {});
    assertUserInstructionTurn({
      sessionId: input.sessionId,
      runId: input.runId,
      action: "Plan execution",
    });
    const plan = executeStoredPlan({
      sessionId: input.sessionId,
      runId: input.runId,
      stepId: input.stepId,
      stepIndex: input.stepIndex,
      expectedRevision: args.revision,
    });
    return {
      result: plan,
      displaySummary: `Started plan revision ${plan.revision}.`,
      artifacts: [{
        kind: "decision",
        title: "Plan execution started",
        summary: `Started plan revision ${plan.revision}: ${plan.title}.`,
        risk: "low",
      }],
    };
  },
};
export const controlTools = [humanAskTool, planProposeTool, planExecuteTool, modeSwitchTool, goalUpdateTool, closeoutTool];
