import { randomUUID } from "node:crypto";
import type { AgentSession } from "./contracts.js";
import { agentRuntimeStore as store } from "./session-store.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";
import { workRuntime } from "./work-runtime.js";
import {
  pendingSessionMode,
  workflowMode,
  type SessionMode,
} from "./workflow-mode.js";










function modeMetadata(_session: AgentSession, mode: SessionMode) {
  return sessionModeMetadata(mode);
}






export function sessionModeMetadata(mode: SessionMode) {
  return {
    mode,
    
    
    pendingMode: null,
  };
}

export async function applySessionMode(
  sessionId: string,
  mode: SessionMode,
): Promise<AgentSession> {
  const session = store.getSession(sessionId);
  const previousMode = workflowMode(session);
  const patched = (await runtimeSessionControl.sessionPatch(
    sessionId,
    `session-mode:${sessionId}:${mode}:${randomUUID()}`,
    { sessionMetadata: modeMetadata(session, mode) },
  )) as AgentSession;
  await store.hydrateSessionSummary(sessionId, true);
  await store.hydrateSession(sessionId, true, { include: ["work", "plan"] });
  workRuntime.onModeChanged(sessionId, previousMode);
  return patched;
}


export async function deferSessionMode(
  sessionId: string,
  mode: SessionMode | null,
): Promise<AgentSession> {
  const patched = (await runtimeSessionControl.sessionPatch(
    sessionId,
    `session-mode-pending:${sessionId}:${mode ?? "none"}:${randomUUID()}`,
    { sessionMetadata: { pendingMode: mode } },
  )) as AgentSession;
  await store.hydrateSessionSummary(sessionId, true);
  return patched;
}





export async function applyPendingSessionMode(
  sessionId: string,
): Promise<boolean> {
  const session = store.tryGetSession(sessionId);
  if (!session) return false;
  const pending = pendingSessionMode(session);
  if (!pending) return false;
  if (workflowMode(session) === pending) {
    await deferSessionMode(sessionId, null);
    return false;
  }
  await applySessionMode(sessionId, pending);
  return true;
}
