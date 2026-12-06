import { logger } from "../../infrastructure/runtime/logger.js";
import type { RuntimeBusEvent } from "./runtime-bus.js";
import { invalidateSessionEnvironmentCards } from "./session-environment-cards.js";
import { agentRuntimeStore } from "./session-store.js";
import { clearSessionWorkspaceRoot } from "./tools/workspace.js";
import { invalidateWorkspaceGitForSession } from "./workspace-git-changes.js";

function bindingPatch(event: RuntimeBusEvent): unknown {
  if (event.type !== "session_changed") return undefined;
  const sessionMetadata = (
    event.patch as { sessionMetadata?: { backend?: unknown } } | undefined
  )?.sessionMetadata;
  return sessionMetadata?.backend;
}













export async function syncWorkerSessionBinding(
  event: RuntimeBusEvent,
): Promise<void> {
  if (bindingPatch(event) === undefined) return;
  try {
    
    await agentRuntimeStore.hydrateSessionSummary(event.sessionId, true);
  } catch (error) {
    logger.warn(
      { sessionId: event.sessionId, error },
      "Session workspace binding refresh failed",
    );
  }
  clearSessionWorkspaceRoot(event.sessionId);
  invalidateSessionEnvironmentCards(event.sessionId);
  invalidateWorkspaceGitForSession(event.sessionId);
}
