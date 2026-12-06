import type { AgentRunStep, AgentSession, ToolCallRecord } from "../../../adapters/transport/agentRuntime";
import { CLOSEOUT_REPORT_TOOL_ID } from "../../../../../packages/contracts/closeout";
import type { TurnContentBlock } from "../buildInterleavedTurns";
import { readCloseoutReports } from "./closeoutModel";


export function closeoutTailSteps(
  session: AgentSession | undefined,
  steps: readonly AgentRunStep[],
  toolCalls: readonly ToolCallRecord[],
): ReadonlySet<string> {
  const reportedRuns = new Set(readCloseoutReports(session).map((report) => report.runId));
  if (!reportedRuns.size) return new Set();

  const stepsById = new Map(steps.map((step) => [step.id, step]));
  const reportIndexByRun = new Map<string, number>();
  const lastWorkIndexByRun = new Map<string, number>();
  for (const call of toolCalls) {
    const step = call.stepId ? stepsById.get(call.stepId) : undefined;
    if (!step || !reportedRuns.has(step.runId)) continue;
    if (call.toolId === CLOSEOUT_REPORT_TOOL_ID && call.status !== "completed") continue;
    const indexes = call.toolId === CLOSEOUT_REPORT_TOOL_ID ? reportIndexByRun : lastWorkIndexByRun;
    indexes.set(step.runId, Math.max(indexes.get(step.runId) ?? -Infinity, step.index));
  }

  const result = new Set<string>();
  for (const step of steps) {
    const reportIndex = reportIndexByRun.get(step.runId);
    if (
      reportIndex !== undefined &&
      reportIndex > (lastWorkIndexByRun.get(step.runId) ?? -Infinity) &&
      step.index > reportIndex
    ) {
      result.add(step.id);
    }
  }
  return result;
}

export function projectCloseoutBlocks(
  blocks: readonly TurnContentBlock[],
  afterReport: boolean,
): readonly TurnContentBlock[] {
  if (afterReport && blocks.every((block) => block.type === "text" || block.type === "thinking")) {
    return [];
  }

  let hasReport = false;
  let hasOtherTools = false;
  for (const block of blocks) {
    const calls = block.type === "tool_call" ? [block.call] :
      block.type === "tool_call_group" ? block.calls : [];
    for (const call of calls) {
      if (call.toolId === CLOSEOUT_REPORT_TOOL_ID) hasReport = true;
      else hasOtherTools = true;
    }
  }
  if (!hasReport) return blocks;

  return blocks.flatMap((block): TurnContentBlock[] => {
    if (block.type === "thinking" && !hasOtherTools) return [];
    if (block.type === "tool_call" && block.call.toolId === CLOSEOUT_REPORT_TOOL_ID) return [];
    if (block.type === "tool_call_group") {
      const calls = block.calls.filter((call) => call.toolId !== CLOSEOUT_REPORT_TOOL_ID);
      if (calls.length === block.calls.length) return [block];
      if (calls.length === 0) return [];
      if (calls.length === 1) return [{ type: "tool_call", call: calls[0] }];
      return [{ ...block, calls }];
    }
    return [block];
  });
}
