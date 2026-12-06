import type { AgentRunStep } from "../../adapters/transport/agentRuntime";


export function sumAgentTurnDurationMs(
  steps: AgentRunStep[],
  now = Date.now(),
): number {
  return steps.reduce((total, step) => {
    const start = new Date(step.startedAt).getTime();
    if (!Number.isFinite(start)) return total;
    const end = step.completedAt
      ? new Date(step.completedAt).getTime()
      : step.status === "running"
        ? now
        : start;
    return total + Math.max(0, end - start);
  }, 0);
}
