import type {
  AgentRuntimeMessage,
  AgentRunStep,
} from "../../../adapters/transport/agentRuntime";
import type { CompletedLiveStep } from "./liveStepRetirement";


function hasOutput(message: AgentRuntimeMessage): boolean {
  if (message.role !== "assistant") return false;
  if (message.content.trim()) return true;
  const thinking =
    message.metadata?.type === "thinking" ||
    message.metadata?.kind === "thought";
  const thought = thinking ? message.content : message.metadata?.thought;
  return typeof thought === "string" && thought.trim() !== "";
}









export function liveRunHasOutput(input: {
  messages: readonly AgentRuntimeMessage[];
  steps: readonly AgentRunStep[];
  completedSteps: readonly CompletedLiveStep[];
  runId: string | null;
}): boolean {
  if (input.completedSteps.length > 0) return true;
  if (!input.runId) return false;
  const stepIds = new Set(
    input.steps
      .filter((step) => step.runId === input.runId)
      .map((step) => step.id),
  );
  return input.messages.some(
    (message) =>
      hasOutput(message) &&
      (message.runId === input.runId ||
        (message.stepId !== null && stepIds.has(message.stepId))),
  );
}
