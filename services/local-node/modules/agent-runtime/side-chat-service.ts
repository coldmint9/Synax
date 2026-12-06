import type { AgentSession } from "./contracts.js";
import { AgentNotFoundError, AgentRuntimeError, AgentValidationError } from "./runtime-errors.js";
import { createInteractiveSideChat } from "./subagent-delegation.js";
import { agentRuntimeStore } from "./session-store.js";
import { ensureSessionRecovered } from "./session-recovery.js";
import { runtimeHistory } from "./sidecar/runtime-history.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";
import { withSessionWorkspaceLock } from "./session-workspace-lock.js";
import { isInteractiveSideChat, readSideChatContext, sideChatRequestSchema,
  type SideChatContext, type SideChatRequest } from "./side-chat-contract.js";


interface SideChatCopy {
  revision: number;
  allowSourceChanges: boolean;
  metadata: Record<string, unknown>;
}


function sideChatChildren(
  sessions: AgentSession[],
  parentSessionId: string,
): AgentSession[] {
  return sessions.filter(child =>
    child.parentSessionId === parentSessionId && isInteractiveSideChat(child) &&
    !child.sessionMetadata?.deletedAt && !child.sessionMetadata?.archivedAt &&
    (readSideChatContext(child)?.sourceSessionId === parentSessionId ||
      child.sessionMetadata?.sideChatReady !== true));
}






function reusableSideChat(children: AgentSession[]): AgentSession | undefined {
  return children.filter(child =>
    child.sessionMetadata?.sideChatReady === true &&
    readSideChatContext(child)!.inheritedThrough !== null,
  ).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}


function unfinishedSideChat(children: AgentSession[]): AgentSession | undefined {
  return children
    .filter(child => child.sessionMetadata?.sideChatReady !== true)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}


function legacyCopy(child: AgentSession): SideChatCopy | undefined {
  const copy = child.sessionMetadata?.sideChatCopy as SideChatCopy | undefined;
  return copy && Number.isSafeInteger(copy.revision) ? copy : undefined;
}






async function finishLegacyCopy(
  parentSessionId: string,
  child: AgentSession,
  copy: SideChatCopy,
) {
  await agentRuntimeStore.hydrateSessionSummary(child.id, true);
  const context = readSideChatContext(child) ?? {
    kind: "side-chat", sourceSessionId: parentSessionId, sourceRevision: copy.revision,
    inheritedThrough: null, createdAt: new Date().toISOString(), mode: "copy",
  } satisfies SideChatContext;
  const requestId = `side-chat:${child.id}`;
  
  const copied = await runtimeHistory.forkCopyResult(child.id, requestId) ?? await runtimeHistory.cloneHistoryAuthoritative({
    sourceSessionId: parentSessionId, targetSessionId: child.id, fullHistory: true,
    revision: copy.revision, allowSourceChanges: copy.allowSourceChanges,
    requestId, sessionMetadata: copy.metadata,
  });
  
  const sideChatContext: SideChatContext = { ...context, mode: "copy",
    sourceRevision: copied.sourceRevision ?? copied.revision, inheritedThrough: new Date().toISOString() };
  
  const session = await runtimeSessionControl.sessionPatch(child.id, `side-chat-ready:${child.id}`, {
    status: "completed", activeRunId: null, pendingResumeToken: null, completedAt: null,
    blockedReason: null, resultSummary: null, updatedAt: sideChatContext.createdAt,
    sessionMetadata: { sideChatContext, sideChatReady: true, forkPreparing: false, sideChatCopy: null },
  }) as AgentSession;
  await agentRuntimeStore.hydrateSessionSummary(child.id, true);
  return { session, sideChatContext: readSideChatContext(session) ?? sideChatContext, reused: true };
}









export function openSideChat(parentSessionId: string, request: SideChatRequest = {}) {
  const input = sideChatRequestSchema.parse(request);
  return withSessionWorkspaceLock(parentSessionId, async () => {
    await ensureSessionRecovered(parentSessionId);
    await agentRuntimeStore.hydrateSessionSummary(parentSessionId, true);
    const parent = agentRuntimeStore.getSession(parentSessionId);
    if (parent.sessionMetadata?.archivedAt || parent.sessionMetadata?.deletedAt)
      throw new AgentNotFoundError(parentSessionId);
    if (parent.parentSessionId)
      throw new AgentValidationError("Open side chat from a primary conversation.");
    if (parent.status === "stopping" || parent.sessionMetadata?.runtimeControl)
      throw new AgentRuntimeError("Wait for the primary conversation to finish stopping.", "ANCESTOR_STOPPING", 409);

    const sessions = await runtimeSessionControl.listSessionProjection() as AgentSession[];
    const children = sideChatChildren(sessions, parentSessionId);

    const ready = input.reuse ? reusableSideChat(children) : undefined;
    if (ready) {
      const session = (await runtimeSessionControl.uiSnapshotAuthoritative(ready.id)).session;
      return { session, sideChatContext: readSideChatContext(session) ?? readSideChatContext(ready)!, reused: true };
    }

    const unfinished = input.reuse ? unfinishedSideChat(children) : undefined;
    const copy = unfinished ? legacyCopy(unfinished) : undefined;
    if (unfinished && copy) return finishLegacyCopy(parentSessionId, unfinished, copy);

    
    const head = await runtimeHistory.historyHeadAuthoritative(parentSessionId);
    const child = unfinished ?? await createInteractiveSideChat(parentSessionId,
      "Side chat beside the primary conversation.", { forkPreparing: true });
    const createdAt = new Date().toISOString();
    const sideChatContext: SideChatContext = {
      kind: "side-chat", sourceSessionId: parentSessionId, sourceRevision: head.revision,
      inheritedThrough: createdAt, createdAt, mode: "link",
    };
    const session = await runtimeSessionControl.sessionPatch(child.id, `side-chat-link:${child.id}`, {
      status: "completed", activeRunId: null, pendingResumeToken: null, completedAt: null,
      blockedReason: null, resultSummary: null, updatedAt: createdAt,
      sessionMetadata: { ...child.sessionMetadata, mode: "chat", subagentKind: "side-chat",
        sideChatContext, sideChatReady: true, forkPreparing: false, sideChatCopy: null },
    }) as AgentSession;
    await agentRuntimeStore.flushSession(child.id);
    await agentRuntimeStore.flushSession(parentSessionId);
    await agentRuntimeStore.hydrateSessionSummary(child.id, true);
    return { session, sideChatContext: readSideChatContext(session) ?? sideChatContext, reused: Boolean(unfinished) };
  });
}






export async function readSideChat(parentSessionId: string) {
  const sessions = await runtimeSessionControl.listSessionProjection() as AgentSession[];
  const existing = reusableSideChat(sideChatChildren(sessions, parentSessionId));
  if (!existing) return { session: null };
  const session = (await runtimeSessionControl.uiSnapshotAuthoritative(existing.id)).session as AgentSession;
  return { session };
}







export async function listSideChatSessionIds(parentSessionId: string): Promise<string[]> {
  await agentRuntimeStore.hydrateSessionSummary(parentSessionId, true);
  
  agentRuntimeStore.getSession(parentSessionId);
  const sessions = await runtimeSessionControl.listSessionProjection() as AgentSession[];
  return sessions
    .filter(child =>
      child.parentSessionId === parentSessionId && isInteractiveSideChat(child) &&
      !child.sessionMetadata?.deletedAt)
    .map(child => child.id);
}
