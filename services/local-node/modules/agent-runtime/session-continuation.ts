import type { AgentRun, AgentSession, ToolCallRecord } from "./contracts.js";
import { isCodeNestedCall } from "./code-mode/history.js";


export interface SessionContinuationSource {
  listRuns(sessionId: string): AgentRun[];
  listRunToolCalls(runId: string): ToolCallRecord[];
}







export function buildSessionContinuationPrompt(
  source: SessionContinuationSource,
  sessionId: string,
  status: AgentSession["status"],
): string {
  if (status === "failed")
    return "Session previously failed. Review the error and previous context, then retry the task from where it left off.";

  const lastRun = source
    .listRuns(sessionId)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  if (!lastRun)
    return "Session was interrupted. Continue working on the original task using tools.";

  const incompleteTools = source
    .listRunToolCalls(lastRun.id)
    .filter((call) => !isCodeNestedCall(call))
    .filter((call) => call.status === "running" || call.status === "pending");

  const parts = [
    "Session was interrupted. Reconcile the current Work checkpoint and existing results first. If the task is already done, deliver the result; otherwise perform only the remaining necessary action.",
  ];
  if (incompleteTools.length > 0) {
    const toolList = incompleteTools
      .map((call) => `- ${call.toolId}(${call.inputSummary?.slice(0, 80) ?? ""})`)
      .join("\n");
    parts.push(
      `The following tool calls were interrupted and did not complete:\n${toolList}\nRetry these operations as needed to continue the task.`,
    );
  } else {
    parts.push(
      "Review your previous tool calls and results. If the task is not fully complete, continue using tools. Only produce a final summary if ALL objectives from the original prompt have been achieved.",
    );
  }

  return parts.join("\n\n");
}
