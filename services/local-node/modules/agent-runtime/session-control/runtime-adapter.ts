










import { setTimeout as sleepFor } from "node:timers/promises";
import { logger } from "../../../infrastructure/runtime/logger.js";
import type { AgentRun, AgentSession, ToolCallRecord } from "../contracts.js";
import { inputQueueRuntime } from "../input-queue-runtime.js";
import { createRootSession } from "../root-session-service.js";
import { runCoordinator } from "../run-coordinator.js";
import { isUnconfirmedStop } from "../runtime-errors.js";
import { assertSessionEngineTurn } from "../session-engine-route.js";
import { invalidateSessionEnvironment } from "../session-environment.js";
import { stopSessionEngineRuns } from "../session-engine-lifecycle.js";
import {
  archiveSessionTree,
  settleRejectedFirstTurn,
} from "../session-lifecycle-service.js";
import { createRuntimeSessionReader } from "../session-query/runtime-reader.js";
import { agentRuntimeStore } from "../session-store.js";
import { runtimeHistory } from "../sidecar/runtime-history.js";
import { runtimeSessionControl } from "../sidecar/runtime-session-control.js";
import type { SessionControlDeps, SessionCreateInput } from "./service.js";
import { SessionControlService } from "./service.js";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAgentSession(value: unknown): value is AgentSession {
  return Boolean(value) && typeof value === "object" && typeof (value as { id?: unknown }).id === "string";
}

async function historyObjects<T>(
  sessionId: string,
  operation: "list_runs" | "list_tool_calls",
): Promise<T[]> {
  return (await runtimeHistory.listHistoryObjects(sessionId, operation))
    .filter(isAgentSession) as unknown as T[];
}





async function stopConversation(sessionId: string, reason: string): Promise<void> {
  
  
  await agentRuntimeStore.hydrateSessionSummary(sessionId, true).catch(() => undefined);
  const shutdown = async () => {
    await runtimeSessionControl.stopSessionAuthoritative(sessionId, "interrupted", reason);
    invalidateSessionEnvironment(sessionId);
  };
  try {
    await stopSessionEngineRuns({ sessionIds: [sessionId], reason });
    await runCoordinator.interrupt(sessionId, reason, shutdown);
  } catch (error) {
    if (!isUnconfirmedStop(error)) throw error;
    logger.warn(
      { sessionId, error: errorMessage(error) },
      "[session-control] stop confirmed in the background",
    );
    await shutdown().catch((shutdownError) =>
      logger.warn(
        { sessionId, error: errorMessage(shutdownError) },
        "[session-control] deferred stop projection will be applied by the runtime",
      ),
    );
  }
}


async function unarchiveConversation(target: AgentSession): Promise<string[]> {
  const metadata = target.sessionMetadata ?? {};
  const batchId =
    typeof metadata.archiveBatchId === "string" ? metadata.archiveBatchId : null;
  let ids = [target.id];
  if (batchId) {
    const batch = (await runtimeSessionControl.listSessionProjection())
      .filter(isAgentSession)
      .filter(
        (session) =>
          session.sessionMetadata?.archiveBatchId === batchId &&
          Boolean(session.sessionMetadata?.archivedAt) &&
          !session.sessionMetadata?.deletedAt,
      )
      .map((session) => session.id);
    
    if (batch.includes(target.id)) ids = batch;
  }
  await Promise.all(
    ids.map((id) =>
      runtimeSessionControl.sessionPatch(id, `restore:${batchId ?? target.id}:${id}`, {
        sessionMetadata: { archivedAt: null, archiveBatchId: null, deletedAt: null },
      }),
    ),
  );
  if (batchId) {
    try {
      const mirrored = agentRuntimeStore.restoreArchivedBatch(batchId);
      if (mirrored.length) ids = mirrored;
    } catch (error) {
      logger.warn(
        { batchId, error: errorMessage(error) },
        "[session-control] archived batch compatibility mirror restore failed",
      );
    }
  }
  return ids;
}







async function renameConversation(target: AgentSession, title: string): Promise<void> {
  await agentRuntimeStore.hydrateSessionSummary(target.id, true);
  const current = agentRuntimeStore.getSession(target.id);
  agentRuntimeStore.updateSession(target.id, {
    title,
    sessionMetadata: { ...current.sessionMetadata, titleSummarized: true },
  });
  await agentRuntimeStore.flushSession(target.id);
}

async function setConversationPinned(target: AgentSession, pinned: boolean): Promise<void> {
  await runtimeSessionControl.sessionPatch(
    target.id,
    `session-pin:${target.id}:${pinned}`,
    { sessionMetadata: { pinned } },
  );
  await agentRuntimeStore.hydrateSessionSummary(target.id, true);
}






async function createConversation(input: SessionCreateInput): Promise<AgentSession> {
  const session = await createRootSession({
    projectId: input.projectId,
    profileId: "synax",
    prompt: input.prompt,
    ...(input.model ? { model: input.model } : {}),
  });
  if (input.title) await renameConversation(session, input.title);
  const turn = {
    message: input.prompt,
    messageSource: "user" as const,
    ...(input.model ? { model: input.model } : {}),
  };
  try {
    await assertSessionEngineTurn(session.id, turn, { mode: "turn" });
    await runCoordinator.submit(
      session.id,
      turn,
      `session-control:create:${session.id}`,
      "turn",
      { origin: "agent" },
    );
  } catch (error) {
    await settleRejectedFirstTurn(session.id, error);
    throw error;
  }
  return agentRuntimeStore.getSession(session.id);
}

export function createRuntimeSessionControlService(): SessionControlService {
  return new SessionControlService(createRuntimeSessionControlDeps());
}

export function createRuntimeSessionControlDeps(): SessionControlDeps {
  return {
    reader: createRuntimeSessionReader(),
    listRuns: (sessionId) => historyObjects<AgentRun>(sessionId, "list_runs"),
    listToolCalls: (sessionId) =>
      historyObjects<ToolCallRecord>(sessionId, "list_tool_calls"),
    inject: (sessionId, message, requestId) =>
      runtimeSessionControl.deliverRunInput({
        sessionId,
        requestId,
        message,
        wakeOnFinish: true,
      }),
    readQueue: async (sessionId) =>
      (await inputQueueRuntime.list(sessionId)).map((item) => ({
        message: item.message,
      })),
    enqueue: async (sessionId, message) => {
      
      
      
      
      await inputQueueRuntime.enqueue(sessionId, {
        message,
        messageSource: "user",
      });
    },
    dispatch: (sessionId) => runCoordinator.dispatchQueuedInput(sessionId),
    stop: (target, reason) => stopConversation(target.id, reason),
    archive: async (target, reason) => {
      const archived = await archiveSessionTree(target.id, undefined, reason);
      return {
        archivedSessionIds: archived.archivedSessionIds,
        archivedAt: archived.archivedAt,
      };
    },
    unarchive: (target) => unarchiveConversation(target),
    rename: (target, title) => renameConversation(target, title),
    setPinned: (target, pinned) => setConversationPinned(target, pinned),
    create: (input) => createConversation(input),
    sleep: async (ms, signal) => {
      if (ms <= 0) return;
      await sleepFor(ms, undefined, signal ? { signal } : undefined);
    },
    now: () => Date.now(),
  };
}
