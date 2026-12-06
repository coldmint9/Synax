











export const LIVE_DESCENDANT_STATUSES: ReadonlySet<string> = new Set([
  "queued",
  "running",
  "waiting_input",
  "waiting_permission",
  "paused",
]);

export interface LiveSessionFact {
  id: string;
  status: string;
  activeRunId?: string | null;
}






export function hasLiveDescendantSessions(
  sessions: readonly LiveSessionFact[],
  rootSessionId: string,
): boolean {
  return sessions.some(
    (session) =>
      session.id !== rootSessionId &&
      (Boolean(session.activeRunId) || LIVE_DESCENDANT_STATUSES.has(session.status)),
  );
}
