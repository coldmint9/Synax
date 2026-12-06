




import { randomUUID } from 'node:crypto';
import { logger } from '../../infrastructure/runtime/logger.js';
import { invalidateProjectAnalytics, retainAnalyticsBeforePurge } from './analytics-service.js';
import { withSessionEventsQuiesced } from './runtime-event-quiesce.js';
import { runCoordinator } from './run-coordinator.js';
import { stopSessionBackgroundProcesses } from './session-background-processes.js';
import { invalidateSessionEnvironment } from './session-environment.js';
import { stopSessionEngineRuns } from './session-engine-lifecycle.js';
import { AgentRuntimeError } from './runtime-errors.js';
import type { AgentSession } from './contracts.js';
import { agentSessionRuntime } from './session-runtime.js';
import { agentRuntimeStore } from './session-store.js';
import { runtimeHistory } from './sidecar/runtime-history.js';
import { runtimeSessionControl } from './sidecar/runtime-session-control.js';
import { RuntimeSidecarError } from './sidecar/sidecar-client.js';

export interface ArchiveSessionResult {
  archiveBatchId: string;
  archivedAt: string;
  archivedSessionIds: string[];
  parentId: string | null;
}

export async function archiveSessionAfterShutdown(
  sessionId: string,
  expectedRunId?: string,
  reason = 'Session archived by user.',
): Promise<ArchiveSessionResult> {
  const parentId = agentRuntimeStore.getSession(sessionId).parentSessionId;
  const sessionIds = agentSessionRuntime
    .listSessionTree(sessionId)
    .map((session) => session.id);
  
  
  return withSessionEventsQuiesced(sessionIds, async () => {
    
    
    await stopSessionEngineRuns({
      sessionIds,
      reason,
      ...(expectedRunId
        ? { expected: { sessionId, runId: expectedRunId } }
        : {}),
    });
    await runCoordinator.interrupt(
      sessionId,
      reason,
      undefined,
      expectedRunId,
      { includeSideChats: true },
    );
    await stopSessionBackgroundProcesses(sessionIds);
    await Promise.all(
      sessionIds.map((id) =>
        runtimeSessionControl.stopSessionAuthoritative(id, 'interrupted', reason),
      ),
    );
    return { ...agentSessionRuntime.archive(sessionId), parentId };
  });
}





export async function archiveSessionTree(
  sessionId: string,
  expectedRunId?: string,
  reason?: string,
): Promise<ArchiveSessionResult> {
  const result = await archiveSessionAfterShutdown(sessionId, expectedRunId, reason);
  await Promise.all(
    result.archivedSessionIds.map((archivedId) =>
      runtimeSessionControl.sessionPatch(
        archivedId,
        `archive:${result.archiveBatchId}:${archivedId}`,
        {
          sessionMetadata: {
            archivedAt: result.archivedAt,
            archiveBatchId: result.archiveBatchId,
          },
        },
      ),
    ),
  );
  for (const archivedId of result.archivedSessionIds)
    invalidateSessionEnvironment(archivedId);
  if (result.parentId) invalidateSessionEnvironment(result.parentId);
  return result;
}










export async function permanentlyDeleteSessions(sessionIds: string[], parentId: string | null = null) {
  for (const id of sessionIds) await agentRuntimeStore.flushSession(id);
  if (parentId && !sessionIds.includes(parentId)) {
    const parent = agentRuntimeStore.getSession(parentId);
    await runtimeSessionControl.sessionPatch(parentId, `unlink-deleted:${randomUUID()}`, {
      childSessionIds: parent.childSessionIds.filter((id) => !sessionIds.includes(id)),
    });
    await agentRuntimeStore.hydrateSessionSummary(parentId, true);
    invalidateSessionEnvironment(parentId);
  }
  
  for (const id of [...sessionIds].reverse()) {
    await retainAnalyticsBeforePurge(id, agentRuntimeStore.tryGetSession(id));
    await runtimeHistory.purgeSessionAuthoritative(id);
    invalidateProjectAnalytics();
    agentRuntimeStore.forgetDeletedSessions([id]);
    invalidateSessionEnvironment(id);
  }
}









export async function deleteSessionPermanently(sessionId: string): Promise<string[]> {
  let summary;
  try {
    summary = await runtimeSessionControl.sessionSummaryAuthoritative(sessionId);
  } catch (error) {
    if (!(error instanceof RuntimeSidecarError) || error.code !== 'NOT_FOUND') throw error;
    await stopSessionEngineRuns({ sessionIds: [sessionId], reason: 'Session deleted by user.' });
    await runtimeHistory.purgeSessionAuthoritative(sessionId);
    agentRuntimeStore.forgetDeletedSessions([sessionId]);
    invalidateSessionEnvironment(sessionId);
    return [sessionId];
  }
  await agentRuntimeStore.hydrateSessions();
  if (summary.sessionMetadata?.archivedAt) {
    const ids = ((await runtimeSessionControl.listSessionProjection()) as AgentSession[])
      .filter((session) => session.id === sessionId || session.sessionMetadata?.archiveBatchId === sessionId)
      .map((session) => session.id);
    
    
    await stopSessionEngineRuns({ sessionIds: ids, reason: 'Session deleted by user.' });
    await permanentlyDeleteSessions([sessionId, ...ids.filter((value) => value !== sessionId)]);
    return ids;
  }
  await agentRuntimeStore.hydrateSession(sessionId);
  const result = await archiveSessionAfterShutdown(sessionId);
  await permanentlyDeleteSessions(result.archivedSessionIds, result.parentId);
  return result.archivedSessionIds;
}








export async function settleRejectedFirstTurn(
  sessionId: string,
  error: unknown,
): Promise<void> {
  if (!(error instanceof AgentRuntimeError) || error.status >= 500) return;
  try {
    const session = agentRuntimeStore.tryGetSession(sessionId);
    if (
      !session ||
      session.status !== 'running' ||
      session.activeRunId ||
      agentRuntimeStore.listRuns(sessionId).length > 0
    )
      return;
    const now = new Date().toISOString();
    await runtimeSessionControl.sessionPatch(
      sessionId,
      `rejected-first-turn:${sessionId}:${now}`,
      {
        status: 'failed',
        activeRunId: null,
        pendingResumeToken: null,
        blockedReason: error.message,
        completedAt: now,
        updatedAt: now,
      },
    );
    await agentRuntimeStore.hydrateSession(sessionId, true);
  } catch (settleError) {
    logger.warn(
      { sessionId, error: settleError },
      '[agent-runtime] rejected first turn could not be settled',
    );
  }
}
