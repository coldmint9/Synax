import type { AgentSession } from "../../adapters/transport/agentRuntime";
import type { PermissionDecision } from "../../adapters/transport/agentRuntime";
import { listPendingPermissions } from "./dock/AgentQuickApproval";
import { isExternalSession, readSynaxSessionMode } from "./synaxSessionTypes";
import { sessionCompaction } from "./sessionCompaction";

export function patchAgentSession(
  session: AgentSession,
  patch: Partial<AgentSession>,
): AgentSession {
  const merged = {
    ...session, ...patch,
    
    ...(patch.sessionMetadata ? {
      sessionMetadata: { ...session.sessionMetadata, ...patch.sessionMetadata },
    } : {}),
  };
  const legacyStatus = (merged as { status: string }).status;
  const next: AgentSession =
    legacyStatus === "blocked"
      ? { ...merged, status: "completed" }
      : legacyStatus === "paused"
        ? { ...merged, status: "interrupted", activeRunId: null, pendingResumeToken: null }
        : merged;
  if (next.profileId !== "synax" && next.profileId !== "goal") return next;
  if (next.status === "stopping") return { ...next, status: "running" };
  
  if (next.status === "cancelled") {
    return { ...next, status: "completed" };
  }
  return next;
}






export function isSessionCompactionRunning(
  session: AgentSession | undefined,
): boolean {
  return sessionCompaction(session)?.status === "running";
}

export function isSessionComposerLocked(
  session: AgentSession | undefined,
  options: {
    submitting?: boolean;
    hasPendingPermissions?: boolean;
    hasPendingInteractions?: boolean;
  } = {},
): boolean {
  if (options.submitting) return true;
  if (!session) return false;
  if (isSessionCompactionRunning(session)) return true;
  if (session.status === "stopping" || session.status === "queued") return true;
  if (
    options.hasPendingInteractions ||
    session.status === "waiting_input"
  )
    return true;

  if (session.status === "waiting_permission") {
    return options.hasPendingPermissions ?? false;
  }

  return session.status === "running" && Boolean(session.activeRunId);
}

export interface SessionModeSwitchOptions {
  hasPendingInteractions?: boolean;
  hasPendingPermissions?: boolean;
  externalBackend?: boolean;
}







export function canSwitchSessionMode(
  session: AgentSession | undefined,
  options: SessionModeSwitchOptions = {},
): boolean {
  if (options.externalBackend) return false;
  if (!session) return true;
  if (
    isExternalSession(session) ||
    session.parentSessionId ||
    readSynaxSessionMode(session.sessionMetadata) === "plan_node"
  )
    return false;
  return session.profileId === "synax" || session.profileId === "goal";
}


export function isSessionModeSwitchDeferred(
  session: AgentSession | undefined,
  options: SessionModeSwitchOptions = {},
): boolean {
  if (!session) return false;
  if (options.hasPendingInteractions || options.hasPendingPermissions) return true;
  return (
    Boolean(session.activeRunId) ||
    Boolean(session.pendingResumeToken) ||
    ["running", "queued", "waiting_permission", "waiting_input"].includes(
      session.status,
    )
  );
}

export function canEnqueueSessionInput(
  session: AgentSession | undefined,
): boolean {
  if (!session) return false;
  if (isSessionCompactionRunning(session)) return false;
  if (session.status === "running" && Boolean(session.activeRunId)) return true;
  if (session.status === "waiting_permission") return true;
  return false;
}





export function isSessionResumable(session: AgentSession | undefined): boolean {
  return Boolean(
    session &&
      !session.sessionMetadata?.manualStop &&
      ["interrupted", "failed"].includes(session.status),
  );
}

export function sessionHasPendingPermissions(
  sessionId: string | undefined,
  selectedSessionId: string | null,
  permissions: PermissionDecision[],
): boolean {
  if (!sessionId || sessionId !== selectedSessionId) return false;
  return listPendingPermissions(permissions).length > 0;
}
