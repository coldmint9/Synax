import type { AgentSession } from "./contracts.js";








export function sessionListActivityAt(session: AgentSession): string {
  return session.lastUserMessageAt || session.createdAt || session.updatedAt;
}


export function compareSessionsForList(
  a: AgentSession,
  b: AgentSession,
): number {
  
  
  const activity = (session: AgentSession) => sessionListActivityAt(session) ?? "";
  const createdAt = (session: AgentSession) => session.createdAt ?? "";
  return (
    activity(b).localeCompare(activity(a)) ||
    createdAt(b).localeCompare(createdAt(a)) ||
    (b.id ?? "").localeCompare(a.id ?? "")
  );
}


export function compareSessionsForPage(
  a: AgentSession,
  b: AgentSession,
): number {
  return (
    Number(Boolean(b.sessionMetadata?.pinned)) -
      Number(Boolean(a.sessionMetadata?.pinned)) ||
    compareSessionsForList(a, b)
  );
}
