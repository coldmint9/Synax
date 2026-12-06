import { inputQueueRuntime } from "./input-queue-runtime.js";
import { interactionService } from "./interaction-service.js";
import { isInteractiveSideChat } from "./side-chat-contract.js";
import { subagentHoldsSlot } from "./subagent-control-broker.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import type { AgentSession, StreamTurnRequest } from "./contracts.js";
import type { QueuedInput } from "./input-queue-service.js";
import type { AgentRuntimeStore } from "./session-store.js";
import type { RunOrigin } from "./session-authority-policy.js";












export interface QueuedChildTurn {
  item: QueuedInput;
  input: StreamTurnRequest;
  
  origin: RunOrigin;
}


export function queuedTurnInput(item: QueuedInput): StreamTurnRequest {
  return {
    message: item.message,
    messageSource: item.messageSource,
    contentParts: item.contentParts,
    references: item.references,
    referenceContext: item.referenceContext,
    model: item.model ?? undefined,
    reasoningEffort: item.reasoningEffort,
  };
}






export function queuedTurnOrigin(item: QueuedInput): RunOrigin {
  return item.messageSource === "system_injection" ? "agent" : "user";
}

type QueueGateSession = Pick<
  AgentSession,
  "id" | "parentSessionId" | "status" | "activeRunId" | "sessionMetadata"
>;









export function childTakesQueuedTurn(
  session: QueueGateSession,
  latestRunStatus: string | undefined,
): boolean {
  if (!session.parentSessionId || isInteractiveSideChat(session)) return false;
  if (session.activeRunId) return false;
  if (session.status !== "completed" || latestRunStatus !== "completed")
    return false;
  if (session.sessionMetadata?.runtimeControl || session.sessionMetadata?.manualStop)
    return false;
  if (subagentHoldsSlot(session)) return false;
  const taskState = (
    session.sessionMetadata?.subagentTask as { state?: unknown } | undefined
  )?.state;
  return taskState !== "running";
}


export async function nextQueuedChildTurn(
  childSessionId: string,
  store: AgentRuntimeStore,
): Promise<QueuedChildTurn | null> {
  if (!inputQueueRuntime.enabled()) return null;
  const session = store.tryGetSession(childSessionId);
  if (!session) return null;
  const latestRun = store.listRuns(childSessionId)[0];
  if (!childTakesQueuedTurn(session, latestRun?.status)) return null;
  if (interactionService.pending(childSessionId)) return null;
  let queue: Awaited<ReturnType<typeof inputQueueRuntime.snapshot>>;
  try {
    queue = await inputQueueRuntime.snapshot(childSessionId);
  } catch (error) {
    
    logger.debug(
      { childSessionId, error },
      "[queued-turn] child input queue could not be read",
    );
    return null;
  }
  const item =
    queue.items.find((entry) => entry.id === queue.forceInjectItemId) ??
    queue.items[0];
  if (!item) return null;
  return { item, input: queuedTurnInput(item), origin: queuedTurnOrigin(item) };
}
