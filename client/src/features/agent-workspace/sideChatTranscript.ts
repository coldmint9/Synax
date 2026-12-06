import type {
  AgentRun,
  AgentRunStep,
  AgentRuntimeMessage,
  ToolCallRecord,
} from "../../adapters/transport/agentRuntime";

export interface TranscriptRecords {
  messages: AgentRuntimeMessage[];
  runs: AgentRun[];
  steps: AgentRunStep[];
  toolCalls: ToolCallRecord[];
}







export function withoutInheritedSnapshot<T extends TranscriptRecords>(
  history: T,
  inheritedThrough: string | null | undefined,
): T {
  const boundary = inheritedThrough ? Date.parse(inheritedThrough) : Number.NaN;
  if (!Number.isFinite(boundary)) return history;
  const current = (value: string | null | undefined) => {
    const at = value ? Date.parse(value) : Number.NaN;
    return Number.isFinite(at) && at > boundary;
  };
  return {
    ...history,
    messages: history.messages.filter((item) => current(item.createdAt)),
    runs: history.runs.filter((item) => current(item.startedAt)),
    steps: history.steps.filter((item) => current(item.startedAt)),
    toolCalls: history.toolCalls.filter((item) => current(item.startedAt)),
  };
}
