import * as z from "zod/v4";
import type { AgentSession } from "./contracts.js";

export const sideChatRequestSchema = z.object({
  reuse: z.boolean().default(true),
}).strict();
export type SideChatRequest = z.input<typeof sideChatRequestSchema>;

export interface SideChatContext {
  kind: "side-chat";
  sourceSessionId: string;
  
  sourceRevision: number;
  




  inheritedThrough: string | null;
  createdAt: string;
  




  mode?: "link" | "copy";
}

export function isInteractiveSideChat(session: Pick<AgentSession, "sessionMetadata"> | { sessionMetadata?: Record<string, unknown> | null }): boolean {
  return session.sessionMetadata?.subagentKind === "side-chat";
}






export function readSideChatContext(
  session: { sessionMetadata?: Record<string, unknown> | null },
): SideChatContext | undefined {
  const value = session.sessionMetadata?.sideChatContext as SideChatContext | undefined;
  return value?.kind === "side-chat" && typeof value.sourceSessionId === "string" &&
    Number.isSafeInteger(value.sourceRevision) && typeof value.createdAt === "string" &&
    (value.inheritedThrough === null || typeof value.inheritedThrough === "string") ? value : undefined;
}





export function linkedSideChatBase(
  session: { sessionMetadata?: Record<string, unknown> | null },
): { sessionId: string; revision: number } | null {
  const context = readSideChatContext(session);
  if (context?.mode !== "link" || context.sourceRevision <= 0) return null;
  return { sessionId: context.sourceSessionId, revision: context.sourceRevision };
}


export interface SessionStopScope {
  
  includeSideChats?: boolean;
}


export const SUBAGENT_LIFECYCLE_METADATA_KEY = "subagentLifecycle";






export function isIndependentSubagent(
  session: { sessionMetadata?: Record<string, unknown> | null },
): boolean {
  return session.sessionMetadata?.[SUBAGENT_LIFECYCLE_METADATA_KEY] === "independent";
}

interface StopScopeNode {
  id: string;
  parentSessionId?: string | null;
  childSessionIds?: readonly string[];
  sessionMetadata?: Record<string, unknown> | null;
}









export function stopSessionTreeTargets<T extends StopScopeNode>(
  tree: readonly T[],
  rootSessionId: string,
): T[] {
  const parentOf = new Map<string, string>();
  for (const session of tree) {
    if (session.parentSessionId) parentOf.set(session.id, session.parentSessionId);
    for (const childId of session.childSessionIds ?? []) parentOf.set(childId, session.id);
  }
  const excluded = new Set<string>();
  
  const belowSideChat = (sessionId: string): boolean => {
    const seen = new Set<string>();
    for (
      let parentId = parentOf.get(sessionId);
      parentId && !seen.has(parentId);
      parentId = parentOf.get(parentId)
    ) {
      seen.add(parentId);
      if (excluded.has(parentId)) return true;
    }
    return false;
  };
  return tree.filter((session) => {
    if (session.id === rootSessionId) return true;
    if (!belowSideChat(session.id) && !isInteractiveSideChat(session)) return true;
    excluded.add(session.id);
    return false;
  });
}









export function sessionStopTargets<T extends StopScopeNode>(
  tree: readonly T[],
  rootSessionId: string,
  scope?: SessionStopScope,
): T[] {
  const targets = stopSessionTreeTargets(tree, rootSessionId);
  
  
  if (scope?.includeSideChats) return [...tree];
  const parentOf = new Map<string, string>();
  for (const session of tree) {
    if (session.parentSessionId) parentOf.set(session.id, session.parentSessionId);
    for (const childId of session.childSessionIds ?? []) parentOf.set(childId, session.id);
  }
  const independent = new Set(
    tree.filter(session => session.id !== rootSessionId && isIndependentSubagent(session)).map(session => session.id),
  );
  if (!independent.size) return targets;
  const belowIndependent = (sessionId: string): boolean => {
    const seen = new Set<string>();
    for (let id: string | undefined = sessionId; id && id !== rootSessionId && !seen.has(id); id = parentOf.get(id)) {
      seen.add(id);
      if (independent.has(id)) return true;
    }
    return false;
  };
  return targets.filter(session => session.id === rootSessionId || !belowIndependent(session.id));
}
