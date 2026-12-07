import { agentRuntimeApi, type AgentRun, type AgentSession, type StreamTurnRequest } from "../../../adapters/transport/agentRuntime";
import { usePendingSubmissionStore } from "./pendingSubmissionStore";

type AdmissionResult = Awaited<ReturnType<typeof agentRuntimeApi.submitRun>>;
interface PendingRunAdmission { promise: Promise<AdmissionResult>; requestId: string; stopRequested: boolean }
const pendingAdmissions = new Map<string, PendingRunAdmission>();
const stoppedAdmissionRequests = new Map<string, { at: string; runId: string | null; admission: PendingRunAdmission }>();
const pendingStops = new Map<string, Promise<void>>();

export function stoppedRunAdmissionAt(run: AgentRun): string | undefined {
  const runtime = run.metadata?.runtime;
  if (!runtime || typeof runtime !== "object" || !("requestId" in runtime) || typeof runtime.requestId !== "string") return;
  return stoppedAdmissionRequests.get(runtime.requestId)?.at;
}

export function releaseStoppedRunAdmission(runId: string): void {
  for (const [requestId, stopped] of stoppedAdmissionRequests)
    if (stopped.runId === runId) {
      stopped.admission.stopRequested = false;
      stoppedAdmissionRequests.delete(requestId);
    }
}

/** Keep the submission identity until its acknowledgement supplies the run id. */
export async function submitSessionRun(
  sessionId: string,
  body: StreamTurnRequest,
  requestId: string,
  mode: "turn" | "continue",
) {
  const stop = pendingStops.get(sessionId);
  const promise = stop
    ? stop.catch(() => undefined).then(() => agentRuntimeApi.submitRun(sessionId, body, requestId, mode))
    : agentRuntimeApi.submitRun(sessionId, body, requestId, mode);
  const admission: PendingRunAdmission = { promise, requestId, stopRequested: false };
  pendingAdmissions.set(sessionId, admission);
  try {
    const result = await admission.promise;
    return { ...result, stopRequested: admission.stopRequested };
  } finally {
    if (pendingAdmissions.get(sessionId) === admission) pendingAdmissions.delete(sessionId);
  }
}

/** Capture the old admission before yielding; a newer send owns another entry. */
export function cancelSessionRunRequest({ sessionId, runId, options, onTarget, isSuperseded }: {
  sessionId: string;
  runId: string | null | undefined;
  options?: { includeAgents?: boolean };
  onTarget?: (runId: string) => void;
  isSuperseded?: (runId: string) => boolean;
}): Promise<void> {
  const admission = pendingAdmissions.get(sessionId);
  if (admission) {
    admission.stopRequested = true;
    stoppedAdmissionRequests.set(admission.requestId, { at: new Date().toISOString(), runId: runId ?? null, admission });
    if (stoppedAdmissionRequests.size > 128) {
      const oldest = stoppedAdmissionRequests.keys().next().value;
      if (oldest) stoppedAdmissionRequests.delete(oldest);
    }
    usePendingSubmissionStore.getState().clear(sessionId, admission.requestId);
  }
  const request = (async () => {
    let targetRunId = runId;
    if (!targetRunId && admission) {
      try { targetRunId = (await admission.promise).run.id; }
      catch { return; }
    }
    if (!targetRunId) {
      // A rewind explicitly reaches the whole tree, even when its root is idle.
      if (options?.includeAgents) await agentRuntimeApi.cancelSession(sessionId, undefined, options);
      return;
    }
    if (admission) {
      const stopped = stoppedAdmissionRequests.get(admission.requestId);
      if (stopped) stopped.runId = targetRunId;
    }
    onTarget?.(targetRunId);
    try {
      if (options) await agentRuntimeApi.cancelSession(sessionId, targetRunId, options);
      else await agentRuntimeApi.cancelSession(sessionId, targetRunId);
    } catch (error) {
      const changed = error && typeof error === "object" && "code" in error && error.code === "RUN_CHANGED";
      if (!changed || !isSuperseded?.(targetRunId)) throw error;
    }
  })();
  pendingStops.set(sessionId, request);
  const release = () => { if (pendingStops.get(sessionId) === request) pendingStops.delete(sessionId); };
  void request.then(release, release);
  return request;
}

export function conversationTurnMode(session?: AgentSession | null): "turn" | "continue" {
  return session && ["interrupted", "cancelled", "failed", "completed"].includes(session.status)
    ? "continue" : "turn";
}


export async function submitConversationMessage(
  sessionId: string,
  body: StreamTurnRequest & { message: string },
  mode: "turn" | "continue",
) {
  const requestId = crypto.randomUUID();
  const pending = beginPendingMessage(sessionId, body, requestId);
  try {
    const result = await submitSessionRun(sessionId, body, requestId, mode);
    if (!result.stopRequested) pending.accept(sessionId, requestId, result.run);
    return result;
  } catch (error) {
    pending.clear(sessionId, requestId);
    throw error;
  }
}

export function beginPendingMessage(
  sessionId: string,
  body: Pick<StreamTurnRequest, "contentParts" | "messageSource" | "references"> & { message: string },
  requestId: string,
  runId: string | null = null,
) {
  const pending = usePendingSubmissionStore.getState();
  pending.begin(sessionId, {
    requestId,
    message: {
      id: runId ? `msg_steer_${requestId}` : `pending:${requestId}`, sessionId, runId, stepId: null,
      role: "user", content: body.message, contentParts: body.contentParts,
      metadata: { requestId, source: body.messageSource ?? "user", references: body.references },
      createdAt: new Date().toISOString(),
    },
  });
  return pending;
}
