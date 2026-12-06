import type {
  AgentRuntimeMessage,
  AgentSession,
  ContextCompactionState,
} from "../../adapters/transport/agentRuntime";

export function sessionCompaction(
  session?: AgentSession,
): ContextCompactionState | undefined {
  return session?.sessionMetadata?.contextCompaction as
    | ContextCompactionState
    | undefined;
}


export function compactionRowState(
  message: AgentRuntimeMessage,
): ContextCompactionState | undefined {
  if (message.metadata?.source !== "context_compaction") return undefined;
  return message.metadata.contextCompaction as
    | ContextCompactionState
    | undefined;
}

export function hasRunningCompactionRow(
  messages: readonly AgentRuntimeMessage[] | undefined,
): boolean {
  return Boolean(
    messages?.some((message) => compactionRowState(message)?.status === "running"),
  );
}

export function isStaleCompactionState(
  next: ContextCompactionState,
  current: ContextCompactionState,
): boolean {
  return next.id === current.id && next.status === "running" &&
    (current.status !== "running" || (current.progress ?? 0) > (next.progress ?? 0));
}









export function withoutRunningCompactionRows(
  messages: AgentRuntimeMessage[],
): AgentRuntimeMessage[] {
  if (!hasRunningCompactionRow(messages)) return messages;
  return messages.filter(
    (message) => compactionRowState(message)?.status !== "running",
  );
}
