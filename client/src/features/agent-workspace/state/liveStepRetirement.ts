import { LIVE_PREVIEW_OMISSION } from "../streamingLiveBlocks";
import type {
  AgentRunStep,
  AgentRuntimeMessage,
  ToolCallRecord,
} from "../../../adapters/transport/agentRuntime";
import type { TurnContentBlock } from "../buildInterleavedTurns";






export interface CompletedLiveStep {
  stepId: string;
  stepIndex: number;
  runId?: string;
  
  startedAt?: string;
  







  rendered?: boolean;
  blocks: readonly TurnContentBlock[];
}

export type LiveStepSnapshot = Pick<
  CompletedLiveStep,
  "stepId" | "stepIndex" | "runId" | "rendered"
> & { blocks: readonly TurnContentBlock[] };

function isThinkingMessage(message: AgentRuntimeMessage): boolean {
  return (
    message.metadata?.type === "thinking" ||
    message.metadata?.kind === "thought" ||
    (typeof message.metadata?.thought === "string" &&
      Boolean(message.metadata.thought.trim()))
  );
}

function isAnswerMessage(message: AgentRuntimeMessage): boolean {
  return (
    message.role === "assistant" &&
    message.metadata?.type !== "thinking" &&
    message.metadata?.kind !== "thought"
  );
}

function withoutOmission(content: string): string {
  const text = content.trim();
  return text.startsWith(LIVE_PREVIEW_OMISSION)
    ? text.slice(LIVE_PREVIEW_OMISSION.length).trim()
    : text;
}






function isShown(part: string, shown: string): boolean {
  if (shown.includes(part)) return true;
  if (part.length < 8) return false;
  
  return shown.trimEnd() === part.trimEnd();
}









function isPrefixOf(part: string, shown: string): boolean {
  if (shown.includes(part)) return true;
  if (part.length < 8) return false;
  return shown.trimStart().startsWith(part.trimStart());
}

function persistedText(
  messages: readonly AgentRuntimeMessage[],
  stepId: string,
  runId?: string,
): string {
  return messages
    .filter(
      (message) =>
        isAnswerMessage(message) &&
        (message.stepId === stepId ||
          (!message.stepId && Boolean(runId) && message.runId === runId)),
    )
    .map((message) => message.content)
    .join("\n");
}

function persistedThinking(
  messages: readonly AgentRuntimeMessage[],
  stepId: string,
): string {
  return messages
    .filter((message) => message.stepId === stepId && isThinkingMessage(message))
    .map((message) =>
      message.metadata?.type === "thinking" || message.metadata?.kind === "thought"
        ? message.content
        : String(message.metadata?.thought ?? ""),
    )
    .join("\n");
}

function hasOmittedContent(
  messages: readonly AgentRuntimeMessage[],
  stepId: string,
  runId?: string,
): boolean {
  return messages.some(
    (message) =>
      Boolean(message.historyProjection?.omittedFields.includes("content")) &&
      (message.stepId === stepId ||
        (!message.stepId && Boolean(runId) && message.runId === runId)),
  );
}

function snapshotText(blocks: readonly TurnContentBlock[]): string[] {
  return blocks
    .filter((block) => block.type === "text")
    .map((block) => withoutOmission(block.content))
    .filter(Boolean);
}

function snapshotThinking(blocks: readonly TurnContentBlock[]): string {
  return blocks
    .filter((block) => block.type === "thinking")
    .map((block) => block.content.trim())
    .join("\n");
}

function snapshotToolIds(blocks: readonly TurnContentBlock[]): string[] {
  return blocks.flatMap((block) =>
    block.type === "tool_call"
      ? [block.call.id]
      : block.type === "tool_call_group"
        ? block.calls.map((call) => call.id)
        : [],
  );
}












export function isLiveStepPersisted(
  snapshot: LiveStepSnapshot,
  steps: readonly AgentRunStep[],
  messages: readonly AgentRuntimeMessage[],
  toolCalls?: readonly ToolCallRecord[],
): boolean {
  const step = steps.find((item) => item.id === snapshot.stepId);
  const runId = snapshot.runId ?? step?.runId;
  if (!step) {
    
    if (hasOmittedContent(messages, snapshot.stepId, runId)) return false;
    const text = snapshotText(snapshot.blocks);
    const matching = messages.some((message) =>
      isAnswerMessage(message) &&
      (message.stepId === snapshot.stepId || (Boolean(runId) && message.runId === runId)) &&
      (text.length === 0 || text.every((part) => isPrefixOf(part, message.content))),
    );
    return matching;
  }
  
  if (hasOmittedContent(messages, snapshot.stepId, runId)) return false;
  const text = snapshotText(snapshot.blocks);
  if (text.length > 0) {
    const shown = persistedText(messages, snapshot.stepId, runId);
    return text.every((part) => isPrefixOf(part, shown));
  }
  const toolIds = snapshotToolIds(snapshot.blocks);
  
  if (toolCalls && toolIds.length > 0)
    return toolIds.every((id) => toolCalls.some((call) => call.id === id));
  const thinking = snapshotThinking(snapshot.blocks);
  if (thinking) {
    
    const shownThinking = persistedThinking(messages, snapshot.stepId);
    if (shownThinking.trim().length === 0) return false;
    return snapshot.blocks
      .filter((block) => block.type === "thinking")
      .every((block) => isShown(block.content.trim(), shownThinking));
  }
  return true;
}






export function attachSnapshotRunIds(
  snapshots: readonly CompletedLiveStep[],
  steps: readonly AgentRunStep[],
  runs: readonly { id: string }[],
  activeRunId?: string | null,
): CompletedLiveStep[] {
  if (snapshots.length === 0) return snapshots as CompletedLiveStep[];
  if (snapshots.every((snapshot) => snapshot.runId))
    return snapshots as CompletedLiveStep[];
  const runIds = new Set(runs.map((run) => run.id));
  let changed = false;
  const next = snapshots.map((snapshot) => {
    if (snapshot.runId) return snapshot;
    const step = steps.find((item) => item.id === snapshot.stepId);
    const runId = step?.runId ?? activeRunId ?? undefined;
    if (!runId || !runIds.has(runId)) return snapshot;
    changed = true;
    return { ...snapshot, runId };
  });
  return changed ? next : (snapshots as CompletedLiveStep[]);
}


export function retirePersistedSnapshots(
  snapshots: readonly CompletedLiveStep[],
  steps: readonly AgentRunStep[],
  messages: readonly AgentRuntimeMessage[],
  toolCalls?: readonly ToolCallRecord[],
): CompletedLiveStep[] {
  if (snapshots.length === 0) return snapshots as CompletedLiveStep[];
  const remaining = snapshots.filter(
    (snapshot) => !isLiveStepPersisted(snapshot, steps, messages, toolCalls),
  );
  return remaining.length === snapshots.length
    ? (snapshots as CompletedLiveStep[])
    : remaining;
}
